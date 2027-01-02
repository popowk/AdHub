import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash,randomBytes} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createServer,request} from 'node:http'
import {createWeb} from '../src/web.mjs'
import {serverAnalysis} from '../src/ai-server.mjs'

test('real HTTPS-origin workbench HTTP flow confirms, dispatches and retrieves a one-time mock analysis',async t=>{
 const prior=process.env.ADHUB_PASSWORD,priorMcp=process.env.ADHUB_MCP_TOKEN,pass=randomBytes(24).toString('hex')
 const folder=mkdtempSync(join(tmpdir(),'adhub-immediate-web-')),dbPath=join(folder,'app.sqlite')
 process.env.ADHUB_PASSWORD=pass;delete process.env.ADHUB_MCP_TOKEN
 t.mock.timers.enable({apis:['Date'],now:Date.parse('2027-01-04T00:30:00Z')})
 const owner='123456789',key=randomBytes(32).toString('hex'),host='ads.example.test',origin='https://'+host
 const synthetic='sk-fixture-no-real-provider-key-0000',calls=[]
 let release
 const hold=new Promise(r=>release=r)
 let fixtureRunner
 const app=createWeb({host:'127.0.0.1',port:8787,origin,address:origin,dbPath,sessions:new Map(),states:new Map(),attempts:new Map()},
  {status:()=>({}),action:()=>({})},{makeAnalysis:(ai,_proxy,path)=>{
   ai.route('fixture-only')
   fixtureRunner=serverAnalysis(ai,{version:()=>1,dial:async()=>({destroy(){}})},path,async(_socket,secret,task)=>{
    assert.equal(secret,synthetic);calls.push(task);await hold
    return {report:{summary:'模拟统计报告',actions:['核对投放']},usage:{input:55,output:22}}
   })
   return fixtureRunner
  }})
 const server=createServer(app.handle)
 await new Promise(r=>server.listen(0,'127.0.0.1',r))
 t.after(async()=>{release();await new Promise(r=>server.close(r));app.close();rmSync(folder,{recursive:true,force:true})
  if(prior===undefined)delete process.env.ADHUB_PASSWORD;else process.env.ADHUB_PASSWORD=prior
  if(priorMcp===undefined)delete process.env.ADHUB_MCP_TOKEN;else process.env.ADHUB_MCP_TOKEN=priorMcp
 })
 function post(path,body,cookie='',headers={}){
  return new Promise((resolve,reject)=>{
   const h={host,origin,cookie,'content-type':'application/json',...headers}
   for(const k in h)if(h[k]===undefined)delete h[k]
   const req=request({hostname:'127.0.0.1',port:server.address().port,path,method:'POST',headers:h},res=>{
    let raw='';res.setEncoding('utf8');res.on('data',d=>raw+=d);res.on('end',()=>resolve({status:res.statusCode,body:JSON.parse(raw),cookie:res.headers['set-cookie']?.[0]?.split(';')[0]}))
   });req.on('error',reject);req.end(JSON.stringify(body))
  })
 }
 const url='/api/ai/subscriptions'
 assert.equal((await post(url,{op:'preview'})).status,401)
 const login=await post('/api/login',{password:pass});assert.equal(login.status,200)
 const cookie=login.cookie,call=(body,headers)=>post(url,body,cookie,headers)
 assert.equal((await post('/api/desktop/link',{op:'pair',account:owner,fingerprint:createHash('sha256').update(key).digest('hex')},cookie)).status,200)
 assert.equal((await post('/api/desktop/daily',{account:owner,start:'2027-01-03',today:'2027-01-04',metric:'转化数',historyVersion:1,
  project:[{day:'2027-01-03',objectId:'99999',name:'Private fixture',cents:240,impressions:60,clicks:7,conversions:2}],video:[]},'',{origin:undefined,authorization:'Bearer '+key})).status,200)
 assert.equal((await post('/api/ai-server',{op:'save',secret:synthetic},cookie)).status,200)
 const scope=(await call({op:'list'})).body.scopes.find(s=>s.kind==='account')
 const target={kind:scope.kind,target:scope.target,version:scope.version,cadence:'day',model:'gpt-6-luna'}
 const preview=(await call({op:'preview',...target})).body
 assert.deepEqual(preview.period,{start:'2027-01-03',end:'2027-01-03'});assert.ok(preview.canRun&&preview.quote)
 assert.equal(calls.length,0)
 assert.equal((await call({op:'run',...target,quote:preview.quote,confirmed:false})).status,400)
 assert.equal((await call({op:'run',...target,quote:preview.quote,confirmed:true},{origin:'https://other.test'})).status,403)
 const [a,b]=await Promise.all([call({op:'run',...target,quote:preview.quote,confirmed:true}),call({op:'run',...target,quote:preview.quote,confirmed:true})])
 assert.equal(a.status,200);assert.equal(b.status,200);assert.equal(a.body.run,b.body.run)
 assert.equal(fixtureRunner.busy(),true);assert.equal(calls.length,1)
 assert.doesNotMatch(JSON.stringify(calls[0]),/123456789|Private fixture|99999/)
 release()
 for(let i=0;i<50&&fixtureRunner.busy();i++)await new Promise(r=>setTimeout(r,2))
 const result=(await call({op:'report',id:a.body.id,run:a.body.run})).body
 assert.equal(result.trigger,'manual');assert.equal(result.state,'已完成');assert.equal(result.usage.output,22)
 assert.equal(result.report.summary,'模拟统计报告')
 const list=(await call({op:'list'})).body
 assert.equal(list.subscriptions[0].enabled,false)
 assert.equal(list.subscriptions[0].history[0].trigger,'manual')
 const again=(await call({op:'preview',...target})).body
 assert.equal(again.canRun,false);assert.equal(again.run,a.body.run);assert.equal(calls.length,1)
})
