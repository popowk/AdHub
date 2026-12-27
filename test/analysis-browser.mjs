import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

export async function checkAnalysis({page,tool,byAction,click,heading,width}){
  const wait=selector=>page.waitForSelector(selector);
  const open=async(route,title)=>{await click('.side a[href="#'+route+'"]');await heading(title)};
  const action=k=>byAction('adj-'+k).click();
  const close=async()=>{await page.locator('dialog [data-act=close]').first().click();await page.waitForSelector('dialog',{state:'hidden'})};
  const mobile=async()=>{await page.setViewportSize({width:360,height:800});await width()};
  const desktop=async()=>{await page.setViewportSize({width:1440,height:920});await width()};
  const tab=async value=>{
    const selector='[data-act=adj-tab][data-value='+value+']';
    await click(selector);await wait(selector+'.on');
  };
  const axis=async value=>{
    const selector='[data-act=an-axis][data-value='+value+']';
    await click(selector);await wait(selector+'.on');
  };
  await open('material','素材复盘');
  await click('[data-act=columns][data-value=lifecycle]');
  await wait('.an-life');
  assert(await page.locator('.an-spark i').count()>=7);
  await width();await page.screenshot({path:'lifecycle.png',fullPage:true});
  await page.selectOption('#an-stage',{index:1});
  await wait('.an-life');
  const [exported]=await Promise.all([page.waitForEvent('download'),byAction('export').click()]);
  assert.match(readFileSync(await exported.path(),'utf8'),/首见消耗/);
  await mobile();
  await click('.an-life [data-act=detail]');
  await page.locator('dialog [data-act=adj-new]').click();
  await wait('#adj-target');
  assert(await page.locator('dialog').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await page.fill('#adj-from','PRIVATE-300');await page.fill('#adj-to','PRIVATE-400');
  await page.fill('#adj-note','PRIVATE-NOTE');
  await action('save');
  await heading('调整与效果');await wait('.adj-entry');await width();
  assert.equal((await tool('get_adjustments',{space:'demo',type:'manual'})).total,0);
  await tab('manual');
  await action('detail');await wait('dialog [data-act=adj-share]');
  assert(await page.locator('dialog').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await action('share');
  await page.locator('.adj-entry').filter({hasText:'已共享'}).waitFor();
  const shared=await tool('get_adjustments',{space:'demo',type:'manual'});
  assert.equal(shared.items[0].from,'PRIVATE-300');
  assert(!JSON.stringify(shared).includes('PRIVATE-NOTE'));
  await action('detail');await action('share');
  await page.locator('.adj-entry').filter({hasText:'已共享'}).waitFor({state:'hidden'});
  assert.equal((await tool('get_adjustments',{space:'demo',type:'manual'})).total,0);
  await action('detail');await action('void');await page.fill('#adj-reason','重复登记');await action('confirm-void');
  await page.waitForSelector('.adj-entry',{state:'hidden'});
  await tab('void');await action('detail');await page.getByText('已作废 · 重复登记').waitFor();await close();
  await tab('effects');await wait('.adj-groups');await width();
  await desktop();await page.screenshot({path:'effects.png',fullPage:true});
  await action('group');await wait('.adj-entry');await action('detail');
  await wait('dialog .effect-review');await close();
  await open('audience','地域与时段');
  await wait('.an-bars');assert.equal(await page.locator('.an-bars>div').count(),7);
  await axis('province');await wait('.an-bars');await width();
  assert.equal(await page.locator('.an-bars>div').count(),3);
  await axis('city');await wait('.an-bars');
  await axis('hour');await wait('.an-hours');
  assert.equal(await page.locator('.an-hours>div').count(),24);
  assert.equal(await page.locator('.an-hours span.absent').count(),19);
  await page.screenshot({path:'audience.png',fullPage:true});
  const request=page.waitForResponse(r=>r.url().includes('/api/analysis?')&&r.url().includes('objectId='));
  await page.selectOption('#an-target',{index:1});assert((await request).ok());
  await wait('.an-hours');
  await mobile();await click('[data-act=an-metric][data-value=cpa]');
  await width();await byAction('an-import').click();await wait('#an-dim');
  assert(await page.locator('dialog').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await close();await desktop();
  console.log('Passed: material lifecycle, hourly chart, geography filters, manual logging, shared data, void history and AI effect drill-down');
}

export async function checkBreakdown({page,tool,byAction,click,heading}){
  const r=(await tool('get_review',{level:'material'})).objects[0];
  const scope={platform:r.platform,account:r.account,level:'material',objectId:r.objectId,start:'2026-10-02',end:'2026-10-02',dimension:'hour'};
  const upload=async lines=>{
    await byAction('an-import').click();
    await page.selectOption('#an-platform',r.platform);await page.selectOption('#an-level','material');await page.selectOption('#an-dim','hour');
    const preview=page.waitForRequest(req=>req.url().endsWith('/api/breakdown/preview'));
    await page.setInputFiles('#an-file',{name:'segments.csv',mimeType:'text/csv',buffer:Buffer.from(
      ['日期,账户ID,素材ID,小时,消耗,展示,点击,转化数,电话',...lines.map(line=>[scope.start,r.account,r.objectId,...line,'PRIVATE-TEST'].join(','))].join('\n'))});
    assert(!(await preview).postData().includes('PRIVATE-TEST'));
    await page.waitForSelector('#an-preview table');
  };
  await upload([['08:00',80,600,29,1],['18',120,500,29,2]]);
  await page.click('#an-save');await heading('地域与时段');
  await page.waitForSelector('.an-hours');
  const result=await tool('get_analysis',scope);
  assert.equal(result.items[8].cost,80);assert.equal(result.items[18].cost,120);
  assert(result.coverage.comparable);
  await tool('submit_suggestions',{source:'Fixture',query:result.query,snapshot:result.snapshot,analysisDimension:result.dimension,
    analysisSnapshot:result.analysisSnapshot,suggestions:[{priority:'low',title:'核对小时依据',action:'重新导出',evidence:'模拟',verify:'复查差额'}]});
  await upload([['08:00',180,1100,58,3]]);
  assert(await page.isDisabled('#an-save'));
  await page.check('#an-replace');assert(await page.isDisabled('#an-save'));
  await page.check('#an-diff');assert(await page.isEnabled('#an-save'));
  await page.click('#an-save');await page.waitForSelector('.an-problems');
  const updated=await tool('get_analysis',scope);
  assert.equal(updated.coverage.different,1);assert.equal(updated.items[18].cost,null);
  assert.equal(result.snapshot,updated.snapshot);assert.notEqual(result.analysisSnapshot,updated.analysisSnapshot);
  assert.equal((await tool('get_review',{level:'material'})).totals.cost,200);
  await click('.side a[href="#ideas"]');await heading('AI 建议');
  await page.locator('.reco').filter({hasText:'核对小时依据'}).click();
  await page.locator('dialog .hint.alert').filter({hasText:'质量检查结果已变化'}).waitFor();
  await page.click('#origin-analysis');await heading('地域与时段');
  await page.waitForSelector('.an-hours');await page.waitForSelector('.an-problems');
  assert.equal(await page.inputValue('#an-target'),[r.platform,r.account,r.objectId].join('/'));
  console.log('Passed: stale segment warning and return to original dimension, dates and exact object');
  await click('.side a[href="#changes"]');await heading('调整与效果');
  const entry=page.locator('.adj-entry').filter({hasText:'实际调整值'});
  await entry.waitFor();await entry.click();
  await page.locator('dialog').filter({hasText:'实际调整值'}).waitFor();
  assert(!JSON.stringify(await tool('get_adjustments',{})).includes('实际调整值'));
  await page.locator('dialog [data-act=close]').first().click();
  await click('.side a[href="#data"]');await heading('数据来源');
  console.log('Passed: dimension import, group replacement, discrepancy warnings, daily totals and private AI execution fields');
}
