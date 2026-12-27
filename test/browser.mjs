import {checkAllocation,checkAccounts} from './account-browser.mjs';
import { checkAnalysis,checkBreakdown } from './analysis-browser.mjs';
import { checkReports,checkFeedback } from './reports-browser.mjs';
import { checkPlanning } from './planning-browser.mjs';
import { checkStudio } from './studio-browser.mjs';
import { createInterface } from 'node:readline';
import { checkClients } from './client.mjs';
import ExcelJS from 'exceljs';
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { mkdtempSync,rmSync,cpSync } from 'node:fs';
import { join,resolve } from 'node:path';
import { tmpdir } from 'node:os';

const dir=mkdtempSync(join(tmpdir(),'adhub-e2e-'));
const token=randomBytes(24).toString('hex'), password=randomBytes(15).toString('hex');
const origin='http://127.0.0.1:18787';
for(const name of ['server.mjs','mcp.mjs','package.json','runtime.mjs','src','public'])
  cpSync(name,join(dir,name),{recursive:true});
const srv=spawn(process.execPath,['--import',resolve('test/fake-network.mjs'),'server.mjs'],{cwd:dir,env:{
  ADHUB_OCEAN_APP_ID:'1234',ADHUB_OCEAN_SECRET:'local-test-app-only',
  PATH:process.env.PATH,ADHUB_DB:join(dir,'test.sqlite'),ADHUB_PORT:'18787',
  ADHUB_PASSWORD:password,ADHUB_MCP_TOKEN:token
},stdio:['ignore','pipe','inherit']});
let browser,stdio;
async function tool(name,args){
  const res=await fetch(origin+'/mcp',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json',
    Accept:'application/json, text/event-stream','MCP-Protocol-Version':'2025-11-25'},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})});
  assert.equal(res.status,200);
  const msg=await res.json(); assert(!msg.result.isError,JSON.stringify(msg));
  return msg.result.structuredContent;
}
try{
  await Promise.race([once(srv.stdout,'data'),once(srv,'exit').then(()=>{throw Error('server exited')})]);
  assert.equal((await fetch(origin+'/api/info')).status,401);
  assert.equal((await fetch(origin+'/mcp')).status,401);
  assert.equal((await fetch(origin+'/api/info',{headers:{Origin:'http://other.invalid'}})).status,403);
  browser=await chromium.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/google-chrome'});
  const page=await browser.newPage({viewport:{width:1440,height:920}});
  page.setDefaultTimeout(9000);
  const errors=[];page.on('pageerror',err=>{console.error(err);errors.push(String(err))});
  page.on('dialog',dlg=>{errors.push(dlg.message());dlg.dismiss()});
  const byAction=a=>page.locator('[data-act="'+a+'"]:visible').first();
  const click=selector=>page.locator(selector).first().click();
  const heading=async s=>page.locator('h1').filter({hasText:s}).first().waitFor();
  const width=async()=>{
    const m=await page.evaluate(()=>[innerWidth,document.documentElement.scrollWidth]);
    assert.equal(m[0],m[1],'layout '+m.join('/'));
  };
  await page.goto(origin);
  await page.fill('input[name=password]',password);
  await page.click('form button');
  await heading('投放总览');
  await page.waitForSelector('#trend svg path[stroke-width]');
  await width();
  await page.screenshot({path:'desktop.png',fullPage:true});
  await click('.side a[href="#compare"]');await heading('平台对比');
  await page.waitForSelector('.ix-row.ix-header');await width();
  await page.screenshot({path:'comparison.png',fullPage:true});
  await click('[data-act=ix-align][data-value=full]');
  const [file]=await Promise.all([page.waitForEvent('download'),click('[data-act=ix-export]')]);
  assert(file.suggestedFilename().includes('平台对比'));
  await click('[data-act=ix-dates]');await page.waitForSelector('dialog table');await byAction('close').click();
  await click('.side a[href="#alerts"]');await heading('异常预警');
  await click('[data-act=ix-rules]');await page.fill('#ix-changePct','30');await click('[data-act=ix-save]');
  await page.waitForSelector('dialog',{state:'hidden'});
  await click('[data-act=ix-resolve]');
  await page.locator('[data-act=ix-alerts][data-value=done]').filter({hasText:'已处理 1'}).waitFor();
  await click('[data-act=ix-alerts][data-value=done]');
  await click('[data-act=ix-resolve]');
  await page.getByText('尚无已处理预警',{exact:true}).waitFor();
  await click('.side a[href="#ideas"]');await heading('AI 建议');
  await click('[data-act=status][data-value=applied]');
  await click('.reco .effect-line');await page.waitForSelector('dialog .effect-review');
  await byAction('close').click();
  await click('.side a[href="#material"]');await heading('素材复盘');
  await click('[data-act=columns][data-value=diagnosis]');
  await page.waitForSelector('.ix-material');await width();
  await page.screenshot({path:'materials.png',fullPage:true});
  await click('[data-act=ix-edit]');await page.fill('#ix-scene','<img onerror=alert(1)>');
  await click('[data-act=ix-tag-save]');await page.waitForSelector('dialog .ix-diagnosis');
  assert.equal(await page.locator('dialog img').count(),0);
  await byAction('close').click();await click('[data-act=columns][data-value=groups]');
  await click('[data-act=ix-dim][data-value=opening]');await click('[data-act=ix-filter]');
  await page.waitForSelector('.ix-filter');await click('[data-act=ix-reset]');
  await click('[data-act=columns][data-value=base]');
  await checkStudio({page,origin,tool,click,byAction,heading,width});
  await checkAllocation({page,click,byAction,heading,width});
  await checkPlanning({page,tool,click,byAction,heading,width});
  await checkReports({page,click,byAction,heading,width,tool});
  await checkAnalysis({page,click,byAction,heading,width,tool});
  await click('.side a[href="#home"]');await heading('投放总览');
  console.log('Passed: common dates, CSV comparison, alerts, rules, score, tags, grouped creatives, HTML escaping');
  await page.setViewportSize({width:390,height:844});
  await width();await page.screenshot({path:'mobile.png',fullPage:true});
  await byAction('menu').click();await click('.side a[href="#compare"]');
  await heading('平台对比');await width();
  await byAction('menu').click();await click('.side a[href="#material"]');
  await heading('素材复盘');await width();
  await click('[data-act=columns][data-value=diagnosis]');await width();
  await click('[data-act=detail]');await page.waitForSelector('dialog #detail-plot svg');
  await byAction('close').click();
  await page.setViewportSize({width:1280,height:800});
  await click('[data-act=import]');
  await page.setInputFiles('#file',{name:'plan.csv',mimeType:'text/csv',buffer:Buffer.from(
    '日期,账户ID,素材ID,名称,消耗(元),展示,点击,转化数,去重留资,有效项目,待核实,已报价,已成交\n2026-10-02,123,9007199254740993,回传测试素材,200,1100,58,3,3,2,1,1,0\n')});
  await page.click('#commit');
  await page.getByText('回传测试素材',{exact:true}).first().waitFor();
  assert.equal(await page.locator('#space').inputValue(),'live');
  const {query,snapshot,objects}=await tool('get_review',{level:'material'});
  assert.equal(objects[0].projectCost,100);
  assert.equal(objects[0].objectId,'9007199254740993');
  const payload={query,snapshot,source:'MCP client',suggestions:[{target:objects[0].key,priority:'high',title:'补足未回访样本',
    action:'查看待回访详情',verify:'复查项目成本',evidence:'还有 1 条待核实。<img src=x onerror=alert(1)>'}]};
  await tool('submit_suggestions',payload);
  await click('.side a[href="#ideas"]');
  await heading('AI 建议');
  await click('.reco');
  await page.getByText('补足未回访样本',{exact:true}).last().waitFor();
  assert.equal(await page.locator('dialog img').count(),0);
  await click('[data-value=accepted][data-act=decision]');
  await page.waitForSelector('.reco .accepted');
  assert.equal((await tool('list_suggestions',{})).items[0].status,'accepted');
  await click('.reco');await page.fill('#comment','未更改任何实际投放');
  await page.click('dialog .adj-extra summary');
  await page.fill('#adj-from','原设置');await page.fill('#adj-to','实际调整值');
  await click('[data-value=applied][data-act=decision]');
  await page.waitForSelector('.reco .applied');
  await page.locator('.effect-line').filter({hasText:'观察中'}).waitFor();
  assert.equal((await tool('list_suggestions',{})).items[0].status,'applied');
  await click('a[href="#mcp"]');await heading('MCP 连接');
  assert((await page.locator('pre').first().innerText()).includes('mcp_servers.adhub'));
  await click('a[href="#data"]');await heading('数据来源');await width();
  // Write an Excel worksheet with a numeric date, shared string IDs and a second tab.
  const book=new ExcelJS.Workbook(),sheet=book.addWorksheet('回访');
  sheet.addRow(['日期','账户ID','素材ID','去重留资','有效项目','待核实','已报价','已成交']);
  sheet.addRow([new Date('2026-10-02T00:00:00Z'),'123','9007199254740993',3,3,0,2,1]);
  book.addWorksheet('备注').addRow(['不要读取这个工作表']);
  await click('[data-act=crm]');
  await page.setInputFiles('#file',{name:'CRM.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer:Buffer.from(await book.xlsx.writeBuffer())});
  await page.check('#fb-replace');
  await page.click('#commit');
  await heading('素材复盘');
  const updated=(await tool('get_review',{level:'material'})).objects[0];
  assert.equal(updated.qualified,3);
  assert.equal(updated.projectCost,66.67);
  assert.equal(updated.cost,200);
  await checkClients(join(dir,'test.sqlite'),origin,token);
  await click('a[href="#data"]');await heading('数据来源');
  await checkFeedback({page,click,byAction,heading,tool});
  await checkBreakdown({page,click,byAction,heading,tool});
  const callback=await page.evaluate(async()=>{
    const result=await fetch('/api/oauth/begin',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
    const auth=new URL((await result.json()).url);
    const dest=new URL(auth.searchParams.get('redirect_uri'));
    dest.searchParams.set('state',auth.searchParams.get('state'));
    dest.searchParams.set('auth_code','browser-fixture');
    return dest.href;
  });
  await page.goto(callback);await heading('数据来源');
  await page.getByText('已绑定 OAuth',{exact:true}).first().waitFor();
  assert(!page.url().includes('auth_code'));
  const info=await page.evaluate(async()=>await (await fetch('/api/info')).json());
  assert(!JSON.stringify(info).includes('private-credential'));
  assert(!JSON.stringify(info).includes('local-test-app-only'));
  await click('a[href="#jobs"]');await heading('自动复盘');
  await click('[data-act=manage-job]');
  await page.selectOption('#job-platform','local');
  await page.selectOption('#job-level','material');
  await page.fill('#job-account','123');
  await page.fill('#job-at','23:59');
  await page.selectOption('#job-mode','sync');
  await click('[data-act=manage-save]');
  await click('[data-act=manage-run]');
  await page.waitForSelector('[data-act=manage-copy]');
  const pending=await tool('list_review_tasks',{});
  assert.equal(pending.total,1);
  const task=pending.items[0];
  const read=await tool('get_review',task.query);
  assert.equal(read.totals.cost,78.5);
  await tool('submit_suggestions',{...payload,taskId:task.id,query:read.query,snapshot:read.snapshot,
    suggestions:[{...payload.suggestions[0],target:read.objects[0].key,title:'复核自动任务'}]});
  assert.equal((await tool('list_review_tasks',{})).total,0);
  await click('[data-act=manage-pause]');
  await page.waitForSelector('[data-act=manage-enable]');
  await click('a[href="#updates"]');await heading('系统更新');
  // Keep one independent MCP process alive across the two version changes.
  stdio=spawn(process.execPath,['mcp.mjs'],{cwd:dir,env:{ADHUB_DB:join(dir,'test.sqlite')},stdio:['pipe','pipe','inherit']});
  const reader=createInterface({input:stdio.stdout,crlfDelay:Infinity});
  let rpcId=0;
  async function liveVersion(){
    const response=once(reader,'line',{signal:AbortSignal.timeout(5000)});
    stdio.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'server/discover',id:++rpcId})+'\n');
    const [line]=await response;
    return JSON.parse(line).result._meta['io.modelcontextprotocol/serverInfo'].version;
  }
  assert.equal(await liveVersion(),info.version);
  await click('[data-act=manage-check]');
  await click('[data-act=manage-install]');
  await click('[data-act=manage-do-install]');
  await page.waitForSelector('[data-act=manage-rollback]');
  const current=()=>page.evaluate(async()=>await (await fetch('/api/info')).json());
  assert.notEqual((await current()).version,info.version);
  assert.equal(await liveVersion(),(await current()).version);
  assert((await current()).oauth.linked);
  assert.equal((await tool('get_review',task.query)).totals.cost,78.5);
  await click('[data-act=manage-rollback]');
  await click('[data-act=manage-do-rollback]');
  await page.waitForSelector('[data-act=manage-install]');
  assert.equal((await current()).version,info.version);
  assert.equal(await liveVersion(),info.version);
  console.log('Passed: open MCP process observed both the hot update and rollback without reconnecting');
  assert.equal((await tool('list_suggestions',{})).items[0].title,'复核自动任务');
  await click('a[href="#jobs"]');await heading('自动复盘');
  await page.getByText('已回传',{exact:true}).waitFor();
  await page.setViewportSize({width:360,height:780});await width();
  await byAction('menu').click();await click('a[href="#data"]');await heading('数据来源');
  await page.setViewportSize({width:1280,height:800});
  console.log('Passed: OAuth callback, scheduled reporting, task completion, UI hot update and rollback with retained data and login');
  await checkAccounts({page,click,byAction,heading,width,tool});
  await click('[data-act=theme]');
  await page.setViewportSize({width:360,height:780});await width();
  assert.deepEqual(errors,[]);
  console.log('Passed: login, isolation, responsive navigation, CSV import, XLSX feedback, HTTP MCP, review decisions, setup, theme');
}finally{
  if(browser)await browser.close();
  if(stdio)stdio.kill();
  srv.kill();rmSync(dir,{recursive:true,force:true});
}
