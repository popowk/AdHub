import {aggregate,check,dayNow,digest,normalize,num,pick,rowKey,span,targetKey,word} from './domain.mjs';
import {lifecycle} from './lifecycle.mjs';
import {fields} from './feedback.mjs';

export const axes=['province','city','hour'];
export const dimensions=[...axes,'weekday','lifecycle'];
const metrics=['cents','impressions','clicks','conversions'];
const key=r=>JSON.stringify([rowKey(r),r.bucket]);
const values=r=>[r.bucket,...[...metrics,...fields].map(f=>r[f]??null)];
const sameNumbers=(r,list,keys)=>keys.every(k=>r[k]===list.reduce((s,d)=>s+d[k],0));
const hours=Array.from({length:24},(_,n)=>String(n).padStart(2,'0'));
const weekdays=['周一','周二','周三','周四','周五','周六','周日'];

function bucket(v,axis){
  const label=word(v,48,'维度值');
  if(axis==='hour'){
    check(/^([01]?\d|2[0-3])$/.test(label),'请输入北京时间 0 至 23 的整点小时');
    return label.padStart(2,'0');
  }
  check(!/^(合计|总计|汇总|全部)$/.test(label),'请先删除地区合计行');
  return label;
}

function compare(r,list){
  const stats=!!list.length&&sameNumbers(r,list,metrics);
  const any=list.some(d=>d.leads!=null);
  const crm=!any?'none':list.some(d=>d.leads==null)?'partial':r.leads==null?'unverified':sameNumbers(r,list,fields)?'match':'different';
  return {stats,crm};
}

export function analysisStore(db,{write,records,review,rules,catalog,journal}){
  db.exec(`CREATE TABLE IF NOT EXISTS breakdowns(
    space TEXT NOT NULL,dimension TEXT NOT NULL,level TEXT NOT NULL,day TEXT NOT NULL,platform TEXT NOT NULL,
    account TEXT NOT NULL,objectId TEXT NOT NULL,bucket TEXT NOT NULL,cents INTEGER NOT NULL,
    impressions INTEGER NOT NULL,clicks INTEGER NOT NULL,conversions INTEGER NOT NULL,
    leads INTEGER,qualified INTEGER,pending INTEGER,quoted INTEGER,won INTEGER,
    PRIMARY KEY(space,dimension,level,day,platform,account,objectId,bucket)
  ) STRICT;`);
  const getBase=db.prepare(`SELECT name,cents,impressions,clicks,conversions,leads,qualified,pending,quoted,won
    FROM facts WHERE space=? AND level=? AND day=? AND platform=? AND account=? AND objectId=?`);
  const clause='space=? AND dimension=? AND level=? AND day=? AND platform=? AND account=? AND objectId=?';
  const existing=db.prepare('SELECT * FROM breakdowns WHERE '+clause+' ORDER BY bucket');
  const remove=db.prepare('DELETE FROM breakdowns WHERE '+clause);
  const add=db.prepare('INSERT INTO breakdowns VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
  const prepare=(v,space)=>{
    const axis=pick(v.dimension,axes,'拆分维度');
    check(Array.isArray(v.rows)&&v.rows.length>0&&v.rows.length<=30000,'请导入 1 到 30000 行拆分数据');
    const seen=new Set(),groups=new Map(),today=dayNow();
    for(const [i,row] of v.rows.entries()){
      try{
        check(row&&typeof row==='object','请提供拆分记录');
        const r={...normalize(row),bucket:bucket(row.bucket,axis)};
        check(r.level===v.rows[0].level&&r.platform===v.rows[0].platform,'一次请导入同平台、同层级的数据');
        check(r.day<=today,'拆分日期不能晚于今天');
        const id=key(r);
        check(!seen.has(id),'同日同投放来源的维度值重复，请先汇总');seen.add(id);
        const k=rowKey(r);
        if(!groups.has(k))groups.set(k,[]);
        groups.get(k).push(r);
      }catch(err){err.message='第 '+(i+1)+' 条数据，'+err.message;throw err}
    }
    const counts={create:0,replace:0,unchanged:0,different:0,crmIssue:0,rows:v.rows.length};
    const changes=[],checks=[],sample=[],issues=[];
    for(const list of groups.values()){
      const r=list[0],args=[r.level,r.day,r.platform,r.account,r.objectId];
      const base=getBase.get(space,...args);
      check(base,r.day+' 的 '+r.account+' / '+r.objectId+' 缺少相应的投放日报，请先导入同层级日报');
      const ids=[space,axis,...args];
      const before=existing.all(...ids).map(values),after=list.map(values).sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0);
      const status=!before.length?'create':JSON.stringify(before)===JSON.stringify(after)?'unchanged':'replace';
      const {stats,crm}=compare(base,list);
      counts[status]++;if(!stats)counts.different++;
      if(!['none','match'].includes(crm))counts.crmIssue++;
      if(status!=='unchanged')changes.push({ids,after});
      checks.push([ids,base,before,after]);
      const rec={day:r.day,platform:r.platform,account:r.account,objectId:r.objectId,level:r.level,name:base.name,
        rows:list.length,previousRows:before.length,status,stats,crm,cost:aggregate(list).cost,baseCost:base.cents/100};
      if(!stats||!['none','match'].includes(crm))issues.push(rec);
      else if(sample.length<10)sample.push(rec);
    }
    return {changes,result:{dimension:axis,snapshot:digest(checks),counts,items:issues.concat(sample).slice(0,10)}};
  };
  function preview(v){
    check(v.space==='live','仅可导入正式空间的拆分数据');
    return prepare(v,'live').result;
  }
  function apply(v){
    check(v.space==='live','演示数据不能写入正式空间');
    return write(()=>{
      const {changes,result}=prepare(v,'live'),c=result.counts;
      check(v.snapshot===result.snapshot,'日报或维度明细已有更新，请重新预览');
      check(changes.length,'没有需要更新的拆分数据');
      check(!c.replace||v.allowReplace===true,'请确认用完整明细替换同维度的原有记录');
      check(!(c.different+c.crmIssue)||v.allowDifference===true,'请确认已核对日报差额和回访口径');
      for(const {ids,after} of changes){
        remove.run(...ids);
        for(const row of after)add.run(...ids,...row);
      }
      if(!c.different&&!c.crmIssue)journal.confirmed(v.rows,v.dimension);
      const dates=v.rows.map(r=>r.day).sort(),r=v.rows[0];
      return {updated:changes.length,dimension:v.dimension,level:r.level,platform:r.platform,start:dates[0],end:dates.at(-1)};
    });
  }
  function sync(dimension,rows,guard){
    return write(()=>{
      guard?.();
      const {changes,result}=prepare({dimension,rows},'live');
      check(!result.counts.different,'明细与日报不符，已保留原明细');
      let updated=0;
      for(const {ids,after} of changes){
        const previous=existing.all(...ids);
        if(previous.some(r=>r.leads!=null)){
          const buckets=new Map(previous.map(row=>[row.bucket,row]));
          check(after.length===previous.length&&after.every(([bucket,...v])=>metrics.every((k,i)=>buckets.get(bucket)?.[k]===v[i])),
            '已有回访数据，请手动预览核对，已保留原明细');
          continue;
        }
        updated++;
        remove.run(...ids);
        for(const row of after)add.run(...ids,...row);
      }
      return {updated,rows:rows.length};
    });
  }
  function segments(query,rows,axis,policy,today){
    const {space,level,platform,account,objectId,start,end}=query;
    const weekly=axis==='weekday';
    const clauses=['space=?','dimension=?','level=?','day BETWEEN ? AND ?'],args=[space,axis,level,start,end];
    if(platform!=='all'){clauses.push('platform=?');args.push(platform)}
    if(account){clauses.push('account=?');args.push(account)}
    if(objectId){clauses.push('objectId=?');args.push(objectId)}
    const raw=weekly?rows.map(r=>({...r,bucket:weekdays[(new Date(r.day).getUTCDay()+6)%7]})):
      db.prepare('SELECT * FROM breakdowns WHERE '+clauses.join(' AND ')+' ORDER BY day,platform,account,objectId,bucket').all(...args);
    const daily=Map.groupBy(raw,rowKey),groups=Map.groupBy(raw,r=>r.bucket);
    const accounts=catalog(space).filter(a=>a.level===level&&(platform==='all'||a.platform===platform)&&(!account||a.account===account)&&a.start<=end);
    const known=new Set(rows.map(r=>[r.platform,r.account,r.day].join('/')));
    const targetDays=new Set(rows.map(targetKey)).size*span(start,end);
    const coverage={required:rows.length,covered:0,missing:0,different:0,crmIssues:0,
      mixedPlatforms:new Set(rows.map(r=>r.platform)).size>1,missingTargetDays:targetDays-rows.length,
      accountDays:known.size,expected:accounts.length*span(start,end),closed:end<today};
    const issues=[];
    for(const r of rows){
      const list=daily.get(rowKey(r))||[];
      const {stats,crm}=compare(r,list),problem=!['match','none'].includes(crm);
      if(!list.length)coverage.missing++;
      else{
        coverage.covered++;
        if(!stats)coverage.different++;
        if(problem)coverage.crmIssues++;
      }
      if(!stats||problem)issues.push({day:r.day,key:targetKey(r),name:r.name,level,platform:r.platform,account:r.account,objectId:r.objectId,
        status:!list.length?'missing':!stats?'different':'crm',crm,baseCost:r.cents/100,cost:list.length?aggregate(list).cost:null});
    }
    const problems=journal.problems(query).filter(p=>p.axis==='daily'||p.axis===axis);
    if(problems.length)coverage.syncIssues=problems.length;
    coverage.comparable=!problems.length&&!!rows.length&&coverage.closed&&!coverage.missing&&!coverage.different&&
      !coverage.mixedPlatforms&&!coverage.missingTargetDays&&coverage.accountDays===coverage.expected;
    const totals=aggregate(raw);
    coverage.projectReady=coverage.comparable&&!coverage.crmIssues&&!totals.provisional&&!aggregate(rows).provisional;
    const order=weekly?weekdays:axis==='hour'?hours:[...groups.keys()];
    const items=order.map(bucket=>{
      const list=groups.get(bucket)||[],t=aggregate(list);
      if(!list.length)return {bucket,rowCount:0,days:0,cost:null,conversions:null,qualified:null,cpa:null,share:null,projectCost:null,eligible:false,projectEligible:false};
      const eligible=coverage.comparable&&t.cost>=policy.minSpend&&t.conversions>=policy.minConversions;
      const projectEligible=coverage.projectReady&&t.cost>=policy.minSpend&&t.qualified>=policy.minProjects;
      return {...t,bucket,eligible,projectEligible,projectCost:coverage.projectReady?t.projectCost:null,
        share:totals.cost>0?Math.round(t.cost*1000/totals.cost)/10:null};
    });
    if(!weekly&&axis!=='hour')items.sort((a,b)=>b.cost-a.cost||a.bucket.localeCompare(b.bucket,'zh-CN'));
    if(!coverage.projectReady)totals.projectCost=null;
    return {report:{items,totals,coverage,policy,issues:issues.slice(0,10),issueCount:issues.length},signature:digest(raw)};
  }
  function calculate(q,view=review(q)){
    const axis=pick(q.dimension,dimensions,'分析维度'),query=view.query;
    const p=rules(query.space),today=dayNow();
    const data=records(query,axis==='lifecycle'?view.prevStart:query.start,query.end);
    let report,signature;
    if(axis==='lifecycle'){
      check(query.level==='material','生命周期仅适用于素材层级');
      const focus=pick(q.focus??'ads',['ads','all'],'分析口径');
      const gaps=journal.problems({...query,start:view.prevStart}).filter(r=>r.axis==='daily');
      report=lifecycle(db,view,data,p,today,focus==='ads',new Set(gaps.map(r=>r.platform+'/'+r.account)));
      if(gaps.length)report.coverage={syncIssues:gaps.length};
      if(focus==='ads')report.analysisFocus='ads';
    }else ({report,signature}=segments(query,data,axis,p,today));
    const analysisSnapshot=digest([axis,view.snapshot,report,signature]);
    return {query,snapshot:view.snapshot,dimension:axis,analysisSnapshot,...(axis==='lifecycle'?{analysisFocus:report.analysisFocus||'all'}:{}),...report};
  }
  function read(q={},web=false){
    const axis=pick(q.dimension,dimensions,'分析维度');
    const result=calculate({...q,level:q.level??(axis==='lifecycle'?'material':'plan')});
    const offset=web?0:num(q.offset??0,'偏移',1e7),limit=web?result.items.length:num(q.limit??24,'行数',100);
    return {...result,total:result.items.length,offset,items:result.items.slice(offset,offset+limit)};
  }
  function validate(v,view){
    if(v.analysisDimension==null){check(v.analysisSnapshot==null&&v.analysisFocus==null,'缺少分析维度');return null}
    const result=calculate({dimension:v.analysisDimension,focus:v.analysisFocus},view);
    check(!result.coverage?.syncIssues,'所选明细未完成同步，请先补跑');
    check(result.items.some(o=>o.rowCount!==0),'所选维度没有可用数据');
    check(result.analysisSnapshot===v.analysisSnapshot,'维度明细、规则或素材历史已变化，请重新分析');
    return {analysisDimension:result.dimension,analysisSnapshot:result.analysisSnapshot,
      ...(result.dimension==='lifecycle'?{analysisFocus:result.analysisFocus||'all'}:{})};
  }
  function seed(){
    const rows=db.prepare("SELECT * FROM facts WHERE space='demo' ORDER BY day,platform,account,objectId").all();
    for(const r of rows)for(const axis of axes){
      const names=axis==='province'?['山东','江苏','浙江']:axis==='city'?['济南','南京','杭州']:['08','11','14','17','20'];
      const weights=names.length===3?[.46,.34,.2]:[.11,.23,.14,.18,.34];
      const part=(n,i)=>Math.round(n*weights.slice(0,i+1).reduce((s,n)=>s+n,0))-Math.round(n*weights.slice(0,i).reduce((s,n)=>s+n,0));
      names.forEach((b,i)=>add.run('demo',axis,r.level,r.day,r.platform,r.account,r.objectId,b,
        ...metrics.map(k=>part(r[k],i)),null,null,null,null,null));
    }
  }
  return {preview,apply,sync,read,validate,seed};
}
