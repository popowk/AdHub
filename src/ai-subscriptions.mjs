import {randomUUID} from 'node:crypto'
import {check,shift,digest} from './domain.mjs'
import {visible,selected} from './subjects.mjs'
import {prices} from '../public/openai.js'

const cadences=['day','week','month'],types=['login','subject','account'],dayMs=86400000
const target=owner=>({platform:owner.startsWith('ad:')?'ad':'local',account:owner.replace(/^ad:/,'')})
const timestamp=()=>new Date(Date.now()+8*3600000).toISOString().slice(0,16).replace('T',' ')
const text=(v,n)=>typeof v==='string'&&v.trim()&&v.length<=n&&!/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(v)

// Most recently due CLOSED calendar period; a missed wake never queues a backlog.
export function closedPeriod(cadence,time,at=Date.now()){
 check(cadences.includes(cadence)&&typeof time==='string'&&/^([01]\d|2[0-3]):[0-5]\d$/.test(time),'周期或时间无效')
 const [h,m]=time.split(':').map(Number)
 const day=new Date(at+8*3600000-(h*60+m)*60000).toISOString().slice(0,10)
 let boundary=day
 if(cadence==='week')boundary=shift(day,-((new Date(day).getUTCDay()+6)%7))
 if(cadence==='month')boundary=day.slice(0,7)+'-01'
 const end=shift(boundary,-1)
 return {start:cadence==='month'?end.slice(0,7)+'-01':cadence==='week'?shift(end,-6):end,end}
}

export function subscriptions(db,authorized){
 db.exec(`CREATE TABLE IF NOT EXISTS ai_subscriptions (
 id TEXT PRIMARY KEY, kind TEXT NOT NULL, target TEXT NOT NULL, cadence TEXT NOT NULL, time TEXT NOT NULL,
 model TEXT NOT NULL,label TEXT NOT NULL,members TEXT NOT NULL,version TEXT NOT NULL,enabled INTEGER NOT NULL,
 afterEnd TEXT NOT NULL,status TEXT NOT NULL,nextCheck INTEGER NOT NULL DEFAULT 0, UNIQUE(kind,target,cadence)) STRICT;
 CREATE TABLE IF NOT EXISTS ai_subscription_runs (
 id TEXT PRIMARY KEY,subscription TEXT NOT NULL,start TEXT NOT NULL,end TEXT NOT NULL,at TEXT NOT NULL,
 state TEXT NOT NULL,model TEXT NOT NULL,metrics TEXT NOT NULL,report TEXT,usage TEXT,expires INTEGER NOT NULL,
 trigger TEXT NOT NULL DEFAULT 'scheduled',version TEXT NOT NULL DEFAULT '',
 dispatch TEXT NOT NULL DEFAULT 'unknown',lease TEXT NOT NULL DEFAULT '',attemptCount INTEGER NOT NULL DEFAULT 1,
 priorAttempts TEXT NOT NULL DEFAULT '[]',
 UNIQUE(subscription,end), FOREIGN KEY(subscription) REFERENCES ai_subscriptions(id)) STRICT;`)
 // Add-only migration: keep earlier reports (including unresolved billing outcomes).
 const cols=new Set(db.prepare('PRAGMA table_info(ai_subscription_runs)').all().map(c=>c.name))
 if(!cols.has('trigger'))db.exec("ALTER TABLE ai_subscription_runs ADD COLUMN trigger TEXT NOT NULL DEFAULT 'scheduled'")
 if(!cols.has('version'))db.exec("ALTER TABLE ai_subscription_runs ADD COLUMN version TEXT NOT NULL DEFAULT ''")
 // Old records cannot prove whether an upstream request was attempted.
 for(const [column,definition] of Object.entries({dispatch:"TEXT NOT NULL DEFAULT 'unknown'",lease:"TEXT NOT NULL DEFAULT ''",attemptCount:"INTEGER NOT NULL DEFAULT 1",priorAttempts:"TEXT NOT NULL DEFAULT '[]'"}))
  if(!cols.has(column))db.exec('ALTER TABLE ai_subscription_runs ADD COLUMN '+column+' '+definition)
 const all=()=>db.prepare('SELECT * FROM ai_subscriptions ORDER BY label,kind,cadence').all()
 const row=id=>db.prepare('SELECT * FROM ai_subscriptions WHERE id=?').get(id)
 const activeRows=db.prepare('SELECT * FROM ai_subscriptions WHERE enabled=1 AND nextCheck<=? ORDER BY id')
 const runBy=db.prepare('SELECT * FROM ai_subscription_runs WHERE id=? AND subscription=?')
 const priorRun=db.prepare('SELECT * FROM ai_subscription_runs WHERE subscription=? AND end=?')
 const subscriptionByScope=db.prepare('SELECT * FROM ai_subscriptions WHERE kind=? AND target=? AND cadence=?')
 const waiting=db.prepare("SELECT * FROM ai_subscription_runs WHERE subscription=? AND trigger='manual' AND state='等待执行' AND expires>? ORDER BY at,id LIMIT 1")
 const live=db.prepare(`WITH owners AS (SELECT account AS owner FROM desktop_links
  UNION SELECT DISTINCT CASE WHEN platform='ad' THEN 'ad:' ELSE '' END || account FROM facts WHERE space='live' AND level='plan')
 SELECT owner,d.expires,m.merchant,m.merchantName,m.accountName,l.loginId,l.loginRemark
 FROM owners LEFT JOIN desktop_links d ON d.account=owner LEFT JOIN desktop_merchants m ON m.account=owner
 LEFT JOIN desktop_logins l ON l.account=owner ORDER BY owner`)
 function directory(){
  const map=new Map()
  function add(kind,id,label,member){
   if(!id)return
   const k=kind+'/'+id
   if(!map.has(k))map.set(k,{kind,target:id,label:label||id,members:[]})
   map.get(k).members.push(member)
  }
  for(const t of live.all()){
   if(t.expires!=null&&t.expires<=Date.now())continue
   const member={owner:t.owner,name:t.accountName||t.owner,paired:t.expires!=null,merchant:t.merchant||'',login:t.loginId||''}
   add('account',t.owner,member.name,member)
   add('subject',t.merchant,t.merchantName,member)
   add('login',t.loginId,t.loginRemark,member)
  }
  return map
 }
 const version=members=>digest(members.map(m=>[m.owner,m.paired,m.merchant,m.login]))
 const allowed=members=>members.every(m=>visible(target(m.owner)))
 const summarize=s=>({id:s.id,kind:s.kind,target:s.target,label:s.label,cadence:s.cadence,time:s.time,model:s.model,
  enabled:!!s.enabled,status:s.status,count:JSON.parse(s.members).length,version:s.version})
 const historyRows=db.prepare(`SELECT id,start,end,at,state,model,trigger,report IS NOT NULL AS hasReport,usage,expires,dispatch,attemptCount,priorAttempts FROM ai_subscription_runs WHERE subscription=? AND NOT EXISTS(SELECT 1 FROM json_each(metrics) WHERE (? IS NOT NULL AND COALESCE(NULLIF(value->>'merchant',''),'unassigned')!=?) OR NOT visible_account(value->>'platform',CASE WHEN value->>'platform'='ad' THEN substr(value->>'owner',4) ELSE value->>'owner' END)) ORDER BY end DESC LIMIT 12`)
 const pending=r=>['等待执行','执行中'].includes(r.state)&&r.expires>Date.now()
 const retryable=r=>r.dispatch==='notSent'&&!pending(r)&&!r.usage&&!r.report&&r.attemptCount<3
 const runState=r=>r.expires<=Date.now()&&['执行中','等待执行'].includes(r.state)?
  r.dispatch==='notSent'?'等待执行超时，未发送':'结果未确认，未重试':r.state
 function history(s){const filter=selected()?.id||null;return historyRows.all(s.id,filter,filter).map(({usage,expires,dispatch,priorAttempts,...rest})=>({...rest,
  state:runState({...rest,expires,dispatch}),retryable:retryable({...rest,expires,dispatch,usage,report:rest.hasReport}),
  priorAttempts:JSON.parse(priorAttempts),usage:usage?JSON.parse(usage):null}))}
 const accessible=(s,dirs)=>!!s&&allowed(JSON.parse(s.members))&&(!dirs.has(s.kind+'/'+s.target)||allowed(dirs.get(s.kind+'/'+s.target).members))
 function status(id,message,next=0,off=false){
  db.prepare('UPDATE ai_subscriptions SET status=?,nextCheck=?,enabled=CASE WHEN ? THEN 0 ELSE enabled END WHERE id=?')
   .run(message,next,off?1:0,id)
 }
 function pause(id,message){
  status(id,message,0,true)
  db.prepare("UPDATE ai_subscription_runs SET state='已停用，未重试' WHERE subscription=? AND trigger='scheduled' AND state='执行中'").run(id)
 }
 function control(b){
  const dirs=directory(),s=typeof b.id==='string'?row(b.id):null
  if(b.op==='list'){
   return {scopes:[...dirs.values()].filter(v=>allowed(v.members)).map(v=>({kind:v.kind,target:v.target,label:v.label,
    count:v.members.length,version:version(v.members)})),
    subscriptions:all().filter(s=>accessible(s,dirs)).map(s=>{
     const periods=history(s),expired=s.status==='执行中'&&(periods[0]?.state.includes('超时')||periods[0]?.state==='结果未确认，未重试')
     return {...summarize(s),status:expired?periods[0].state:s.status,history:periods}
    })}
  }
  if(b.op==='report'){
   check(accessible(s,dirs),'找不到该订阅')
   const r=typeof b.run==='string'?runBy.get(b.run,s.id):null
   check(r,'找不到该期分析')
   const metrics=JSON.parse(r.metrics)
   // A membership revision never reveals earlier groups through a narrower subject filter.
   check(allowed(metrics)&&(!selected()||metrics.every(m=>(m.merchant||'unassigned')===selected().id)),'本期数据不属于当前主体')
   return {start:r.start,end:r.end,model:r.model,at:r.at,state:runState(r),trigger:r.trigger,retryable:retryable(r),attemptCount:r.attemptCount,priorAttempts:JSON.parse(r.priorAttempts),report:r.report?JSON.parse(r.report):null,
    usage:r.usage?JSON.parse(r.usage):null,accounts:metrics}
  }
  if(b.op==='pause'){
   check(accessible(s,dirs),'找不到该订阅');pause(s.id,'已停用');return {ok:true}
  }
  if(b.op==='preview'||b.op==='run')return manual(b,dirs)
  check(b.op==='save'&&types.includes(b.kind)&&typeof b.target==='string','订阅范围无效')
  const scope=dirs.get(b.kind+'/'+b.target)
  check(scope&&scope.members.length>0&&allowed(scope.members),'订阅范围不在当前主体或尚未关联')
  check(scope.members.length<=500,'单一订阅超过 500 个账户，请按主体拆分')
  const v=version(scope.members)
  check(v===b.version,'账户归属已变化，请刷新后重新确认')
  check(b.confirmed===true&&authorized(),'请先配置服务端分析并明确确认周期费用')
  check(Object.hasOwn(prices,b.model),'分析模型无效')
  const {end}=closedPeriod(b.cadence,b.time)
  if(b.kind==='account'&&b.cadence==='day'){
   const legacy=db.prepare('SELECT config FROM openai_config WHERE owner=?').get(b.target)
   check(!legacy||!JSON.parse(legacy.config).time,'此账户已有旧版每日定时。请先停用旧定时，避免重复计费')
  }
  const old=subscriptionByScope.get(b.kind,b.target,b.cadence)
  if(old)check(accessible(old,dirs),'已有订阅包含其他主体，请在全部主体中管理')
  check(old||all().length<300,'订阅数已达上限')
  if(old)pause(old.id,'已重新配置')
  const id=old?.id||randomUUID()
  db.prepare(`INSERT INTO ai_subscriptions(id,kind,target,cadence,time,model,label,members,version,enabled,afterEnd,status,nextCheck)
   VALUES(?,?,?,?,?,?,?,?,?,1,?,'等待下次周期',0)
   ON CONFLICT(kind,target,cadence) DO UPDATE SET time=excluded.time,model=excluded.model,label=excluded.label,
   members=excluded.members,version=excluded.version,enabled=1,afterEnd=excluded.afterEnd,status=excluded.status,nextCheck=0`)
   .run(id,b.kind,b.target,b.cadence,b.time,b.model,scope.label,JSON.stringify(scope.members),v,end)
  return {ok:true,id}
 }
 const observed=db.prepare(`SELECT day,SUM(cents) cents,SUM(impressions) impressions,SUM(clicks) clicks,SUM(conversions) conversions
 FROM facts WHERE space='live' AND level='plan' AND platform=? AND account=? AND day BETWEEN ? AND ? GROUP BY day`)
 const linkStatus=db.prepare('SELECT l.status,l.last,s.at FROM desktop_links l LEFT JOIN desktop_success s USING(account) WHERE l.account=?')
 // Old helpers kept a bounded journal before durable per-day advertising receipts.
 const receipts=db.prepare("SELECT substr(status,1,10) AS start,substr(status,14,10) AS end FROM desktop_logs WHERE account=? AND status GLOB '20??-??-?? 至 20??-??-?? · *'")
 const coverage=db.prepare('SELECT day FROM desktop_coverage WHERE account=? AND day BETWEEN ? AND ?')
 const recorded=db.prepare(`SELECT start,end FROM sync_runs WHERE platform=? AND account=? AND level='plan' AND start<=? AND end>=?
 AND EXISTS(SELECT 1 FROM json_each(parts) WHERE value->>'axis'='daily' AND value->>'status'='success')`)
 const issues=db.prepare(`SELECT 1 FROM sync_issues WHERE platform=? AND account=? AND level='plan' AND day BETWEEN ? AND ? AND axis='daily'
 UNION ALL SELECT 1 FROM sync_runs WHERE platform=? AND account=? AND level='plan' AND status='running' AND start<=? AND end>=?
 AND EXISTS (SELECT 1 FROM json_each(axes) WHERE value='daily')
 UNION ALL SELECT 1 FROM desktop_differences WHERE owner=? AND level='plan' AND kept=0 AND day BETWEEN ? AND ? LIMIT 1`)
 function metrics(m,{start,end},days){
  const {platform,account}=target(m.owner),args=[platform,account]
  const seen=new Set(),sum=[0,0,0,0]
  for(const r of observed.all(...args,start,end)){
   if(!m.paired)seen.add(r.day) // imported account: report only what was actually imported
   for(const [n,k] of ['cents','impressions','clicks','conversions'].entries())sum[n]+=r[k]
  }
  check(sum.every(Number.isSafeInteger),'统计数值超出范围')
  const observe=(a,b)=>{for(let day=start>a?start:a;day<=end&&day<=b;day=shift(day,1))seen.add(day)}
  for(const r of coverage.all(m.owner,start,end))seen.add(r.day)
  for(const r of recorded.all(...args,end,start))observe(r.start,r.end)
  let desktopBlocked=false
  if(m.paired){
   const link=linkStatus.get(m.owner)
   const closedDay=t=>Number.isFinite(Date.parse(t))?shift(new Date(Date.parse(t)+8*3600000).toISOString().slice(0,10),-1):''
   if(link?.at){const day=closedDay(link.at);if(day>=start&&day<=end)seen.add(day)}
   for(const r of receipts.all(m.owner))observe(r.start,r.end)
   const failed=closedDay(link?.last)
   desktopBlocked=link?.status?.startsWith('同步失败')&&(!failed||failed>=start&&failed<=end)
  }
  const blocked=!!desktopBlocked||!!issues.get(...args,start,end,...args,end,start,m.owner,start,end)
  return {owner:m.owner,name:m.name,merchant:m.merchant,platform,paired:m.paired,values:sum,missing:days-seen.size,blocked}
 }
 const due=(s,now)=>closedPeriod(s.cadence,s.time,now).end>s.afterEnd
 function queue(){
  const now=Date.now(),manual=db.prepare("SELECT DISTINCT subscription FROM ai_subscription_runs WHERE trigger='manual' AND state='等待执行' AND expires>?").all(now)
  return [...new Set([...manual.map(r=>r.subscription),...activeRows.all(now).filter(s=>due(s,now)).map(s=>s.id)])]
 }
 const samePeriod=(a,p)=>a?.start===p.start&&a?.end===p.end
 function legacyConflict(owner,p){
  const old=db.prepare('SELECT config FROM openai_config WHERE owner=?').get(owner)
  if(!old)return false
  const c=JSON.parse(old.config),today=shift(p.end,1)
  // Legacy in-flight payload or persisted receipt; a scheduled worker checks
  // the shared period again at claim time. Different lookbacks may overlap.
  if(samePeriod(c.job?.query,p)||samePeriod(c.lastPeriod,p))return true
  if(c.pending&&samePeriod({start:shift(closedPeriod('day','00:00').end,1-c.pending.days),end:closedPeriod('day','00:00').end},p))return true
  return c.at?.slice(0,10)===today&&Number.isInteger(c.days)&&shift(today,-c.days)===p.start&&
   (/^已新增 |未知|未重试/.test(c.status||''))
 }
 function snapshot(members,p){
  const days=Math.round((Date.parse(p.end)-Date.parse(p.start))/dayMs)+1
  const rows=members.map(m=>metrics(m,p,days))
  return {days,rows,missing:rows.reduce((a,r)=>a+r.missing,0),blocked:rows.filter(r=>r.blocked).length,idle:rows.every(r=>r.values.every(x=>x===0))}
 }
 function manual(b,dirs){
  check(types.includes(b.kind)&&typeof b.target==='string','分析范围无效')
  const scope=dirs.get(b.kind+'/'+b.target)
  check(scope&&scope.members.length>0&&allowed(scope.members),'分析范围不在当前主体或尚未关联')
  check(scope.members.length<=500,'单次分析超过 500 个账户，请按主体拆分')
  const v=version(scope.members)
  check(v===b.version,'账户归属已变化，请刷新后重新确认')
  check(Object.hasOwn(prices,b.model),'分析模型无效')
  const period=closedPeriod(b.cadence,'00:00')
  const old=subscriptionByScope.get(b.kind,b.target,b.cadence)
  if(old)check(accessible(old,dirs),'已有订阅包含其他主体，请在全部主体中管理')
  const base={period,count:scope.members.length,model:b.model,missing:0,blocked:0,canRun:false}
  const previous=old&&priorRun.get(old.id,period.end)
  if(previous){
   // Do not disclose a receipt whose saved membership is not visible in the current filter.
   const rows=JSON.parse(previous.metrics)
   check(allowed(rows)&&(!selected()||rows.every(m=>(m.merchant||'unassigned')===selected().id)),'本期数据不属于当前主体')
   const state=runState(previous)
   if(!retryable(previous))return {...base,id:old.id,run:previous.id,status:'本期已有分析记录：'+state,state}
   // A newly confirmed manual retry may replace only a proven unsent result.
   // Quote binds to this exact previous attempt, so an old click cannot requeue.
  } else if(b.op==='run')check(b.confirmed===true,'请先明确确认本次分析费用')
  if(previous&&b.op==='run')check(b.confirmed===true,'请先明确确认本次分析费用（上一次未发送）')
  const retry=previous?{retry:true,priorStatus:runState(previous),attemptCount:previous.attemptCount}:{retry:false,attemptCount:0}
  Object.assign(base,retry)
  if(!authorized())return {...base,status:'请先配置服务端分析密钥和代理'}
  if(b.kind==='account'&&legacyConflict(b.target,period))return {...base,status:'旧版单账户分析已处理或在执行本期，未重复调用'}
  const {days,rows,missing,blocked,idle}=snapshot(scope.members,period)
  const info={...base,missing,blocked}
  if(missing||blocked)return {...info,status:'等待补采：缺 '+missing+' 个账户日，'+blocked+' 个账户有待核对数据；本次未调用 API，请补齐后重新发起'}
  if(old&&db.prepare("SELECT 1 FROM ai_subscription_runs WHERE subscription=? AND state IN ('等待执行','执行中') AND expires>?").get(old.id,Date.now()))
   return {...info,status:'本范围尚有上一期任务正在执行，请稍后再发起本期'}
  const [i,o]=prices[b.model],estimate={input:idle?[0,0]:[500,2000],output:idle?[0,0]:[200,1600],
   min:idle?0:(500*i+200*o)/1e6,max:idle?0:(2000*i+1600*o)/1e6}
  const quote=digest([b.kind,b.target,b.cadence,b.model,v,period,rows,estimate,previous?[previous.id,previous.lease,previous.attemptCount,runState(previous)]:null])
  if(b.op==='preview')return {...info,canRun:true,quote,estimate,status:idle?'本期无投放，无 API 费用':'数据已准备好，待确认本次分析费用'}
  check(b.quote===quote,'确认内容或日报已变化，请重新预览本次分析')
  check(old||all().length<300,'分析范围数已达上限')
  const id=old?.id||randomUUID(),job=previous?.id||randomUUID(),lease=randomUUID()
  if(!old)db.prepare(`INSERT INTO ai_subscriptions(id,kind,target,cadence,time,model,label,members,version,enabled,afterEnd,status,nextCheck)
   VALUES(?,?,?,?,'09:00',?,?,?,?,0,?,'未开启定时，仅手动分析',0)`).run(id,b.kind,b.target,b.cadence,b.model,scope.label,JSON.stringify(scope.members),v,period.end)
  const state=idle?'本期无投放，未调用 API':'等待执行'
  const dispatch=idle?'notNeeded':'notSent'
  if(previous){
   const priorAttempts=[...JSON.parse(previous.priorAttempts),{at:previous.at,state:runState(previous),model:previous.model,trigger:previous.trigger}]
   db.prepare(`UPDATE ai_subscription_runs SET at=?,state=?,model=?,metrics=?,expires=?,trigger='manual',version=?,
    dispatch=?,lease=?,attemptCount=attemptCount+1,priorAttempts=? WHERE id=?`)
    .run(timestamp(),state,b.model,JSON.stringify(rows),Date.now()+600000,v,dispatch,lease,JSON.stringify(priorAttempts),job)
  }else db.prepare(`INSERT INTO ai_subscription_runs(id,subscription,start,end,at,state,model,metrics,expires,trigger,version,dispatch,lease)
   VALUES(?,?,?,?,?,?,?,?,?,'manual',?,?,?)`).run(job,id,period.start,period.end,timestamp(),state,b.model,JSON.stringify(rows),Date.now()+600000,v,dispatch,lease)
  return {...info,id,run:job,state,status:state,attemptCount:(previous?.attemptCount||0)+1}
 }
 const current=(id,job,lease,beforeSend=false)=>{
  const s=row(id),r=runBy.get(job,id)
  if(!s||!r||r.lease!==lease||r.state!=='执行中'||r.expires<=Date.now()||!authorized())return false
  const members=directory().get(s.kind+'/'+s.target)?.members
  if(r.trigger==='manual'){
   if(!members||version(members)!==r.version){
    db.prepare("UPDATE ai_subscription_runs SET state='归属已变化，已停止，未重试' WHERE id=?").run(job)
    return false
   }
   if(beforeSend){
    const {rows,missing,blocked}=snapshot(members,r)
    if(missing||blocked||digest(rows)!==digest(JSON.parse(r.metrics))){
     db.prepare("UPDATE ai_subscription_runs SET state='日报已变化，未调用 API' WHERE id=?").run(job)
     return false
    }
   }
   return true
  }
  if(!s.enabled)return false
  if(!members||version(members)!==s.version){pause(id,'归属已变化，请重新确认');return false}
  return true
 }
 function beginSend(id,job,lease){
  if(!current(id,job,lease,true))return false
  return !!db.prepare("UPDATE ai_subscription_runs SET dispatch='sending' WHERE subscription=? AND id=? AND lease=? AND dispatch='notSent' AND state='执行中'").run(id,job,lease).changes
 }
 function poll(id){
  const now=Date.now(),s=row(id)
  if(!s||!authorized())return {}
  const periodJob=waiting.get(id,now)
  const members=directory().get(s.kind+'/'+s.target)?.members
  if(periodJob){
   let failure
   if(!members||version(members)!==periodJob.version)failure='归属已变化，未调用 API'
   else{
    const {rows,missing,blocked}=snapshot(members,periodJob)
    if(missing||blocked||digest(rows)!==digest(JSON.parse(periodJob.metrics)))failure='日报已变化，未调用 API'
    if(s.kind==='account'&&legacyConflict(s.target,periodJob))failure='旧版账户已有本期分析，未重复调用'
   }
   if(failure){db.prepare('UPDATE ai_subscription_runs SET state=? WHERE id=?').run(failure,periodJob.id);return {}}
   db.prepare("UPDATE ai_subscription_runs SET state='执行中',expires=? WHERE id=?").run(now+180000,periodJob.id)
   return taskFor(periodJob.id,periodJob.lease,periodJob.model,periodJob,JSON.parse(periodJob.metrics))
  }
  if(!s.enabled||s.nextCheck>now||!due(s,now))return {}
  if(!members||version(members)!==s.version){pause(id,'归属已变化，请重新确认');return {}}
  const p=closedPeriod(s.cadence,s.time,now),old=priorRun.get(id,p.end)
  if(old){
   db.prepare('UPDATE ai_subscriptions SET afterEnd=?,status=?,nextCheck=0 WHERE id=?').run(p.end,'本期已有分析记录：'+runState(old),id)
   return {}
  }
  if(s.kind==='account'&&legacyConflict(s.target,p)){
   db.prepare('UPDATE ai_subscriptions SET afterEnd=?,status=?,nextCheck=0 WHERE id=?').run(p.end,'旧版单账户分析已处理本期，未重复调用',id)
   return {}
  }
  const {rows,missing,blocked,idle}=snapshot(members,p)
  if(missing||blocked){
   status(id,'等待补采：缺 '+missing+' 个账户日，'+blocked+' 个账户有待核对数据；未调用 API',now+300000);return {}
  }
  const job=randomUUID(),lease=randomUUID(),state=idle?'本期无投放，未调用 API':'执行中'
  const ok=db.prepare(`INSERT OR IGNORE INTO ai_subscription_runs(id,subscription,start,end,at,state,model,metrics,expires,dispatch,lease)
   VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(job,id,p.start,p.end,timestamp(),state,s.model,JSON.stringify(rows),now+180000,idle?'notNeeded':'notSent',lease).changes
  db.prepare('UPDATE ai_subscriptions SET afterEnd=?,status=?,nextCheck=0 WHERE id=?').run(p.end,state,id)
  if(!ok||idle)return {}
  return taskFor(job,lease,s.model,p,rows)
 }
 function taskFor(job,lease,model,p,rows){
  const days=Math.round((Date.parse(p.end)-Date.parse(p.start))/dayMs)+1
  // Single bounded call. Full additive totals plus numbered accounts (sample only);
  // never sum conversions across accounts with possibly different definitions.
  const totals=[],byPlatform=new Map()
  rows.forEach(r=>{const key=r.platform==='local'?0:1
   if(!byPlatform.has(key)){const bucket=[key,0,0,0,0];byPlatform.set(key,bucket);totals.push(bucket)}
   const b=byPlatform.get(key);b[1]++;for(let n=0;n<3;n++)b[n+2]+=r.values[n]
  })
  check(totals.every(bucket=>bucket.every(Number.isSafeInteger)),'统计数值超出范围')
  const sample=rows.map((r,i)=>[i+1,r.platform==='local'?0:1,...r.values]).sort((a,b)=>b[2]-a[2]||a[0]-b[0]).slice(0,20)
  return {id:job,lease,model,subscription:{days,importOnly:rows.filter(r=>!r.paired).length,totals,sample}}
 }
 const verifiedUsage=(r,u)=>u&&['input','output'].every(k=>Number.isSafeInteger(u[k])&&u[k]>=0)?{model:r.model,input:u.input,output:u.output}:null
 function usage(id,job,lease,value){
  const r=runBy.get(job,id),u=r?.lease===lease&&r.dispatch==='sending'&&verifiedUsage(r,value)
  if(u)db.prepare('UPDATE ai_subscription_runs SET usage=? WHERE id=? AND subscription=?').run(JSON.stringify(u),job,id)
 }
 function finish(id,b){
  const s=row(id),r=runBy.get(b.id,id)
  if(!s||!r||r.lease!==b.lease||r.state!=='执行中'||r.expires<=Date.now()||(r.trigger!=='manual'&&!s.enabled))return {status:'任务已失效'}
  const u=verifiedUsage(r,b.usage)
  const report=b.report
  const valid=report&&!Array.isArray(report)&&text(report.summary,1200)&&Array.isArray(report.actions)&&report.actions.length<=4&&
   report.actions.every(x=>text(x,350))
  const state=b.error?b.error:valid?'已完成':'分析格式异常，未重试'
  db.prepare('UPDATE ai_subscription_runs SET state=?,report=?,usage=? WHERE id=?')
   .run(state,!b.error&&valid?JSON.stringify({summary:report.summary,actions:report.actions}):null,u?JSON.stringify(u):null,b.id)
  if(r.trigger!=='manual')status(id,state);return {status:state}
 }
 return {control,queue,poll,current,beginSend,finish,usage,disable:()=>{for(const s of all())if(s.enabled)pause(s.id,'服务端任务已停用')
   db.prepare("UPDATE ai_subscription_runs SET state=CASE WHEN state='等待执行' THEN '服务端任务已停用，未调用 API' ELSE '服务端任务已停用，未重试' END WHERE trigger='manual' AND state IN ('等待执行','执行中')").run()
  },
  hasPeriod:(owner,start,end)=>!!db.prepare(`SELECT 1 FROM ai_subscription_runs r JOIN ai_subscriptions s ON r.subscription=s.id WHERE s.kind='account' AND s.target=? AND r.start=? AND r.end=?`).get(owner,start,end),
  hasDaily:owner=>!!db.prepare("SELECT 1 FROM ai_subscriptions WHERE kind='account' AND target=? AND cadence='day' AND enabled=1").get(owner)}
}
