import { BadInput,check,date,digest,ident,levels,normalize,pick,platforms,rowKey,word } from './domain.mjs';

export const fields=['leads','qualified','pending','quoted','won'];
const counters=r=>Object.fromEntries(fields.map(f=>[f,r[f]]));
const keyOf=r=>[r.level,r.platform,r.account,r.objectId].join('/');
const title=s=>s.normalize('NFKC').toLowerCase().trim().replace(/\s+/g,' ');
const publicRow=r=>({key:keyOf(r),platform:r.platform,level:r.level,account:r.account,objectId:r.objectId,name:r.name});
const limit=30000;
const choose=(field,options,label)=>field?pick(field,options,label):'';

export function feedbackStore(db,{write,ingest}){
  const lookup=db.prepare(`SELECT day,level,platform,account,objectId,name,leads,qualified,pending,quoted,won
    FROM facts WHERE space='live' AND level=? AND day IN (SELECT value FROM json_each(?))
    ORDER BY day,platform,account,objectId`);
  function preview({rows,space='live'}){
    check(space==='live','回访文件只匹配正式空间');
    check(Array.isArray(rows)&&rows.length&&rows.length<=limit,'请导入 1 到 30000 行回访数据');
    const days=new Set();
    for(const r of rows)if(typeof r?.day==='string'&&/^20\d\d-\d\d-\d\d$/.test(r.day))days.add(r.day);
    const dates=JSON.stringify([...days]);
    const byId=new Map(),byName=new Map();
    const index=(map,k,o)=>{if(!map.has(k))map.set(k,[]);map.get(k).push(o)};
    for(const level of levels)for(const r of lookup.iterate(level,dates)){
      index(byId,r.day+'/'+r.objectId,r);
      index(byName,r.day+'/'+title(r.name),r);
    }
    const byTarget=new Map(),items=[];
    for(const [i,v] of rows.entries()){
      const item={index:i,status:'invalid'};
      items.push(item);
      try{
        check(v&&typeof v==='object'&&!Array.isArray(v),'需要回访汇总行');
        const day=date(v.day),level=choose(v.level,levels,'投放层级'),platform=choose(v.platform,platforms,'平台');
        const account=v.account?ident(v.account):'',objectId=v.objectId?ident(v.objectId):'';
        const name=v.name?word(v.name,140,'投放名称'):'';
        check(objectId||name,'请提供计划或素材 ID，或准确的投放名称');
        const possible=objectId?byId.get(day+'/'+objectId):byName.get(day+'/'+title(name));
        const matches=(possible||[]).filter(t=>(!level||t.level===level)&&(!platform||t.platform===platform)&&(!account||account===t.account));
        if(!matches.length){
          item.status='missing';item.reason='当日无匹配投放，请核对获客日期、平台和 ID';continue;
        }
        let target;
        if(v.resolution)target=matches.find(t=>keyOf(t)===v.resolution);
        else if(matches.length===1&&(!name||!objectId||title(name)===title(matches[0].name)))target=matches[0];
        if(!target){
          item.status='ambiguous';item.reason=matches.length>1?'存在多个来源，请选择或补充账户、层级':'名称与 ID 不一致或原选择已失效，请核实';
          item.options=matches.slice(0,20).map(publicRow);item.optionCount=matches.length;
          continue;
        }
        const key=rowKey(target);
        index(byTarget,key,item);
        item.target=publicRow(target);
        item.method=v.resolution?'manual':objectId?'id':'name';
        item.before=target.leads==null?null:counters(target);
        const normalized=normalize({...target,...counters(v)},true);
        item.after=counters(normalized);
        item.status=!item.before?'ready':fields.every(f=>target[f]===item.after[f])?'unchanged':'replace';
      }catch(err){
        if(!(err instanceof BadInput))throw err;
        item.reason=err.message;
      }
    }
    for(const group of byTarget.values())if(group.length>1){
      for(const row of group){
        row.status='duplicate';
        row.reason='同一日期和来源重复 '+group.length+' 次，请合并后再导入';
      }
    }
    const counts={ready:0,replace:0,unchanged:0,ambiguous:0,missing:0,invalid:0,duplicate:0};
    for(const r of items)counts[r.status]++;
    counts.blocked=counts.invalid+counts.duplicate+counts.ambiguous+counts.missing;
    return {snapshot:digest([rows,items]),counts,items};
  }
  function apply(v){
    return write(()=>{
      const {snapshot,items,counts}=preview(v);
      check(snapshot===v.snapshot,'回访匹配或原有数据已变化，请重新预览');
      check(!counts.blocked||v.skipBlocked===true,'请先处理异常行，或明确选择跳过');
      check(!counts.replace||v.allowReplace===true,'请确认是否覆盖已有回访');
      const accepted=items.filter(i=>i.status==='ready'||i.status==='replace');
      check(accepted.length,'没有需要更新的回访记录');
      const rows=accepted.map(i=>({day:v.rows[i.index].day,...i.target,...i.after}));
      const result=ingest(rows,'CRM','live',true);
      return {...result,counts,platforms:[...new Set(rows.map(t=>t.platform))],levels:[...new Set(rows.map(t=>t.level))]};
    });
  }
  return {preview,apply};
}
