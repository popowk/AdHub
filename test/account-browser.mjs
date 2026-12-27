import assert from 'node:assert/strict';

export async function checkAllocation({page,click,byAction,heading,width}){
  await click('.side a[href="#goals"]');await heading('目标与预算');
  await byAction('allocate').click();
  await page.selectOption('#al-goal','cpa');
  await page.fill('#al-budget','1250.01');
  await click('#al-run');await page.waitForSelector('#al-export');
  assert.equal(await page.locator('#al-result tbody tr').count(),3);
  assert((await page.locator('.al-totals').textContent()).includes('1,250.01'));
  const [file]=await Promise.all([page.waitForEvent('download'),click('#al-export')]);
  assert(file.suggestedFilename().includes('预算试算'));
  await page.setViewportSize({width:360,height:760});await width();
  assert(await page.locator('dialog').evaluate(d=>d.scrollWidth<=d.clientWidth+1));
  await page.fill('#al-limit','31');assert.equal(await page.locator('#al-copy').count(),0);
  await click('#al-run');await page.locator('dialog .error:visible').waitFor();
  await byAction('close').click();await page.setViewportSize({width:1440,height:920});
  console.log('Passed: plan budget allocation, mobile dialog, CSV, stale results cleared on edit');
}

export async function checkAccounts({page,click,byAction,heading,width,tool}){
  const account='90071992547409883';
  await click('.side a[href="#accounts"]');await heading('账户管理');
  await byAction('ac-discover').click();await page.selectOption('#ac-platform','ad');await byAction('ac-fetch').click();
  await page.check('input[name=ac-found]');await page.fill('#ac-team','华东试验');await click('#ac-enroll');
  const card=page.locator('.ac-row').filter({hasText:'华东试验'});
  await card.waitFor();assert((await card.textContent()).includes('华东 <样例>'));
  assert(!(await page.locator('body').textContent()).includes('private-credential'));
  await card.locator('[data-act=ac-edit]').click();await page.check('input[value=hour]');await byAction('ac-save').click();
  await card.filter({hasText:'小时'}).waitFor();
  await page.fill('#ac-search','华东试验');await page.check('#ac-all');
  assert.equal(await page.locator('[name=ac-row]:checked').count(),1);
  await byAction('ac-bulk').click();
  const end=await page.inputValue('#to'),start=new Date(Date.parse(end)-13*86400000).toISOString().slice(0,10);
  await page.fill('#from',start);await byAction('ac-run').click();
  await page.locator('dialog').filter({hasText:'小时 14 行'}).waitFor();
  await byAction('close').click();
  await card.filter({hasText:'同步成功'}).waitFor();
  const h=await tool('get_analysis',{platform:'ad',account,level:'plan',start,end,dimension:'hour'});
  assert.equal(h.totals.cost,4200);assert.equal(h.coverage.covered,14);
  const d=await tool('get_insights',{platform:'ad',account,section:'drivers'});
  assert.equal(d.items[0].parts[0].key,'cpm');
  await card.locator('[name=ac-row]').check();
  await byAction('ac-jobs').click();await page.fill('#ac-at','23:59');await byAction('ac-schedule').click();
  await card.filter({hasText:'自动复盘'}).waitFor();
  await page.setViewportSize({width:360,height:780});await width();
  await page.setViewportSize({width:1280,height:800});
  await card.locator('[data-act=ac-open]').click();await heading('计划复盘');
  await click('.side a[href="#alerts"]');await heading('异常预警');
  await click('.ix-driver summary');await page.waitForSelector('.ix-part');
  assert((await page.locator('.ix-driver').first().textContent()).includes('千次展示成本'));
  await page.setViewportSize({width:360,height:780});await width();await page.setViewportSize({width:1280,height:800});
  console.log('Passed: linked advertiser discovery, batch sync, hourly reconciliation, schedules and CPA drivers');
}
