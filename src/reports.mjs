import {filterAccounts} from './subjects.mjs';
import { check,date,dayNow,digest,levels,num,pick,resolveQuery,shift,span } from './domain.mjs';

export function periodEnd(day,period){
  date(day);pick(period,['day','week'],'周期');
  return period==='day'?day:shift(day,(7-new Date(day).getUTCDay())%7);
}
const accountKey=r=>r.platform+'/'+r.account;
const change=(a,b)=>a==null||b==null||b===0?null:Math.round((a/b-1)*1000)/10;
const projectFields=new Set(['qualified','projectCost','won']);
const changeFields=['cost','conversions','cpa','qualified','projectCost','won'];
const briefRow=o=>({key:o.key,name:o.name,platform:o.platform,account:o.account,objectId:o.objectId,cost:o.cost,
  conversions:o.conversions,cpa:o.cpa,qualified:o.qualified,projectCost:o.projectCost,provisional:o.provisional,days:o.days});
const scopeWhere=(q)=>{
  const args=[q.space,q.level],clauses=['space=?','level=?'];
  if(q.platform!=='all'){clauses.push('platform=?');args.push(q.platform)}
  if(q.account){clauses.push('account=?');args.push(q.account)}
  filterAccounts(clauses,args);
  return {args,where:clauses.join(' AND ')};
};

// A job is unique per account, layer and reporting period. Keep unfinished periods
// queued through midnight, restarts and rollbacks to earlier application versions.
export function reportStore(db,{write,review,quality,records,delivery}){
  db.exec(`CREATE TABLE IF NOT EXISTS report_queue(
    space TEXT NOT NULL,level TEXT NOT NULL,platform TEXT NOT NULL,account TEXT NOT NULL,
    period TEXT NOT NULL,ending TEXT NOT NULL,PRIMARY KEY(space,level,platform,account,period,ending)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS report_due ON report_queue(ending);
  CREATE INDEX IF NOT EXISTS facts_scope_day ON facts(space,level,platform,account,day);
  CREATE TABLE IF NOT EXISTS report_periods(
    space TEXT NOT NULL,level TEXT NOT NULL,platform TEXT NOT NULL,account TEXT NOT NULL,
    period TEXT NOT NULL,ending TEXT NOT NULL,updated TEXT NOT NULL,days INTEGER NOT NULL,
    rows INTEGER NOT NULL,cents INTEGER NOT NULL,conversions INTEGER NOT NULL,
    crmRows INTEGER NOT NULL,qualified INTEGER,pending INTEGER,won INTEGER,
    PRIMARY KEY(space,level,platform,account,period,ending)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS report_dates ON report_periods(space,level,period,ending);`);
  for(const event of ['INSERT','UPDATE']){
    db.exec(`CREATE TRIGGER IF NOT EXISTS report_dirty_${event} AFTER ${event} ON facts BEGIN
      INSERT INTO report_queue VALUES(NEW.space,NEW.level,NEW.platform,NEW.account,'day',NEW.day)
        ON CONFLICT DO NOTHING;
      INSERT INTO report_queue VALUES(NEW.space,NEW.level,NEW.platform,NEW.account,'week',date(NEW.day,'weekday 0'))
        ON CONFLICT DO NOTHING;
    END;`);
  }
  if(!db.prepare("SELECT 1 FROM meta WHERE k='report-initialized'").get())write(()=>{
    db.exec(`INSERT OR IGNORE INTO report_queue SELECT space,level,platform,account,'day',day FROM facts;
      INSERT OR IGNORE INTO report_queue SELECT space,level,platform,account,'week',date(day,'weekday 0') FROM facts;
      INSERT OR IGNORE INTO meta VALUES ('report-initialized','1');`);
  });
  const due=db.prepare('SELECT 1 FROM report_queue WHERE ending<? LIMIT 1');
  const produce=db.prepare(`INSERT OR REPLACE INTO report_periods
    SELECT q.space,q.level,q.platform,q.account,q.period,q.ending,?,COUNT(DISTINCT f.day),
      COUNT(*),SUM(f.cents),SUM(f.conversions),COUNT(f.leads),SUM(f.qualified),SUM(f.pending),SUM(f.won)
    FROM report_queue q CROSS JOIN facts f
    WHERE q.ending<? AND f.space=q.space AND f.level=q.level AND f.platform=q.platform AND f.account=q.account
      AND f.day BETWEEN CASE q.period WHEN 'week' THEN date(q.ending,'-6 days') ELSE q.ending END AND q.ending
    GROUP BY q.space,q.level,q.platform,q.account,q.period,q.ending`);
  const clear=db.prepare('DELETE FROM report_queue WHERE ending<?');
  function flush(today=dayNow()){
    if(!due.get(today))return 0;
    const n=produce.run(new Date().toISOString(),today).changes;
    clear.run(today);
    return n;
  }
  function update(today=dayNow()){
    if(!due.get(today))return 0;
    return write(()=>flush(today));
  }
  function dates(q,period,today){
    const {args,where}=scopeWhere(q);
    return db.prepare(`SELECT ending,MAX(updated) updated,SUM(cents)/100.0 cost,
       SUM(conversions) conversions,SUM(qualified) qualified,SUM(won) won,SUM(rows) rowCount,
       SUM(crmRows) crmRows,SUM(pending) pending,COUNT(*) accounts,SUM(days) covered
       FROM report_periods WHERE ${where} AND period=? AND ending<?
       GROUP BY ending ORDER BY ending DESC LIMIT 90`).all(...args,period,today);
  }
  // Search and pagination only affect the displayed list. Keep the AI snapshot,
  // comparisons and totals based on the entire period.
  function ranking(query,objects,options){
    const find=options.find??'';
    check(typeof find==='string'&&find.length<=160,'搜索内容过长');
    const needle=find.trim().toLowerCase(),size=6;
    const matches=needle?objects.filter(o=>[o.name,o.account,o.objectId].some(s=>s.toLowerCase().includes(needle))):objects;
    const page=Math.min(num(options.rankPage??0,'页码'),Math.max(0,Math.ceil(matches.length/size)-1));
    const items=matches.slice(page*size,(page+1)*size).map(o=>({
      ...briefRow(o),...delivery.coverage(query,o)
    }));
    return {count:objects.length,total:matches.length,page,size,find:find.trim(),items};
  }
  function calculate(query,period,today,options){
    const v=review(query,true),t=v.totals,b=v.previous;
    const {result:checkup,rows}=quality.inspect(query,today);
    const before=records(query,v.prevStart,v.prevEnd),days=span(query.start,query.end);
    const sets=arr=>new Set(arr.map(accountKey));
    const current=sets(rows),prior=sets(before);
    const whole=(arr,accounts)=>accounts.size>0&&new Set(arr.map(o=>accountKey(o)+'/'+o.day)).size===days*accounts.size;
    const same=current.size===prior.size&&[...current].every(k=>prior.has(k));
    const complete=!v.freshness?.blocked&&whole(rows,current)&&!checkup.summary.counts.missing;
    const comparable=complete&&!v.freshness?.previousBlocked&&same&&whole(before,prior);
    const deltas=Object.fromEntries(changeFields.map(k=>[k,comparable&&(!projectFields.has(k)||!t.provisional&&!b.provisional)?change(t[k],b[k]):null]));
    const notes=[],counts=checkup.summary.counts;
    if(v.freshness?.blocked||v.freshness?.previousBlocked)notes.push('本期或对比期日报同步失败，展示的是已保存记录，补跑前暂停跨期比较。');
    if(v.freshness?.stale.length)notes.push('部分地域或时段数据未更新，请在账户管理核对。');
    if(!t.rowCount)notes.push('此周期没有投放记录，请检查日期或同步状态。');
    else{
      notes.push(`已记录 ${t.days}/${days} 天，消耗 ${t.cost.toFixed(2)} 元，平台转化 ${t.conversions} 次。`);
      if(!t.crmComplete){
        if(t.crmRows)notes.push(`回访已覆盖 ${t.crmRows}/${t.rowCount} 行，缺失行不按无效处理。`);
      }
      else if(t.pending)notes.push(`有 ${t.pending} 条待核实线索，项目成本仍为暂计。`);
      else notes.push(`已确认 ${t.qualified} 个有效项目，已报价 ${t.quoted} 个，成交 ${t.won} 个。`);
      if(!comparable)notes.push('前后期账户或每日覆盖不完整，暂不计算环比。');
      if(counts.difference)notes.push(`有 ${counts.difference} 个账户日的计划与素材汇总不同，请核对导出范围。`);
      if(counts.traffic)notes.push(`有 ${counts.traffic} 行展示或点击异常，建议检查报表口径。`);
    }
    const alerts=v.insights.alerts.filter(a=>!a.resolvedAt).slice(0,5).map(a=>({
      name:a.name,target:a.target,title:a.title,evidence:a.evidence,priority:a.priority,action:a.action}));
    const snapshot=digest([period,v.snapshot,checkup.snapshot,deltas,alerts]);
    // Keep the snapshot used by existing suggestions stable when adding display metrics.
    for(const k of ['impressions','clicks','ctr'])deltas[k]=comparable?change(t[k],b[k]):null;
    return {query:v.query,period,snapshot,reviewSnapshot:v.snapshot,totals:t,previous:b,prevStart:v.prevStart,prevEnd:v.prevEnd,
      complete,comparable,deltas,notes,byPlatform:v.byPlatform,quality:checkup.summary,alerts,
      ...(options?{ranking:ranking(v.query,v.objects,options)}:{}),
      top:v.objects.slice(0,6).map(briefRow),daily:v.daily.map(({day,rowCount,cost,conversions,qualified,won,provisional})=>
        ({day,rowCount,cost:rowCount?cost:null,conversions:rowCount?conversions:null,qualified,won,provisional}))};
  }
  function read(q={},web=false){
    const today=dayNow(),period=pick(q.period??'day',['day','week'],'报告周期');
    const base=resolveQuery({space:q.space,subject:q.subject,level:pick(q.level??'plan',levels,'层级'),platform:q.platform,account:q.account,end:today});
    update(today);
    const history=dates(base,period,today);
    const end=q.date?periodEnd(q.date,period):history[0]?.ending;
    if(!end)return {space:base.space,period,empty:true,history:[],message:'没有已结束且有报表的周期'};
    check(end<today,'当天或本周尚未结束，请选择已结束周期');
    const start=period==='week'?shift(end,-6):end;
    const report=calculate({...base,start,end},period,today,web?q:null);
    const suggestions=db.prepare(`SELECT id,status,json_extract(payload,'$.title') title,
      json_extract(payload,'$.reportSnapshot') snapshot FROM ideas WHERE space=?
      AND coalesce(json_extract(payload,'$.query.subject'),'')=? AND json_extract(payload,'$.reportPeriod')=? AND json_extract(payload,'$.query.level')=?
      AND json_extract(payload,'$.query.platform')=? AND COALESCE(json_extract(payload,'$.query.account'),'')=?
      AND json_extract(payload,'$.query.start')=? AND json_extract(payload,'$.query.end')=? ORDER BY id DESC LIMIT 30`)
      .all(base.space,base.subject||'',period,base.level,base.platform,base.account||'',start,end)
      .map(({snapshot,...r})=>({...r,stale:snapshot!==report.snapshot}));
    return {...report,history:web?history:history.slice(0,8),suggestions};
  }
  function validate(input,view){
    if(input.reportPeriod==null){check(input.reportSnapshot==null,'缺少报告周期');return null}
    const p=pick(input.reportPeriod,['day','week'],'报告周期'),q=view.query,today=dayNow();
    check(!q.objectId&&q.end<today&&q.end===periodEnd(q.end,p)&&span(q.start,q.end)===(p==='week'?7:1),'建议与报告周期或范围不匹配');
    const report=calculate(q,p,today);
    check(report.snapshot===input.reportSnapshot,'报告或数据质量已变化，请重新读取');
    return {reportPeriod:p,reportSnapshot:report.snapshot};
  }
  return {update,read,flush,validate,snapshot:(query,period)=>calculate(query,period,dayNow()).snapshot};
}
