import {fixtureStore} from './fixtures.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store.mjs';
import { dayNow,shift } from '../src/domain.mjs';
import { measureGoal } from '../src/planning.mjs';
import { rpc } from '../src/protocol.mjs';

const start='2025-11-01',end='2025-11-10',space='live';
const spec={space,op:'save',title:'站房改造',start,end,platform:'local',level:'plan',account:'9007199254740993',objectId:'55',
  metric:'projectCost',target:40,budget:1000,tolerance:10,ceiling:25};
const rows=Array.from({length:10},(_,i)=>({day:shift(start,i),platform:spec.platform,level:spec.level,account:spec.account,
  objectId:'55',name:'站房',cost:100,impressions:1000,clicks:60,conversions:8,leads:7,pending:0,qualified:4,quoted:1,won:0}));
const internal=rows.map(o=>({...o,cents:o.cost*100}));
const suggestion={priority:'medium',target:'local/'+spec.account+'/55',title:'测试开场',evidence:'复核样本数',action:'对比开场',verify:'核对单价'};
const manual={space,op:'save',title:'保留工程场景',mode:'use',platform:'local',metric:'projectCost',context:'工程商',action:'保持人群并测试开场',verify:'对比成本',share:false};
const tool=(db,name,args={})=>rpc(db,{jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}}).result;
const read=(db,name,args={})=>{
  const r=tool(db,name,args);assert(!r.isError,r.content[0].text);
  return r.structuredContent;
};
function create(t,samples=false){
  const db=samples?fixtureStore(t):openStore(':memory:');
  t.after(()=>db.close());
  db.importRows(rows);
  return db;
}
const advise=(db,g,k)=>{
  const {query,snapshot}=db.review(g.query);
  return {query,snapshot,goalId:g.id,goalSnapshot:g.snapshot,...(k?{strategyId:k.id,strategySnapshot:k.snapshot}:{}),
    source:'Codex',suggestions:[suggestion]};
};

test('budget pacing uses complete Beijing days, reports current spend separately and never infers missing spend',()=>{
  const when='2025-11-04';
  const first=measureGoal(spec,internal,when,true);
  assert.deepEqual([first.spent,first.todaySpend,first.closedSpend,first.elapsed,first.covered],[400,100,300,3,3]);
  assert.deepEqual([first.forecast,first.deviation,first.remaining,first.pace],[1000,0,600,'onTrack']);
  assert.equal(first.dailyAllowance,85.71);
  assert.equal(first.daily[3].partial,true);
  assert.equal(first.daily[4].spend,null);
  assert.equal(first.achieved,null);
  assert.equal(measureGoal(spec,internal,'2025-11-03').forecast,null);
  const early=measureGoal(spec,internal,'2025-10-31');
  assert.deepEqual([early.phase,early.count,early.targetPct,early.spent,early.dailyAllowance],['upcoming',null,null,0,100]);
  const partial=measureGoal(spec,internal.filter((_,i)=>i!==1),when,true);
  assert.equal(partial.pace,'missing');
  assert.deepEqual(partial.missingDays,['2025-11-02']);
  assert.equal(partial.daily[2].cumulative,null);
  assert.equal(partial.daily[2].spend,100);
  assert.equal(partial.dailyAllowance,null);assert.equal(partial.forecast,null);assert.equal(partial.deviation,null);
  const zero=measureGoal(spec,internal.map((r,i)=>i===1?{...r,cents:0}:r),when);
  assert.equal(zero.pace,'slow');assert.equal(zero.forecast,666.67);
  const fast=measureGoal({...spec,budget:600},internal,when);
  assert.equal(fast.pace,'fast');assert.equal(fast.deviation,20);
  assert.equal(measureGoal({...spec,budget:900},internal,when).pace,'risk');
  const over=measureGoal({...spec,budget:299.99},internal.slice(1),when);
  assert.equal(over.remaining,-.01);assert.deepEqual(over.issues,['over','missing']);
  assert.equal(measureGoal({...spec,budget:400},internal,when).pace,'exhausted');
});

test('goal completion requires covered days, confirmed feedback, target, budget and weighted unit cost',()=>{
  const now=shift(end,1);
  assert.equal(measureGoal(spec,internal,now).achieved,true);
  const short=measureGoal({...spec,target:41},internal,now);
  assert.equal(short.achieved,false);assert(short.issues.includes('shortfall'));
  const costly=measureGoal({...spec,ceiling:24.99},internal,now);
  assert.equal(costly.achieved,false);assert(costly.issues.includes('cost'));
  assert.equal(measureGoal(spec,internal.slice(1),now).achieved,null);
  const pending=internal.map((v,i)=>i===1?{...v,pending:1}:v);
  assert.equal(measureGoal(spec,pending,now).achieved,null);
  assert.equal(measureGoal({...spec,metric:'cpa'},pending,now).achieved,true);
  const missing=internal.map((v,i)=>i===4?{...v,leads:null}:v);
  assert.equal(measureGoal(spec,missing,now).actual,null);
  assert.equal(measureGoal(spec,missing,now).achieved,null);
  assert.equal(measureGoal({...spec,budget:999},internal,now).achieved,false);
  assert.equal(measureGoal(spec,[],now).targetPct,null);
  assert.equal(measureGoal(spec,internal.map(o=>({...o,qualified:0})),now).achieved,false);
});

test('goals preserve per-level isolation, enforce overlapping scopes and revisions, and tie attribution to fresh reports',t=>{
  const db=create(t),p=db.planning;
  db.importRows([rows[0],{...rows[0],level:'material'},{...rows[0],account:'7'},{...rows[0],platform:'ad'},{...rows[0],objectId:'56'}]);
  const v=p.change(spec);
  assert.equal(p.list({id:v.id}).items[0].progress.spent,1000);
  for(const edit of [{title:' '},{budget:0},{tolerance:0},{target:0},{ceiling:-1},{end:'2027-12-12'},{start:'2025-11-10'},{account:'bad/id'}])
    assert.throws(()=>p.change({...spec,...edit}));
  const account=p.change({...spec,objectId:''});
  assert.equal(p.list({id:account.id}).items[0].progress.spent,1100);
  assert.throws(()=>p.change({...spec,...v,objectId:'56'}),/锁定/);
  assert.throws(()=>p.change({...v,op:'archive',space:'demo'}));
  const before=read(db,'get_goals',{id:v.id}).items[0];
  const change=p.change({...spec,...v,budget:1200});
  assert.throws(()=>db.submit(advise(db,before)),/目标进度/);
  const g=read(db,'get_goals',{id:v.id}).items[0];
  const input=advise(db,g);
  const other=db.review({...g.query,objectId:'56'});
  assert.throws(()=>db.submit({...input,query:other.query,snapshot:other.snapshot}),/投放范围/);
  assert.throws(()=>db.submit({...input,suggestions:[{...suggestion,goal:'cpa'}]}),/复核指标/);
  const [{id}]=db.submit(input);
  assert.equal(db.idea(space,id).goalId,v.id);
  assert.equal(db.idea(space,id).goal,'projectCost');
  assert.equal(p.list({id:v.id}).items[0].suggestions[0].id,id);
  assert.throws(()=>p.change({...v,op:'archive'}),/已更新/);
  const archived=p.change({...change,op:'archive'});
  assert.equal(db.idea(space,id).goalChanged,true);
  assert.throws(()=>db.submit(input),/归档/);
  p.change(spec);
  assert.throws(()=>p.change({...archived,op:'restore'}),/重叠/);
  assert.equal(p.list({status:'archived'}).total,1);
  assert.throws(()=>p.list({space:'demo'}),/空间/);
});

test('strategy sharing is opt-in, platform-scoped and revocable, and MCP cannot publish or modify entries',t=>{
  const db=create(t),k=db.knowledge;
  const first=k.change(manual),goal=db.planning.change(spec);
  const g=read(db,'get_goals',{id:goal.id}).items[0];
  assert.equal(read(db,'get_strategies').total,0);
  assert(tool(db,'get_strategies',{id:first.id}).isError);
  assert(tool(db,'get_strategies',{status:'review'}).isError);
  assert(tool(db,'get_goals',{op:'archive'}).isError);
  const active=k.change({...manual,...first,share:true});
  assert.equal(read(db,'get_strategies',{platform:'ad'}).total,0);
  assert.equal(read(db,'get_strategies',{search:'工程商'}).total,1);
  const strategy=read(db,'get_strategies',{id:first.id}).items[0];
  const input=advise(db,g,strategy);
  const reply=read(db,'submit_suggestions',input);
  assert.equal(read(db,'submit_suggestions',input).receipts[0].duplicate,true);
  assert.equal(db.list().total,1);
  assert.equal(db.idea(space,reply.receipts[0].id).strategyId,first.id);
  const edit=k.change({...manual,...active,share:true,action:'新版'});
  assert.throws(()=>db.submit(input),/策略已变化/);
  const different=k.change({...manual,...edit,share:true,platform:'ad'});
  assert.throws(()=>db.submit(advise(db,g,read(db,'get_strategies').items[0])),/平台/);
  const archived=k.change({...different,op:'archive'});
  assert.equal(read(db,'get_strategies').total,0);
  k.change({...archived,op:'restore'});
  assert.equal(read(db,'get_strategies').total,0);
  assert.equal(db.idea(space,reply.receipts[0].id).strategyChanged,true);
  assert.throws(()=>k.change({...manual,...first,space:'demo'}));
});

test('applied suggestions can become strategies without exposing operator notes and are withheld after revocation',t=>{
  const db=create(t,true),k=db.knowledge;
  const candidate=k.list({space:'live',status:'candidates'},true).items[0];
  assert.equal(candidate.evidence.kind,'suggestion');
  const save={...manual,space:'live',origin:candidate.evidence,share:true};
  const created=k.change(save);
  const q={space:'live',id:created.id};
  assert.equal(k.list({space:'live',status:'candidates'},true).total,0);
  assert.equal(k.candidate({space:'live',kind:'suggestion',id:candidate.evidence.id}).existing,created.id);
  assert.throws(()=>k.change(save),/已经/);
  const visible=read(db,'get_strategies',q).items[0];
  assert.equal(visible.platform,'ad');
  assert(!JSON.stringify(visible).includes('模拟采纳'));
  db.decide({space:'live',id:candidate.evidence.id,status:'accepted',expected:'applied',note:'内部工作记录'});
  assert(tool(db,'get_strategies',q).isError);
  assert.equal(k.list({space:'live',status:'review'},true).total,1);
  assert.throws(()=>k.change({...save,...created}),/变化/);
});

test('experiment evidence is pinned until a human reviews changed metrics and confirms the new conclusion',t=>{
  const db=create(t),k=db.knowledge,s=db.studio;
  const a={...rows[0],level:'material'},b={...a,objectId:'56',cost:70};
  db.importRows([a,b]);
  const draft=s.studyAction({space,op:'save',title:'单日对照',goal:'projectCost',variable:'开场',hypothesis:'B 组成本更低',
    a:suggestion.target,b:'local/'+spec.account+'/56',start,end:start,minimum:3,margin:10});
  const on=s.studyAction({...draft,op:'start'});
  const current=()=>s.studies({id:on.id}).items[0];
  const close=r=>s.studyAction({...r,op:'close',decision:'b',note:'不可分享的结案备注',snapshot:current().snapshot});
  const closed=close(on);
  const ev=k.candidate({space,kind:'experiment',id:on.id}).evidence;
  const stored=k.change({...manual,origin:ev,share:true});
  const readAll=()=>read(db,'get_strategies');
  assert.equal(readAll().total,1);
  assert(!JSON.stringify(readAll()).includes('不可分享'));
  db.importRows([{...b,cost:50}]);
  assert.equal(readAll().total,0);
  assert.equal(k.list({id:stored.id},true).items[0].latest,null);
  const reopened=s.studyAction({...closed,op:'reopen'});
  close(reopened);
  const latest=k.list({id:stored.id},true).items[0].latest;
  assert.equal(latest.right.cost,50);
  assert.equal(readAll().total,0);
  assert.throws(()=>k.change({...manual,...stored,origin:ev,share:true}),/变化/);
  k.change({...manual,...stored,origin:latest,share:true});
  assert.equal(readAll().items[0].evidence.changePct,-50);
  assert.throws(()=>db.planning.list({space:'demo'}),/空间/);
  assert.equal(db.planning.list().today,dayNow());
});
