import {chromium} from 'playwright-core';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {version} from '../src/domain.mjs';
const dir=mkdtempSync(join(tmpdir(),'adhub-chrome-'));
execFileSync('unzip',['-q','dist/AdHub-Chrome-'+version+'.zip','-d',dir]);
const context=await chromium.launchPersistentContext('',{channel:'chromium',executablePath:process.env.EXTENSION_BROWSER,headless:true,args:['--disable-extensions-except='+dir,'--load-extension='+dir]});
try{
  const worker=context.serviceWorkers()[0]||await context.waitForEvent('serviceworker',{timeout:15000});
  assert.equal(await worker.evaluate(()=>typeof collect),'function');
  const popup=await context.newPage();
  await popup.goto(new URL('popup.html',worker.url()).href);
  await popup.getByText('请切换到本地推账户页面再打开扩展。').waitFor({timeout:6000});
  assert.equal(await worker.evaluate(async()=>!!await chrome.alarms.get('daily')),true);
  console.log('Passed Chrome extension worker, alarm and popup');
}finally{await context.close();rmSync(dir,{recursive:true,force:true})}
