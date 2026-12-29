import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createFixture} from './fixtures.mjs';

test('stdio exchanges JSON-RPC with independently open Web database',t=>{
  const folder=mkdtempSync(join(tmpdir(),'adhub-'));
  const dbPath=join(folder,'test.sqlite'),db=createFixture(dbPath);
  t.after(()=>{db.close();rmSync(folder,{force:true,recursive:true})});
  function request(lines){
    const v=spawnSync(process.execPath,['mcp.mjs'],{
      env:{...process.env,ADHUB_DB:dbPath},encoding:'utf-8',
      input:lines.map(l=>JSON.stringify({jsonrpc:'2.0',...l})).join('\n')+'\n'
    });
    assert.equal(v.status,0,v.stderr);
    return v.stdout.trim().split('\n').map(s=>JSON.parse(s));
  }
  const [legacy,list,view,discovery]=request([
    {method:'initialize',id:1,params:{protocolVersion:'2025-11-25'}},
    {method:'notifications/initialized'},
    {method:'tools/list',id:2},
    {method:'tools/call',id:3,params:{name:'get_review',arguments:{space:'live',limit:2}}},
    {method:'server/discover',id:4}
  ]);
  assert.equal(legacy.result.protocolVersion,'2025-11-25');
  assert.equal(list.result.tools.length,19);
  assert(discovery.result.supportedVersions.includes('2026-07-28'));
  const {query,snapshot,objects}=view.result.structuredContent;
  assert.equal(objects.length,2);
  const [r]=request([{method:'tools/call',id:5,params:{name:'submit_suggestions',arguments:{source:'CI',query,snapshot,
    suggestions:[{priority:'low',title:'验证回传',target:objects[0].key,evidence:'复核样本',action:'继续观察',verify:'七日后复核'}]}}}]);
  assert(!r.result.isError);
  assert.equal(db.list('live').items[0].title,'验证回传');
  assert.equal(db.last('live').transport,'stdio');
  assert.equal(db.list('live').total,5);
});
