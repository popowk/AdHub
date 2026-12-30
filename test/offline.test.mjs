import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdirSync,mkdtempSync,rmSync,symlinkSync,writeFileSync,truncateSync} from 'node:fs';
import {root,hotName,createUpdater,readState} from '../runtime.mjs';
import {offlineBridge} from '../src/offline.mjs';
import {makePackage,version,sha} from './channel.mjs';
import meta from '../package.json' with {type:'json'};

function setup(t,disabled=false){
  const home=mkdtempSync(join(tmpdir(),'adhub-offline-')),dir=join(home,'updates');
  mkdirSync(dir);
  const previous=process.env.ADHUB_DATA_DIR,network=globalThis.fetch;
  process.env.ADHUB_DATA_DIR=home;
  let requests=0;
  globalThis.fetch=()=>{requests++;throw Error('No network')};
  const primary=createUpdater({dir,disabled});
  const shared={mcpPath:join(root,'mcp.mjs'),sessions:new Map([['a',Date.now()+100000],['b',Date.now()+100000]]),
    dbPath:join(home,'fixture.sqlite'),port:8787,origin:'',host:'127.0.0.1',address:'http://127.0.0.1:8787',states:new Map(),attempts:new Map()};
  const {action,wrap}=offlineBridge(shared,primary);
  let closed=0;
  const app=wrap({version:meta.version,busy:()=>shared.busy,close(){closed++}});
  const file=join(dir,hotName(version));
  const run=(op,expected={version,sha},session='a')=>action('offline-'+op,expected,session);
  t.after(()=>{
    globalThis.fetch=network;
    if(previous===undefined)delete process.env.ADHUB_DATA_DIR;else process.env.ADHUB_DATA_DIR=previous;
    app.close();rmSync(home,{force:true,recursive:true});
    assert.equal(requests,0);
  });
  return {app,run,action,dir,file,shared,closed:()=>closed};
}
test('offline list restricts file names, regular files, version, size and checksum',async t=>{
  const {run,dir,file}=setup(t);
  writeFileSync(join(dir,'x.json'),'x');
  writeFileSync(join(dir,hotName(meta.version)),'x');
  symlinkSync(join(dir,'x.json'),file);
  assert.deepEqual(await run('list'),{versions:[]});
  await assert.rejects(run('check'),/读取权限/);
  await assert.rejects(run('check',{version:'../1.1.1',sha}),/请选择/);
  rmSync(file);writeFileSync(file,'x');truncateSync(file,8*1024*1024+1);
  await assert.rejects(run('check'),/8 MB/);
  for(const option of ['changedLauncher','changedEngine','unsafe','missing','duplicate']){
    const bytes=makePackage({[option]:true});
    writeFileSync(file,bytes);
    const hash=createHash('sha256').update(bytes).digest('hex');
    await assert.rejects(run('check',{version,sha:hash}),/不兼容|不支持|不足/);
  }
  assert.deepEqual(await run('list'),{versions:[version]});
  await assert.rejects(run('check',{version,sha:'0'.repeat(64)}),/校验失败/);
  assert.equal(readState(dir).active.version,meta.version);
});
test('offline install requires same login and fresh bytes and cannot activate during sync',async t=>{
  const {run,file,dir,app,shared,closed,action}=setup(t);
  writeFileSync(file,makePackage());
  await assert.rejects(run('install'),/重新核对/);
  assert.deepEqual(await run('check',{version,sha:'sha256:'+sha.toUpperCase()}),{version,sha});
  await assert.rejects(run('install',{version,sha},'b'),/重新核对/);
  await run('check');writeFileSync(file,'changed');
  await assert.rejects(run('install'),/校验失败/);
  writeFileSync(file,makePackage());await run('check');
  shared.busy=true;
  await assert.rejects(run('install'),/同步/);
  shared.busy=false;
  const invalid=makePackage({broken:true});
  writeFileSync(file,invalid);
  const choice={version,sha:createHash('sha256').update(invalid).digest('hex')};
  await run('check',choice);
  await assert.rejects(run('install',choice),/保留/);
  assert.equal(closed(),0);
  assert.equal(readState(dir).active.version,meta.version);
  writeFileSync(file,makePackage());await run('check');
  assert.equal((await run('install')).current,version);
  assert.equal(app.version,version);
  assert.equal(closed(),1);
  assert.equal(readState(dir).previous.version,meta.version);
  assert.deepEqual(await run('list'),{versions:[]});
  await assert.rejects(run('check'),/高于/);
  await action('rollback',meta.version);
  assert.equal(app.version,meta.version);
  await run('check');await run('install');
  assert.equal(app.version,version);
  assert.equal(closed(),1);
});
test('ADHUB_DISABLE_UPDATES also blocks all offline actions',async t=>{
  const {run}=setup(t,true);
  for(const op of ['list','check','install'])await assert.rejects(run(op),/停用/);
});
