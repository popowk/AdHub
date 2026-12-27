import test from 'node:test';
import assert from 'node:assert/strict';
import {dayNow,shift} from '../src/domain.mjs';
import {openStore} from '../src/store.mjs';
import {rpc} from '../src/protocol.mjs';
import {planning} from '../public/planning.js';

const today=dayNow(),yesterday=shift(today,-1),start=shift(today,-6);
const scope={space:'live',account:'888',platform:'ad',level:'plan'};
const q={...scope,start:yesterday,end:yesterday};
const spec={...scope,op:'save',title:'监控场景投放',metric:'cpa',target:45,budget:5000,start,end:shift(today,3)};
const gap=shift(start,1);
const rows=Array.from({length:7},(_,i)=>({...scope,objectId:'1',name:'园区监控',day:shift(start,i),
  cost:300,impressions:10000,clicks:300,conversions:10}));
const suggestion={priority:'medium',title:'复核投放',action:'检查预算',evidence:'昨日转化 10 次',verify:'观察 3 天'};
const result=(db,name,args)=>rpc(db,{jsonrpc:'2.0',method:'tools/call',params:{name,arguments:args},id:1}).result;
function setup(t){
  const db=openStore(':memory:',false);
  t.after(()=>db.close());
  db.importRows(rows);
  return db;
}
function begin(db,day=gap,extra={},axis='daily'){
  return db.journal.start({...scope,start:day,end:day,...extra},{origin:'manual',axes:[axis]},Date.now());
}
function fail(db,run){
  run.parts=run.axes.map(axis=>({axis,status:'error',message:'INTERNAL ERROR',rows:0}));
  db.journal.finish(run,'error','INTERNAL ERROR',Date.now());
}
const goal=(db,id)=>result(db,'get_goals',{id}).structuredContent.items[0];

test('historical sync gap beyond the trial window blocks both goal caps and linked allocation advice',t=>{
  const db=setup(t);
  const {id}=db.planning.change(spec);
  const before=goal(db,id);
  assert.equal(before.progress.forecast,3000);
  assert.equal(before.progress.dailyAllowance,725);
  const args={...q,budgetCents:50000};
  const trial=result(db,'get_allocation',args).structuredContent;
  assert.equal(trial.allocation.goal,'cpa');
  assert.equal(trial.eligible,1);
  assert.equal(trial.items[0].unitCost,30);
  const {query,snapshot,allocation,allocationSnapshot}=trial;
  const input={query,snapshot,allocation,allocationSnapshot,source:'Test',suggestions:[suggestion]};
  const [receipt]=db.submit(input);
  const run=begin(db);
  assert.equal(db.review(q).snapshot,snapshot);
  assert.throws(()=>db.allocate(q),/目标周期的日报同步/);
  assert.equal(db.idea('live',receipt.id).allocationChanged,true);
  fail(db,run);
  const next=goal(db,id),p=next.progress;
  assert.notEqual(next.snapshot,before.snapshot);
  assert.deepEqual(p.syncDays,[gap]);
  assert.deepEqual(p.missingDays,[]);
  assert.equal(p.covered,5);
  assert.equal(p.pace,'sync');
  assert.deepEqual(p.issues,['sync']);
  assert.equal(p.daily[0].cumulative,300);
  assert.equal(p.daily[1].sync,true);
  assert.equal(p.daily[1].spend,300);
  assert(p.daily.slice(1).every(r=>r.cumulative==null));
  for(const k of ['forecast','remaining','dailyAllowance','actual','achieved','closedUnitCost','spentPct','targetPct','deviation','needed'])
    assert.equal(p[k],null,k);
  assert(!JSON.stringify(next).includes('INTERNAL ERROR'));
  assert.equal(db.planning.list({status:'watch'}).total,1);
  assert(result(db,'get_allocation',q).isError);
  assert(result(db,'submit_suggestions',input).isError);
  assert.throws(()=>db.decide({id:receipt.id,status:'accepted',expected:'new'}),/依据/);
  db.importRows([rows[1]]);
  assert.equal(goal(db,id).snapshot,before.snapshot);
  assert.equal(db.allocate(args).allocationSnapshot,allocationSnapshot);
  assert.equal(db.idea('live',receipt.id).stale,false);
});

test('account, platform, level, other axes and non-overlapping dates do not contaminate active plan caps',t=>{
  const db=setup(t);
  const {id}=db.planning.change({...spec,objectId:'1'});
  const original=db.allocate(q);
  for(const extra of [{platform:'local'},{level:'material'},{account:'777'}])fail(db,begin(db,gap,extra));
  fail(db,begin(db,shift(start,-1)));
  fail(db,begin(db,gap,{},'hour'));
  assert.deepEqual(goal(db,id).progress.syncDays,[]);
  assert.equal(db.allocate(q).allocationSnapshot,original.allocationSnapshot);
  fail(db,begin(db));
  assert.throws(()=>db.allocate(q),/目标周期的日报同步/);
  db.importRows([{...rows[1],cost:360}]);
  assert.equal(goal(db,id).progress.remaining,2840);
  assert.notEqual(db.allocate(q).allocationSnapshot,original.allocationSnapshot);
});

test('an old daily report cannot certify a completed goal, and a running sync today pauses the forecast',async t=>{
  const db=setup(t);
  const {id}=db.planning.change({...spec,end:yesterday});
  const {id:active}=db.planning.change({...spec,objectId:'1'});
  const initial=goal(db,id);
  assert.equal(initial.progress.achieved,true);
  const {query,snapshot}=db.review(initial.query);
  const [receipt]=db.submit({source:'AI',goalId:id,goalSnapshot:initial.snapshot,query,snapshot,suggestions:[suggestion]});
  fail(db,begin(db,today));
  assert.equal(goal(db,active).progress.forecast,null);
  assert.equal(goal(db,id).progress.achieved,true);
  fail(db,begin(db));
  const ended=goal(db,id);
  assert.equal(ended.progress.achieved,null);
  assert.equal(db.idea('live',receipt.id).goalChanged,true);
  assert.deepEqual(goal(db,active).progress.syncDays,[gap,today]);
  assert.throws(()=>db.planning.validate({goalId:id,goalSnapshot:ended.snapshot,suggestions:[suggestion]},db.review(initial.query)),/日报同步/);
  let html;
  const ui=planning({state:{space:'live',route:'goals',planOffset:0},book:db.planning.list(),
    heading:()=>'',pager:()=>'',modal:{querySelector:()=>null},dialog:(title,body)=>{html=body},
    api:async()=>({items:[ended]})});
  assert.match(ui.page(),/日报同步缺口/);
  assert.doesNotMatch(ui.page(),/已达标/);
  await ui.act({dataset:{act:'pl-goal',id:String(id)}});
  assert.match(html,/同步未完成/);
  assert.match(html,/账户管理/);
  assert.doesNotMatch(html,/pl-ask-goal|已达标|NaN/);
  db.importRows([rows[1]]);
  assert.equal(goal(db,id).progress.achieved,true);
  assert.equal(db.idea('live',receipt.id).goalChanged,false);
});

test('budget export rechecks the live snapshot and clears a changed estimate',async t=>{
  const db=setup(t);
  const {budgetDialog}=await import('../public/allocation.js');
  const slot={isConnected:true,replaceChildren(){this.innerHTML=''}};
  const err={},nodes={
    '#al-account':{value:'0'},'#al-limit':{value:'10'},'#al-goal':{value:'cpa'},
    '#al-budget':{validity:{valid:true},value:'500'},'#al-result':slot,'#al-copy':{},'#al-export':{},'#al-run':{}
  };
  const old=globalThis.document;
  t.after(()=>{if(old)globalThis.document=old;else delete globalThis.document});
  globalThis.document={querySelector:key=>nodes[key]};
  let fetched=0;
  budgetDialog({
    state:scope,info:{today,live:[{...scope,start,end:today}]},dialog:()=>{},field:()=>'',selectField:()=>'',dateFields:()=>'',
    modal:{querySelector:()=>err,querySelectorAll:()=>[]},selectedDates:()=>({start:yesterday,end:yesterday}),
    api:async path=>{fetched++;return db.allocate(Object.fromEntries(new URLSearchParams(path.split('?')[1])))}
  });
  await nodes['#al-run'].onclick();
  assert.match(slot.innerHTML,/可追加合计/);
  db.importRows([{...rows.at(-1),cost:320}]);
  await nodes['#al-export'].onclick();
  assert.equal(fetched,2);
  assert.equal(slot.innerHTML,'');
  assert.match(err.textContent,/重新试算/);
});
