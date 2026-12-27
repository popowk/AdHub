import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

async function download(page,byAction,name){
  const [file]=await Promise.all([page.waitForEvent('download'),byAction(name).click()]);
  return {name:file.suggestedFilename(),text:readFileSync(await file.path(),'utf8')};
}

export async function checkReports({page,click,byAction,heading,width}){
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
    '2026-10-02,9007199254740993,PRIVATE-ABC,有效项目,模拟客户,13099999999,保密字段',
    '2026-10-02,9007199254740993,PRIVATE-ABC,有效项目,模拟客户,13099999999,保密字段',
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
  assert.equal(item.qualified,1);
  await click('a[href="#data"]');await heading('数据来源');
  console.log('Passed: local lead deduplication, privacy, skip and replace confirmations, attribution and exception export');
}
