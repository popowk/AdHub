import test from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store.mjs';
import { parseRows,template } from '../public/import.js';

const day='2026-03-10',account='9007199254740993',objectId='001';
const selection={platform:'local',level:'plan'};
const row=(changes={})=>({day,account,objectId,...selection,name:'门店',cost:190,impressions:500,clicks:28,conversions:4,...changes});
const zero={leads:0,qualified:0,pending:0,quoted:0,won:0};
const won={leads:4,qualified:3,pending:1,quoted:2,won:1};
const setup=t=>{const db=openStore(':memory:',false);t.after(()=>db.close());return db};
const totals=(db,scope={})=>db.review({...selection,account,start:day,end:day,...scope}).totals;

test('daily templates reject duplicate aliases and contradictory source columns before uploading',()=>{
  const [head]=template('plan',false),line=[day,account,objectId,'门店',190,500,28,4,4,3,1,2,1];
  const parse=(names,values,settings=selection)=>parseRows([['报表'],[...head,...names],[...line,...values]],settings);
  const [parsed]=parse(['数据空间','投放平台','层级','电话'],['live','巨量本地推','计划','PRIVATE']);
  assert.equal(parsed.account,account);assert.equal(parsed.objectId,objectId);
  assert(!JSON.stringify(parsed).includes('PRIVATE'));
  for(const alias of ['日期','统计日期','推广ID','advertiser_id','平台转化','花费','won']){
    assert.throws(()=>parse([alias],['other']),/重复/);
  }
  assert.throws(()=>parse(['数据空间'],['demo']),/第 3 行.*演示/);
  assert.throws(()=>parse(['平台'],['巨量营销']),/平台.*不一致/);
  assert.throws(()=>parse(['level'],['material']),/层级.*不一致/);
  assert.throws(()=>parse([],[],{...selection,account:'02'}),/账户 ID.*不一致/);
  const [material]=template('material',false);
  const [r]=parseRows([[...material,'平台','层级'],[...line.slice(0,8),'园区','实拍','','','','','','ad','视频素材']],
    {platform:'ad',level:'material'});
  assert.equal(r.scene,'园区');assert.equal(r.opening,'实拍');assert.equal(r.leads,'');
});

test('daily revisions retain confirmed CRM by default, accept new feedback, and scope conflicts by day and source',t=>{
  const db=setup(t);
  db.importRows([row(won),row({objectId:'002'}),row({objectId:'003',...zero}),row({objectId:'004',...won})]);
  const rows=[row({cost:300,...zero}),row({objectId:'002',...won}),row({objectId:'003',...zero}),
    row({objectId:'004'}),row({level:'material',...zero}),row({platform:'ad',...zero}),
    row({account:'2',...zero}),row({day:'2026-03-11',...zero})];
  const request={rows,space:'live',source:'XLSX'};
  const {counts,items,snapshot}=db.daily.preview(request);
  assert.deepEqual(counts,{created:4,updated:4,crmConflict:1});
  assert.equal(items.length,1);assert.equal(items[0].objectId,objectId);
  assert.deepEqual(items[0].before,won);assert.deepEqual(items[0].after,zero);
  assert.equal(db.batches('live').length,1);
  const saved=db.daily.apply({...request,snapshot});
  assert.equal(saved.preservedCRM,1);assert.equal(saved.created,4);assert.equal(saved.updated,4);
  assert.equal(totals(db).won,3);assert.equal(totals(db).cost,870);
  assert.equal(totals(db,{platform:'ad'}).won,0);
  assert.equal(rows[0].won,0);
  const replace={...request,snapshot:db.daily.preview(request).snapshot,replaceCRM:true};
  assert.equal(db.daily.apply(replace).preservedCRM,0);
  assert.equal(totals(db).won,2);assert.equal(totals(db,{objectId}).won,0);
  assert.equal(db.daily.preview(request).counts.crmConflict,0);
});

test('daily preview caps samples without dropping conflicts or missing stale rows outside the sample',t=>{
  const db=setup(t);
  const rows=Array.from({length:12},(_,i)=>row({objectId:String(i+1),...zero}));
  db.importRows(rows);
  const request={rows:rows.map(r=>({...r,...won,cost:200}))};
  const {items,snapshot,counts}=db.daily.preview(request);
  assert.equal(counts.crmConflict,12);assert.equal(items.length,10);
  assert.equal(db.daily.apply({...request,snapshot,replaceCRM:false}).preservedCRM,12);
  assert.equal(totals(db).won,0);assert.equal(totals(db).cost,2400);
  const replacement={...request,snapshot:db.daily.preview(request).snapshot,replaceCRM:true};
  db.importRows([{...rows.at(-1),leads:1,pending:1}],'CRM',true);
  assert.throws(()=>db.daily.apply(replacement),/重新预览/);
  assert.equal(totals(db).pending,1);assert.equal(totals(db).won,0);
  assert.equal(db.batches('live').length,3);
});

test('daily writes bind file, source, metrics and imported labels to the preview and reject invalid batches',t=>{
  const db=setup(t),rows=[row({level:'material',scene:'园区',...won})];
  const view=db.daily.preview({rows});
  const request={rows,snapshot:view.snapshot};
  for(const changes of [{snapshot:null},{source:'XLSX'},{rows:[{...rows[0],cost:2}]},{rows:[{...rows[0],...zero}]}]){
    assert.throws(()=>db.daily.apply({...request,...changes}),/重新预览/);
  }
  assert.throws(()=>db.daily.apply({...request,replaceCRM:'true'}),/覆盖/);
  assert.throws(()=>db.daily.preview({rows,space:'demo'}),/正式/);
  assert.throws(()=>db.daily.preview({rows:[row({space:'demo'})]}),/正式/);
  assert.throws(()=>db.daily.preview({rows,source:'CRM'}),/来源/);
  assert.throws(()=>db.daily.preview({rows:[...rows,...rows]}),/第 2 条.*重复/);
  assert.throws(()=>db.daily.preview({rows:[...rows,row({leads:4})]}),/第 2 条.*五项/);
  assert.throws(()=>db.daily.preview({rows:[...rows,{...rows[0],day:'2026-03-11',scene:'商店'}]}),/标签不一致/);
  assert.equal(db.batches('live').length,0);
  db.daily.apply(request);
  const next={rows,snapshot:db.daily.preview({rows}).snapshot};
  db.setTags({...rows[0],space:'live',scene:'商店'});
  assert.throws(()=>db.daily.apply(next),/重新预览/);
  const renewed={rows,snapshot:db.daily.preview({rows}).snapshot};
  db.importRows([{...rows[0],cost:100,scene:'商店'}]);
  assert.throws(()=>db.daily.apply(renewed),/重新预览/);
  assert.equal(totals(db,{level:'material'}).cost,100);
});
