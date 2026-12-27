import { BadInput,check,digest,normalize,pick,rowKey,targetKey,word } from './domain.mjs';
import { fields } from './feedback.mjs';

const counters=row=>Object.fromEntries(fields.map(k=>[k,row[k]]));

export function dailyImportStore(db,{write,ingest}){
  const lookup=db.prepare(`SELECT name,cents,impressions,clicks,conversions,leads,qualified,pending,quoted,won
    FROM facts WHERE space='live' AND level=? AND day=? AND platform=? AND account=? AND objectId=?`);
  const labels=db.prepare(`SELECT scene,opening FROM material_labels
    WHERE space='live' AND platform=? AND account=? AND objectId=?`);
  function inspect({rows,source='CSV',space='live'}){
    check(space==='live','日报文件只允许导入正式空间');
    pick(source,['CSV','XLSX'],'日报文件来源');
    check(Array.isArray(rows)&&rows.length>0&&rows.length<=30000,'单次导入 1 到 30000 行');
    const seen=new Set(),tagged=new Map(),priorLabels=[],before=[],conflicts=new Set(),items=[];
    const counts={created:0,updated:0,crmConflict:0};
    for(const [i,r] of rows.entries()){
      try {
        check(r&&typeof r==='object'&&!Array.isArray(r),'需要逐行提供日报数据');
        check(r.space===undefined||r.space==='live','日报文件只允许导入正式空间');
        const n=normalize(r),key=rowKey(n);
        check(!seen.has(key),'同一天、平台、账户、层级和对象 ID 重复，请先合并明细');
        seen.add(key);
        const {day,platform,level,account,objectId,name}=n;
        if(level==='material'&&(r.scene||r.opening)){
          const id=targetKey(n),tags=tagged.get(id)||{};
          if(!tagged.has(id))priorLabels.push(labels.get(platform,account,objectId));
          for(const field of ['scene','opening'])if(r[field]){
            const label=word(r[field],32,'素材标签');
            check(!tags[field]||tags[field]===label,'同一素材的标签不一致，请核对应用场景和开场形式');
            tags[field]=label;
          }
          tagged.set(id,tags);
        }
        const old=lookup.get(level,day,platform,account,objectId);
        before.push(old);
        counts[old?'updated':'created']++;
        if(old?.leads==null||n.leads==null||fields.every(k=>old[k]===n[k]))continue;
        conflicts.add(i);
        counts.crmConflict++;
        if(items.length<10)items.push({day,platform,level,account,objectId,name,before:counters(old),after:counters(n)});
      }catch(err){
        if(err instanceof BadInput)throw new BadInput('第 '+(i+1)+' 条数据，'+err.message);
        throw err;
      }
    }
    const snapshot=digest([source,rows,before,priorLabels]);
    return {view:{snapshot,counts,items},conflicts};
  }
  function preview(v){return inspect(v).view}
  function apply(v){
    return write(()=>{
      const {view,conflicts}=inspect(v);
      check(v.snapshot===view.snapshot,'日报文件或原有数据已变化，请重新预览');
      check(v.replaceCRM===undefined||typeof v.replaceCRM==='boolean','请明确是否覆盖已有回访');
      // The preview is capped at ten samples. Protect every conflicting row,
      // including those outside the sample, using ingest's blank-CRM semantics.
      const preserve=v.replaceCRM!==true&&conflicts.size>0;
      const rows=preserve?v.rows.map((row,i)=>{
        if(!conflicts.has(i))return row;
        const copy={...row};
        for(const k of fields)delete copy[k];
        return copy;
      }):v.rows;
      const result=ingest(rows,v.source??'CSV','live',false);
      return {...result,preservedCRM:preserve?conflicts.size:0};
    });
  }
  return {preview,apply};
}
