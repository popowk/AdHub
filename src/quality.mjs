import {filterAccounts} from './subjects.mjs';
import { fields } from './feedback.mjs';
import { aggregate,dayNow,digest,num,pick,resolveQuery,shift,span,targetKey } from './domain.mjs';

const kinds=['missing','feedback','pending','difference','traffic','future'];
const identity=r=>[r.day,r.platform,r.account].join('/');
export function inspectQuality(query,rows,accounts,other,today=dayNow()){
  const items=[],counts=Object.fromEntries(kinds.map(k=>[k,0]));
  const {space,start,end,level}=query;
  let expected=0,covered=0;
  const add=(kind,r,reason,action,details={})=>{
    counts[kind]++;
    const item={kind,day:r.day,level,platform:r.platform,account:r.account,reason,action,...details};
    if(r.objectId)Object.assign(item,{objectId:r.objectId,name:r.name,key:targetKey(r)});
    items.push(item);
  };
  // An ad-only account has no missing follow-ups. Scope opt-in by platform,
  // account and layer even when several accounts are reviewed together.
  const tracked=new Set(accounts.filter(a=>a.level===level&&a.crmRows>0).map(a=>a.platform+'/'+a.account));
  const perDay=Map.groupBy(rows,identity);
  for(const a of accounts){
    if(a.level!==level||query.platform!=='all'&&query.platform!==a.platform||query.account&&query.account!==a.account)continue;
    for(let day=start;day<=end&&day<today;day=shift(day,1)){
      if(day<a.start&&!query.objectId)continue;
      expected++;
      const key={day,platform:a.platform,account:a.account,objectId:query.objectId};
      if(perDay.has(identity(key)))covered++;
      else add('missing',key,'没有当日记录，不能按零消耗处理','核实当天是否投放，缺报时重新同步或导入');
    }
  }
  for(const r of rows){
    if(r.day>today){add('future',r,'投放日期在未来','核对日期格式和时区');continue}
    if(r.leads==null&&tracked.has(r.platform+'/'+r.account))add('feedback',r,'回访五项均未填','补充该来源的销售回访汇总');
    else if(r.pending)add('pending',r,'还有 '+r.pending+' 条留资待核实','确认跟进结果后更新当日完整汇总',{
      pending:r.pending,feedback:Object.fromEntries(fields.map(f=>[f,r[f]]))});
    if(r.day===today)continue;
    if(r.clicks>r.impressions||!r.impressions&&r.cents>0)
      add('traffic',r,!r.impressions?'展示为零但有点击或花费':'点击量大于展示量','核对展示、点击与花费的报表口径');
  }
  if(!query.objectId)for(const match of other){
    const group=perDay.get(identity(match));
    if(!group||match.day>=today)continue;
    const sum=group.reduce((o,r)=>({cents:o.cents+r.cents,conversions:o.conversions+r.conversions}),{cents:0,conversions:0});
    const [plan,material]=level==='plan'?[sum,match]:[match,sum];
    if(plan.cents===material.cents&&plan.conversions===material.conversions)continue;
    const costDiff=(plan.cents-material.cents)/100,conversionDiff=plan.conversions-material.conversions;
    add('difference',match,'计划减素材的差额为 '+costDiff.toFixed(2)+' 元、'+conversionDiff+' 次转化',
      '检查是否漏导、筛选不同或归因口径不同，两层不可相加',{planCost:plan.cents/100,materialCost:material.cents/100,costDiff,conversionDiff});
  }
  const totals=aggregate(rows.filter(r=>r.day<=today));
  const summary={space,expected,covered,counts,rows:totals.rowCount,crmRows:totals.crmRows,pending:totals.pending,
    todayIncluded:start<=today&&end>=today,days:span(start,end),lastDay:rows.filter(r=>r.day<=today).at(-1)?.day??null};
  return {query,summary,items};
}

export function qualityStore(db,{catalog,records,journal}){
  function inspect(q={},today=dayNow()){
    const accounts=catalog(q.space);
    const latest=accounts.find(a=>a.level===(q.level||'plan')&&(!q.platform||q.platform==='all'||q.platform===a.platform)&&(!q.account||q.account===a.account));
    const query=resolveQuery(q,latest?.end),{space,level,platform,account,start,end}=query;
    const rows=records(query,start,end);
    const where=['space=?','level=?','day BETWEEN ? AND ?'],args=[space,level==='plan'?'material':'plan',start,end];
    if(platform!=='all'){where.push('platform=?');args.push(platform)}
    if(account){where.push('account=?');args.push(account)}
    filterAccounts(where,args);
    const other=query.objectId?[]:db.prepare(`SELECT day,platform,account,SUM(cents) cents,SUM(conversions) conversions
      FROM facts WHERE ${where.join(' AND ')} GROUP BY day,platform,account ORDER BY day,platform,account`).all(...args);
    const result=inspectQuality(query,rows,accounts,other,today);
    const issues=journal.problems(query);
    if(issues.length){
      result.summary.counts.sync=issues.length;
      result.items.unshift(...issues.map(r=>({...r,kind:'sync',action:'在账户管理中核对失败记录并补跑'})));
    }
    result.snapshot=digest([query,result.summary,result.items]);
    return {result,rows};
  }
  function list(q={}){
    const {result}=inspect(q);
    const kind=pick(q.kind??'all',['all','sync',...kinds],'检查项');
    const all=kind==='all'?result.items:result.items.filter(r=>r.kind===kind);
    const offset=num(q.offset??0,'偏移',1e7),limit=Math.max(1,num(q.limit??20,'行数',100));
    return {...result,total:all.length,offset,items:all.slice(offset,offset+limit)};
  }
  function exportRows(q={}){
    const {result,rows}=inspect(q);
    const kind=pick(q.kind??'all',['all','sync',...kinds],'检查项');
    const mode=pick(q.mode,['feedback','issues'],'导出内容');
    if(mode==='issues')return result.items.filter(r=>kind==='all'||kind===r.kind);
    // The UI exports flagged rows. Existing clients may still request a full initial worksheet.
    const pending=q.trackedOnly==='1'?new Set(result.items.filter(r=>r.kind==='feedback'||r.kind==='pending').map(r=>r.day+'/'+r.key)):null;
    const today=dayNow();
    return rows.filter(r=>pending?pending.has(r.day+'/'+targetKey(r)):r.day<=today&&(r.leads==null||r.pending)).map(r=>{
      const {day,platform,account,level,objectId,name,leads,qualified,pending,quoted,won}=r;
      return {day,platform,account,level,objectId,name,leads,qualified,pending,quoted,won};
    });
  }
  return {inspect,list,exportRows};
}
