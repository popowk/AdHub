import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {openStore} from '../src/store.mjs'
import {closedPeriod} from '../src/ai-subscriptions.mjs'
import {serverAnalysis} from '../src/ai-server.mjs'

const owners=['10001','ad:10001','10002'],day='2027-01-03',model='gpt-6-luna'
const start=Date.parse('2027-01-04T00:59:00Z')
const synthetic='sk-'+'fixture-only-no-real-key-0000'
const token=o=>createHash('sha256').update('fixture:'+o).digest('hex')
const report={summary:'仅在审核后的期间观察指标。',actions:['核对计划。']}
function pair(db,owner){
 const ad=owner.startsWith('ad:')
 db.desktop.link({op:'pair',account:owner,fingerprint:createHash('sha256').update(token(owner)).digest('hex'),
 merchant:ad?'ad:乙公司':'99881',merchantName:ad?'乙公司':'甲公司',accountName:'private-'+owner})
}
function ingest(db,owner,day,cents=200,confirmed=true){
 const ad=owner.startsWith('ad:')
 db.importRows([{platform:ad?'ad':'local',account:owner.replace(/^ad:/,''),level:'plan',day,objectId:'55555',
  name:'PRIVATE-PLAN',cost:cents/100,impressions:cents?20:0,clicks:cents?4:0,conversions:cents?1:0}])
 if(confirmed)db.desktop.receive('Bearer '+token(owner),{account:owner,start:day,today:new Date(Date.now()+28800000).toISOString().slice(0,10),metric:'转化数',
  ...ad?{}:{historyVersion:1},project:[{day,objectId:'55555',name:'PRIVATE-PLAN',cents,impressions:cents?20:0,clicks:cents?4:0,conversions:cents?1:0}],video:[]})
}
function fixture(t,{ingested=owners,path=':memory:',send,dial}={}){
 t.mock.timers.enable({apis:['Date'],now:start})
 const db=openStore(path),{ai}=db
 owners.forEach(o=>pair(db,o));ingested.forEach(o=>ingest(db,o,day))
 db.desktop.saveLogin({id:'',remark:'运营登录',accounts:owners.slice(0,2),previous:[]})
 const calls=[]
 const runner=serverAnalysis(ai,{version:()=>1,dial:dial|| (async()=>({destroy(){}}))},path,async(socket,key,task)=>{
  assert.equal(key,synthetic)
  calls.push(task);if(send)return send(task)
  return {report,usage:{model,input:31,output:17}}
 })
 const list=()=>ai.subscriptions({op:'list'})
 const save=(kind,target,cadence,extra={})=>{
  const scope=list().scopes.find(s=>s.kind===kind&&s.target===target)
  return ai.subscriptions({op:'save',kind,target,cadence,time:'09:00',model,confirmed:true,version:scope?.version,...extra})
 }
 const login=list().scopes.find(s=>s.kind==='login').target
 const ready=()=>{runner.manage({op:'save',secret:synthetic});ai.route('fixture-only')}
 const advance=()=>t.mock.timers.tick(60000)
 t.after(()=>{runner.close();db.close()})
 const manual=(kind,target,cadence,extra={})=>{
  const scope=list().scopes.find(s=>s.kind===kind&&s.target===target)
  const b={kind,target,cadence,model,version:scope?.version,...extra}
  return {preview:()=>ai.subscriptions({op:'preview',...b}),run:(quote,confirmed=true)=>ai.subscriptions({op:'run',...b,quote,confirmed})}
 }
 return {db,ai,calls,runner,list,save,login,ready,advance,manual}
}

test('Beijing due boundaries, ISO weeks, leap-month and year rollover',()=>{
 const at=s=>Date.parse(s)
 assert.deepEqual(closedPeriod('day','00:00',at('2026-12-31T16:00:00Z')),{start:'2026-12-31',end:'2026-12-31'})
 assert.deepEqual(closedPeriod('week','09:00',at('2027-01-04T00:59:59Z')),{start:'2026-12-21',end:'2026-12-27'})
 assert.deepEqual(closedPeriod('week','09:00',at('2027-01-04T01:00:00Z')),{start:'2026-12-28',end:'2027-01-03'})
 assert.deepEqual(closedPeriod('month','00:00',at('2028-02-29T16:00:00Z')),{start:'2028-02-01',end:'2028-02-29'})
 assert.deepEqual(closedPeriod('month','09:00',at('2027-01-01T01:00:00Z')),{start:'2026-12-01',end:'2026-12-31'})
 assert.throws(()=>closedPeriod('all','09:00'));assert.throws(()=>closedPeriod('day','90:70'))
})
test('all nine scope and cadence choices remain independent and opt in',t=>{
 const {list,save,login,ready,ai,db}=fixture(t)
 assert.deepEqual(list().subscriptions,[]);assert.deepEqual(ai.subQueue(),[])
 assert.throws(()=>save('login',login,'day'),/确认周期费用/)
 ready()
 assert.throws(()=>save('subject','99881','day',{confirmed:false}),/确认周期费用/)
 assert.throws(()=>save('subject','99881','day',{version:'stale'}),/归属已变化/)
 for(const [k,id] of [['login',login],['subject','99881'],['account','ad:10001']]){
  for(const c of ['day','week','month'])save(k,id,c)
 }
 assert.equal(list().subscriptions.length,9)
 assert.equal(list().scopes.find(s=>s.kind==='subject'&&s.target==='99881').count,2)
 assert.equal(list().scopes.find(s=>s.kind==='login').count,2)
 assert.ok(!db.scoped('99881',list).scopes.some(s=>s.kind==='login'))
 assert.equal(db.scoped('99881',list).subscriptions.length,3)
 const sub=list().subscriptions.find(s=>s.kind==='login')
 assert.throws(()=>db.scoped('99881',()=>ai.subscriptions({op:'pause',id:sub.id})),/找不到/)
 assert.deepEqual(ai.subQueue(),[]);save('subject','99881','day');assert.equal(list().subscriptions.length,9)
})
test('one anonymous request for a login group, results and actual usage preserved, no Mac disclosure',async t=>{
 const {list,save,login,ready,ai,runner,calls,advance}=fixture(t);ready()
 const {id}=save('login',login,'day');advance()
 assert.deepEqual(ai.worker('10001',{op:'poll'}),{})
 await Promise.all([runner.tick(),runner.tick()]);await runner.tick()
 assert.equal(calls.length,1)
 assert.deepEqual(calls[0].subscription,{days:1,importOnly:0,totals:[[0,1,200,20,4],[1,1,200,20,4]],sample:[[1,0,200,20,4,1],[2,1,200,20,4,1]]})
 assert.doesNotMatch(JSON.stringify(calls[0]),/private|10001|公司|运营登录|http|PRIVATE-PLAN/)
 const sub=list().subscriptions[0];assert.equal(sub.history.length,1)
 assert.equal(sub.history[0].state,'已完成');assert.equal(sub.history[0].usage.output,17)
 const result=ai.subscriptions({op:'report',id,run:sub.history[0].id});assert.deepEqual(result.report,report)
 assert.deepEqual(result.accounts.map(a=>a.owner),['10001','ad:10001'])
 ai.subscriptions({op:'pause',id});save('login',login,'day');await runner.tick();assert.equal(calls.length,1)
})
test('waits for late account-days without billing; fully observed zero activity costs nothing',async t=>{
 const {list,save,login,ready,runner,calls,advance,db}=fixture(t,{ingested:['10001']})
 ready();save('login',login,'day');save('account','10002','day');advance()
 await runner.tick();assert.equal(calls.length,0)
 assert.match(list().subscriptions[0].status,/缺 1 个账户日/);ingest(db,'ad:10001',day);ingest(db,'10002',day,0)
 t.mock.timers.tick(300001);await runner.tick()
 assert.equal(calls.length,1)
 assert.equal(list().subscriptions.find(s=>s.kind==='account').history[0].state,'本期无投放，未调用 API')
})
test('membership drift pauses instead of silently sending a larger, renamed, or revoked scope',async t=>{
 const {list,save,login,ready,runner,calls,advance,db,ai}=fixture(t);ready()
 save('login',login,'day')
 db.desktop.saveLogin({id:login,remark:'运营登录',accounts:owners,previous:owners.slice(0,2),priorRemark:'运营登录'})
 advance();await runner.tick();assert.equal(calls.length,0)
 assert.equal(list().subscriptions[0].enabled,false);assert.match(list().subscriptions[0].status,/归属已变化/)
 save('login',login,'week');db.desktop.link({op:'revoke',account:'10001'})
 t.mock.timers.tick(7*86400000);await runner.tick()
 assert.equal(calls.length,0);assert.deepEqual(ai.subQueue(),[])
})
test('old schedules coexist; a second daily charge is blocked in both directions and disabling the key stops subscriptions',t=>{
 const {save,ready,ai,list}=fixture(t);ready()
 const b={op:'schedule',owner:'10001',executor:'mac',time:'08:00',model,days:7}
 ai.control(b);assert.throws(()=>save('account','10001','day'),/旧版每日定时/)
 save('account','10001','week');assert.equal(ai.control({op:'status',owner:'10001'}).time,'08:00')
 ai.control({op:'pause',owner:'10001'});save('account','10001','day')
 assert.throws(()=>ai.control(b),/日分析订阅/)
 ai.credential(null);assert.ok(list().subscriptions.every(s=>!s.enabled))
})
test('unknown billing outcome survives process restart without retry',async t=>{
 const folder=mkdtempSync(join(tmpdir(),'adhub-subscription-test-')),path=join(folder,'test.sqlite')
 t.after(()=>rmSync(folder,{force:true,recursive:true}))
 const {save,ready,runner,calls,advance}=fixture(t,{path,send(){throw Error('unknown')}});ready()
 save('account','10001','day');advance();await runner.tick();await runner.tick();assert.equal(calls.length,1)
 const db2=openStore(path)
 try{assert.deepEqual(db2.ai.subQueue(),[]);assert.match(db2.ai.subscriptions({op:'list'}).subscriptions[0].history[0].state,/未知，未重试/)}
 finally{db2.close()}
})

test('a single paired fact is not a receipt; a desktop failure prevents spending until confirmed',async t=>{
 const {ready,save,runner,db,list,advance,calls}=fixture(t,{ingested:[]});ready()
 ingest(db,'10001',day,200,false)
 save('account','10001','day');advance();await runner.tick()
 assert.equal(calls.length,0);assert.match(list().subscriptions[0].status,/缺 1 个账户日/)
 ingest(db,'10001',day)
 db.desktop.failure('Bearer '+token('10001'),'报表读取未完成')
 t.mock.timers.tick(300001);await runner.tick();assert.equal(calls.length,0)
 assert.match(list().subscriptions[0].status,/1 个账户有待核对/)
 ingest(db,'10001',day);t.mock.timers.tick(300001);await runner.tick();assert.equal(calls.length,1)
})
test('a manual import clearly reports limited source coverage across all seven days',async t=>{
 const {ready,save,runner,db,advance,calls}=fixture(t,{ingested:[]});ready()
 for(const d of ['2026-12-28','2026-12-29','2026-12-30','2026-12-31','2027-01-01','2027-01-02','2027-01-03'])ingest(db,'90001',d,200,false)
 save('account','90001','week');advance();await runner.tick()
 assert.equal(calls.length,1);assert.deepEqual(calls[0].subscription,{days:7,importOnly:1,totals:[[0,1,1400,140,28]],sample:[[1,0,1400,140,28,7]]})
})

test('pausing after dispatch retains only confirmed token usage; no report and no repeat charge',async t=>{
 let pause
 const {ready,save,runner,ai,advance,list,calls}=fixture(t,{send(){pause();return {report,usage:{input:12,output:15}}}});ready()
 const {id}=save('account','10001','day');pause=()=>ai.subscriptions({id,op:'pause'})
 advance();await runner.tick();await runner.tick()
 const [run]=list().subscriptions[0].history
 assert.equal(calls.length,1);assert.equal(run.state,'已停用，未重试');assert.equal(run.usage.output,15)
 assert.equal(ai.subscriptions({op:'report',id,run:run.id}).report,null)
})


test('immediate manual analysis uses the latest closed Beijing period before schedule time; no automatic enable',async t=>{
 const {manual,ready,runner,calls,list,ai}=fixture(t);ready()
 const m=manual('account','10001','day'),p=m.preview()
 assert.deepEqual(p.period,{start:day,end:day});assert.equal(p.canRun,true);assert.ok(p.estimate.max>p.estimate.min)
 assert.equal(list().subscriptions.length,0);assert.deepEqual(ai.subQueue(),[])
 assert.throws(()=>m.run(p.quote,false),/确认本次分析费用/)
 assert.throws(()=>m.run('stale'),/重新预览/)
 const task=m.run(p.quote);assert.equal(task.state,'等待执行');assert.equal(list().subscriptions[0].enabled,false)
 assert.equal(m.run(p.quote).run,task.run);assert.equal(m.preview().canRun,false)
 await Promise.all([runner.tick(),runner.tick()]);await runner.tick()
 assert.equal(calls.length,1);assert.equal(list().subscriptions[0].history[0].trigger,'manual')
 const r=ai.subscriptions({op:'report',id:task.id,run:task.run});assert.equal(r.state,'已完成');assert.equal(r.usage.input,31);assert.deepEqual(r.report,report)
 assert.equal(r.trigger,'manual');assert.equal(list().subscriptions[0].status,'未开启定时，仅手动分析')
 t.mock.timers.tick(86400000);await runner.tick();assert.equal(calls.length,1)
})
test('manual weekly/monthly previews from Monday/month start use calendar midnight rather than saved slot',t=>{
 const {manual,ready,db}=fixture(t);ready()
 const p=manual('account','10001','week').preview()
 assert.deepEqual(p.period,{start:'2026-12-28',end:'2027-01-03'});assert.equal(p.canRun,false)
 const q=manual('account','10001','month').preview()
 assert.deepEqual(q.period,{start:'2026-12-01',end:'2026-12-31'});assert.equal(q.missing,31)
 t.mock.timers.setTime(Date.parse('2028-02-29T16:01:00Z'))
 pair(db,'10001')
 const r=manual('account','10001','month').preview()
 assert.deepEqual(r.period,{start:'2028-02-01',end:'2028-02-29'})
})
test('manual and scheduled analysis deduplicate in both execution orders, keeping saved schedule/model',async t=>{
 const {manual,save,ready,runner,calls,list,advance,db}=fixture(t);ready()
 const {id}=save('account','10001','day',{model:'gpt-6.2-sol'})
 const m=manual('account','10001','day'),p=m.preview()
 assert.equal(m.run(p.quote).id,id)
 advance();await runner.tick();await runner.tick();assert.equal(calls.length,1)
 assert.equal(list().subscriptions[0].model,'gpt-6.2-sol');assert.equal(list().subscriptions[0].enabled,true)
 assert.match(list().subscriptions[0].status,/本期已有分析记录/);assert.equal(m.preview().run,m.run(p.quote).run)
 // Auto-first for another account, then manually request same closed day.
 const second=save('account','10002','day')
 t.mock.timers.tick(86400000)
 ingest(db,'10002','2027-01-04');ingest(db,'10001','2027-01-04')
 await runner.tick()
 const next=manual('account','10002','day').preview()
 assert.equal(next.id,second.id);assert.equal(next.canRun,false);assert.equal(calls.length,3)
 assert.equal(list().subscriptions.find(s=>s.id===second.id).history[0].trigger,'scheduled')
})
test('missing manual data never creates a charged queue; no-activity is free and records history',async t=>{
 const {manual,ready,runner,list,calls,db}=fixture(t,{ingested:[]});ready()
 const m=manual('account','10001','day'),p=m.preview()
 assert.equal(p.canRun,false);assert.equal(p.missing,1);assert.equal(m.run(undefined).canRun,false)
 assert.equal(list().subscriptions.length,0)
 ingest(db,'10001',day,0);await runner.tick();assert.equal(calls.length,0)
 const fresh=m.preview();assert.deepEqual(fresh.estimate,{input:[0,0],output:[0,0],min:0,max:0})
 const r=m.run(fresh.quote);assert.match(r.state,/本期无投放/);await runner.tick();assert.equal(calls.length,0)
 assert.equal(list().subscriptions[0].history[0].trigger,'manual')
})
test('manual preview/runs reject membership drift, stale metrics, inaccessible subject and deleted credentials',async t=>{
 const {manual,ready,runner,db,ai,login,calls,list}=fixture(t);ready()
 const loginGroup=manual('login',login,'day'),p=loginGroup.preview()
 assert.throws(()=>db.scoped('99881',()=>loginGroup.run(p.quote)),/不在当前主体/)
 db.desktop.saveLogin({id:login,remark:'运营登录',accounts:owners,previous:owners.slice(0,2),priorRemark:'运营登录'})
 assert.throws(()=>loginGroup.run(p.quote),/归属已变化/)
 const m=manual('account','10002','day'),q=m.preview()
 ingest(db,'10002',day,222)
 assert.throws(()=>m.run(q.quote),/重新预览/)
 const job=m.run(m.preview().quote)
 ai.credential(null);await runner.tick();assert.equal(calls.length,0)
 assert.match(list().subscriptions.find(s=>s.id===job.id).history[0].state,/服务端任务已停用/)
 ready();await runner.tick();assert.equal(calls.length,0)
})
test('manual queued analysis rechecks source after dialing, then requires fresh confirmation to retry',async t=>{
 let change
 const {manual,ready,runner,db,calls,list}=fixture(t,{dial:async()=>{change();return {destroy(){}}}});ready()
 change=()=>db.desktop.failure('Bearer '+token('10001'),'新发现日报故障')
 const m=manual('account','10001','day'),first=m.preview(),job=m.run(first.quote)
 await runner.tick();assert.equal(calls.length,0)
 assert.match(list().subscriptions[0].history[0].state,/日报已变化/)
 assert.equal(m.preview().canRun,false)
 ingest(db,'10001',day);await runner.tick();assert.equal(calls.length,0)
 const fresh=m.preview();assert.equal(fresh.canRun,true);assert.equal(fresh.retry,true);assert.notEqual(fresh.quote,first.quote)
 assert.throws(()=>m.run(first.quote),/重新预览/);assert.throws(()=>m.run(fresh.quote,false),/确认本次/)
 change=()=>{}
 assert.equal(m.run(fresh.quote).run,job.run)
 assert.equal(m.run(fresh.quote).run,job.run)
 await runner.tick();await runner.tick()
 assert.equal(calls.length,1);const r=list().subscriptions[0].history[0]
 assert.equal(r.attemptCount,2);assert.equal(r.priorAttempts.length,1);assert.match(r.priorAttempts[0].state,/日报已变化/);assert.equal(r.state,'已完成')
 assert.equal(m.preview().canRun,false)
})
test('legacy same-window run and scheduled subscription cannot each charge; different window retained',async t=>{
 const {manual,save,ready,runner,calls,ai,advance,list}=fixture(t,{send:task=>task.subscription?{report}:{error:'fixture legacy no repeat'}});ready()
 const old={op:'run',owner:'10001',executor:'server',model,days:1,confirmed:true}
 save('account','10001','day');advance()
 ai.control(old);await runner.tick()
 assert.equal(calls.length,1);assert.ok(!calls[0].subscription)
 assert.match(list().subscriptions[0].status,/旧版单账户分析/);assert.equal(manual('account','10001','day').preview().canRun,false)
 const other=manual('account','10002','day');other.run(other.preview().quote)
 ai.control({...old,owner:'10002'});await runner.tick()
 assert.equal(calls.length,2);assert.ok(calls[1].subscription)
 assert.match(ai.control({op:'status',owner:'10002'}).status,/未重复调用/)
 ai.control({...old,owner:'10002',days:7});await runner.tick();assert.equal(calls.length,3)
})
test('unknown manual outcome survives restart and does not enable a schedule or spend again',async t=>{
 const folder=mkdtempSync(join(tmpdir(),'adhub-manual-test-')),path=join(folder,'test.sqlite')
 t.after(()=>rmSync(folder,{force:true,recursive:true}))
 const {manual,ready,runner,calls}=fixture(t,{path,send(){throw Error('fixture unknown')}});ready()
 const m=manual('account','10001','day'),q=m.preview(),r=m.run(q.quote)
 await runner.tick();assert.equal(calls.length,1)
 const db2=openStore(path)
 try{assert.deepEqual(db2.ai.subQueue(),[])
  const sub=db2.ai.subscriptions({op:'list'}).subscriptions[0]
  assert.equal(sub.enabled,false);assert.match(sub.history[0].state,/未知，未重试/)
  assert.equal(db2.ai.subscriptions({op:'run',kind:'account',target:'10001',cadence:'day',model,
   version:db2.ai.subscriptions({op:'list'}).scopes.find(s=>s.kind==='account'&&s.target==='10001').version,confirmed:true,quote:q.quote}).run,r.run)
 }finally{db2.close()}
})


test('known not-sent expiry can be explicitly retried; old lease cannot dispatch, finish or attach usage',async t=>{
 const {manual,ready,ai,runner,calls,list}=fixture(t);ready()
 const m=manual('account','10001','day'),first=m.preview(),r=m.run(first.quote)
 const stale=ai.subPoll(r.id);assert.ok(stale.lease)
 t.mock.timers.tick(180001)
 assert.match(list().subscriptions[0].history[0].state,/未发送/)
 const q=m.preview();assert.equal(q.canRun,true);assert.equal(q.retry,true)
 m.run(q.quote)
 assert.equal(ai.subBeginSend(r.id,stale.id,stale.lease),false)
 assert.equal(ai.subFinish(r.id,{id:stale.id,lease:stale.lease,report}).status,'任务已失效')
 ai.subUsage(r.id,stale.id,stale.lease,{input:900,output:999})
 await runner.tick()
 assert.equal(calls.length,1);assert.equal(list().subscriptions[0].history[0].usage.output,17)
})

test('known pre-send proxy failures do not auto-repeat; retries capped at 3 confirmations; scheduled status remains intact',async t=>{
 let fail=true
 const {manual,save,ready,runner,calls,list,advance}=fixture(t,{dial:async()=>{if(fail)throw Error('fixture dial failure');return {destroy(){}}}});ready()
 save('account','10001','day');advance()
 await runner.tick();assert.equal(calls.length,0)
 const m=manual('account','10001','day'),first=m.preview()
 assert.ok(first.canRun&&first.retry);assert.equal(first.attemptCount,1)
 const cfg=list().subscriptions[0]
 assert.equal(cfg.enabled,true);assert.match(cfg.status,/代理连接失败/)
 await runner.tick();assert.equal(calls.length,0)
 m.run(first.quote);await runner.tick();assert.equal(calls.length,0)
 assert.equal(list().subscriptions[0].history[0].attemptCount,2)
 const retry=m.preview();assert.ok(retry.canRun)
 assert.throws(()=>m.run(first.quote),/重新预览/)
 m.run(retry.quote);await runner.tick();assert.equal(calls.length,0)
 const terminal=list().subscriptions[0]
 assert.equal(terminal.history[0].attemptCount,3);assert.equal(terminal.history[0].priorAttempts.length,2)
 assert.equal(terminal.enabled,cfg.enabled);assert.equal(terminal.time,cfg.time);assert.equal(terminal.model,cfg.model)
 fail=false;await runner.tick();assert.equal(m.preview().canRun,false);assert.equal(calls.length,0)
})

test('attempt marked sent before provider call remains blocked after an unknown timeout even without usage',async t=>{
 const {manual,ready,ai,list}=fixture(t);ready()
 const m=manual('account','10001','day'),r=m.run(m.preview().quote),task=ai.subPoll(r.id)
 assert.equal(ai.subBeginSend(r.id,task.id,task.lease),true)
 assert.equal(ai.subBeginSend(r.id,task.id,task.lease),false)
 t.mock.timers.tick(180001)
 assert.match(list().subscriptions[0].history[0].state,/结果未确认/)
 assert.equal(m.preview().canRun,false)
})


test('upgrade of legacy receipts preserves report and never infers unsent from old status text',t=>{
 const folder=mkdtempSync(join(tmpdir(),'adhub-old-sub-run-')),path=join(folder,'test.sqlite')
 t.after(()=>rmSync(folder,{force:true,recursive:true}))
 const raw=new DatabaseSync(path)
 raw.exec(`CREATE TABLE ai_subscriptions (
  id TEXT PRIMARY KEY,kind TEXT NOT NULL,target TEXT NOT NULL,cadence TEXT NOT NULL,time TEXT NOT NULL,model TEXT NOT NULL,
  label TEXT NOT NULL,members TEXT NOT NULL,version TEXT NOT NULL,enabled INTEGER NOT NULL,afterEnd TEXT NOT NULL,
  status TEXT NOT NULL,nextCheck INTEGER NOT NULL DEFAULT 0, UNIQUE(kind,target,cadence)) STRICT;
 CREATE TABLE ai_subscription_runs(
  id TEXT PRIMARY KEY,subscription TEXT NOT NULL,start TEXT NOT NULL,end TEXT NOT NULL,at TEXT NOT NULL,
  state TEXT NOT NULL,model TEXT NOT NULL,metrics TEXT NOT NULL,report TEXT,usage TEXT,expires INTEGER NOT NULL,
  UNIQUE(subscription,end),FOREIGN KEY(subscription) REFERENCES ai_subscriptions(id)) STRICT;`)
 raw.prepare('INSERT INTO ai_subscriptions VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)')
  .run('legacy-sub','account','10001','day','09:00',model,'old',JSON.stringify([{owner:'10001'}]),'former-version',0,day,'已停用',0)
 raw.prepare('INSERT INTO ai_subscription_runs VALUES(?,?,?,?,?,?,?,?,?,?,?)')
  .run('legacy-run','legacy-sub',day,day,'2027-01-04 08:10','代理连接失败，未发送',model,JSON.stringify([{owner:'10001',platform:'local',merchant:'99881'}]),null,null,0)
 raw.close()
 const {manual,ready,list,ai}=fixture(t,{path});ready()
 const p=manual('account','10001','day').preview()
 assert.equal(p.canRun,false);assert.equal(p.run,'legacy-run')
 const history=list().subscriptions[0].history[0]
 assert.equal(history.attemptCount,1);assert.equal(history.retryable,false)
 assert.equal(ai.subscriptions({op:'report',id:'legacy-sub',run:'legacy-run'}).trigger,'scheduled')
})
