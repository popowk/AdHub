import test from 'node:test'
import assert from 'node:assert/strict'
import {openStore} from '../src/store.mjs'
import {dayNow,shift} from '../src/domain.mjs'
test('OpenAI tasks use anonymous metrics, single claim, scoped target and revocation',()=>{
 const db=openStore(':memory:'),owner='10001'
 db.desktop.link({op:'pair',account:owner,fingerprint:'1'.repeat(64)})
 db.importRows([{platform:'local',account:owner,level:'plan',day:shift(dayNow(),-1),objectId:'12345',name:'private',cost:'23.45',impressions:100,clicks:3,conversions:1}])
 const b={op:'run',owner,model:'gpt-6-luna',days:1}
 assert.throws(()=>db.ai.control({...b,model:'unknown'}))
 db.ai.control(b)
 const poll=(id=owner)=>db.ai.worker(id,{op:'poll'})
 assert.deepEqual(poll('10002'),{})
 const task=poll()
 assert.deepEqual(task.rows,[[2345,100,3,1]])
 assert.deepEqual(poll(),{})
 const finish=()=>db.ai.worker(owner,{op:'finish',id:task.id,ideas:[{index:1,title:'建议',action:'观察',verify:'核对',evidence:'数据'}]})
 finish();assert.throws(finish);assert.equal(db.list().total,1);assert.equal(db.idea("live",db.list().items[0].id).planRows[0].tail,"2345")
 db.ai.control({...b,op:'schedule',time:'08:00'})
 db.desktop.link({op:'revoke',account:owner})
 assert.throws(()=>db.ai.control(b))
 db.close()
})
test('daily schedule uses Beijing dates and does not retry a cancellation',t=>{
 t.mock.timers.enable({apis:['Date'],now:Date.parse('2027-01-02T00:59:00Z')})
 const db=openStore(':memory:'),owner='10001'
 db.desktop.link({op:'pair',account:owner,fingerprint:'1'.repeat(64)})
 db.importRows([{platform:'local',account:owner,level:'plan',day:'2027-01-01',objectId:'12345',name:'private',cost:'23.45',impressions:100,clicks:3,conversions:1}])
 db.ai.control({op:'schedule',owner,model:'gpt-6-luna',days:7,time:'09:00'})
 const ready=()=>db.ai.worker(owner,{op:'check'}).ready
 assert.equal(ready(),false)
 t.mock.timers.tick(60000)
 assert.equal(ready(),true)
 const {id}=db.ai.worker(owner,{op:'poll'})
 assert.ok(id)
 db.ai.worker(owner,{op:'finish',id,error:'cancel'})
 assert.equal(ready(),false)
 t.mock.timers.tick(86400000)
 assert.equal(ready(),true)
 db.ai.control({op:'pause',owner})
 assert.equal(ready(),false)
 db.close()
})
