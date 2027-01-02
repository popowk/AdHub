import {randomUUID} from 'node:crypto'
import {check,shift,digest} from './domain.mjs'
import {visible} from './subjects.mjs'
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
 UNIQUE(subscription,end), FOREIGN KEY(subscription) REFERENCES ai_subscriptions(id)) STRICT;`)
 const all=()=>db.prepare('SELECT * FROM ai_subscriptions ORDER BY label,kind,cadence').all()
 const row=id=>db.prepare('SELECT * FROM ai_subscriptions WHERE id=?').get(id)
 const activeRows=db.prepare('SELECT * FROM ai_subscriptions WHERE enabled=1 AND nextCheck<=? ORDER BY id')
 const runBy=db.prepare('SELECT * FROM ai_subscription_runs WHERE id=? AND subscription=?')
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
 const historyRows=db.prepare(`SELECT id,start,end,at,state,model,report IS NOT NULL AS hasReport,usage,expires FROM ai_subscription_runs WHERE subscription=? AND NOT EXISTS(SELECT 1 FROM json_each(metrics) WHERE NOT visible_account(value->>'platform',CASE WHEN value->>'platform'='ad' THEN substr(value->>'owner',4) ELSE value->>'owner' END)) ORDER BY end DESC LIMIT 12`)
 function history(s){return historyRows.all(s.id).map(({usage,expires,...rest})=>({...rest,
  state:rest.state==='执行中'&&expires<=Date.now()?'结果未确认，未重试':rest.state,
  usage:usage?JSON.parse(usage):null}))}
 const accessible=(s,dirs)=>!!s&&allowed(JSON.parse(s.members))&&(!dirs.has(s.kind+'/'+s.target)||allowed(dirs.get(s.kind+'/'+s.target).members))
 function status(id,message,next=0,off=false){
  db.prepare('UPDATE ai_subscriptions SET status=?,nextCheck=?,enabled=CASE WHEN ? THEN 0 ELSE enabled END WHERE id=?')
   .run(message,next,off?1:0,id)
 }
 function pause(id,message){
  status(id,message,0,true)
  db.prepare("UPDATE ai_subscription_runs SET state='已停用，未重试' WHERE subscription=? AND state='执行中'").run(id)
 }
 function control(b){
  const dirs=directory(),s=typeof b.id==='string'?row(b.id):null
  if(b.op==='list'){
   return {scopes:[...dirs.values()].filter(v=>allowed(v.members)).map(v=>({kind:v.kind,target:v.target,label:v.label,
    count:v.members.length,version:version(v.members)})),
    subscriptions:all().filter(s=>accessible(s,dirs)).map(s=>({...summarize(s),history:history(s)}))}
  }
  if(b.op==='report'){
   check(accessible(s,dirs),'找不到该订阅')
   const r=typeof b.run==='string'?runBy.get(b.run,s.id):null
   check(r,'找不到该期分析')
   const metrics=JSON.parse(r.metrics)
   // A membership revision never reveals earlier groups through a narrower subject filter.
   check(allowed(metrics),'本期数据不属于当前主体')
   return {start:r.start,end:r.end,model:r.model,at:r.at,state:r.state,report:r.report?JSON.parse(r.report):null,
    usage:r.usage?JSON.parse(r.usage):null,accounts:metrics}
  }
  if(b.op==='pause'){
   check(accessible(s,dirs),'找不到该订阅');pause(s.id,'已停用');return {ok:true}
  }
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
  const old=db.prepare('SELECT * FROM ai_subscriptions WHERE kind=? AND target=? AND cadence=?').get(b.kind,b.target,b.cadence)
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
  for(const r of observed.all(...args,start,end)){seen.add(r.day);for(const [n,k] of ['cents','impressions','clicks','conversions'].entries())sum[n]+=r[k]}
  check(sum.every(Number.isSafeInteger),'统计数值超出范围')
  if(platform==='local')for(const r of coverage.all(account,start,end))seen.add(r.day)
  for(const r of recorded.all(...args,end,start))for(let d=start>r.start?start:r.start;d<=end&&d<=r.end;d=shift(d,1))seen.add(d)
  const blocked=!!issues.get(...args,start,end,...args,end,start,m.owner,start,end)
  return {owner:m.owner,name:m.name,platform,values:sum,missing:days-seen.size,blocked}
 }
 const due=(s,now)=>closedPeriod(s.cadence,s.time,now).end>s.afterEnd
 function queue(){return activeRows.all(Date.now()).filter(s=>due(s,Date.now())).map(s=>s.id)}
 const current=(id,job)=>{
  const s=row(id),r=runBy.get(job,id)
  if(!s?.enabled||r?.state!=='执行中'||r.expires<=Date.now()||!authorized())return false
  const members=directory().get(s.kind+'/'+s.target)?.members
  if(!members||version(members)!==s.version){pause(id,'归属已变化，请重新确认');return false}
  return true
 }
 function poll(id){
  const s=row(id)
  if(!s?.enabled||!authorized()||s.nextCheck>Date.now()||!due(s,Date.now()))return {}
  const members=directory().get(s.kind+'/'+s.target)?.members
  if(!members||version(members)!==s.version){pause(id,'归属已变化，请重新确认');return {}}
  const p=closedPeriod(s.cadence,s.time),days=Math.round((Date.parse(p.end)-Date.parse(p.start))/dayMs)+1
  const rows=members.map(m=>metrics(m,p,days)),missing=rows.reduce((a,r)=>a+r.missing,0),blocked=rows.filter(r=>r.blocked).length
  if(missing||blocked){
   status(id,'等待补采：缺 '+missing+' 个账户日，'+blocked+' 个账户有待核对数据；未调用 API',Date.now()+300000);return {}
  }
  const job=randomUUID(),idle=rows.every(r=>r.values.every(x=>x===0)),state=idle?'本期无投放，未调用 API':'执行中'
  const ok=db.prepare(`INSERT OR IGNORE INTO ai_subscription_runs(id,subscription,start,end,at,state,model,metrics,expires)
   VALUES(?,?,?,?,?,?,?,?,?)`).run(job,id,p.start,p.end,timestamp(),state,s.model,JSON.stringify(rows),Date.now()+180000).changes
  db.prepare('UPDATE ai_subscriptions SET afterEnd=?,status=?,nextCheck=0 WHERE id=?').run(p.end,state,id)
  if(!ok||idle)return {}
  // Single bounded call. Full additive totals plus numbered accounts (sample only);
  // never sum conversions across accounts with possibly different definitions.
  const totals=[],byPlatform=new Map()
  rows.forEach(r=>{const key=r.platform==='local'?0:1
   if(!byPlatform.has(key)){const bucket=[key,0,0,0,0];byPlatform.set(key,bucket);totals.push(bucket)}
   const b=byPlatform.get(key);b[1]++;for(let n=0;n<3;n++)b[n+2]+=r.values[n]
  })
  check(totals.every(bucket=>bucket.every(Number.isSafeInteger)),'统计数值超出范围')
  const sample=rows.map((r,i)=>[i+1,r.platform==='local'?0:1,...r.values]).sort((a,b)=>b[2]-a[2]||a[0]-b[0]).slice(0,20)
  return {id:job,model:s.model,subscription:{days,totals,sample}}
 }
 function finish(id,b){
  const s=row(id),r=runBy.get(b.id,id)
  if(!s?.enabled||r?.state!=='执行中'||r.expires<=Date.now())return {status:'任务已失效'}
  const u=b.usage&&['input','output'].every(k=>Number.isSafeInteger(b.usage[k])&&b.usage[k]>=0)?
   {model:r.model,input:b.usage.input,output:b.usage.output}:null
  const report=b.report
  const valid=report&&!Array.isArray(report)&&text(report.summary,1200)&&Array.isArray(report.actions)&&report.actions.length<=4&&
   report.actions.every(x=>text(x,350))
  const state=b.error?b.error:valid?'已完成':'分析格式异常，未重试'
  db.prepare('UPDATE ai_subscription_runs SET state=?,report=?,usage=? WHERE id=?')
   .run(state,!b.error&&valid?JSON.stringify({summary:report.summary,actions:report.actions}):null,u?JSON.stringify(u):null,b.id)
  status(id,state);return {status:state}
 }
 return {control,queue,poll,current,finish,disable:()=>{for(const s of all())if(s.enabled)pause(s.id,'服务端任务已停用')},
  hasDaily:owner=>!!db.prepare("SELECT 1 FROM ai_subscriptions WHERE kind='account' AND target=? AND cadence='day' AND enabled=1").get(owner)}
}
