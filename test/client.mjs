// Integration-only dependencies. Keep runtime installations dependency-free.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import assert from 'node:assert/strict';

export async function checkClients(db,origin,token){
  const app={name:'adhub-integration',version:'1.0.0'};
  const local=new Client(app),remote=new Client(app);
  try {
    await local.connect(new StdioClientTransport({
      command:process.execPath,args:['mcp.mjs'],env:{ADHUB_DB:db}
    }));
    await remote.connect(new StreamableHTTPClientTransport(new URL('/mcp',origin),{
      requestInit:{headers:{Authorization:'Bearer '+token}}
    }));
    for(const c of [local,remote]){
      const {tools}=await c.listTools();
      assert.deepEqual(tools.map(x=>x.name).sort(),['get_assets','get_catalog','get_experiments','get_insights','get_review','list_review_tasks','list_suggestions','submit_suggestions']);
    }
    const read=async(c,name,args={})=>{
      const response=await c.callTool({name,arguments:args});
      assert(!response.isError,response.content[0].text);
      assert.deepEqual(JSON.parse(response.content[0].text),response.structuredContent);
      return response.structuredContent;
    };
    const experiment=(await read(local,'get_experiments',{space:'demo'})).items.find(x=>x.spec.title==='工程商获客 · 开场对比');
    assert(experiment);
    const file=(await read(remote,'get_assets',{space:'demo',id:experiment.spec.a.creative.id})).items[0];
    assert(file.script&&!file.media);
    const review=await read(remote,'get_review',experiment.query);
    const linked=await read(local,'submit_suggestions',{source:'MCP SDK',query:review.query,snapshot:review.snapshot,
      experimentId:experiment.id,experimentSnapshot:experiment.snapshot,suggestions:[{target:experiment.spec.a.key,priority:'low',title:'继续观察开场',
        action:'延长对照观察时间。',evidence:'演示实验记录',verify:'复核成本'}]});
    assert((await read(remote,'get_experiments',{space:'demo',id:experiment.id})).items[0].suggestions.some(s=>s.id===linked.receipts[0].id));
    const catalog=await read(remote,'get_catalog');
    assert.equal(catalog.accounts.length,1);
    const {query,snapshot,objects}=await read(local,'get_review',{level:'material'});
    assert.equal(objects[0].objectId,'9007199254740993');
    assert.equal(objects[0].qualified,3);
    const signals=await read(remote,'get_insights',{section:'materials'});
    assert.equal(signals.items[0].objectId,objects[0].objectId);
    assert.equal(signals.snapshot,snapshot);
    assert.deepEqual(await read(local,'get_insights',{section:'materials'}),signals);
    const params={source:'MCP SDK',query,snapshot,suggestions:[{
      target:objects[0].key,priority:'medium',title:'回访已齐，继续观察',
      evidence:'样本只有 3 条。',action:'继续收集样本。',verify:'复查有效项目成本。',days:3
    }]};
    const first=(await read(local,'submit_suggestions',params)).receipts[0];
    assert.equal(first.duplicate,false);
    const second=(await read(remote,'submit_suggestions',params)).receipts[0];
    assert.equal(second.duplicate,true);
    assert.equal(first.id,second.id);
    const {items}=await read(remote,'list_suggestions',{status:'new'});
    assert.equal(items.length,1);
    assert.equal(items[0].id,first.id);
    console.log('Passed: MCP SDK clients, STDIO and Streamable HTTP, shared data, retry deduplication');
  } finally {
    await Promise.allSettled([local.close(),remote.close()]);
  }
}
