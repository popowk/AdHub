import test from 'node:test';
import assert from 'node:assert/strict';
import {dayNow,shift} from '../src/domain.mjs';
import {openStore} from '../src/store.mjs';
import {rpc} from '../src/protocol.mjs';

const today=dayNow(),week=shift(today,-7),yesterday=shift(today,-1);
const scope={space:'live',platform:'ad',level:'material',account:'711',start:week,end:week};
const row=(extra={})=>({platform:'ad',level:'material',account:'711',day:week,objectId:'001',
  name:'车牌识别',cost:600,impressions:10000,clicks:90,conversions:22,
  leads:12,qualified:10,pending:0,quoted:8,won:4,...extra});
function setup(t,records){
  const store=openStore(':memory:',false);
  t.after(()=>store.close());
  store.importRows(records);
  return store;
}
function invoke(store,name,args){
  const result=rpc(store,{id:1,jsonrpc:'2.0',method:'tools/call',params:{name,arguments:args}}).result;
  assert(!result.isError,result.content[0].text);
  return result.structuredContent;
}

test('sales aggregation weights actual volumes, permits overlapping stages and separates platforms, accounts and levels',t=>{
  const db=setup(t,[row(),row({name:'工业园',objectId:'002',cost:400,leads:6,qualified:5,quoted:0,won:1}),
    row({platform:'local'}),row({level:'plan'}),row({account:'712'})]);
  const v=invoke(db,'get_sales_review',{...scope,limit:1});
  assert.equal(v.total,2);
  assert.equal(v.items.length,1);
  assert.equal(v.items[0].key,'ad/711/001');
  assert.equal(v.totals.quoteRate,53.33);
  assert.equal(v.totals.winRate,33.33);
  assert.equal(v.totals.quoteCost,125);
  assert.equal(v.totals.winCost,200);
  assert.equal(v.totals.comparable,true);
  const second=invoke(db,'get_sales_review',{...scope,offset:1}).items[0];
  assert.equal(second.quoteCost,null);
  assert.equal(second.quoteRate,0);
  assert.equal(second.winCost,400);
  const all=db.sales({level:'material',start:week,end:week});
  assert.equal(all.total,4);
  assert.equal(all.byPlatform.local.cost,600);
  assert.equal(all.byPlatform.ad.cost,1600);
  assert.equal(db.sales({...scope,level:'plan'}).total,1);
  assert.equal(db.sales({...scope,objectId:'002'}).totals.won,1);
  assert.throws(()=>db.sales({...scope,space:'demo'}),/空间/);
});

test('minimum age uses an inclusive Beijing cutoff, excludes recent spend and pins the effective review',t=>{
  const db=setup(t,[row(),row({day:shift(week,1),cost:0.01}),row({day:yesterday,cost:599.98})]);
  const q={...scope,end:today,minAgeDays:7};
  const result=invoke(db,'get_sales_review',q);
  assert.deepEqual(result.query,scope);
  assert.equal(result.snapshot,db.review(scope).snapshot);
  assert.equal(result.totals.cost,600);
  assert.deepEqual(result.excluded,{rowCount:2,cost:599.99});
  const empty=db.sales({...q,minAgeDays:8});
  assert.equal(empty.snapshot,null);
  assert.equal(empty.query,null);
  assert.equal(empty.total,0);
  assert.equal(empty.excluded.cost,1199.99);
  for(const minAgeDays of [-1,1.5,91,'3 weeks'])assert.throws(()=>db.sales({...q,minAgeDays}));
  const {query,snapshot}=result;
  invoke(db,'submit_suggestions',{source:'Codex',query,snapshot,suggestions:[{
    priority:'low',title:'成交成本复盘',action:'核对线索',evidence:'已成交 4 个',verify:'确认报价变化',target:result.items[0].key
  }]});
  db.importRows([row({day:yesterday,won:5})]);
  assert.equal(db.list().items[0].stale,false);
  db.importRows([row({won:5})]);
  assert.equal(db.list().items[0].stale,true);
  assert.equal(db.review(scope,true,true).pendingIdeas[0].stale,true);
  assert.equal(db.sales(q).totals.winCost,120);
});

test('unknown, pending, no projects, incomplete days and immature cohorts stay distinct',t=>{
  const db=setup(t,[row(),row({objectId:'002',leads:null,qualified:null,pending:null,quoted:null,won:null}),
    row({objectId:'003',pending:2}),row({objectId:'004',qualified:0,quoted:0,won:0}),row({day:today})]);
  const v=db.sales(scope);
  assert.equal(v.totals.winCost,null);
  assert.equal(v.totals.winRate,null);
  assert.equal(v.totals.won,8);
  const [ok,unknown,pending,zero]=v.items;
  assert.equal(ok.winRate,40);
  assert.equal(unknown.won,null);
  assert.equal(unknown.complete,false);
  assert.equal(pending.won,4);
  assert.equal(pending.winRate,null);
  assert.equal(zero.won,0);
  assert.equal(zero.winRate,null);
  assert.equal(zero.smallSample,true);
  assert.equal(zero.comparable,false);
  assert.equal(db.sales({...scope,end:yesterday}).items[0].winCost,null);
  assert.equal(db.sales({...scope,start:today,end:today}).totals.complete,false);
  db.importRows([row({objectId:'005',cost:100,won:0})]);
  const small=db.sales({...scope,objectId:'005'}).totals;
  assert.equal(small.smallSample,true);
  assert.equal(small.winRate,0);
  assert.equal(small.winCost,null);
});

test('failed or active daily sync pauses only affected sources and combined rates',t=>{
  const db=setup(t,[row(),row({platform:'local'})]);
  const run=db.journal.start(scope,{origin:'manual',axes:['daily']},Date.now());
  const q={start:week,end:week,level:'material'};
  assert.equal(db.sales(q).totals.winCost,null);
  run.parts=[{axis:'daily',status:'error',message:'PRIVATE NOTE',rows:0}];
  db.journal.finish(run,'error','PRIVATE NOTE',Date.now());
  const data=invoke(db,'get_sales_review',q);
  assert.equal(data.byPlatform.ad.winCost,null);
  assert.equal(data.byPlatform.local.winCost,150);
  assert.equal(data.items.find(r=>r.platform==='ad').comparable,false);
  assert.doesNotMatch(JSON.stringify(data),/PRIVATE/);
  db.importRows([row()]);
  assert.equal(db.sales(q).totals.winCost,150);
});
