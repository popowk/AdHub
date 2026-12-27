import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {requireNode26,launchSettings,webSettings} from '../runtime.mjs';
import {validateAccess} from '../src/web.mjs';
import meta from '../package.json' with {type:'json'};

test('only stable Node 26.x can launch AdHub',()=>{
  assert.equal(meta.engines.node,'26.x');
  for(const v of ['26.0.0','26.12.1'])assert.doesNotThrow(()=>requireNode26(v));
  for(const v of ['24.24.0','25.0.1','26.0.0-rc.1','27.0.0','260.0.0'])
    assert.throws(()=>requireNode26(v),/Node.js 26/);
});

test('panel uses the installed root, preserves inherited values and resolves one data directory for both entry points',t=>{
  const dir=mkdtempSync(join(tmpdir(),'AdHub project '));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  assert.equal(launchSettings(dir,{}).dbPath,join(dir,'data','adhub.sqlite'));
  writeFileSync(join(dir,'.env'),[
    'ADHUB_DATA_DIR="./private files"','ADHUB_ORIGIN=https://ads.example.test:8443/',
    'ADHUB_PASSWORD="test password #123"','PORT=8787','NODE_OPTIONS=--invalid','PATH=/bad-bin'
  ].join('\n'));
  const env={PORT:'18676'};
  assert.deepEqual(launchSettings(dir,env),{
    dataDir:join(dir,'private files'),updateDir:join(dir,'private files/updates'),dbPath:join(dir,'private files/adhub.sqlite')
  });
  const config=webSettings(env);
  assert.equal(config.port,18676);
  assert.equal(config.address,'https://ads.example.test:8443');
  assert.equal(config.host,'127.0.0.1');
  assert.equal(validateAccess(config,env).local,false);
  assert.equal(env.ADHUB_PASSWORD,'test password #123');
  assert.equal(env.NODE_OPTIONS,undefined);
  assert.equal(env.PATH,undefined);
  const other={ADHUB_DB:'previous/app.sqlite',ADHUB_PASSWORD:'panel priority'};
  assert.equal(launchSettings(dir,other).dbPath,join(dir,'previous/app.sqlite'));
  assert.equal(other.ADHUB_PASSWORD,'panel priority');
  assert.equal(launchSettings(dir,{ADHUB_DB:':memory:'}).dbPath,':memory:');
  rmSync(join(dir,'.env'));mkdirSync(join(dir,'.env'));
  assert.throws(()=>launchSettings(dir,{}),/无法读取/);
});

test('validate the proxy origin, port and credentials before creating application data',()=>{
  assert.equal(webSettings({}).port,8787);
  assert.equal(webSettings({PORT:'9000'}).port,9000);
  assert.equal(webSettings({PORT:'9000',ADHUB_PORT:'8888'}).port,8888);
  for(const PORT of ['-1','0','1.5','65536','8787abc','0x21'])assert.throws(()=>webSettings({PORT}),/端口/);
  for(const ADHUB_ORIGIN of ['ads.test','ftp://ads.test','https://ads.test/path','https://key:secret@ads.test','http://ads.test?arg=1','http://ads.test#fragment'])
    assert.throws(()=>webSettings({ADHUB_ORIGIN}),/ADHUB_ORIGIN/);
  assert.throws(()=>validateAccess(webSettings({ADHUB_HOST:'0.0.0.0'}),{}),/ADHUB_ORIGIN/);
  const config=webSettings({ADHUB_ORIGIN:'https://example.test'});
  assert.throws(()=>validateAccess(config,{}),/ADHUB_PASSWORD/);
  assert.throws(()=>validateAccess(config,{ADHUB_PASSWORD:'safe password',ADHUB_MCP_TOKEN:'short'}),/ADHUB_MCP_TOKEN/);
  assert.equal(validateAccess(webSettings({}),{}).local,true);
});
