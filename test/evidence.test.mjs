import assert from 'node:assert/strict';
import test from 'node:test';
import {BadInput,dayNow,shift} from '../src/domain.mjs';
import {rpc} from '../src/protocol.mjs';
import {openStore} from '../src/store.mjs';
import {studio} from '../public/studio.js';

const day=shift(dayNow(),-10),prior=shift(day,-1),later=shift(day,1);
const scope={space:'live',platform:'local',account:'710',level:'plan'};
const query={...scope,start:day,end:day};
const row=(extra={})=>({...scope,day,objectId:'1',name:'安装现场',cost:300,impressions:3000,clicks:90,conversions:10,
  leads:8,qualified:4,quoted:2,won:1,pending:0,...extra});
const suggestion={target:'local/710/1',priority:'low',title:'测试开场',action:'对比两组开场',evidence:'项目单价',
  verify:'次日对比项目成本',days:1,goal:'projectCost'};
const manual={space:'live',op:'save',title:'参考开场',mode:'retest',metric:'projectCost',platform:'local',
  verify:'核对有效项目成本',context:'安装商',action:'替换开场',share:true};
function setup(t,rows=[row()]){
  const db=openStore(':memory:',false);
  t.after(()=>db.close());
  db.importRows(rows);
  return db;
}
function submit(db,q=query,extra={}){
  const {query,snapshot}=db.review(q);
  return db.submit({query,snapshot,source:'Codex',suggestions:[suggestion],...extra})[0].id;
}
function mcp(db,name='list_suggestions',args={}){
  const result=rpc(db,{jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}}).result;
  assert(!result.isError,result.content[0].text);
  return result.structuredContent;
}
function fail(db,date,axis='daily',overrides={}){
  const run=db.journal.start({...scope,start:date,end:date,...overrides},{origin:'manual',axes:[axis]},Date.now());
  run.parts=[{axis,status:'error',message:'PRIVATE ERROR',rows:0}];
  db.journal.finish(run,'error','PRIVATE ERROR',Date.now());
}

test('sync failures invalidate old advice across detail, lists and decisions until the same facts are verified',t=>{
  const db=setup(t,[row(),row({day:prior})]),id=submit(db);
  const accept=()=>db.decide({id,status:'accepted',expected:'new'});
  const initial=db.idea('live',id);
  assert.equal(initial.stale,false);
  assert.deepEqual(initial.staleReasons,[]);
  assert.match(initial.staleSnapshot,/^[a-f0-9]{64}$/);
  fail(db,day);
  const stale=db.idea('live',id);
  assert(stale.stale);
  assert.match(stale.staleReasons.join(''),/本期日报/);
  assert.notEqual(stale.staleSnapshot,initial.staleSnapshot);
  assert.deepEqual(db.list().items[0].staleReasons,stale.staleReasons);
  const listed=mcp(db).items[0];
  assert(listed.stale);
  assert.deepEqual(listed.staleReasons,stale.staleReasons);
  assert(!JSON.stringify(listed).includes('PRIVATE'));
  assert.throws(accept,BadInput);
  db.decide({id,expected:'new',status:'dismissed'});
  db.decide({id,expected:'dismissed',status:'new'});
  db.importRows([row()]);
  assert.equal(db.idea('live',id).stale,false);
  fail(db,prior);
  assert.match(db.idea('live',id).staleReasons.join(''),/对比期/);
  assert.throws(accept,BadInput);
  // A new review that already acknowledged the comparison gap can use current facts.
  assert.equal(db.idea('live',submit(db)).stale,false);
  db.importRows([row({day:prior})]);
  accept();
});

test('a late execution needs both a note and confirmation of the exact evidence last reviewed',t=>{
  const db=setup(t),id=submit(db);
  db.decide({id,status:'accepted',expected:'new'});
  const apply=extra=>db.decide({id,status:'applied',expected:'accepted',...extra});
  const note='PRIVATE 已在平台手动调整';
  db.importRows([row({qualified:3})],'CRM',true);
  const first=db.idea('live',id);
  assert(first.stale);
  assert.throws(()=>apply({note}),BadInput);
  assert.throws(()=>apply({staleSnapshot:first.staleSnapshot}),BadInput);
  db.importRows([row({qualified:2})],'CRM',true);
  const current=db.idea('live',id);
  assert.deepEqual(current.staleReasons,first.staleReasons);
  assert.notEqual(current.staleSnapshot,first.staleSnapshot);
  assert.throws(()=>apply({note,staleSnapshot:first.staleSnapshot}),BadInput);
  assert.equal(db.idea('live',id).history.length,1);
  apply({note,staleSnapshot:current.staleSnapshot});
  const saved=db.idea('live',id).history.at(-1);
  assert.equal(saved.note,note);
  assert.equal(saved.staleSnapshot,current.staleSnapshot);
  assert.deepEqual(saved.staleReasons,current.staleReasons);
  assert(!JSON.stringify(mcp(db)).includes('PRIVATE'));
  db.decide({id,status:'accepted',expected:'applied'});
});

test('strategy, goal, allocation and dimension changes invalidate only the references used by each suggestion',t=>{
  const db=setup(t),base=submit(db);
  const g=db.planning.change({...query,title:'项目成本',op:'save',metric:'projectCost',target:10,budget:1000});
  const k=db.knowledge.change(manual);
  const linked=submit(db,query,{goalId:g.id,goalSnapshot:db.planning.list({id:g.id}).items[0].snapshot,
    strategyId:k.id,strategySnapshot:db.knowledge.list({id:k.id}).items[0].snapshot});
  const {allocation,allocationSnapshot}=db.allocate({...query,goal:'projectCost'});
  const budget=submit(db,query,{allocation,allocationSnapshot});
  const detail=bucket=>{
    const data={space:'live',dimension:'hour',rows:[{...row(),bucket}]};
    db.analysis.apply({...data,snapshot:db.analysis.preview(data).snapshot,allowReplace:true});
  };
  detail('08');
  const analysisDimension='hour',slice=submit(db,query,{analysisDimension,
    analysisSnapshot:db.analysis.read({...query,dimension:analysisDimension}).analysisSnapshot});
  assert(db.list().items.every(i=>!i.stale));
  db.knowledge.change({...manual,...k,share:false,action:'PRIVATE'});
  db.planning.change({...g,op:'archive'});
  detail('09');
  db.importRows([row({day:dayNow(),cost:30})]);
  const list=mcp(db),byId=id=>list.items.find(i=>i.id===id);
  assert(!byId(base).stale);
  assert(byId(linked).goalChanged&&byId(linked).strategyChanged);
  assert(byId(budget).allocationChanged);
  assert.match(byId(slice).staleReasons.join(''),/维度/);
  assert(!JSON.stringify(list).includes('PRIVATE'));
  assert.equal(db.idea('live',budget).allocationChanged,true);
});

test('a page reuses live evidence without reusing verdicts for older submissions or unrelated changes',t=>{
  const db=setup(t);
  const trial=()=>{
    const {allocation,allocationSnapshot}=db.allocate({...query,goal:'projectCost'});
    return submit(db,query,{allocation,allocationSnapshot});
  };
  const first=trial();
  db.importRows([row({day:dayNow(),cost:30})]);
  const second=trial();
  const third=submit(db);
  const read=()=>db.list().items.map(i=>[i.id,i.stale,i.allocationChanged]);
  assert.deepEqual(read(),[[third,false,false],[second,false,false],[first,true,true]]);
  fail(db,dayNow());
  assert.deepEqual(read(),[[third,false,false],[second,true,true],[first,true,true]]);
  db.importRows([row({day:dayNow(),cost:30})]);
  assert.deepEqual(read(),[[third,false,false],[second,false,false],[first,true,true]]);
});

test('a changed report or experiment is stale even when the original review is unchanged',t=>{
  const db=setup(t);
  const report=db.reports.read({...query,date:day,period:'day'});
  const id=submit(db,query,{reportPeriod:'day',reportSnapshot:report.snapshot});
  assert(!db.idea('live',id).stale);
  db.importRows([row({level:'material'}),row({level:'material',objectId:'2',cost:150})]);
  assert.equal(db.review(query).snapshot,report.reviewSnapshot);
  assert.match(db.idea('live',id).staleReasons.join(''),/报告/);
  const draft=db.studio.studyAction({...query,op:'save',a:suggestion.target,b:'local/710/2',title:'实拍开场',
    variable:'开场',hypothesis:'B 组单价更低',goal:'projectCost',minimum:3,margin:10});
  const active=db.studio.studyAction({...draft,op:'start'});
  const exp=db.studio.studies({id:active.id}).items[0];
  const testId=submit(db,exp.query,{experimentId:exp.id,experimentSnapshot:exp.snapshot});
  assert(!db.idea('live',testId).stale);
  db.studio.studyAction({...active,op:'close',snapshot:exp.snapshot,note:'PRIVATE 结论',decision:'b'});
  const changed=db.idea('live',testId);
  assert.equal(changed.snapshot,db.review(exp.query).snapshot);
  assert.match(changed.staleReasons.join(''),/实验/);
  assert(!JSON.stringify(mcp(db)).includes('PRIVATE'));
});

test('an experiment pauses only for its daily material scope and cannot close on old or in-flight results',async t=>{
  const q={...query,level:'material'},a=row({level:q.level}),b={...a,objectId:'2',cost:150};
  const db=setup(t,[a,b]);
  const draft=db.studio.studyAction({...q,op:'save',a:suggestion.target,b:'local/710/2',title:'实拍开场',
    variable:'开场',hypothesis:'B 组单价更低',goal:'projectCost',minimum:3,margin:10});
  const active=db.studio.studyAction({...draft,op:'start'}),id=active.id;
  const read=()=>mcp(db,'get_experiments',{id}).items[0];
  const close=(snapshot,decision='b')=>db.studio.studyAction({...active,op:'close',snapshot,decision,note:'PRIVATE 结案'});
  const initial=read();
  assert.equal(initial.result.leader,'b');
  fail(db,day);
  fail(db,day,'hour',{level:q.level});
  fail(db,day,'daily',{level:q.level,account:'720'});
  fail(db,prior,'daily',{level:q.level});
  assert.equal(read().snapshot,initial.snapshot);
  const linked=submit(db,q,{experimentId:id,experimentSnapshot:initial.snapshot});
  assert(!db.idea('live',linked).stale);
  const run=db.journal.start(q,{origin:'manual',axes:['daily']},Date.now());
  assert.throws(()=>close(initial.snapshot),/同步未完成/);
  const current=read();
  assert.equal(current.result.status,'sync');
  assert.deepEqual(current.result.syncDays,[day]);
  assert.equal(current.result.leader,null);
  assert.equal(current.result.improvement,null);
  assert.notEqual(current.snapshot,initial.snapshot);
  assert.throws(()=>close(current.snapshot,'inconclusive'),/同步未完成/);
  run.parts=[{axis:'daily',status:'error',rows:0,message:'PRIVATE ERROR'}];
  db.journal.finish(run,'error','PRIVATE ERROR',Date.now());
  assert(!JSON.stringify(read()).includes('PRIVATE'));
  assert(db.idea('live',linked).stale);
  const render=async()=>{
    let detail;
    const work=db.studio.studies({id},true);
    const ui=studio({state:{...q,route:'experiments',studyTab:'all',studioPage:0},work,heading:()=>'',pager:()=>'',
      dialog:(_,html)=>{detail=html},api:async()=>work});
    await ui.act({dataset:{act:'st-study',id:String(id)}});
    return {list:ui.page(),detail};
  };
  const blocked=await render();
  assert.match(blocked.list,/日报待同步/);
  assert.doesNotMatch(blocked.list,/组成本较低|st-bar/);
  assert.match(blocked.detail,/href="#accounts"/);
  assert.doesNotMatch(blocked.detail,/st-finish|st-ask-study/);
  db.importRows([a]);
  assert.equal(read().result.status,'sync');
  db.importRows([a,b]);
  assert.equal(read().snapshot,initial.snapshot);
  assert(!db.idea('live',linked).stale);
  assert.match((await render()).detail,/st-finish/);
  close(initial.snapshot);
  const {evidence}=db.knowledge.candidate({kind:'experiment',id});
  db.knowledge.change({...manual,origin:evidence});
  assert.equal(mcp(db,'get_strategies').total,1);
  fail(db,day,'daily',{level:q.level});
  assert.equal(read().lastDecision.changed,true);
  assert.equal(read().lastDecision.result.leader,'b');
  assert.equal(mcp(db,'get_strategies').total,0);
  const paused=await render();
  assert.doesNotMatch(paused.list,/选用 B 组/);
  assert.doesNotMatch(paused.detail,/pl-source/);
  assert.match(paused.detail,/PRIVATE 结案/);
  assert(!JSON.stringify(read()).includes('PRIVATE'));
  db.importRows([a,b]);
  assert.equal(read().lastDecision.changed,false);
  assert.equal(mcp(db,'get_strategies').total,1);
  db.importRows([a,{...b,cost:450}]);
  assert.equal(read().lastDecision.changed,true);
  assert.equal(mcp(db,'get_strategies').total,0);
});

test('manual scoring excludes execution day, other scopes and breakdowns but blocks either daily window',t=>{
  const before=row({day:prior}),after=row({day:later,cost:150});
  const db=setup(t,[before,after]);
  db.adjustments.change({...scope,day,objectId:'1',op:'record',days:1,kind:'bid',from:'100',to:'99',goal:'projectCost',share:true});
  const read=()=>mcp(db,'get_adjustments');
  fail(db,day);
  fail(db,prior,'daily',{level:'material'});
  fail(db,prior,'daily',{account:'712'});
  fail(db,later,'hour');
  assert.equal(read().items[0].effect.score,100);
  for(const r of [before,after]){
    fail(db,r.day);
    const {items,summary}=read(),f=items[0].effect;
    assert.equal(f.status,'sync');
    assert.equal(f.score,null);
    assert.equal(f.changePct,null);
    assert.equal(f.volumeChangePct,null);
    assert.equal(summary.blocked,1);
    assert.equal(summary.scored,0);
    db.importRows([r]);
    assert.equal(read().items[0].effect.score,100);
  }
});

test('scored AI evidence is withheld from strategies on a failed refresh and restored on verified reimport',t=>{
  const before=row({day:prior}),after=row({day:later,cost:150});
  const db=setup(t,[before]),id=submit(db,{...query,start:prior,end:prior});
  t.mock.timers.enable({apis:['Date'],now:Date.parse(day+'T08:00:00+08:00')});
  db.decide({id,expected:'new',status:'accepted'});
  db.decide({id,expected:'accepted',status:'applied'});
  t.mock.timers.tick(3*86400000);
  db.importRows([after]);
  const {evidence}=db.knowledge.candidate({kind:'suggestion',id});
  db.knowledge.change({...manual,origin:evidence});
  assert.equal(mcp(db,'get_strategies').total,1);
  fail(db,later);
  assert.equal(db.idea('live',id).effect.status,'sync');
  assert.equal(mcp(db).items[0].effect.score,null);
  assert.equal(mcp(db,'get_strategy_effects').summary.blocked,1);
  assert.equal(mcp(db,'get_strategies').total,0);
  db.importRows([after]);
  assert.equal(mcp(db,'get_strategies').total,1);
  assert.equal(mcp(db).items[0].effect.score,100);
});
