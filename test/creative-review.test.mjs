import test from 'node:test';
import assert from 'node:assert/strict';
import {dayNow,shift,targetKey} from '../src/domain.mjs';
import {rpc} from '../src/protocol.mjs';
import {openStore} from '../src/store.mjs';

const today=dayNow(),start=shift(today,-3),middle=shift(today,-2),end=shift(today,-1);
const a='local/1/071',b='local/2/071',c='ad/1/071',extra='local/1/9007199254740995';
const row=(key=a,day=start,fields={})=>{
  const [platform,account,objectId]=key.split('/');
  return {platform,account,objectId,day,level:'material',name:'同名素材',cost:200,impressions:2000,
    clicks:40,conversions:8,leads:8,pending:0,qualified:4,quoted:1,won:1,...fields};
};
const spec={op:'save',title:'园区出入口',script:'PRIVATE creative',share:true};
const suggestion={target:a,priority:'medium',title:'复核平台转化',action:'确认平台归因一致',verify:'复查转化成本',evidence:'两账户共同投放一天'};
const request=({query,snapshot,creativeId,creativeSnapshot},s=suggestion)=>({
  source:'Codex',query,snapshot,creativeId,creativeSnapshot,suggestions:[s]
});
const invoke=(db,name,args)=>{
  const result=rpc(db,{jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}}).result;
  assert(!result.isError,result.content[0].text);
  return result.structuredContent;
};
function setup(t,rows,targets=[...new Set(rows.map(targetKey))]){
  const db=openStore(':memory:',false);
  t.after(()=>db.close());
  if(rows.length)db.importRows(rows);
  const file=db.studio.assetAction({...spec,targets});
  const query={id:file.id,start,end};
  return {db,file,query,read:params=>db.creativeReview.read({...query,...params})};
}

test('same video uses explicit links, combines IDs once per account and recomputes rates on common dates',t=>{
  const {db,read,query}=setup(t,[row(),row(extra,start,{cost:100,impressions:1000,clicks:60,conversions:2}),
    row(extra,middle),row(a,end),row(b),row(b,middle),row('local/3/071',shift(start,-1)),
    row(c),row(a,start,{level:'plan'}),row('local/1/outsider')],[a,b,extra,'local/3/071']);
  const v=read();
  assert.deepEqual(v.query,{space:'live',platform:'local',level:'material',start,end});
  assert.equal(v.snapshot,db.review(v.query).snapshot);
  assert.equal(v.activeAccounts,2);
  assert(v.comparable);
  assert.deepEqual(v.commonDates,[start,middle]);
  assert.equal(v.full.rowCount,6);
  assert.equal(v.full.cost,1100);
  assert.equal(v.matched.cost,900);
  assert.equal(v.matched.days,2);
  const [one,two,none]=v.items;
  assert.deepEqual(one.targets,[a,extra]);
  assert.equal(one.full.days,3);
  assert.equal(one.full.cost,700);
  assert.equal(one.matched.cost,500);
  assert.equal(one.matched.ctr,2.8);
  assert.equal(one.matched.cvr,12.86);
  assert.equal(one.matched.cpm,100);
  assert.equal(one.matched.cpc,3.57);
  assert.equal(one.matched.cpa,27.78);
  assert.deepEqual(two.missingDays,[end]);
  assert.equal(none.full.cost,null);
  assert.equal(none.full.conversions,null);
  assert.deepEqual(none.eligibleTargets,[]);
  assert.match(none.reasons.join(''),/无投放记录/);
  const remote=invoke(db,'get_creative_review',query);
  assert.equal(remote.creativeSnapshot,v.creativeSnapshot);
  assert.deepEqual(remote.items,v.items);
  assert.doesNotMatch(JSON.stringify(remote),/PRIVATE|"script"|"qualified"|"won"|"quoted"|"leads"|"pending"|"crmRows"|"projectCost"/);
  assert.throws(()=>read({space:'demo'}),/不存在/);
  assert.throws(()=>read({end:shift(start,-1)}),/日期范围/);
});

test('account IDs are scoped by platform and absent common days are not zero-value days',t=>{
  const {db,read}=setup(t,[row(a,start,{cost:0,impressions:0,clicks:0,conversions:0}),row(a,middle),row(c,middle)]);
  const first=read();
  assert.equal(first.query.platform,'all');
  assert(!first.query.account);
  assert.equal(first.items.length,2);
  assert.deepEqual(first.commonDates,[middle]);
  assert(!first.comparable);
  assert.match(first.reasons.join(''),/同平台/);
  assert(first.items.every(item=>!item.comparable));
  const zero=read({end:start});
  assert.equal(zero.items.find(item=>item.platform==='local').full.cost,0);
  assert.equal(zero.items.find(item=>item.platform==='ad').full.cost,null);
  assert.equal(zero.matched.cost,null);
  assert.equal(zero.matched.rowCount,0);
  db.importRows([row(c,end)]);
  const partial=read({start:end});
  assert.equal(partial.activeAccounts,1);
  assert.deepEqual(partial.commonDates,[]);
  assert(!partial.comparable);
});

test('open dates, insufficient common samples and sync gaps are explicit and never become winners',t=>{
  const {db,read}=setup(t,[row(),row(b),row(a,middle),row(b,middle),row(a,today),row(b,today)]);
  const previous=read();
  const open=read({end:today});
  assert.equal(open.full.rowCount,6);
  assert.equal(open.matched.rowCount,4);
  assert.deepEqual(open.openDates,[today]);
  assert.match(open.reasons.join(''),/未结束/);
  assert(!open.comparable);
  const scope={space:'live',platform:'local',account:'2',level:'material',start:middle,end:middle};
  const run=db.journal.start(scope,{origin:'manual',axes:['daily']},Date.now());
  assert.deepEqual(read().commonDates,[start]);
  run.parts=[{axis:'daily',status:'error',message:'PRIVATE ERROR',rows:0}];
  db.journal.finish(run,'error','PRIVATE ERROR',Date.now());
  const gap=read();
  assert.equal(gap.canSubmit,false);
  assert(!gap.comparable);
  assert.deepEqual(gap.items[1].syncDays,[middle]);
  assert.deepEqual(gap.items[0].syncDays,[]);
  assert.equal(gap.matched.cost,400);
  assert.doesNotMatch(JSON.stringify(gap),/PRIVATE/);
  assert.notEqual(gap.creativeSnapshot,previous.creativeSnapshot);
  db.importRows([row(b,middle)]);
  assert.equal(read().creativeSnapshot,previous.creativeSnapshot);
  db.saveRules({space:'live',values:{...db.review(previous.query,true).insights.policy,minConversions:17}});
  const small=read();
  assert(!small.comparable);
  assert.match(small.reasons.join(''),/样本不足/);
  assert.notEqual(small.creativeSnapshot,previous.creativeSnapshot);
  assert.equal(small.snapshot,previous.snapshot);
  assert.throws(()=>db.submit(request(previous)),/对照已变化/);
});

test('MCP suggestions bind active placements and are invalidated by a policy change or archived video',t=>{
  const {db,read,query,file}=setup(t,[row(),row(extra,shift(start,-1)),row('local/1/outsider')],[a,extra]);
  const detail=invoke(db,'get_creative_review',query);
  assert.equal(detail.query.account,'1');
  assert.deepEqual(detail.items[0].eligibleTargets,[a]);
  assert.deepEqual(detail.items[0].targets,[a,extra]);
  for(const target of [undefined,'local/1/outsider',extra])
    assert.throws(()=>db.submit(request(detail,{...suggestion,target})),/投放对象/);
  assert.throws(()=>db.submit(request(detail,{...suggestion,goal:'projectCost'})),/转化成本/);
  assert.throws(()=>db.submit({...request(detail),creativeId:undefined}),/档案编号/);
  assert.throws(()=>db.submit({...request(detail),creativeSnapshot:undefined}),/对照已变化/);
  const broad=db.review({...detail.query,account:undefined});
  assert.throws(()=>db.submit({...request(detail),query:broad.query,snapshot:broad.snapshot}),/范围不一致/);
  const {receipts:[{id}]}=invoke(db,'submit_suggestions',request(detail));
  const idea=db.idea('live',id);
  assert.equal(idea.goal,'cpa');
  assert.equal(idea.creativeId,file.id);
  assert.equal(idea.creativeSnapshot,detail.creativeSnapshot);
  assert(!idea.stale);
  db.saveRules({space:'live',values:{...db.review(detail.query,true).insights.policy,minSpend:500}});
  assert(db.idea('live',id).stale);
  assert.throws(()=>db.decide({id,expected:'new',status:'accepted'}),/已变化/);
  db.studio.assetAction({...file,op:'archive'});
  assert(read().archived);
  assert(!read().canSubmit);
  assert.throws(()=>db.submit(request(read())),/归档/);
});

test('unlinked archives never borrow unrelated spend or suggest actions on a different video',t=>{
  const {db,read}=setup(t,[row()],[]);
  const result=read();
  assert.deepEqual(result.items,[]);
  assert(!result.canSubmit);
  assert.equal(result.full.cost,null);
  assert.throws(()=>db.submit(request(result)),/没有可回传/);
});

test('two placements on disjoint dates have no matched volume; changes to links require a fresh review',t=>{
  const {db,file,read}=setup(t,[row(a,start),row(b,middle),row(c,end)],[a,b]);
  const initial=read();
  assert.equal(initial.activeAccounts,2);
  assert.deepEqual(initial.commonDates,[]);
  assert.equal(initial.matched.conversions,null);
  assert.match(initial.reasons.join(''),/无完整共同日期/);
  const [{id}]=db.submit(request(initial));
  db.studio.assetAction({...spec,...file,targets:[a,c]});
  assert(db.idea('live',id).stale);
  assert.throws(()=>db.submit(request(initial)),/更新|变化|不一致/);
  assert.equal(read().query.platform,'all');
  assert.equal(db.creativeReview.read({id:file.id}).query.end,end);
});

test('a single linked account is unaffected by a different account failing its daily sync',t=>{
  const {db,read}=setup(t,[row(),row(b)],[a]);
  const before=read();
  const run=db.journal.start({space:'live',platform:'local',account:'2',level:'material',start,end},
    {origin:'manual',axes:['daily']},Date.now());
  assert.equal(read().snapshot,before.snapshot);
  assert.equal(read().canSubmit,true);
  const [{id}]=db.submit(request(before));
  db.journal.finish(run,'error','PRIVATE ERROR',Date.now());
  assert(!db.idea('live',id).stale);
});

test('one platform can align dates and submit even when the other runs on different days',t=>{
  const {db,read,query}=setup(t,[row(),row(b),row(c,end)],[a,b,c]);
  assert.deepEqual(read().commonDates,[]);
  const own=invoke(db,'get_creative_review',{...query,platform:'local'});
  assert.deepEqual(own.availablePlatforms,['ad','local']);
  assert.equal(own.query.platform,'local');
  assert.equal(own.comparable,true);
  assert.deepEqual(own.commonDates,[start]);
  assert.equal(own.full.cost,400);
  assert.equal(own.matched.cost,400);
  assert.equal(read({platform:'local',start:undefined,end:undefined}).query.end,start);
  const {receipts:[{id}]}=invoke(db,'submit_suggestions',request(own));
  assert.equal(db.idea('live',id).stale,false);
  assert.throws(()=>db.submit(request(own,{...suggestion,target:c})),/投放对象/);
  const run=db.journal.start({space:'live',platform:'ad',account:'1',level:'material',start,end},
    {origin:'manual',axes:['daily']},Date.now());
  run.parts=[{axis:'daily',status:'error',message:'PRIVATE ERROR',rows:0}];
  db.journal.finish(run,'error','PRIVATE ERROR',Date.now());
  assert.equal(read().canSubmit,false);
  assert.equal(read({platform:'local'}).canSubmit,true);
  assert.equal(db.idea('live',id).stale,false);
});

test('a wider review gap is distinguished from a failed linked account when submitting',t=>{
  const {db,read}=setup(t,[row(),row(b),row('local/3/071')],[a,b]);
  const run=db.journal.start({space:'live',platform:'local',account:'3',level:'material',start,end},
    {origin:'manual',axes:['daily']},Date.now());
  run.parts=[{axis:'daily',status:'error',message:'PRIVATE ERROR',rows:0}];
  db.journal.finish(run,'error','PRIVATE ERROR',Date.now());
  const v=read();
  assert.equal(v.comparable,true);
  assert.equal(v.canSubmit,false);
  assert.match(v.submitReason,/其他账户/);
  assert.throws(()=>db.submit(request(v)),/同步未完成/);
});
