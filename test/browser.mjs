import { checkClients } from './client.mjs';
import ExcelJS from 'exceljs';
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { mkdtempSync,rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const dir=mkdtempSync(join(tmpdir(),'adhub-e2e-'));
const token=randomBytes(24).toString('hex'), password=randomBytes(15).toString('hex');
const origin='http://127.0.0.1:18787';
const srv=spawn(process.execPath,['server.mjs'],{env:{
  PATH:process.env.PATH,ADHUB_DB:join(dir,'test.sqlite'),ADHUB_PORT:'18787',
  ADHUB_PASSWORD:password,ADHUB_MCP_TOKEN:token
},stdio:['ignore','pipe','inherit']});
let browser;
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
  await page.setViewportSize({width:390,height:844});
  await width();await page.screenshot({path:'mobile.png',fullPage:true});
  await byAction('menu').click();await click('a[href="#material"]');
  await heading('素材复盘');await width();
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
  await click('[data-value=applied][data-act=decision]');
  await page.waitForSelector('.reco .applied');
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
  await page.click('#commit');
  await heading('素材复盘');
  const updated=(await tool('get_review',{level:'material'})).objects[0];
  assert.equal(updated.qualified,3);
  assert.equal(updated.projectCost,66.67);
  assert.equal(updated.cost,200);
  await checkClients(join(dir,'test.sqlite'),origin,token);
  await click('a[href="#data"]');await heading('数据来源');
  await click('[data-act=theme]');
  await page.setViewportSize({width:360,height:780});await width();
  assert.deepEqual(errors,[]);
  console.log('Passed: login, isolation, responsive navigation, CSV import, XLSX feedback, HTTP MCP, review decisions, setup, theme');
}finally{
  if(browser)await browser.close();
  srv.kill();rmSync(dir,{recursive:true,force:true});
}
