import test from 'node:test'
import assert from 'node:assert/strict'
import {openStore} from '../src/store.mjs'
import {aiRoute,config,parseNode} from '../src/ai-route.mjs'
import {dayNow,shift} from '../src/domain.mjs'
import {PassThrough} from 'node:stream'
const url='vless://11111111-1111-4111-8111-111111111111@1.1.1.1:443?security=tls&type=ws&host=example.org&path=%2Ftest'
test('VLESS protects node credentials, rejects private targets and fixes the destination',async()=>{
 const db=openStore(':memory:'),proxy=aiRoute(db,':memory:')
 assert.throws(()=>parseNode(url.replace('tls','none')))
 assert.throws(()=>parseNode(url+'&allowInsecure=1'))
 await assert.rejects(proxy.manage({op:'save',link:url.replace('1.1.1.1','169.254.169.254')}))
 const cfg=await config(parseNode(url),34567)
 assert.equal(cfg.inbounds[0].settings.address,'api.openai.com')
 assert.equal(cfg.inbounds[0].listen,'127.0.0.1')
 assert.deepEqual(await proxy.manage({op:'save',link:url}),{enabled:true})
 assert.ok(!db.ai.route().includes('11111111'))
 const ver=proxy.version()
 assert.ok(ver)
 await proxy.manage({op:'save',link:url})
 assert.notEqual(ver,proxy.version())
 await proxy.manage({op:'remove'})
 assert.equal(proxy.version(),null)
 db.close()
})
test('only a paired, claimed job can relay once, with no direct fallback',async()=>{
 const db=openStore(':memory:'),owner='10001',proxy=aiRoute(db,':memory:',async()=>new PassThrough())
 await proxy.manage({op:'save',link:url})
 db.desktop.link({op:'pair',account:owner,fingerprint:'1'.repeat(64)})
 db.importRows([{platform:'local',account:owner,level:'plan',day:shift(dayNow(),-1),objectId:'12345',name:'private',cost:'23.45',impressions:100,clicks:3,conversions:1}])
 db.ai.control({op:'run',owner,model:'gpt-6-luna',days:1})
 assert.throws(()=>db.ai.worker(owner,{op:'poll'},proxy.version()))
 const task=db.ai.worker(owner,{op:'poll',tunnel:1},proxy.version())
 assert.equal(task.proxy,true)
 const msg={seq:0,id:task.id,data:'YWJj'}
 await assert.rejects(proxy.exchange('10002',msg))
 assert.equal((await proxy.exchange(owner,msg)).data,msg.data)
 await assert.rejects(proxy.exchange(owner,msg))
 proxy.close(task.id)
 await assert.rejects(proxy.exchange(owner,msg))
 db.close()
})
