// Offline UI acceptance: route the browser's HTTPS origin to the actual web
// handler in-process. Fresh SQLite, synthetic ads, a fake model and no external
// network, deployment, browser profile, production key or ad-platform access.
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createRequire} from 'node:module'
import {createHash} from 'node:crypto'
import {Readable} from 'node:stream'
import {openStore} from '../src/store.mjs'
import {createWeb} from '../src/web.mjs'
import {serverAnalysis} from '../src/ai-server.mjs'

const {chromium}=createRequire(import.meta.url)('playwright-core')
const dir=mkdtempSync(join(tmpdir(),'adhub-ui-synthetic-')),dbPath=join(dir,'ui.sqlite')
const origin='https://adhub-fixture.test',host='adhub-fixture.test',owner='10001',day='2027-01-03'
const realNow=Date.now;let instant=Date.parse('2027-01-04T00:59:00Z')
Date.now=()=>instant
const env=process.env.ADHUB_PASSWORD
process.env.ADHUB_PASSWORD='fixture-password-for-local-test'
const db=openStore(dbPath),apps=[],external=[],calls=[]
let browser
try{
 db.desktop.link({op:'pair',account:owner,merchant:'99381',merchantName:'测试主体',accountName:'测试投放账户',
  fingerprint:createHash('sha256').update('1'.repeat(64)).digest('hex')})
 db.desktop.saveLogin({id:'',remark:'测试登录',accounts:[owner],previous:[]})
 db.importRows([{platform:'local',account:owner,level:'plan',day,objectId:'55555',name:'私有计划名',cost:4.56,impressions:84,clicks:4,conversions:1}])
 db.desktop.receive('Bearer '+'1'.repeat(64),{account:owner,start:day,today:'2027-01-04',historyVersion:1,metric:'转化数',
  project:[{day,objectId:'55555',name:'私有计划名',cents:456,impressions:84,clicks:4,conversions:1}],video:[]})
 const worker=serverAnalysis(db.ai,{version:()=>1,dial:async()=>({destroy(){}})},dbPath,async(_s,_k,t)=>{
  calls.push(t);return {report:{summary:'本期消耗 4.56 元。',actions:['复核转化。']},usage:{input:54,output:17}}
 })
 apps.push(worker);worker.manage({op:'save',secret:'sk-'+'synthetic-key-do-not-use-0000'});db.ai.route('offline-test')
 const app=createWeb({dbPath,host:'127.0.0.1',port:8787,origin,address:origin,sessions:new Map,states:new Map,attempts:new Map},
  {status:()=>({}),action:()=>({})},{makeAnalysis:()=>worker});apps.push(app)
 browser=await chromium.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/google-chrome'})
 const page=await browser.newPage({viewport:{width:1200,height:850}});page.setDefaultTimeout(10000)
 await page.route('**/*',async route=>{
  const r=route.request(),url=new URL(r.url())
  if(url.origin!==origin){external.push(url.origin);await route.abort();return}
  const headers=await r.allHeaders(),body=r.postDataBuffer(),req=Readable.from(body?[body]:[])
  Object.assign(req,{url:url.pathname+url.search,method:r.method(),headers:{...headers,host},socket:{remoteAddress:'127.0.0.1'}})
  let status=0,bytes,respond={}
  await app.handle(req,{setHeader(k,v){respond[k]=v},writeHead(code,h={}){status=code;Object.assign(respond,h)},end(x){bytes=x}})
  await route.fulfill({status,headers:respond,body:bytes||''})
 })
 await page.goto(origin+'/#ideas');await page.locator('input[type=password]').fill(process.env.ADHUB_PASSWORD)
 await page.locator('#login button').click();await page.getByRole('button',{name:'OpenAI 分析',exact:true}).click()
 await page.getByRole('button',{name:'分析订阅与历史报告'}).click()
 await page.getByRole('heading',{name:'OpenAI 分析订阅'}).waitFor()
 assert.deepEqual(await page.locator('#ais-kind option').allTextContents(),['登录账号','主体','广告账户'])
 await page.selectOption('#ais-kind','subject');await page.locator('#ais-target option').filter({hasText:'测试主体'}).waitFor({state:'attached'})
 await page.selectOption('#ais-period','month')
 await page.getByText('北京时间 · 每月 1 日',{exact:false}).waitFor()
 await page.locator('#ais-readiness.is-waiting').waitFor()
 assert(await page.locator('#ais-run').isDisabled(),'incomplete period cannot bill')
 await page.selectOption('#ais-kind','account');await page.locator('#ais-target option').filter({hasText:'10001'}).waitFor({state:'attached'})
 await page.selectOption('#ais-period','day')
 await page.getByText('北京时间 · 每天',{exact:false}).waitFor()
 await page.locator('#ais-readiness.is-ready').waitFor()
 assert.match(await page.locator('#ais-dates').innerText(),/2027-01-03/)
 assert.match(await page.locator('#ais-estimate').innerText(),/\$/)
 assert(await page.locator('dialog').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
 page.once('dialog',d=>d.dismiss());await page.locator('#ais-run').click()
 assert.equal(db.ai.subscriptions({op:'list'}).subscriptions.length,0)
 assert.equal(calls.length,0)
 // Run with no valid schedule time: manual execution must not require or save it.
 await page.locator('#ais-time').fill('')
 page.once('dialog',async d=>{assert.match(d.message(),/2027-01-03/);assert.match(d.message(),/本次费用参考 \$/);assert.match(d.message(),/不改变现有定时订阅/);await d.accept()})
 await page.locator('#ais-run').click();await page.getByRole('button',{name:'查看本期记录'}).waitFor()
 assert.equal(db.ai.subscriptions({op:'list'}).subscriptions[0].enabled,false)
 await worker.tick();assert.equal(calls.length,1)
 assert(await page.locator('#ais-run').isDisabled())
 await page.getByRole('button',{name:'查看本期记录'}).click();await page.getByText('本期消耗 4.56 元。',{exact:true}).waitFor()
 assert.ok(await page.locator('tbody tr').filter({hasText:'10001'}).count())
 assert.match(await page.locator('.ais-root').innerText(),/手动分析/)
 // A phone-width report keeps the account data accessible in stacked rows.
 await page.setViewportSize({width:390,height:844});assert(await page.locator('dialog').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
 await page.getByRole('button',{name:'返回我的订阅'}).click()
 await page.getByRole('heading',{name:'OpenAI 分析订阅'}).waitFor()
 await page.locator('#ais-time').waitFor();assert(await page.locator('dialog').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
 await page.locator('#ais-time').fill('09:00')
 page.once('dialog',d=>d.dismiss());await page.getByRole('button',{name:'开启订阅'}).click()
 assert(!db.ai.subscriptions({op:'list'}).subscriptions[0].enabled)
 page.once('dialog',async d=>{assert.match(d.message(),/每周期最多一次/);await d.accept()})
 await page.getByRole('button',{name:'开启订阅'}).click();await page.getByRole('button',{name:'更新订阅'}).waitFor()
 // Same period already ran manually; the scheduler must not charge again.
 instant+=60000;await worker.tick();assert.equal(calls.length,1)
 page.once('dialog',d=>d.accept());await page.getByRole('button',{name:'停用',exact:true}).click()
 await page.locator('section .note').filter({hasText:'已停用'}).waitFor()
 assert.deepEqual(external,[]);console.log('PASS: authenticated desktop and mobile, all scopes, incomplete period, preview cost and exact dates, cancel and one-shot execution, history/report, no schedule required, separate subscription without duplicate payment; no external network.')
}finally{
 await browser?.close();for(const a of apps.reverse())a.close();db.close();Date.now=realNow
 if(env===undefined)delete process.env.ADHUB_PASSWORD;else process.env.ADHUB_PASSWORD=env
 rmSync(dir,{recursive:true,force:true})
}
