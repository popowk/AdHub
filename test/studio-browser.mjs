import assert from 'node:assert/strict';

export async function checkStudio({page,origin,tool,click,byAction,heading,width}){
  const act=a=>byAction('st-'+a).click();
  const screen=async name=>{
    await page.waitForSelector('#notice',{state:'hidden'});
    await page.screenshot({path:name+'.png',fullPage:true});
    const preview=await page.screenshot({type:'jpeg',quality:76});
    for(const line of preview.toString('base64').match(/.{1,4000}/g))console.log('IMAGE '+name+' '+line);
  };
  await click('.side a[href="#library"]');await heading('素材库');
  await page.waitForSelector('.st-card');await width();
  assert.equal(await page.locator('.st-card').count(),12);
  await screen('library');
  await page.fill('#st-search','车牌识别');await page.press('#st-search','Enter');
  await page.waitForSelector('[data-act=st-clear]');
  assert.equal(await page.locator('.st-card').count(),2);
  await act('clear');
  await page.waitForSelector('[data-act=st-clear]',{state:'hidden'});
  await act('new-asset');
  await page.fill('#st-title','现场拍摄 <img onerror=alert(1)>');
  await page.fill('#st-product','实验摄像机');
  await page.fill('#st-script','测试私有文案');
  await act('save-asset');
  await page.waitForSelector('#st-video',{state:'attached'});
  assert.equal(await page.locator('dialog img').count(),0);
  const id=Number(await page.getAttribute('dialog [data-act=st-edit-asset]','data-id'));
  const getAsset=async()=> (await tool('get_assets',{space:'demo',id})).items[0];
  assert(!('script' in await getAsset()));
  await act('edit-asset');await page.check('#st-share');await act('save-asset');
  await page.waitForSelector('#st-video',{state:'attached'});
  assert.equal((await getAsset()).script,'测试私有文案');
  // Create a tiny, silent test video in Chromium. No network or user media.
  const video=Buffer.from(await page.evaluate(async()=>{
    const c=document.createElement('canvas');c.width=160;c.height=90;
    const ctx=c.getContext('2d'),stream=c.captureStream(10);
    const recorder=new MediaRecorder(stream,{mimeType:'video/webm;codecs=vp8'});
    const frames=[];
    recorder.ondataavailable=ev=>frames.push(ev.data);
    const finished=new Promise(resolve=>recorder.onstop=resolve);
    recorder.start();
    for(const color of ['#453ace','#425add','#43abe0']){
      ctx.fillStyle=color;ctx.fillRect(0,0,160,90);
      await new Promise(resolve=>setTimeout(resolve,150));
    }
    recorder.stop();await finished;stream.getTracks().forEach(t=>t.stop());
    return Array.from(new Uint8Array(await new Blob(frames).arrayBuffer()));
  }));
  await page.setInputFiles('#st-video',{name:'样片 01.webm',mimeType:'video/webm',buffer:video});
  await page.waitForSelector('#st-player video');
  await page.waitForFunction(()=>document.querySelector('#st-player video')?.videoWidth===160);
  const path=await page.getAttribute('#st-player video','src');
  assert.equal((await fetch(origin+path)).status,401);
  const response=await page.request.get(origin+path,{headers:{Range:'bytes=0-15'}});
  assert.equal(response.status(),206);
  assert.deepEqual(await response.body(),video.subarray(0,16));
  assert.equal((await page.request.get(origin+path.replace('space=demo','space=live'))).status(),400);
  assert.equal((await page.request.get(origin+path,{headers:{Range:'bytes=999999999-'}})).status(),416);
  assert(!JSON.stringify(await getAsset()).includes('样片 01.webm'));
  await act('delete-video');await act('confirm-delete-video');
  await page.waitForSelector('dialog [data-act=st-archive]');
  assert.equal((await page.request.get(origin+path)).status(),400);
  await act('archive');await page.waitForSelector('dialog',{state:'hidden'});
  assert.equal((await getAsset()).archived,true);
  console.log('Passed: creative library, privacy, upload and playback, byte ranges, media isolation and removal');

  await click('.side a[href="#experiments"]');await heading('投放实验');await width();
  await page.waitForSelector('.st-study');
  await page.locator('.st-study').filter({hasText:'A 组成本较低'}).waitFor();
  await page.locator('.st-study').filter({hasText:'待回访'}).waitFor();
  await screen('experiments');
  await act('new-study');
  await page.fill('#st-title','测试对照组');await page.fill('#st-variable','前 3 秒');
  await page.fill('#st-hypothesis','测试其他条件不变时的有效项目成本');
  await page.selectOption('#st-a','ad/8002/8010');await page.selectOption('#st-b','ad/8002/8011');
  await act('save-study');await act('start');
  await page.waitForSelector('dialog [data-act=st-finish]');
  const expId=Number(await page.getAttribute('dialog [data-act=st-finish]','data-id'));
  const exp=async()=> (await tool('get_experiments',{space:'demo',id:expId})).items[0];
  assert.equal((await exp()).status,'active');
  await act('finish');await page.fill('#st-note','此处仅限运营查看');await act('close');
  await page.waitForSelector('dialog .st-history');
  assert(!JSON.stringify(await exp()).includes('此处仅限运营查看'));
  await act('reopen');await page.waitForSelector('dialog [data-act=st-finish]');
  await byAction('close').click();
  await page.setViewportSize({width:375,height:800});await width();await act('study');
  await page.waitForSelector('.st-summary');
  assert(await page.locator('dialog').evaluate(d=>d.scrollWidth<=d.clientWidth+1));
  await byAction('close').click();
  await byAction('menu').click();await click('.side a[href="#library"]');await heading('素材库');await width();
  await act('asset');await page.waitForSelector('.st-script');
  assert(await page.locator('dialog').evaluate(d=>d.scrollWidth<=d.clientWidth+1));
  await byAction('close').click();await page.setViewportSize({width:1440,height:920});
  console.log('Passed: experiment lifecycle, decision privacy, mobile and desktop studio layout');
}
