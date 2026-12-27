import ExcelJS from 'exceljs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

async function download(page,byAction,name){
  const [file]=await Promise.all([page.waitForEvent('download'),byAction(name).click()]);
  return {name:file.suggestedFilename(),text:readFileSync(await file.path(),'utf8')};
}

export async function checkReports({page,click,byAction,heading,width,tool}){
  await click('.side a[href="#reports"]');
  await heading('日报与周报');
  await page.waitForSelector('.rp-paper');
  await width();
  assert.equal(await page.locator('[data-act=rp-period].on').innerText(),'日报');
  await click('[data-act=rp-period][data-value=week]');
  await page.waitForSelector('.rp-week');
  assert.equal(await page.locator('.rp-week>div').count(),7);
  await width();
  await page.screenshot({path:'reports.png',fullPage:true});
  const report=await download(page,byAction,'rp-download');
  assert.match(report.name,/demo-week-.*\.md$/);
  assert.match(report.text,/投放周报/);
  assert.match(report.text,/演示数据/);
  const q={space:'demo',level:await page.inputValue('#level'),platform:await page.inputValue('#platform'),period:'week',date:await page.inputValue('#rp-date')};
  const weekly=await tool('get_report',q);
  const detail=await tool('get_review',weekly.query);
  const receipt=await tool('submit_suggestions',{source:'Web fixture',query:weekly.query,snapshot:detail.snapshot,reportPeriod:'week',
    reportSnapshot:weekly.snapshot,suggestions:[{priority:'medium',title:'自动收到周报建议',evidence:'模拟报表覆盖',action:'核对覆盖',verify:'检查回访'}]});
  assert(receipt.receipts[0].id);
  await page.locator('.rp-paper [data-act=idea]').filter({hasText:'自动收到周报建议'}).waitFor({timeout:20000});
  await page.emulateMedia({media:'print'});
  assert(await page.locator('.rp-paper').isVisible());
  assert(!await page.locator('.side').isVisible());
  await page.emulateMedia({media:'screen'});
  await page.setViewportSize({width:360,height:800});await width();
  await byAction('rp-quality').click();await heading('数据质量');
  await width();
  await byAction('range').click();
  await byAction('recent-date').click();
  const loaded=page.waitForResponse(r=>r.url().includes('/api/quality?'));
  await byAction('apply-range').click();
  await loaded;
  await click('[data-act=rp-tab][data-value=pending]');
  await page.waitForSelector('[data-act=rp-tab][data-value=pending].on');
  await page.waitForSelector('.rp-issues');
  await width();
  assert.equal(await page.locator('[data-act=rp-fill]').count(),0);
  const list=await download(page,byAction,'rp-follow');
  assert.match(list.name,/demo-CRM-.*\.csv$/);
  assert.match(list.text,/数据空间/);
  assert.match(list.text,/demo/);
  const issues=await download(page,byAction,'rp-export');
  assert.match(issues.text,/待核实/);
  await page.setViewportSize({width:1440,height:920});await width();
  await page.screenshot({path:'quality.png',fullPage:true});
  console.log('Passed: report history, weekly breakdown, print, Markdown, quality filters, follow-ups and mobile layout');
}

export async function checkFeedback({page,click,byAction,heading,tool}){
  await click('[data-act=crm]');
  const preview=page.waitForRequest(r=>r.url().endsWith('/api/feedback/preview'));
  await page.setInputFiles('#file',{name:'leads.csv',mimeType:'text/csv',buffer:Buffer.from([
    '获客日期,素材ID,线索ID,回访结果,姓名,电话,备注',
    '2026-10-02,9007199254740993,PRIVATE-ABC,待核实,模拟客户,13099999999,保密字段',
    '2026-10-02,9007199254740993,PRIVATE-ABC,待核实,模拟客户,13099999999,保密字段',
    '2026-10-02,77777,PRIVATE-DEF,待核实,其他客户,13099999999,保密字段'
  ].join('\n'))});
  const req=await preview;
  assert.doesNotMatch(req.postData(),/PRIVATE|客户|13099999999|保密字段/);
  const {rows}=req.postDataJSON();
  assert.equal(rows.length,2);
  assert.equal(rows[0].leads,1);
  await page.waitForSelector('#fb-skip');
  assert(await page.isDisabled('#commit'));
  await page.check('#fb-skip');
  assert(await page.isDisabled('#commit'));
  await page.check('#fb-replace');
  assert(await page.isEnabled('#commit'));
  await page.screenshot({path:'feedback.png',fullPage:true});
  await page.setViewportSize({width:360,height:800});
  assert(await page.locator('dialog').evaluate(d=>d.scrollWidth<=d.clientWidth+1));
  const blocked=await download(page,byAction,'fb-export');
  assert.match(blocked.text,/77777/);
  assert.doesNotMatch(blocked.text,/PRIVATE|客户|13099999999|保密字段/);
  await page.setViewportSize({width:1280,height:800});
  const sent=page.waitForRequest(r=>r.url().endsWith('/api/feedback/apply'));
  await page.click('#commit');
  assert.doesNotMatch((await sent).postData(),/PRIVATE|客户|13099999999|保密字段/);
  await heading('素材复盘');
  const item=(await tool('get_review',{level:'material'})).objects[0];
  assert.equal(item.leads,1);
  assert.equal(item.cost,200);
  assert.equal(item.qualified,0);
  assert.equal(item.pending,1);
  await click('.side a[href="#quality"]');await heading('数据质量');
  const [file]=await Promise.all([page.waitForEvent('download'),byAction('rp-excel').click()]);
  assert.match(file.suggestedFilename(),/live-CRM-.*\.xlsx$/);
  const workbook=new ExcelJS.Workbook();
  const bytes=readFileSync(await file.path());
  await workbook.xlsx.load(bytes);
  const sheet=workbook.worksheets[0];
  assert.equal(sheet.getCell('C2').value,'123');
  assert.equal(sheet.getCell('E2').value,'9007199254740993');
  assert.equal(sheet.getCell('E2').numFmt,'@');
  assert.equal(sheet.getCell('G2').value,1);
  assert.equal(sheet.getCell('I2').value,1);
  assert.equal(sheet.getCell('L2').value,'live');
  assert.equal(sheet.getCell('G2').dataValidation.type,'whole');
  const upload=async buffer=>{
    await byAction('crm').click();
    await page.setInputFiles('#file',{name:'followup.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer});
  };
  await upload(bytes);
  await page.locator('#preview .chip').filter({hasText:'无变化 1'}).waitFor();
  assert(await page.isDisabled('#commit'));
  await page.locator('dialog [data-act=close]').first().click();
  await byAction('rp-fill').click();
  assert.equal(await page.inputValue('#quick-pending'),'1');
  await page.fill('#quick-qualified','1');
  await page.click('#quick-save');
  await page.locator('dialog .error').filter({hasText:'有效项目与待核实'}).waitFor();
  await page.fill('#quick-pending','0');
  await page.click('#quick-save');
  await page.waitForSelector('#quick-summary table');
  await page.fill('#quick-won','1');
  assert(!await page.locator('#quick-summary').isVisible());
  await page.click('#quick-save');
  await page.waitForSelector('#quick-summary table');
  await page.setViewportSize({width:360,height:800});
  assert(await page.locator('dialog').evaluate(d=>d.scrollWidth<=d.clientWidth+1));
  await page.click('#quick-save');
  await page.waitForSelector('dialog',{state:'hidden'});
  await page.waitForSelector('[data-act=rp-fill]',{state:'detached'});
  assert.equal((await tool('get_review',{level:'material'})).totals.won,1);
  await page.setViewportSize({width:1280,height:800});
  for(const [i,n] of [4,3,0,2,1].entries())sheet.getCell(2,7+i).value=n;
  await upload(Buffer.from(await workbook.xlsx.writeBuffer()));
  await page.check('#fb-replace');
  await page.click('#commit');await heading('素材复盘');
  const updated=(await tool('get_review',{level:'material'})).totals;
  assert.equal(updated.qualified,3);
  assert.equal(updated.leads,4);
  assert.equal(updated.cost,200);
  console.log('Passed: quick feedback, stale confirmation reset, Excel text IDs and download-edit-reimport');
  await click('a[href="#data"]');await heading('数据来源');
  console.log('Passed: local lead deduplication, privacy, skip and replace confirmations, attribution and exception export');
}
