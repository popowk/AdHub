import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {openStore} from '../src/store.mjs'
import {serverAnalysis} from '../src/ai-server.mjs'
import {dayNow,shift} from '../src/domain.mjs'

const owner='10001',model='gpt-6-luna'
const run={op:'run',executor:'server',owner,model,days:1,confirmed:true}
function fixture(fail=false){
 const db=openStore(':memory:'),ai=db.ai
 db.importRows([{platform:'local',account:owner,level:'plan',day:shift(dayNow(),-1),objectId:'12345',name:'private',cost:'23.45',impressions:100,clicks:3,conversions:1}])
 const secret='sk-'+randomUUID()
 const calls=[]
 const runner=serverAnalysis(ai,{version:()=>1,dial:async()=>({destroy(){}})},':memory:',async(socket,key,task)=>{
  calls.push(task.rows)
  assert.equal(key,secret)
  if(fail)throw Error('network')
  return {ideas:[{index:1,title:'建议',action:'观察',verify:'核对',evidence:'数据'}],usage:{model,input:20,output:30}}
 })
 assert.throws(()=>ai.control(run))
 const status=runner.manage({op:'save',secret})
 assert.deepEqual(status,{serverKey:true,serverProxy:false})
 assert.ok(!ai.credential().includes(secret))
 assert.throws(()=>ai.control(run))
 ai.route('mock')
 assert.throws(()=>ai.control({...run,confirmed:false}))
 return {db,ai,calls,runner}
}
test('server executes without any paired Mac and isolates claims, usage and submission',async()=>{
 const {db,ai,calls,runner}=fixture()
 ai.control(run)
 assert.deepEqual(ai.worker(owner,{op:'poll'}),{})
 await Promise.all([runner.tick(),runner.tick()])
 assert.deepEqual(calls,[[[2345,100,3,1]]])
 assert.equal(db.list().total,1)
 assert.equal(ai.control({op:'status',owner}).usage.output,30)
 runner.close();db.close()
})
test('server claims once per Beijing day, never retries a failure and disables schedules on key deletion',async t=>{
 t.mock.timers.enable({apis:['Date'],now:Date.parse('2027-01-02T00:59:00Z')})
 const {db,ai,calls,runner}=fixture(true)
 ai.control({...run,op:'schedule',time:'09:00'})
 await runner.tick()
 assert.equal(calls.length,0)
 t.mock.timers.tick(60000)
 await runner.tick();await runner.tick()
 assert.equal(calls.length,1)
 assert.match(ai.control({op:'status',owner}).status,/未重试/)
 runner.manage({op:'remove'})
 assert.equal(ai.control({op:'status',owner}).time,undefined)
 runner.close();db.close()
})
