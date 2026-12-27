import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createUpdater, moduleAt, readState } from '../runtime.mjs';
import { fixture, sha, version } from './channel.mjs';
import meta from '../package.json' with {type:'json'};

async function setup(t,options={},disabled=false){
  const dir=mkdtempSync(join(tmpdir(),'adhub-runtime-'));
  const service=createUpdater({dir,request:fixture(options),disabled,prepare:async entry=>{
    const {createWeb}=await import(moduleAt(dir,entry,'web'));
    return createWeb({host:'127.0.0.1',port:8787,address:'http://127.0.0.1:8787',origin:'',
      sessions:new Map(),states:new Map(),attempts:new Map(),dbPath:join(dir,'test.sqlite')},service);
  }});
  t.after(()=>{service.app?.close();rmSync(dir,{force:true,recursive:true})});
  await service.start();return {service,dir};
}

test('update activates a staged runtime, persists, supports switching back and rejects corrupted files',async t=>{
  const {service,dir}=await setup(t);
  assert.equal(service.app.version,meta.version);
  const result=await service.action('check');
  assert.equal(result.latest.version,version);
  await assert.rejects(service.action('install','untrusted'),/重新检查/);
  await service.action('install',sha);
  assert.equal(service.app.version,version);
  assert.equal(readState(dir).active.version,version);
  await service.action('rollback',meta.version);
  assert.equal(service.app.version,meta.version);
  assert.equal(readState(dir).active.id,'base');
  await service.action('rollback',version);
  writeFileSync(join(dir,readState(dir).active.id,'public','app.js'),'corrupted');
  assert.equal(readState(dir).active.id,'base');
});
test('bad downloads, an invalid candidate and an incompatible launcher preserve the active version',async t=>{
  for(const kind of ['broken','badHash','unsafe','failed','changedLauncher','changedEngine','wrongHost','duplicate','missing']){
    const {service,dir}=await setup(t,{[kind]:true});
    if(['badHash','unsafe','failed','wrongHost','duplicate','missing'].includes(kind))await assert.rejects(service.action('check'));
    else{
      const checked=await service.action('check');
      assert.equal(checked.latest.compatible,kind==='broken');
      await assert.rejects(service.action('install',checked.latest.sha));
    }
    assert.equal(service.app.version,meta.version);
    assert.equal(readState(dir).active.id,'base');
  }
  const {service}=await setup(t,{},true);
  await assert.rejects(service.action('check'),/停用/);
});
