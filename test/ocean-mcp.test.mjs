import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,statSync,unlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openStore} from '../src/store.mjs';
import {createAuth} from '../src/auth.mjs';
import {automation} from '../src/automation.mjs';
import {parseConnection,oceanClient} from '../src/ocean-mcp.mjs';
import {parseAPI} from '../src/ocean.mjs';

const config={url:'https://open.oceanengine.com/test/mcp?key=private-query',headers:{Authorization:'Bearer private-header'}};
const connection={op:'connect',platforms:['ad'],config:JSON.stringify({mcpServers:{test:config}})};
const account='9199123456789123456';
const address='https://ads.example.test';
function upstream({local=false,failed=false}={}){
  const calls=[],messages=[];
  let closed=0;
  const request=async(url,opts)=>{
    assert.equal(url,config.url);
    assert.equal(opts.headers.authorization,'Bearer private-header');
    assert.equal(opts.redirect,'error');
    assert.equal(opts.credentials,'omit');
    if(opts.method==='DELETE'){closed++;return new Response(null,{status:204})}
    const {id,method,params}=parseAPI(opts.body);
    calls.push(method);
    const reply=result=>({jsonrpc:'2.0',id,result});
    if(method==='initialize')return Response.json(reply({protocolVersion:'2025-06-18',capabilities:{tools:{}}}),
      {headers:{'Mcp-Session-Id':'secret-session'}});
    assert.equal(opts.headers['mcp-session-id'],'secret-session');
    assert.equal(opts.headers['mcp-protocol-version'],'2025-06-18');
    if(method==='notifications/initialized')return new Response(null,{status:202});
    if(method==='tools/list'){
      if(!params.cursor)return Response.json(reply({tools:[{name:'oauth2_advertiser_get'},{name:'update_budget'}],nextCursor:'two'}));
      assert.equal(params.cursor,'two');
      const tool={name:'report_custom_get_v3',inputSchema:{properties:{advertiser_id:{type:'integer'},filters:{type:'string'}}}};
      const result=reply({tools:local?[{name:'local_report_material_get_v3'}]:[tool]});
      const data=': heartbeat\r\n\r\ndata: {"jsonrpc":"2.0","method":"ping"}\r\n\r\ndata: '+JSON.stringify(result)+'\r\n\r\n';
      return new Response(data,{headers:{'content-type':'text/event-stream; charset=utf-8'}});
    }
    assert.equal(method,'tools/call');
    messages.push(params);
    if(failed)return Response.json(reply({isError:true,content:[{type:'text',text:'private-header private-query'}]}));
    if(params.name==='oauth2_advertiser_get')return Response.json(reply({content:[{type:'text',
      text:'{"code":0,"data":{"list":[{"account_id":'+account+',"account_type":"ADVERTISER","account_name":"测试"}]}}'}]}));
    if(local)return Response.json(reply({structuredContent:{material_list:[{material_id:'99',material_name:'素材',stat_time_day:'2026-12-22',
      stat_cost:40,show_cnt:300,click_cnt:18,convert_cnt:2}]}}));
    assert.equal(params.name,'report_custom_get_v3');
    assert.equal(params.arguments.filters,'[]');
    assert(opts.body.includes('"advertiser_id":'+account));
    const row={dimensions:{stat_time_day:'2026-12-22',cdp_promotion_id:JSON.rawJSON('9900223344556677889'),cdp_promotion_name:'计划'},
      metrics:{stat_cost:120,show_cnt:1000,click_cnt:80,convert_cnt:3}};
    return Response.json(reply({structuredContent:{code:0,data:{rows:[row],page_info:{total_page:1,total_number:1}}}}));
  };
  return {calls,messages,request,closed:()=>closed};
}
test('upstream accepts a single official HTTP client config, never an arbitrary URL, login page, command, cookie or Host',()=>{
  assert.equal(parseConnection(connection.config).url,config.url);
  for(const u of ['file:///mcp','https://127.0.0.1/mcp','http://api.oceanengine.com/mcp','https://api.oceanengine.com:8080/mcp',
    'https://ad.oceanengine.com/login','https://api.oceanengine.com.invalid/mcp','https://api.oceanengine.com@invalid.test/mcp',
    'https://open.oceanengine.com/mcp?app_id=1'])assert.throws(()=>parseConnection(u));
  for(const item of [{...config,command:'node'}, {mcpServers:{a:config,b:config}},...['Cookie','Host','Origin','X-Forwarded-For'].map(k=>({...config,headers:{[k]:'private'}}))])
    assert.throws(()=>parseConnection(JSON.stringify(item)),e=>!e.message.includes('private'));
});
test('official report connection is sealed on disk, survives reopening and serves precise account and report IDs',async t=>{
  const folder=mkdtempSync(join(tmpdir(),'adhub-ocean-')),dbPath=join(folder,'adhub.sqlite');
  const upstreamAPI=upstream(),settings={address,env:{},dbPath,request:upstreamAPI.request};
  let store=openStore(dbPath,false),auth=createAuth(store,settings);
  t.after(()=>{store.close();rmSync(folder,{recursive:true,force:true})});
  const state=await auth.changeSource(connection);
  assert(state.ad&&!state.local&&state.supports.accounts);
  assert(!/private|Bearer|secret-session|oceanengine/.test(JSON.stringify(state)+store.readOceanMcp()));
  assert.equal(statSync(dbPath+'.ocean-key').mode&0o077,0);
  store.close();store=openStore(dbPath,false);auth=createAuth(store,settings);
  assert(auth.canUse('ad')&&!auth.canUse('local'));
  const work=automation(store,auth);
  const {items}=await work.accounts({op:'discover',platform:'ad'});
  assert.deepEqual(items,[{account,platform:'ad',alias:'测试'}]);
  const q={account,platform:'ad',level:'plan',start:'2026-12-22',end:'2026-12-22'};
  const result=await work.sync(q);
  assert.equal(result.records,1);
  const review=store.review({...q,space:'live'});
  assert.equal(review.objects[0].objectId,'9900223344556677889');
  assert.equal(review.objects[0].cost,120);
  assert.equal(upstreamAPI.closed(),3);
  await assert.rejects(auth.changeSource({...connection,platforms:['local']}),/本地推/);
  assert(auth.canUse('ad')&&!auth.canUse('local'));
  await auth.changeSource({op:'test'});
  unlinkSync(dbPath+'.ocean-key');
  auth=createAuth(store,settings);
  assert(auth.source().problem&&!auth.canUse('ad'));
  await auth.changeSource({op:'disconnect'});
  assert.equal(store.readOceanMcp(),undefined);
  work.close();
});
test('report tools are allowlisted and upstream errors are not relayed',async()=>{
  const upstreamAPI=upstream({failed:true});
  const reader=await oceanClient(parseConnection(connection.config),upstreamAPI.request);
  await assert.rejects(reader.read('update_budget',{}),/未开放/);
  assert.equal(upstreamAPI.messages.length,0);
  await assert.rejects(reader.read('report/custom/get/',{}),e=>e.message.includes('巨量 MCP')&&!e.message.includes('private'));
  await reader.close();
  assert.equal(upstreamAPI.closed(),1);
});
test('local MCP sync uses only advertised report levels and prevents connection changes after logout',async t=>{
  const api=upstream({local:true}),store=openStore(':memory:',false);
  const auth=createAuth(store,{address,env:{},request:api.request});
  const input={...connection,platforms:['local']};
  let checks=0;
  await assert.rejects(auth.changeSource(input,()=>++checks===1),/会话/);
  assert(!auth.source().stored);
  const state=await auth.changeSource(input);
  assert(state.local&&state.supports.localMaterial&&!state.supports.localPlan&&!state.ad);
  const work=automation(store,auth);
  t.after(()=>{work.close();store.close()});
  const query={account:'11',platform:'local',start:'2026-12-22',end:'2026-12-22'};
  await assert.rejects(work.sync({...query,level:'plan'}),/未开放/);
  const result=await work.sync({...query,level:'material'});
  assert.equal(result.records,1);
  assert.deepEqual(api.messages.map(v=>v.name),['local_report_material_get_v3']);
  await auth.changeSource({op:'disconnect'});
  assert.equal(auth.canUse('local'),false);
});
test('fixed token priority, insecure sites, remote errors and unsupported protocols fail safely',async t=>{
  const store=openStore(':memory:',false);
  t.after(()=>store.close());
  const fixed=createAuth(store,{address,env:{ADHUB_AD_TOKEN:'fixed'}});
  await assert.rejects(fixed.changeSource(connection),/固定令牌/);
  assert.equal(await fixed.token('ad'),'fixed');
  const insecure=createAuth(store,{address:'http://public.example',env:{}});
  await assert.rejects(insecure.changeSource(connection),/HTTPS/);
  for(const request of [async()=>{throw Error('private-query')},async()=>new Response('private-query',{status:403}),
    async()=>Response.json({jsonrpc:'2.0',id:1,result:{protocolVersion:'invalid'}})]){
    const auth=createAuth(store,{address,env:{},request});
    await assert.rejects(auth.changeSource(connection),e=>!e.message.includes('private'));
    assert(!auth.source().stored);
  }
});
