import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { normalize,resolveQuery,summarize } from '../src/domain.mjs';
import { comparisonStatus,pendingIdeas } from '../src/overview.mjs';
import { openStore } from '../src/store.mjs';
import { kpis } from '../public/view.js';

const q=resolveQuery({start:'2026-01-03',end:'2026-01-04'});
const crm={leads:10,qualified:5,pending:0,quoted:1,won:0};
const row=(n,other={})=>normalize({day:'2026-01-0'+n,platform:'local',account:'12',level:'plan',
  objectId:'3',cost:n<=2?100:200,impressions:1000,clicks:50,conversions:10,...crm,...other});
const both=[1,2,3,4].map(n=>row(n));
function render(rows,freshness,today='2026-01-05'){
  const view={...summarize(q,rows),freshness};
  const status=comparisonStatus(view,rows,today);
  return {status,html:kpis({...view,comparisonStatus:status},'cost',true)};
}

test('KPI deltas require closed days, matching accounts and complete daily coverage per account',()=>{
  const normal=render(both);
  assert.equal(normal.status.comparable,true);
  assert.equal(normal.status.projectComparable,true);
  assert.match(normal.html,/100\.0%/);
  for(const [result,why] of [
    [render([]),/本期暂无/],
    [render([row(4)]),/上期暂无/],
    [render([row(1),row(3)]),/缺少日报/],
    [render([...both,row(1,{account:'2'}),row(3,{account:'2'})]),/缺少日报/],
    [render([row(1),row(2),row(3,{platform:'ad'}),row(4,{platform:'ad'})]),/范围不同/],
    [render(both,{},q.end),/尚未结束/],
    [render(both,{blocked:true}),/同步未完成/],
    [render(both,{previousBlocked:true}),/同步未完成/]
  ]){
    assert.equal(result.status.comparable,false);
    assert.equal(result.status.projectComparable,false);
    assert.match(result.html,why);
    assert.doesNotMatch(result.html,/较上期|class="delta/);
  }
});

test('unfinished feedback, no qualified leads or zero baseline suppress the project delta only',()=>{
  for(const [index,fields,why] of [
    [0,{leads:null,qualified:null,pending:null,quoted:null,won:null},/未填齐/],
    [1,{pending:2},/待核实/],
    [2,{pending:1},/待核实/]
  ]){
    const rows=both.with(index,row(index+1,fields));
    const {status,html}=render(rows);
    assert.equal(status.comparable,true);
    assert.equal(status.projectComparable,false);
    assert.match(html,why);
    assert.match(html,/100\.0%/);
    assert.match(html,/data-value="projectCost"[^]*暂停环比/);
  }
  const none=render([row(1,{qualified:0,quoted:0}),row(2,{qualified:0,quoted:0}),...both.slice(2)]);
  assert.match(none.status.projectReason,/没有有效项目/);
  const zero=render([row(1,{cost:0}),row(2,{cost:0}),...both.slice(2)]);
  assert.match(zero.html,/上期为零/);
  assert.doesNotMatch(zero.html,/NaN|Infinity|∞/);
  const view=summarize(q,both);
  assert.doesNotMatch(kpis(view,'cost'),/较上期/);
  assert.equal(comparisonStatus(view,[]).comparable,false);
});

test('pending ideas apply target, scope, date overlap and status before limiting, dropping private fields',t=>{
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec('CREATE TABLE ideas(id INTEGER PRIMARY KEY,space TEXT,status TEXT,payload TEXT)');
  const insert=db.prepare('INSERT INTO ideas(space,status,payload) VALUES(?,?,?)');
  function add(title,target,criteria={},status='new'){
    const query={...q,...criteria,internal:'private'};
    insert.run(query.space,status,JSON.stringify({title,priority:'high',target,targetName:target?'计划':null,
      query,action:'private',baseline:{note:'private'}}));
  }
  const local={...q,platform:'local',account:'12'};
  add('全平台',null);
  add('仅平台',null,{platform:'local'});
  add('账户',null,local);
  add('起始日相交','local/12/3',{start:'2026-01-01',end:q.start});
  add('结束日相交','local/12/4',{start:q.end,end:'2026-01-06'});
  add('其他账户','local/123/3');
  add('其他平台','ad/12/3');
  add('其他层级','local/12/3',{level:'material'});
  add('过早','local/12/3',{start:'2026-01-01',end:'2026-01-02'});
  add('过晚','local/12/3',{start:'2026-01-05',end:'2026-01-06'});
  add('演示','local/12/3',{space:'demo'});
  for(let i=0;i<30;i++)add('已处理','local/12/3',{},'dismissed');
  const titles=scope=>pendingIdeas(db,scope).map(item=>item.title);
  assert.deepEqual(titles(q),['其他平台','其他账户','结束日相交']);
  assert.deepEqual(titles(local),['结束日相交','起始日相交','账户']);
  assert.deepEqual(titles({...q,platform:'ad'}),['其他平台']);
  const items=pendingIdeas(db,{...local,objectId:'3'});
  assert.deepEqual(items,[{id:4,title:'起始日相交',priority:'high',targetName:'计划',target:'local/12/3',
    query:{...q,start:'2026-01-01',end:q.start}}]);
});

const daily=(account,extra={})=>({...q,platform:'local',account,day:q.end,objectId:'5',
  cost:400,impressions:2000,clicks:50,conversions:0,...extra});
function fail(db,scope,axis='daily'){
  const run=db.journal.start(scope,{origin:'manual',axes:[axis]},1);
  run.parts.push({axis,status:'error',message:'test'});
  db.journal.finish(run,'error','test',2);
}

test('a daily sync failure only pauses alerts and material diagnosis for its own platform and account',t=>{
  const db=openStore(':memory:',false);
  t.after(()=>db.close());
  const scope={...q,level:'material',start:q.end};
  const local=daily('12',{level:'material'}),other=daily('13',{level:'material'});
  db.importRows([local,other,{...local,platform:'ad'}]);
  const read=()=>db.review(scope,true).insights;
  assert.equal(read().open,3);
  fail(db,{...scope,platform:'local',account:'12'});
  fail(db,{...scope,platform:'local',account:'13'},'hour');
  const ix=read();
  assert.deepEqual(ix.excluded,{current:1,previous:0});
  assert.deepEqual(ix.alerts.map(a=>a.target).sort(),['ad/12/5','local/13/5']);
  assert.deepEqual(ix.materials.filter(m=>m.kind==='partial').map(m=>m.target),['local/12/5']);
  db.importRows([local]);
  assert.equal(read().open,3);
});

test('prior sync gaps preserve current-only alerts and cost drivers for other accounts',t=>{
  const db=openStore(':memory:',false);
  t.after(()=>db.close());
  const scope={...q,start:q.end};
  db.importRows(['12','13'].flatMap(id=>[
    daily(id,{day:q.start,conversions:10,cost:200}),daily(id,{conversions:10}),daily(id,{objectId:'6'})
  ]));
  fail(db,{...scope,platform:'local',account:'12',start:q.start,end:q.start});
  const ix=db.review(scope,true).insights;
  assert.deepEqual(ix.excluded,{current:0,previous:1});
  assert.deepEqual(ix.alerts.filter(a=>a.code==='cpa').map(a=>a.account),['13']);
  assert.equal(ix.alerts.filter(a=>a.code==='unconverted').length,2);
  assert.deepEqual(ix.drivers.map(d=>d.target),['local/13/5']);
});

test('an in-progress account beyond the ten-issue preview is excluded without hiding healthy alerts',t=>{
  const db=openStore(':memory:',false);
  t.after(()=>db.close());
  const scope={...q,start:q.end,platform:'local'};
  const accounts=Array.from({length:12},(_,i)=>String(100+i));
  db.importRows(accounts.map(id=>daily(id)));
  for(const account of accounts.slice(0,11))db.journal.start({...scope,account},{origin:'manual',axes:['daily']},1);
  const v=db.review(scope,true);
  assert.equal(v.freshness.issues.length,10);
  assert.equal(v.insights.excluded.current,11);
  assert.deepEqual(v.insights.alerts.map(a=>a.account),['111']);
});
