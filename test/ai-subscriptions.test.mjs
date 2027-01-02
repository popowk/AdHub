import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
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
 if(confirmed)db.desktop.receive('Bearer '+token(owner),{account:owner,start:day,today:'2027-01-04',metric:'转化数',
  ...ad?{}:{historyVersion:1},project:[{day,objectId:'55555',name:'PRIVATE-PLAN',cents,impressions:cents?20:0,clicks:cents?4:0,conversions:cents?1:0}],video:[]})
}
function fixture(t,{ingested=owners,path=':memory:',send}={}){
 t.mock.timers.enable({apis:['Date'],now:start})
 const db=openStore(path),{ai}=db
 owners.forEach(o=>pair(db,o));ingested.forEach(o=>ingest(db,o,day))
 db.desktop.saveLogin({id:'',remark:'运营登录',accounts:owners.slice(0,2),previous:[]})
 const calls=[]
 const runner=serverAnalysis(ai,{version:()=>1,dial:async()=>({destroy(){}})},path,async(socket,key,task)=>{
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
 return {db,ai,calls,runner,list,save,login,ready,advance}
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
