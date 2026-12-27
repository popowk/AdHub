import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../src/store.mjs';
import {rpc} from '../src/protocol.mjs';
import {dayNow,shift} from '../src/domain.mjs';
import {defaults} from '../src/insights.mjs';

const today=dayNow(),day=shift(today,-1),prior=shift(day,-1);
const q={space:'live',platform:'local',account:'888',level:'plan',start:day,end:day};
const row={platform:q.platform,account:q.account,level:'plan',day,objectId:'1',cost:400,
  impressions:2000,clicks:100,conversions:10,leads:10,pending:0,qualified:4,quoted:1,won:0};
const second={...row,objectId:'2',cost:200,conversions:20,qualified:8};
const pending={...row,objectId:'3',pending:2};
const call=(db,name,args)=>rpc(db,{id:1,jsonrpc:'2.0',method:'tools/call',params:{name,arguments:args}}).result;
function setup(t,rows){
  const db=openStore(':memory:',false);
  t.after(()=>db.close());db.importRows(rows);return db;
}
test('MCP unit cost drivers split price, clicks and conversion or lead quality, summing to displayed cents',t=>{
  const db=setup(t,[{...row,day:prior,cost:250,impressions:4000,clicks:150,conversions:16,qualified:7},row]);
  const {items}=call(db,'get_insights',{...q,section:'drivers'}).structuredContent;
  assert.equal(items.length,2);
  for(const d of items){
    assert.equal(d.parts.length,d.metric==='cpa'?3:4);
    assert.equal(d.parts[0].key,'cpm');
    assert(d.parts.find(p=>p.key==='ctr').contribution<0);
    assert.equal(d.parts.reduce((s,p)=>s+Math.round(p.contribution*100),0),Math.round((d.current-d.previous)*100));
    assert(db.review(q,true).insights.alerts.some(a=>a.id===d.alertId));
  }
  db.importRows([{...row,clicks:0,pending:1}]);
  const partial=db.review(q,true).insights.drivers;
  assert.equal(partial.length,1);
  assert.equal(partial[0].metric,'cpa');assert.equal(partial[0].parts.length,0);assert.match(partial[0].reason,/零点击/);
  assert(!db.review({...q,start:prior},true).insights.drivers.length);
});
test('account budget conserves fractional cents, caps moves and freezes provisional leads',t=>{
  const db=setup(t,[row,second,pending,{...row,platform:'ad',cost:7000},{...row,level:'material',cost:9000}]);
  const before=db.review(q);
  const r=db.allocate({...q,budgetCents:100001});
  assert.equal(r.total,3);assert.equal(r.eligible,2);assert.equal(r.moved,20);
  assert.equal(r.items.find(x=>x.objectId==='3').delta,0);
  assert.equal(r.items.find(x=>x.objectId==='2').suggested,220);
  assert.equal(r.items.find(x=>x.objectId==='1').delta,-20);
  for(const x of r.items)assert(Math.abs(x.delta)*100<=x.initial*10);
  assert.equal(r.items.reduce((s,x)=>s+Math.round(x.suggested*100),0),100001);
  assert.equal(r.assigned,1000.01);assert.equal(r.reserved,0);
  assert.equal(db.allocate({...q,goal:'cpa'}).eligible,3);
  assert.equal(db.review(q).snapshot,before.snapshot);
  assert.throws(()=>db.allocate({...q,level:'material'}),/计划/);
  assert.throws(()=>db.allocate({...q,objectId:'1'}),/账户/);
  assert.throws(()=>db.allocate({...q,limitPct:31}),/上限/);
  assert.throws(()=>db.allocate({...q,start:prior}),/缺失/);
  assert.throws(()=>db.allocate({...q,end:today}),/已结束/);
  assert.throws(()=>db.allocate({...q,budgetCents:1.8}),/整数/);
});
test('account and plan goal limits reserve excess, incomplete goal history prevents increases',t=>{
  const db=setup(t,[row,second]);
  const spec={...q,start:today,end:today,op:'save',metric:'projectCost',target:10,title:'预算',budget:500};
  db.planning.change(spec);
  db.planning.change({...spec,objectId:'2',budget:50});
  const r=db.allocate({...q,budgetCents:60000});
  assert.equal(r.assigned,383.33);assert.equal(r.reserved,216.67);assert.equal(r.moved,0);
  const capped=r.items.find(x=>x.objectId==='2');
  assert.equal(capped.suggested,50);assert.match(capped.reason,/额度/);
  db.planning.change({...spec,objectId:'1',start:prior,budget:5000});
  const next=db.allocate(q);
  assert.equal(next.reserved,550);
  assert.equal(next.items.find(x=>x.objectId==='1').suggested,0);
});
test('matching unit costs, sparse coverage and unconfirmed samples never produce forced transfers',t=>{
  const db=setup(t,[row,{...row,day:prior},second,{...row,objectId:'4',cost:401},{...row,objectId:'4',day:prior}]);
  const r=db.allocate({...q,start:prior});
  assert.equal(r.moved,0);assert.equal(r.eligible,2);
  assert.match(r.items.find(x=>x.objectId==='2').reason,/不全/);
  assert.equal(r.items.filter(x=>x.delta).length,0);
});
test('allocation snapshot binds scope, parameters, thresholds and active goals to MCP advice',t=>{
  const db=setup(t,[row,second]);
  const query={...q,limit:1,goal:'cpa',budgetCents:30000,limitPct:20};
  const result=call(db,'get_allocation',query).structuredContent;
  const {snapshot,allocationSnapshot,allocation}=result;
  assert.equal(result.items.length,1);assert.equal(result.total,2);
  assert.equal(call(db,'get_allocation',{...query,offset:1}).structuredContent.allocationSnapshot,allocationSnapshot);
  assert(call(db,'get_allocation',{...query,budgetCents:-1}).isError);
  const advice={query:q,source:'Test',snapshot,allocation,allocationSnapshot,suggestions:[{
    target:result.items[0].target,priority:'low',goal:'cpa',title:'核对调配',action:'小幅降低',evidence:'样例',verify:'三日成本'
  }]};
  const ack=call(db,'submit_suggestions',advice).structuredContent.receipts[0];
  assert.equal(db.idea('live',ack.id).allocation.limitPct,20);
  assert(call(db,'submit_suggestions',advice).structuredContent.receipts[0].duplicate);
  assert(call(db,'submit_suggestions',{...advice,allocation:{...allocation,budgetCents:50000}}).isError);
  assert(call(db,'submit_suggestions',{...advice,allocation:null}).isError);
  assert(call(db,'submit_suggestions',{...advice,suggestions:[{...advice.suggestions[0],goal:'projectCost'}]}).isError);
  db.saveRules({space:'live',values:{...defaults,minSpend:100}});
  assert(call(db,'submit_suggestions',advice).isError);
  const next=call(db,'get_allocation',query).structuredContent;
  db.planning.change({...q,start:today,end:today,op:'save',metric:'cpa',target:10,title:'预算',budget:5000});
  assert(call(db,'submit_suggestions',{...advice,allocationSnapshot:next.allocationSnapshot}).isError);
  assert(db.idea('live',ack.id).allocationChanged);
  assert.equal(db.list().total,1);
});
