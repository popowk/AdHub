import test from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store.mjs';
import { getReport } from '../src/ocean.mjs';
import { rpc } from '../src/protocol.mjs';
import { csv,parseRows } from '../public/import.js';

const record=(props={})=>({platform:'local',account:'10001',level:'plan',day:'2026-03-01',objectId:'9007199254740993',
  name:'测试计划',cost:'123.45',impressions:1000,clicks:50,conversions:5,...props});
const crm={leads:4,qualified:2,pending:1,quoted:1,won:0};
const store=()=>openStore(':memory:',false);
const call=(db,name,args={})=>rpc(db,{jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}}).result;

test('platforms and levels stay distinct; ratios use totals and dates are inclusive',()=>{
  const db=store();
  db.importRows([record(crm),record({platform:'ad',cost:'76.55',impressions:9000,clicks:150,conversions:3,...crm}),
    record({day:'2026-02-28'}),record({level:'material',cost:'1000'})]);
  const x=db.review({start:'2026-03-01',end:'2026-03-01'});
  assert.equal(x.totals.cost,200);
  assert.equal(x.totals.ctr,2);
  assert.equal(x.totals.cpa,25);
  assert.equal(x.totals.projectCost,50);
  assert.equal(x.totals.provisional,true);
  assert.equal(x.totals.qualifiedRate,50);
  assert.equal(x.objects.length,2);
  assert.equal(x.previous.cost,123.45);
  assert.equal(x.daily[0].ad.cost,76.55);
  assert.equal(x.byPlatform.ad.totals.cost,76.55);
  assert.equal(x.byPlatform.local.previous.cost,123.45);
  assert.equal(db.review({level:'material'}).totals.cost,1000);
  assert.equal(db.review({platform:'ad'}).totals.qualified,2);
  assert.throws(()=>db.review({account:'10001'}));
  db.close();
});

test('same-day refresh preserves feedback and rejects duplicate or incomplete batches atomically',()=>{
  const db=store();
  const r=record();
  db.importRows([r]);
  assert.equal(db.review().totals.leads,null);
  assert.equal(db.review().totals.projectCost,null);
  db.importRows([{...r,...crm}],'CRM',true);
  assert.equal(db.importRows([{...r,cost:'250.00'}]).updated,1);
  assert.equal(db.review().totals.projectCost,125);
  assert.throws(()=>db.importRows([r,r]),/重复/);
  assert.equal(db.review().totals.cost,250);
  assert.throws(()=>db.importRows([r,{...r,day:'2026-02-31'}]));
  assert.throws(()=>db.importRows([{...r,...crm,qualified:6}]));
  assert.throws(()=>db.importRows([{...r,objectId:'2',...crm}],'CRM',true));
  assert.throws(()=>db.importRows([{...r,objectId:9007199254740993}]));
  assert.throws(()=>db.importRows([{...r,account:'1.28E+16'}]));
  db.importRows([record({account:'20002'})]);
  const view=db.review();
  assert.equal(view.totals.cost,373.45);assert.equal(view.totals.projectCost,null);
  assert.equal(view.totals.crmRows,1);assert.equal(view.objects.length,2);
  assert.equal(db.batches('live').length,4);
  db.close();
});

test('CSV: quoted cells, normalized headers, Excel dates, template columns and CRM feedback',()=>{
  const opts={platform:'ad',level:'material',account:'101'};
  const input='日期,素材ID,素材名称,消耗（元）,展示次数,点击数,转化数\r\n2026/3/1,9007199254740993,"A,""B""","1,002.50",13000,90,3\r\n合计,,,,,,';
  const rows=parseRows(csv(input),opts);
  assert.deepEqual(rows,[{...opts,objectId:'9007199254740993',day:'2026-03-01',name:'A,"B"',cost:'1002.50',impressions:'13000',clicks:'90',conversions:'3'}]);
  const db=store();db.importRows(rows);
  const second='日期\t素材ID\t去重留资\t有效项目\t待核实\t已报价\t已成交\n20260301\t9007199254740993\t3\t2\t1\t1\t0';
  db.importRows(parseRows(csv(second),{...opts,crmOnly:true}),'CRM',true);
  assert.equal(db.review({level:'material'}).totals.projectCost,501.25);
  assert.throws(()=>parseRows(csv(input),{...opts,level:'plan'}),/计划ID/);
  assert.throws(()=>parseRows(csv(input.replace('素材ID','视频ID')),opts),/素材ID/);
  assert.equal(parseRows(csv(input.replace('2026/3/1','46023')),opts)[0].day,'2026-01-01');
  db.close();
});

test('MCP store isolates simulated rows, scopes suggestions to a snapshot and records decisions',()=>{
  const db=openStore(':memory:');
  assert.equal(call(db,'get_catalog').structuredContent.accounts.length,0);
  assert(call(db,'get_catalog',{space:'demo'}).isError);
  assert.equal(db.list().total,0);
  assert.throws(()=>db.list('demo'),/空间/);
  db.importRows([record({phone:'do-not-send',access_token:'do-not-send',...crm})]);
  const read=call(db,'get_review');
  assert(!JSON.stringify(read).includes('do-not-send'));
  const {query,snapshot,objects}=read.structuredContent;
  const item={title:'测试',priority:'high',target:objects[0].key,evidence:'转化 5 次',action:'补回访',verify:'复核成本'};
  const args={query,snapshot,source:'测试客户端',suggestions:[item]};
  const submit=(changes={})=>call(db,'submit_suggestions',{...args,...changes});
  assert.equal(submit({suggestions:[item,{...item,target:'ad/2/3'}]}).isError,true);
  assert.equal(db.list().total,0);
  assert.equal(submit().structuredContent.receipts[0].duplicate,false);
  assert.equal(submit().structuredContent.receipts[0].duplicate,true);
  assert.equal(db.list().total,1);
  const id=db.list().items[0].id;
  assert.throws(()=>db.decide({id,space:'demo',expected:'new',status:'accepted'}));
  db.decide({id,expected:'new',status:'accepted',note:'private-note'});
  assert.throws(()=>db.decide({id,expected:'new',status:'dismissed'}));
  const listed=call(db,'list_suggestions');
  assert(!JSON.stringify(listed).includes('private-note'));
  assert.equal(listed.structuredContent.items[0].status,'accepted');
  db.importRows([record({cost:'888'})]);
  assert.equal(submit().isError,true);
  assert.equal(submit({apply:true}).isError,true);
  assert.equal(call(db,'get_review',{limit:0}).isError,true);
  assert.equal(rpc(db,{jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'update_budget'}}).error.code,-32602);
  db.close();
});

test('official report adapters page through both shapes without rounding int64 IDs',async()=>{
  const p={platform:'local',level:'plan',start:'2026-03-01',end:'2026-03-01',account:'201'};
  const request=async (url,opts)=>{
    assert.equal(opts.headers['Access-Token'],'test');
    assert.equal(url.hostname,'api.oceanengine.com');
    assert(!url.href.includes('test'));
    const page=url.searchParams.get('page');
    const json=JSON.stringify({code:0,data:{promotion_list:[{promotion_id:'LONG',stat_time_day:'2026-03-01',
      stat_cost:150.01,show_cnt:500,click_cnt:15,convert_cnt:2}],page_info:{total_page:2,total_number:2}}});
    return new Response(json.replace('"LONG"','900719925474099'+page));
  };
  const rows=await getReport(p,'test',request);assert.deepEqual(rows.map(r=>r.objectId),['9007199254740991','9007199254740992']);
  const ad=await getReport({...p,platform:'ad',level:'material'},'test',async url=>{
    assert.equal(url.searchParams.get('data_topic'),'MATERIAL_DATA');
    return Response.json({code:0,data:{rows:[{dimensions:{material_id:'9007199254740993',stat_time_day:'2026-03-01 00:00:00'},
      metrics:{stat_cost:'23.30',show_cnt:'423',click_cnt:'10',convert_cnt:'1'}}]}});
  });
  assert.equal(ad[0].objectId,'9007199254740993');
  await assert.rejects(()=>getReport(p,'test',async()=>Response.json({code:40001})),/40001/);
  await assert.rejects(()=>getReport(p,'test',async()=>Response.json({code:0,data:{promotion_list:[]}})),/没有数据/);
});

test('applied suggestions expose scoped follow-up dates and metrics, revocation clears the window',()=>{
  const db=store();
  db.importRows([record(crm),record({platform:'ad',cost:70})]);
  const {query,snapshot}=call(db,'get_review').structuredContent;
  const suggestion={title:'复查项目成本',priority:'medium',target:'local/10001/9007199254740993',
    evidence:'有待核实留资',action:'补回访',verify:'三天后回看',days:3};
  const {id}=db.submit({source:'client',query,snapshot,suggestions:[suggestion]})[0];
  const decide=(expected,status)=>db.decide({id,space:'live',expected,status,note:'private internal note'});
  decide('new','accepted');decide('accepted','applied');
  const read=()=>call(db,'list_suggestions').structuredContent.items[0];
  const item=read(),day=new Date(Date.parse(item.appliedAt)+8*3600000);
  assert(!JSON.stringify(item).includes('private internal note'));
  assert.equal(item.baseline.cost,123.45);
  const when=i=>new Date(day.getTime()+i*86400000).toISOString().slice(0,10);
  assert.deepEqual(item.observationQuery,{space:'live',level:'plan',start:when(1),end:when(3),
    account:'10001',platform:'local',objectId:'9007199254740993'});
  db.importRows([record({day:when(1),cost:50}),record({day:when(1),platform:'ad',cost:101})]);
  assert.equal(call(db,'get_review',item.observationQuery).structuredContent.totals.cost,50);
  decide('applied','accepted');
  assert.equal(read().observationQuery,undefined);
  db.close();
});
