import {createHash} from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../src/store.mjs';
import {dayNow,shift} from '../src/domain.mjs';

const account='123456',planId='9000000000000000001',materialId='9000000000000000002',other='9000000000000000003';
const day=shift(dayNow(),-270),row={day,planId,cents:72,impressions:30,clicks:4,conversions:0};
const daily={day,account,platform:'local',name:'A',level:'plan',objectId:planId,cost:0.72,impressions:30,clicks:4,conversions:0};
function open(t,platform='local'){
  const s=openStore(':memory:'),owner=(platform==='ad'?'ad:':'')+account;
  t.after(()=>s.close());
  const run=input=>s.detailSync.call(owner,{account:owner,...input});
  const next=()=>run({op:'next'}).task;
  const commit=({token,...task},rows,extra={})=>run({op:'commit',token,report:{...task,account,verified:true,rows,metric:'转化数',...extra}});
  const read=(objectId=planId,level='plan',d=day)=>s.review({platform,account,objectId,level,start:d,end:d});
  return {s,owner,next,commit,run,read,status:()=>s.detailSync.status(owner)};
}
test('ad distinguishes empty source days from unmatched video and retains daily and hourly facts',t=>{
  const {s,owner,next,commit,run,read,status}=open(t,'ad');
  const d=next(),last=d.end,first=shift(last,-1);
  const rows=[first,last].map(day=>({...row,day}));
  commit(d,rows);
  commit(next(),rows.map(r=>({...r,bucket:'09'})));
  const task=next();assert.equal(task.kind,'pairs');
  assert.throws(()=>commit(task,[],{empty:true,reportedDays:[last]}),/基础素材日期/);
  assert.throws(()=>commit(task,[{...rows[0],materialId}],{empty:false,reportedDays:[last]}),/基础素材日期/);
  assert.throws(()=>commit(task,[],{empty:false,reportedDays:[shift(first,-1)]}),/基础素材日期/);
  commit(task,[],{empty:false,reportedDays:[last]});
  assert.equal(status().hours,2);assert.equal(status().pairs,0);
  assert.match(status().issues.find(r=>r.day===first).issue,/0 行/);
  assert.match(status().issues.find(r=>r.day===last).issue,/未返回该计划/);
  assert.equal(read(planId,'plan',first).totals.cost,0.72);
  s.detailSync.reset(owner,false,true);
  const retry=run({op:'next',retryRanges:true}).task;
  assert.equal(retry.start,last);assert.equal(retry.end,last);
  commit(retry,[],{empty:true,reportedDays:[]});
  s.detailSync.reset(owner,false,true);
  const both=run({op:'next',retryRanges:true}).task;
  assert.equal(both.start,first);assert.equal(both.end,last);
  commit(both,rows.map(r=>({...r,materialId})),{empty:false,reportedDays:[first,last]});
  assert.equal(status().pairs,2);assert.equal(status().waiting,0);
});
test('local historical detail remains eligible after daily import, validates tickets and links both ways',t=>{
  const {s,owner,next,commit,read,status}=open(t);
  s.importRows([daily,{...daily,day:shift(dayNow(),-750)}]);
  assert.equal(status().expired,1);
  const a=next();assert.equal(a.kind,'hours');assert.equal(a.start,day);
  const hours=[{...row,bucket:'09'}];
  assert.throws(()=>commit(a,hours,{account:'123457'}),/账户/);
  assert.throws(()=>commit(a,[...hours,...hours]),/重复/);
  assert.throws(()=>s.detailSync.call('123457',{account:owner,op:'next'}),/授权/);
  commit(a,hours);
  assert.throws(()=>commit(a,hours),/失效/);
  const b=next();assert.equal(b.kind,'pairs');assert.equal(b.planId,planId);
  assert.throws(()=>commit(b,[{...row,planId:other,materialId}]),/指定计划/);
  commit(b,[{...row,materialId}],{videos:[{...row,objectId:materialId,name:'V'}]});
  assert.equal(next(),undefined);
  assert.equal(read().delivery.hours[0].bucket,'09');
  assert.equal(read().delivery.related[0].objectId,materialId);
  assert.equal(read(materialId,'material').delivery.related[0].objectId,planId);
  assert.equal(status().pairs,1);assert.equal(status().hours,1);
  assert.equal(read().totals.cost,0.72);
});
test('local batch verifies original project IDs and shared video daily before committing',t=>{
  const {s,next,commit,run,read,status}=open(t);
  s.importRows([daily,{...daily,objectId:other}]);
  commit(next(),[{...row,bucket:'09'},{...row,planId:other,bucket:'09'}]);
  const task=run({op:'next',projectColumn:true}).task;
  assert.equal(task.planId,'');assert.deepEqual(task.projectIds.sort(),[planId,other]);
  const edges=[{...row,materialId},{...row,planId:other,materialId}];
  const video={...row,objectId:materialId,cents:144,clicks:8,impressions:60,name:'V'};
  const extra={dimension:'项目ID',videos:[video]};
  assert.throws(()=>commit(task,edges),/独立/);
  assert.throws(()=>commit(task,edges,{...extra,dimension:'名称'}),/独立/);
  assert.throws(()=>commit(task,[{...edges[0],planId:'54321'}],extra),/指定计划/);
  assert.throws(()=>commit(task,[...edges,edges[0]],extra),/重复/);
  assert.throws(()=>commit(task,edges,{...extra,videos:[{...video,clicks:7}]}),/超出/);
  assert.throws(()=>commit(task,edges,{...extra,videos:[{...video,objectId:'56789'}]}),/超出/);
  assert.equal(status().pairs,0);
  commit(task,edges,extra);
  assert.equal(status().pairs,2);assert.equal(next(),undefined);
  const material=read(materialId,'material');
  assert.equal(material.totals.cost,1.44);
  assert.deepEqual(material.delivery.related.map(x=>x.objectId).sort(),[planId,other]);
});
test('large local video reports use the full daily count to choose a smaller window',t=>{
  const {s,next,commit,run}=open(t);
  const days=[day,shift(day,-1),shift(day,-2),shift(day,-3)];
  const plans=days.flatMap(d=>[planId,other].map(objectId=>({...daily,day:d,objectId})));
  s.importRows([...plans,...[28,43,45,27].flatMap((n,i)=>Array.from({length:n},(_,j)=>
    ({...daily,day:days[i],objectId:String(870000+j),level:'material'})))]);
  commit(next(),plans.map(x=>({...row,planId:x.objectId,day:x.day,bucket:'09'})));
  const old=next();assert.equal(old.start,days[3]);assert.ok(old.planId);
  const a=run({op:'next',projectColumn:true}).task;
  assert.equal(a.end,day);assert.equal(a.start,days[1]);assert.equal(a.projectIds.length,2);
  s.importRows(Array.from({length:75},(_,i)=>({...daily,objectId:String(880000+i),level:'material'})));
  const b=run({op:'next',projectColumn:true}).task;
  assert.equal(b.start,day);assert.equal(b.end,day);assert.equal(b.projectIds.length,2);
});
for(const reason of ['pages','report'])test('a multi-day '+reason+' failure splits once before single-plan retries',t=>{
  const {s,owner,next,commit,run}=open(t);
  const days=[day,shift(day,-1)];
  const plans=days.flatMap(d=>[planId,other].map(objectId=>({...daily,day:d,objectId})));
  s.importRows(plans);
  commit(next(),plans.map(x=>({...row,planId:x.objectId,day:x.day,bucket:'09'})));
  const take=()=>run({op:'next',projectColumn:true}).task;
  const fail=task=>{run({op:'failed',token:task.token,reason});s.detailSync.reset(owner,false,true)};
  const a=take();assert.equal(a.start,days[1]);assert.equal(a.projectIds.length,2);fail(a);
  const b=take();assert.equal(b.start,b.end);assert.equal(b.projectIds.length,2);fail(b);
  const c=take();assert.equal(c.start,c.end);assert.ok(c.planId);assert.equal(c.projectIds,undefined);
});
test('a column error uses individual filters and a missing project switches to the ID column',t=>{
  const {s,owner,next,commit,run}=open(t);
  s.importRows([daily,{...daily,objectId:other}]);
  commit(next(),[{...row,bucket:'09'},{...row,planId:other,bucket:'09'}]);
  const take=()=>run({op:'next',projectColumn:true}).task;
  const fail=(task,reason)=>{
    run({op:'failed',token:task.token,reason});
    s.detailSync.reset(owner,false,true);
  };
  const batch=take();assert.equal(batch.projectIds.length,2);fail(batch,'columns');
  const one=take();assert.ok(one.planId);assert.equal(one.projectIds,undefined);
  commit(one,[{...row,planId:one.planId,materialId}],{videos:[{...row,objectId:materialId}]});
  const last=take();fail(last,'project');
  const retry=take();assert.deepEqual(retry.projectIds,[last.planId]);
  commit(retry,[{...row,planId:last.planId,materialId:'34567'}],{dimension:'项目ID',videos:[{...row,objectId:'34567'}]});
  assert.equal(next(),undefined);
});
test('retry a missing detail independently, never use one filtered local report as an account video total',t=>{
  const {s,owner,run,next,commit,status,read}=open(t);
  s.importRows([daily]);
  run({op:'failed',token:next().token,reason:'calendar'});
  const b=next();assert.equal(b.kind,'pairs');
  commit(b,[{...row,materialId}]);
  assert.equal(status().waiting,2);assert.equal(next(),undefined);
  assert.equal(read().delivery.related.length,0);
  s.detailSync.reset(owner,false,true);
  const a=next();assert.equal(a.start,a.end);
  commit(a,[{...row,cents:800,bucket:'01'}]);
  assert.equal(read().delivery.hours.length,0);
  assert.equal(next().kind,'pairs');
});
test('ad history can start with no daily data, fills video totals across plans only once and never revises existing dailies',t=>{
  const {s,next,commit,status,read}=open(t,'ad');
  const d=next();assert.equal(d.kind,'days');
  const date=d.end,r={...row,day:date},p={...r,planId:other};
  assert.throws(()=>commit(d,[]),/空项目/);
  commit(d,[r,p]);
  assert.equal(status().days,30);
  const a=next();assert.equal(a.kind,'hours');
  commit(a,[{...r,bucket:'00'},{...p,bucket:'23'}]);
  const b=next();assert.equal(b.kind,'pairs');assert.equal(b.planId,'');
  commit(b,[{...r,materialId},{...p,materialId}]);
  const obj=read(materialId,'material',date);
  assert.equal(obj.totals.cost,1.44);
  assert.equal(obj.delivery.related.length,2);
  assert.equal(read(other,'plan',date).delivery.related[0].cost,0.72);
  assert.equal(status().hours,2);assert.equal(status().pairs,2);
  const c=next();assert.equal(c.kind,'days');
  commit(c,[],{empty:true});assert.equal(status().days,60);
  s.importRows([{...daily,platform:'ad',day:date,cost:3.21}]);
  assert.equal(next().kind,'hours');
  assert.equal(read(planId,'plan',date).totals.cost,3.21);
});
test('manual hours are protected even when a late automatic response arrives',t=>{
  const {s,next,commit,read}=open(t);
  s.importRows([daily]);
  const a=next(),data={account,platform:'local',hours:[{...row,bucket:'11'}]};
  s.delivery.apply({...data,snapshot:s.delivery.preview(data).snapshot});
  commit(a,[{...row,bucket:'12'}]);
  assert.equal(read().delivery.hours[0].bucket,'11');
});

test('a verified ad recheck can discover earlier dates without deleting linked records',t=>{
  const {s,owner,next,commit,status,read}=open(t,'ad');
  s.desktop.link({op:'pair',account:owner,fingerprint:'a'.repeat(64),merchant:'ad:品牌',merchantName:'品牌',accountName:'分店'});
  const d=next(),r={...row,day:d.start};
  commit(d,[r]);
  commit(next(),[{...r,bucket:'01'}]);
  commit(next(),[{...r,materialId}]);
  assert.equal(status().first,d.start);
  s.desktop.link({op:'rescan-ad',account:owner});
  assert.equal(status().days,0);
  assert.equal(read(planId,'plan',d.start).delivery.related.length,1);
  assert.equal(next().kind,'days');
});

function paired(t){
  const api=open(t),token='c'.repeat(64),fingerprint=createHash('sha256').update(token).digest('hex');
  api.s.desktop.link({op:'pair',account,fingerprint});
  const send=data=>api.s.desktop.receive('Bearer '+token,{account,...data});
  const today=dayNow(),date=shift(today,-8);
  const report=(conversions,options={})=>({today,start:date,end:shift(today,-1),historyVersion:1,empty:false,
    metric:'线索留资数(计费时间)',project:[{...row,day:date,objectId:planId,name:'P',conversions}],
    video:[{...row,day:date,objectId:materialId,name:'M',conversions}],...options});
  return {...api,send,report,date};
}
test('late attribution rechecks one confirmed daily before retrying hours and related videos without resetting history',t=>{
  const {s,send,report,date,run,commit,status,read}=paired(t);
  send(report(1));
  const history=s.desktop.list()[0].history;
  const task=()=>run({op:'next',recheck:true}).task;
  const hours=[{...row,day:date,bucket:'12',conversions:2}];
  const bad=commit(task(),hours);
  assert.match(bad.status,/转化 1 → 2/);
  assert.equal(status().toReview,1);
  assert.equal(status().issues[0].attempt,1);
  assert(status().nextRetry);
  const check=task();
  assert.equal(check.kind,'recheck');
  assert.equal(check.start,date);assert.equal(check.end,date);
  const body=report(2,{backfill:true,end:date,recheck:check.token});
  assert.throws(()=>send({...body,recheck:'wrong'}),/复核/);
  assert.throws(()=>send({...body,start:shift(date,-1)}),/单日/);
  assert.throws(()=>send({...body,empty:true,project:[]}),/复核/);
  assert.throws(()=>send({...body,project:[{...body.project[0],objectId:other}]}),/待核对的计划/);
  const repair=send(body);
  assert.equal(repair.updated,2);
  assert.match(repair.status,/转化 1 → 2/);
  assert.throws(()=>send(body),/复核任务/);
  assert.deepEqual(s.desktop.list()[0].history,history);
  assert.equal(read(planId,'plan',date).totals.conversions,2);
  const a=task(),b=()=>task();
  assert.equal(a.kind,'hours'); // Retry the repaired day before the ordinary queue.
  const finish=q=>commit(q,q.kind==='hours'?hours:[{...row,day:date,materialId,conversions:2}]);
  finish(a);finish(b());
  assert.equal(status().waiting,0);assert.equal(status().hours,1);assert.equal(status().pairs,1);
  assert.equal(task(),undefined);
});
test('manual daily corrections survive recheck and unresolved differences cannot spin',t=>{
  const {s,send,report,date,run,commit,read,status}=paired(t);
  send(report(1));
  s.importRows([{...daily,day:date,name:'手工',conversions:3}]);
  const task=()=>run({op:'next',recheck:true}).task;
  const hours=[{...row,day:date,bucket:'12',conversions:2}];
  commit(task(),hours);
  const check=task();
  const result=send(report(2,{backfill:true,end:date,recheck:check.token}));
  assert.equal(result.conflicts,1);
  assert.equal(read(planId,'plan',date).totals.conversions,3);
  for(let i=0;i<2;i++){
    const gap=task();
    assert.notEqual(gap.kind,'recheck');
    if(gap.kind==='hours')commit(gap,hours);
    else run({op:'failed',reason:'loading',token:gap.token});
  }
  assert.equal(task(),undefined);
  assert(status().nextRetry);assert.equal(status().waiting,2);
});
test('paired sync log allowlists diagnostic fields and keeps a separate successful daily timestamp',t=>{
  const {s,send,report}=paired(t);
  const diagnostic={version:'0.6.16',stage:'video',first:'conversion',attempts:2,skipped:true,raw:'PRIVATE'};
  send({...report(1),diagnostic});
  send({failure:'report',reason:'conversion',diagnostic:{...diagnostic,stage:'PRIVATE',first:'PRIVATE'}});
  const item=s.desktop.list()[0];
  assert.match(item.status,/转化数列/);
  assert.match(item.logs[1].details[0],/本地推视频.*已重试 1 次.*已恢复.*今日预览未刷新/);
  assert(!JSON.stringify(item.logs).includes('PRIVATE'));
  assert.equal(item.lastDaily,item.logs[1].at);
  for(let i=0;i<26;i++)send({failure:'report',reason:'timeout'});
  assert.equal(s.desktop.list()[0].lastDaily,item.lastDaily);
});

test('recheck rejects stale days and a failed recheck leaves other dates available',t=>{
  const {s,send,report,date,run,commit,read}=paired(t);
  send(report(1));
  const task=()=>run({op:'next',recheck:true}).task;
  commit(task(),[{...row,day:date,bucket:'12',conversions:2}]);
  const check=task();
  s.importRows([{...daily,day:date,name:'changed',conversions:4},{...daily,day}]);
  assert.throws(()=>send(report(2,{backfill:true,end:date,recheck:check.token})),/已变化/);
  run({op:'failed',token:check.token,reason:'loading'});
  assert.equal(read(planId,'plan',date).totals.conversions,4);
  assert.notEqual(task().kind,'recheck');
});

for(const platform of ['local','ad'])test(platform+' settings backfill uses distinct historical project IDs, not recent rows or hourly coverage',t=>{
  const {s,owner,run,read,status}=open(t,platform);
  const report={...daily,platform};
  s.importRows([report,{...report,day:shift(day,-4)},{...report,objectId:other},{...report,account:'777777',objectId:materialId}]);
  const claim=()=>run({op:'next',settings:true}).task;
  const first=claim();
  assert.equal(first.kind,'settings');
  assert.deepEqual(first.planIds,[planId,other]);
  const send=(task,rows,patch={})=>run({op:'commit',token:task.token,report:{
    ...task,platform,account,verified:true,rows,...patch
  }});
  const found={planId,fields:{项目预算:'按日预算 50 元',优化目标:'转化',地域:'全国'}};
  assert.throws(()=>send(first,[found],{account:'777777'}),/账户/);
  assert.throws(()=>send(first,[found],{platform:platform==='ad'?'local':'ad'}),/账户/);
  assert.throws(()=>send(first,[found,found]),/重复/);
  assert.throws(()=>send(first,[found,{...found,planId:materialId}]),/计划/);
  assert.throws(()=>send(first,[found,{planId:other,fields:{预算:'10',unknown:'not allowed'}}]),/未知/);
  assert.equal(read().delivery.settings,null);
  send(first,[found,{planId:other,fields:{状态:'已暂停'}}]);
  assert.throws(()=>send(first,[found]),/失效/);
  assert.deepEqual(read().delivery.settings.fields,found.fields);
  assert.equal(read(other).delivery.settings,null);
  assert.equal(status().settings,1);assert.equal(status().plans,2);assert.equal(status().waiting,1);
  assert.notEqual(claim()?.kind,'settings');
  s.detailSync.reset(owner,false,true);
  const retry=claim();
  assert.deepEqual(retry.planIds,[other]);
  send(retry,[{...found,planId:other}]);
  assert.equal(status().settings,2);assert.equal(status().settingsDue,0);assert.equal(status().waiting,0);
  assert.equal(read().totals.cost,0.72);
  assert.notEqual(claim()?.kind,'settings');
});

test('manual settings survive a queued response, prior verified snapshots survive poorer list results',t=>{
  const {s,owner,read,run,status}=open(t);
  s.importRows([daily]);
  const task=run({op:'next',settings:true}).task;
  const input=fields=>({platform:'local',account,settings:[{planId,fields}]});
  const first=input({项目预算:'60 元',出价:'2 元'});
  const second=input({项目预算:'70 元',出价:'3 元'});
  s.delivery.apply(first,owner);
  assert.equal(s.delivery.apply(input({项目预算:'80 元'}),owner).counts.kept,1);
  s.delivery.apply(second,owner);
  assert.equal(read().delivery.previousSettings[0].fields.项目预算,'60 元');
  const web=input({地域:'浙江'});
  s.delivery.apply({...web,...s.delivery.preview(web)});
  run({op:'commit',token:task.token,report:{...task,platform:'local',account,verified:true,rows:first.settings}});
  assert.equal(s.delivery.apply(first,owner).counts.kept,1);
  assert.equal(read().delivery.settings.fields.地域,'浙江');
  assert.equal(read().delivery.previousSettings.length,2);
  assert.equal(status().settingsDue,0);
});
test('bounded batches include older and zero-spend projects, without issuing new tasks to legacy runners',t=>{
  const {s,run,owner,status}=open(t);
  s.importRows([...Array.from({length:10},(_,i)=>({...daily,objectId:String(30000+i)})),
    {...daily,day:shift(dayNow(),-750),cost:0,impressions:0,clicks:0}]);
  assert.equal(status().plans,11);
  assert.equal(run({op:'next'}).task.kind,'hours');
  const first=run({op:'next',settings:true}).task;
  assert.equal(first.planIds.length,8);
  run({op:'failed',token:first.token,reason:'settings'});
  const second=run({op:'next',settings:true}).task;
  assert.equal(second.planIds.length,2);
  run({op:'failed',token:second.token,reason:'settings'});
  assert.deepEqual(run({op:'next',settings:true}).task.planIds,[planId]);
  assert.equal(s.detailSync.status(owner).waiting,10);
});

test('protected plan and material differences are independent, explicit, and reversible before applying',t=>{
  const {s,send,report,date,run,commit,read,status}=paired(t);
  const api=s.desktop.differences;
  const sales={leads:4,qualified:3,pending:0,quoted:2,won:1};
  s.importRows([{...daily,day:date,name:'手工计划',conversions:5,...sales},
    {...daily,day:date,level:'material',objectId:materialId,name:'原片',conversions:5}]);
  const hours=[{...row,day:date,bucket:'12',conversions:6}];
  const next=()=>run({op:'next',recheck:true}).task;
  commit(next(),hours);
  assert.equal(api.list({account}).total,0);
  const recheck=next();
  send(report(6,{backfill:true,end:date,recheck:recheck.token}));
  assert.equal(api.list({account}).total,2);
  const plan=api.list({account}).rows.find(r=>r.level==='plan');
  assert.equal(plan.original.conversions,5);
  assert.equal(plan.proposed.conversions,6);
  const finish=task=>commit(task,task.kind==='hours'?hours:[{...row,day:date,materialId,conversions:6}]);
  finish(next());finish(next());
  const update=(revision,decision)=>api.decide({account,revision,decision});
  assert.throws(()=>update(plan.revision,'unknown'),/处理方式/);
  update(plan.revision,'keep');
  assert.throws(()=>update(plan.revision,'platform'),/已变化/);
  assert.equal(status().paused,2);
  assert.equal(status().waiting,0);
  assert.equal(s.webhooks.snapshot().details.length,0);
  assert.equal(run({op:'next',recheck:true}).pending,0);
  assert.equal(read(planId,'plan',date).totals.conversions,5);
  assert.equal(api.list({account}).rows[0].level,'material');
  send(report(6));
  assert.equal(s.desktop.list()[0].differences.kept,1);
  const kept=api.list({account,tab:'kept'}).rows[0];
  update(kept.revision,'resume');
  assert.equal(status().paused,0);
  assert.equal(status().ready,2);
  const stale=next();
  const item=api.list({account}).rows.find(r=>r.level==='plan');
  api.decide({account,revision:item.revision,decision:'platform',proposed:{conversions:888}});
  assert.throws(()=>commit(stale,hours),/失效/);
  assert.throws(()=>update(item.revision,'platform'),/已变化/);
  const result=read(planId,'plan',date);
  assert.equal(result.totals.conversions,6);
  assert.equal(result.totals.qualified,3);
  assert.equal(result.objects[0].name,'手工计划');
  assert.equal(read(materialId,'material',date).totals.conversions,5);
  assert.equal(api.list({account}).total,1);
  finish(next());finish(next());
  assert.equal(status().waiting,0);
  assert.equal(status().hours,1);
  send(report(7));
  assert.equal(read(planId,'plan',date).totals.conversions,6);
  assert.equal(api.list({account}).total,2);
});

test('daily difference decisions require the same paired owner, subject, original and platform revision',t=>{
  const {s,send,report,date,read}=paired(t),api=s.desktop.differences;
  const second='654321';
  s.desktop.link({op:'pair',account:second,merchant:'87654',merchantName:'乙',accountName:'乙',fingerprint:'e'.repeat(64)});
  send(report(1));
  s.importRows([{...daily,day:date,name:'人工修改',conversions:3}]);
  send(report(2));
  const first=api.list({account}).rows[0];
  assert.equal(first.manual,1);
  const decide=(r,decision='platform',owner=account)=>api.decide({account:owner,revision:r.revision,decision});
  assert.throws(()=>decide(first,'platform',second),/已变化/);
  assert.throws(()=>s.scoped('87654',()=>decide(first)),/主体/);
  assert.throws(()=>s.scoped('87654',()=>api.list({account})),/主体/);
  assert.equal(s.scoped('87654',()=>s.desktop.list().length),1);
  decide(first,'keep');
  send(report(4));
  assert.equal(api.list({account}).kept,0);
  const revised=api.list({account}).rows[0];
  assert.notEqual(first.revision,revised.revision);
  assert.throws(()=>decide(first),/已变化/);
  s.importRows([{...daily,day:date,name:'第二次修正',conversions:8}]);
  assert.equal(api.list({account}).total,0);
  assert.throws(()=>decide(revised),/已变化/);
  assert.equal(read(planId,'plan',date).totals.conversions,8);
  send(report(4));
  assert.equal(api.list({account}).total,1);
  send(report(8));
  assert.equal(api.list({account}).total,0);
  send(report(4));
  s.desktop.link({op:'revoke',account});
  assert.throws(()=>api.list({account}),/配对/);
  assert.equal(api.summary(account).total,0);
});

test('missing settings keep separate bounded reasons and no synthetic snapshots',t=>{
  const {s,run,status,read}=open(t);
  const all=[planId,other,materialId,'99999'];
  s.importRows(all.map(objectId=>({...daily,objectId})));
  const task=run({op:'next',settings:true}).task;
  const result=run({op:'commit',token:task.token,report:{...task,platform:'local',account,verified:true,rows:[],
    issues:{[planId]:'unavailable',[other]:'incomplete',[materialId]:'settingsDate','99999':'private-page-content'}}});
  assert.equal(status().waiting,4);
  assert.equal(status().settings,0);
  assert.equal(read().delivery.settings,null);
  for(const reason of ['管理列表未显示','项目可见','未开放历史日期','未读到计划设置'])assert(result.status.includes(reason));
  assert(!JSON.stringify(status()).includes('private-page-content'));
});

test('ad history reads the next untouched window before automated retries, but honors a manual retry',t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-09-30T02:00:00Z')});
  const {s,run,owner,next,status}=open(t,'ad');
  const first=next();
  run({op:'failed',reason:'range',token:first.token});
  t.mock.timers.tick(6*60000);
  const fresh=next();
  assert.equal(fresh.kind,'days');
  assert.equal(fresh.end,shift(first.start,-1));
  assert.equal(status().ready,30);
  s.detailSync.reset(owner,false,true);
  const manual=next();
  assert.equal(manual.start,first.end);
  assert.equal(manual.end,manual.start);
});

test('ad history catch-up keeps new hourly tasks available for the next regular run',t=>{
  const {run,commit,next,status}=open(t,'ad');
  const first=next();
  commit(first,[{...row,day:first.end}]);
  const second=run({op:'next',historyOnly:true,settings:true}).task;
  assert.equal(second.kind,'days');
  assert.equal(second.end,shift(first.start,-1));
  run({op:'failed',token:second.token,reason:'report'});
  assert.equal(status().days,30);
  assert.equal(next().kind,'hours');
});

test('new client can combine explicitly retried continuous days without marking a failed range complete',t=>{
  const {s,run,owner,status}=open(t,'ad');
  const claim=()=>run({op:'next',retryRanges:true}).task;
  const first=claim();
  run({op:'failed',token:first.token,reason:'report'});
  s.detailSync.reset(owner,false,true);
  const retry=claim();
  assert.equal(retry.start,first.start);assert.equal(retry.end,first.end);
  run({op:'failed',token:retry.token,reason:'range'});
  assert.equal(status().days,0);
  assert.equal(claim().end,shift(first.start,-1));
});

test('verified report dimensions stay bound to the plan and day, independently of manual settings',t=>{
  const {s,run,read,status}=open(t);
  s.importRows([daily]);
  const task=run({op:'next',settings:true}).task;
  assert.deepEqual(task.reportDays,{[planId]:day});
  const fields={营销场景:'线索收集',投放类型:'标准投放'};
  const report={objectId:planId,day,reportFields:fields};
  const send=reportRows=>run({op:'commit',token:task.token,report:{...task,platform:'local',account,verified:true,rows:[],reportRows}});
  for(const bad of [[{...report,objectId:other}],[{...report,day:shift(day,-1)}],[report,report],
    [{...report,reportFields:{出价:'8 元'}}],[{...report,reportFields:{投放类型:'--'}}]])assert.throws(()=>send(bad));
  assert.equal(read().delivery.reportSettings,undefined);
  send([report]);
  assert.equal(status().reportOnly,1);
  assert.equal(status().settings,0);
  assert.equal(status().settingsDue,1);
  assert.equal(read().delivery.settings,null);
  assert.deepEqual(read().delivery.reportSettings.fields,fields);
  const manual={platform:'local',account,settings:[{planId,fields:{出价:'25 元'}}]};
  s.delivery.apply({...manual,...s.delivery.preview(manual)});
  assert.equal(read().delivery.settings.fields.出价,'25 元');
  assert.equal(read().delivery.reportSettings.day,day);
  assert.equal(status().reportOnly,0);
});

test('report-backed search plans use their own management tab and distinguish a settings-only gap',t=>{
  const {s,owner,run,status}=open(t);
  const empty={...daily,cost:0,clicks:0,impressions:0};
  s.importRows([empty,{...empty,objectId:other}]);
  const first=run({op:'next',settings:true}).task;
  run({op:'commit',token:first.token,report:{...first,platform:'local',account,verified:true,rows:[],
    reportRows:[{objectId:planId,day,reportFields:{投放类型:'搜索'}},{objectId:other,day,reportFields:{投放类型:'通投'}}]}});
  assert.equal(run({op:'next',settings:'status'}).settingsOnly,true);
  assert.equal(status().reportOnly,2);
  s.detailSync.reset(owner,false,true);
  for(const id of [planId,other]){
    const task=run({op:'next',settings:true}).task;
    assert.deepEqual(task.planIds,[id]);assert.equal(!!task.search,id===planId);
    run({op:'commit',token:task.token,report:{...task,platform:'local',account,verified:true,rows:[{planId:id,fields:{项目预算:'100 元'}}]}});
  }
  assert.equal(run({op:'next',settings:'status'}).settingsOnly,false);
  assert.equal(status().settingsDue,0);
});

test('dense hourly tasks keep dates together and a ready retry can run before old unread material',t=>{
  const {s,run,owner}=open(t);
  s.importRows(Array.from({length:7},(_,i)=>Array.from({length:11},(_,j)=>({...daily,day:shift(day,-i),objectId:String(50000+j)}))).flat());
  const task=run({op:'next'}).task;
  assert.equal(task.kind,'hours');assert.equal(task.start,shift(day,-1));assert.equal(task.end,day);
  run({op:'failed',token:task.token,reason:'pages'});
  assert.equal(s.detailSync.status(owner).waiting,22);
  const original=Date.now;
  try{
    Date.now=()=>original()+6*60000;
    assert.equal(run({op:'next'}).task.kind,'pairs');
    const retry=run({op:'next',retryDetail:true}).task;
    assert.equal(retry.kind,'hours');assert.equal(retry.end,day);assert.equal(retry.start,day);
  }finally{Date.now=original}
});
const combination=(task,rows=[])=>({kind:'pairs',start:task.start,end:task.end,account,planId:'',source:'素材组合报表',
  dimension:'视频ID',verified:true,metric:'转化数',reportedDays:[...new Set(rows.map(r=>r.day))],empty:!rows.length,rows});
test('combination only fills whole missing days and validates independent identity and plan totals',t=>{
  const {run,next,commit,status,read}=open(t,'ad');
  const d=next(),last=d.end,first=shift(last,-1),rows=[first,last].map(day=>({...row,day}));
  commit(d,rows);
  commit(next(),rows.map(r=>({...r,bucket:'08'})));
  const take=()=>run({op:'next',combination:true}).task;
  const task=take(),a={...rows[0],materialId},b={...rows[1],materialId};
  assert.deepEqual(task.fallbackDays,[last,first]);
  const extra={empty:false,reportedDays:[last]},c=combination(task,[a,{...b,materialId:other}]);
  for(const bad of [{account:'333333'},{start:last},{verified:false},{source:'其他'},{metric:'线索留资数(计费时间)'},{reportedDays:[]},{rows:[a,a,b]}]){
    assert.throws(()=>commit(task,[b],{...extra,combination:{...c,...bad}}));
  }
  assert.match(commit(task,[b],{...extra,combination:c}).status,/素材组合报表补采 1 天/);
  assert.equal(status().pairs,2);
  assert.equal(read(materialId,'material',first).totals.cost,0.72);
  assert.equal(read(materialId,'material',last).totals.cost,0.72);
  assert.equal(read(other,'material',last).totals.cost,0);
});
test('double-empty archive requires a second ticket, a later positive control and hours, with explicit reset',t=>{
  const {s,owner,run,status,commit,read}=open(t,'ad');
  const take=()=>run({op:'next',combination:true,retryRanges:true}).task;
  const plans=[{...row,day},{...row,day:shift(day,1)}];
  s.importRows(plans.map(r=>({...daily,platform:'ad',day:r.day})));
  for(let i=0;i<10;i++)commit(run({op:'next',historyOnly:true}).task,[],{empty:true});
  commit(take(),plans.map(r=>({...r,bucket:'08'})));
  const a=take(),empty={empty:true,reportedDays:[]};
  commit(a,[{...plans[1],materialId}],{empty:false,reportedDays:[plans[1].day],combination:combination(a)});
  assert.equal(status().waiting,1);assert.equal(status().unavailable,0);
  const retry=()=>{s.detailSync.reset(owner,false,true);return take()};
  const b=retry();
  run({op:'failed',token:b.token,reason:'bothEmpty'});
  const c=retry();
  commit(c,[],{...empty,combination:combination(c,[{...plans[0],materialId,cents:43}])});
  assert.equal(status().unavailable,0);assert.match(status().issue,/合计/);
  const e=retry();commit(e,[],{...empty,combination:combination(e)});
  assert.equal(status().unavailable,0);
  const f=retry();commit(f,[],{...empty,combination:combination(f)});
  const st=status();assert.equal(st.unavailable,1);assert.deepEqual(st.unavailableDays,[day]);
  assert.equal(st.waiting,0);assert.equal(st.pairs,1);assert.equal(st.hours,2);
  assert.equal(read().totals.cost,0.72);assert.equal(retry().kind,'days');
  s.detailSync.reset(owner);assert.equal(status().unavailable,0);
});
test('funding extends ad history and keeps account-only spend out of project facts',t=>{
  const {run,commit,status,read,s,owner}=open(t,'ad');
  const take=()=>run({op:'next',origin:true,historyOnly:true}).task;
  const base=status().from;
  for(let i=0;i<25;i++){
    const d=take();assert.equal(d.kind,'days');
    const found=d.start===base;
    commit(d,found?[{...row,day:base}]:[],{empty:!found});
  }
  assert.equal(status().days,749);
  const origin=take(),funded=shift(base,-35),spent=shift(funded,2);
  assert.equal(origin.kind,'origin');
  const proof={source:'充值记录',success:true,funded,spent,ledger:'财务流水',cents:40};
  for(const bad of [{account:'678901'},{success:false},{spent:dayNow()},{cents:0},{ledger:'充值记录'}])
    assert.throws(()=>commit(origin,[],{...proof,...bad}));
  commit(origin,[],proof);
  assert.equal(status().dayCount,784);assert.equal(status().first,base);assert.equal(status().origin.spent,spent);
  const a=take();assert.equal(a.end,shift(base,-1));commit(a,[],{empty:true});
  const b=take();assert.equal(b.start,funded);commit(b,[],{empty:true});
  const ledger=take();assert.equal(ledger.kind,'ledger');
  const paid={day:spent,cents:40},extra={source:'财务流水'};
  for(const bad of [[],[paid,paid],[{...paid,cents:41}],[paid,{day:base,cents:22}]])assert.throws(()=>commit(ledger,bad,extra));
  commit(ledger,[paid],extra);
  assert.equal(status().ledger.checked,35);
  assert.equal(status().days,784);assert.equal(status().total,1);
  assert.equal(read(planId,'plan',spent).totals.cost,0);
  assert.equal(take(),undefined);
  const scan=()=>run({op:'next',origin:true,earlyLedger:true,historyOnly:true}).task;
  const revisit=scan();
  assert.equal(revisit.kind,'origin');
  assert.throws(()=>commit(revisit,[],proof),/流水起始日/);
  assert.throws(()=>commit(revisit,[],{...proof,checkedFrom:revisit.start,spent:shift(spent,1)}),/已有首投/);
  run({op:'failed',token:revisit.token,reason:'pages'});
  assert.equal(status().origin.spent,spent);
  assert.equal(scan(),undefined);
  const earlier=shift(funded,-500);
  // A retry requested by the operator can bring forward the second check.
  s.detailSync.reset(owner,false,true);
  const verify=scan();
  commit(verify,[],{...proof,checkedFrom:verify.start,spent:earlier});
  assert.equal(status().from,earlier);
  assert.equal(status().ledger.from,earlier);
  assert.equal(status().ledger.checked,0);
  assert.equal(scan().kind,'days');
});
test('a completely blank ad project history still checks earlier funding and keeps account spend separate',t=>{
  const {run,commit,status}=open(t,'ad');
  const take=()=>run({op:'next',earlyLedger:true,origin:true,historyOnly:true}).task;
  for(let i=0;i<25;i++)commit(take(),[],{empty:true});
  assert.equal(status().first,'');
  const old=shift(status().from,-10),f=take();
  assert.equal(f.kind,'origin');
  commit(f,[],{source:'充值记录',empty:true,checkedFrom:f.start,spent:old,ledger:'财务流水',cents:72});
  const d=take();assert.equal(d.start,old);commit(d,[],{empty:true});
  const a=take();assert.equal(a.kind,'ledger');assert.equal(a.start,old);
  commit(a,[{day:old,cents:72}],{source:'财务流水'});
  for(let i=0;i<2;i++)commit(take(),[],{empty:true,source:'财务流水'});
  assert.equal(take(),undefined);
  assert.equal(status().ledger.checked,759);assert.equal(status().ledger.rows.length,1);
  assert.equal(status().total,0);assert.equal(status().first,'');
});

const financial={platform:'local',scope:'account'};
function localHistory(t){
  const api=paired(t),{s,send,run}=api,today=dayNow(),through=shift(today,-1);
  const empty={today,historyVersion:1,backfill:true,empty:true,metric:null,project:[],video:[]};
  const take=()=>run({op:'next',origin:true,localFinance:true}).task;
  assert.equal(take(),undefined);
  let history=s.desktop.list()[0].history;
  while(history.next)history=send({...empty,...history.next}).history;
  assert.equal(run({op:'next',origin:true,earlyLedger:true}).task,undefined);
  const task=take();
  assert.equal(task.kind,'origin');assert.equal(task.localFinance,true);
  assert.equal(task.start,shift(today,-3651));assert.equal(task.end,through);
  const proof={...financial,source:'充值记录',empty:true,checkedFrom:task.start};
  return {...api,take,task,empty,proof,today,through,history};
}
test('local financial history checks the paired account and never treats credits as spending',t=>{
  const {commit,status,task,proof,take,through}=localHistory(t);
  const credit={...proof,transferred:shift(through,-1100),deposited:shift(through,-900)};
  for(const bad of [{platform:'ad'},{account:other},{scope:''},{source:'账户信息'},{checkedFrom:through},
    {transferred:dayNow()},{deposited:shift(task.start,-1)},{funded:through},{empty:false},{spent:through,cents:3}]){
    assert.throws(()=>commit(task,[],{...credit,...bad}));
  }
  commit(task,[],credit);
  assert.equal(take(),undefined);
  assert.equal(status().origin.transferred,credit.transferred);assert.equal(status().origin.deposited,credit.deposited);
  assert.equal(status().origin.spent,undefined);assert.equal(status().first,'');assert.equal(status().ledger,undefined);
  assert.equal(status().total,0);
});
test('local wallet crosses old empty years without extending the project picker or retrying confirmed empty reports',t=>{
  const {s,commit,status,take,task,proof,history,through,send,empty,read,run}=localHistory(t);
  const spent=shift(through,-760),funded=shift(through,-40);
  commit(task,[],{...proof,empty:false,success:true,funded,spent,ledger:'财务流水',cents:9});
  const v={...financial,source:'财务流水'},paid={day:spent,cents:9};
  const first=take();assert.equal(first.kind,'ledger');assert.equal(first.start,spent);
  for(const bad of [{platform:'ad'},{scope:'other'},{source:'充值记录'},{empty:true},{transferred:through}])
    assert.throws(()=>commit(first,[paid],{...v,...bad}));
  for(const bad of [[],[paid,paid],[{...paid,cents:8}],[paid,{day:through,cents:9}]])assert.throws(()=>commit(first,bad,{...v,empty:!bad.length}));
  commit(first,[paid],v);
  const middle=take();assert.equal(middle.start,shift(first.end,1));
  commit(middle,[],{...v,empty:true});
  const last=take();assert.equal(last.start,shift(middle.end,1));assert.equal(last.end,through);
  commit(last,[{day:through,cents:42}],{...v,transferred:through});
  assert.equal(status().from,history.from);assert.equal(status().ledger.checked,761);
  assert.equal(status().ledger.rows.length,2);assert.equal(status().ledger.remaining,1);
  assert.equal(read(planId,'plan',spent).totals.cost,0);
  const repair=take();assert.equal(repair.kind,'supplement');assert.equal(repair.start,through);
  const data={...empty,start:through,end:through,supplement:repair.token};
  for(const bad of [{supplement:'wrong'},{start:shift(through,-1)},{preview:{}},{empty:false},{recheck:repair.token},{project:[row]}])
    assert.throws(()=>send({...data,...bad}));
  assert.equal(send(data).written,0);assert.throws(()=>send(data));
  assert.equal(take(),undefined);assert.equal(status().ledger.remaining,0);assert.equal(status().ledger.rows[1].compared,true);
  assert.ok(run({op:'next',localFinance:true}).status.includes('账户流水最早消耗 '+spent));
  assert.equal(status().total,0);assert.equal(status().first,'');
  assert.deepEqual(s.desktop.list()[0].history,history);
});
test('local gap checks insert only missing IDs on requested dates, keeping projects and wallet totals separate',t=>{
  const {s,commit,status,take,task,proof,date,send,report,read}=localHistory(t);
  const matching=shift(date,1),gap=shift(date,3);
  send(report(1,{project:[{...row,day:date,objectId:planId,conversions:1},{...row,day:matching,objectId:planId}]}));
  commit(task,[],{...proof,spent:date,ledger:'财务流水',cents:100});
  const ledger=take();
  commit(ledger,[{day:date,cents:100},{day:matching,cents:72},{day:gap,cents:72}],{...financial,source:'财务流水'});
  assert.equal(status().ledger.matched,1);
  assert.equal(status().ledger.remaining,2);
  const repair=take();assert.equal(repair.start,date);assert.equal(repair.end,gap);
  const recorded=s.desktop.list()[0].lastDaily;
  const data=report(2,{end:gap,backfill:true,supplement:repair.token,
    project:[{...row,day:date,objectId:planId,conversions:2},{...row,day:date,objectId:other,cents:28},
      {...row,day:matching,objectId:other},{...row,day:gap,objectId:planId}],
    video:[{...row,day:date,objectId:materialId,conversions:2},{...row,day:gap,objectId:materialId}]});
  assert.equal(send(data).created,3);
  assert.equal(read(planId,'plan',date).totals.conversions,1);
  assert.equal(read(other,'plan',date).totals.cost,0.28);
  assert.equal(read(other,'plan',matching).totals.cost,0);
  assert.equal(read(materialId,'material',gap).totals.cost,0.72);
  assert.equal(status().ledger.matched,3);assert.equal(status().ledger.rows.length,0);
  assert.equal(status().total,4);assert.equal(s.desktop.list()[0].lastDaily,recorded);
  assert.ok(['hours','pairs'].includes(take().kind));
});

test('after an empty local history only newly ended days are requested and failures retain the search result',t=>{
  const {s,send,commit,run,status,take,task,proof,today,empty}=localHistory(t);
  commit(task,[],proof);
  const original=Date.now,now=original();
  try{
    Date.now=()=>now+86400000;
    const add=()=>send({...empty,today:dayNow(),start:shift(dayNow(),-1),end:shift(dayNow(),-1)});
    add();
    const fresh=take();assert.equal(fresh.kind,'ledger');assert.equal(fresh.start,today);assert.equal(fresh.end,today);
    run({op:'failed',token:fresh.token,reason:'pages'});
    assert.equal(take(),undefined);assert.equal(status().ledger.checked,0);
    assert.equal(status().origin.checkedFrom,task.start);
    s.detailSync.reset(account,false,true);
    const retry=take();assert.equal(retry.kind,'ledger');
    commit(retry,[],{...financial,source:'财务流水',empty:true});
    assert.equal(take(),undefined);
    Date.now=()=>now+2*86400000;
    add();
    const next=take();assert.equal(next.start,shift(today,1));assert.equal(next.start,next.end);
    commit(next,[{day:next.end,cents:11}],{...financial,source:'财务流水',transferred:next.end});
    assert.equal(status().ledger.checked,2);assert.equal(status().ledger.first,next.end);
    assert.equal(status().origin.transferred,next.end);
    const repair=take();assert.equal(repair.start,next.end);
    run({op:'failed',token:repair.token,reason:'totals'});
    assert.equal(status().ledger.remaining,1);assert.equal(status().toReview,0);
  }finally{Date.now=original}
});

const mobileNames=['移动端门店投放','移动端直播投放','移动端内容加热','移动端线索获取','门店全域投放','直播全域投放'];
test('local attribution follows an independent project check, restricts channel totals and does not change project KPIs',t=>{
  const {send,commit,status,take,task,proof,date,run,empty,read}=localHistory(t);
  const next=()=>run({op:'next',localFinance:true,channels:true}).task;
  const day=shift(date,2);
  commit(task,[],{...proof,spent:date,cents:101,ledger:'财务流水'});
  const ledger=take();
  commit(ledger,[{day:date,cents:101},{day,cents:74}],{...financial,source:'财务流水'});
  const scan=next();assert.equal(scan.kind,'supplement');
  send({...empty,start:date,end:day,supplement:scan.token});
  assert.equal(take(),undefined);assert.equal(status().ledger.channelDue,2);
  const inspect=next();assert.equal(inspect.kind,'channels');assert.deepEqual(inspect.gaps,{[date]:101,[day]:74});
  const parts=mobileNames.map(channel=>({channel,total:0,rows:[]}));
  parts[0]={channel:mobileNames[0],total:101,rows:[{day:date,cents:40},{day,cents:61}]};
  parts[2]={channel:mobileNames[2],total:61,rows:[{day:date,cents:61}]};
  const v={platform:'local',parts};
  for(const bad of [{account:other},{platform:'ad'},{start:day},{parts:parts.slice(1)},{parts:[parts[0],...parts.slice(0,5)]},
    ...[{channel:'未知'},{total:100},{rows:[{day,cents:40},{day,cents:61}]},{rows:[{day:shift(day,1),cents:101}]}].map(x=>({parts:[{...parts[0],...x},...parts.slice(1)]}))]){
    assert.throws(()=>commit(inspect,[],{...v,...bad}));
  }
  commit(inspect,[],v);assert.throws(()=>commit(inspect,[],v));
  const l=status().ledger;
  assert.equal(l.attributed,1);assert.equal(l.channelDue,0);
  assert.equal(l.rows[0].residual,0);assert.equal(l.rows[1].residual,13);
  assert.equal(l.rows[0].channels.length,2);
  assert.equal(next(),undefined);assert.equal(read(planId,'plan',date).totals.cost,0);
  assert.equal(status().total,0);assert.equal(status().first,'');
});

test('mobile and all-domain detail tickets are scoped, transactional, and only issued after daily reconciliation',t=>{
  const {send,commit,status,take,task,proof,date,run,empty,read,s}=localHistory(t);
  const last=shift(date,1),next=()=>run({op:'next',localFinance:true,channels:true,channelDetails:true}).task;
  commit(task,[],{...proof,spent:date,cents:120,ledger:'财务流水'});
  commit(take(),[{day:date,cents:120},{day:last,cents:120}],{...financial,source:'财务流水'});
  send({...empty,start:date,end:last,supplement:next().token});
  const parts=mobileNames.map(channel=>({channel,total:0,rows:[]}));
  for(const [i,cents] of [[2,40],[4,80]])parts[i]={...parts[i],total:cents*2,rows:[date,last].map(day=>({day,cents}))};
  commit(next(),[],{platform:'local',parts});
  assert.equal(status().ledger.detailCount,4);
  for(const opts of [{channels:true},{channelDetails:true},{channels:true,channelDetails:'status'}]){
    assert.equal(run({op:'next',localFinance:true,...opts}).task,undefined);
  }
  const first=next();
  assert.equal(first.channel,mobileNames[2]);assert.deepEqual(first.gaps,{[date]:40,[last]:40});
  const order={id:planId,cents:20,values:{播放量:1}};
  const days=[date,last].map(day=>({day,cents:40,daily:[order,order],hours:[0,0].map(hour=>({...order,hour})),media:[]}));
  const upload={days,platform:'local'};
  for(const bad of [{days:[]},{account:other},{channel:mobileNames[4]},{platform:'ad'},{days:days.toReversed()},
    ...[{cents:20},{daily:[order]},{media:[order]},{hours:[{...order,hour:24}]},{hours:[{...order,hour:0,cents:40}]},
    {daily:[order,{...order,id:other}]},{daily:[order,{...order,values:{目标:1}}]},
    {daily:[order,{...order,name:'unexpected'}]}].map(v=>({days:[days[0],{...days[1],...v}]}))]){
    assert.throws(()=>commit(first,[],{...upload,...bad}));
    assert.equal(status().ledger.detailDone,0);
  }
  commit(first,[],upload);assert.throws(()=>commit(first,[],upload));
  assert.equal(status().ledger.detailDone,2);
  const q={account,day:date,channel:first.channel};
  assert.equal(s.detailSync.placement(q).hours.length,2);
  assert.throws(()=>s.detailSync.placement({...q,account:other}));
  s.desktop.link({op:'pair',account:other,merchant:'87654',merchantName:'乙',accountName:'乙',fingerprint:'e'.repeat(64)});
  assert.throws(()=>s.scoped('87654',()=>s.detailSync.placement(q)),/主体/);
  const second=next();
  assert.equal(second.channel,mobileNames[4]);
  const plan={id:planId,cents:80,values:{'全域成交金额(元)':5000,全域成交订单数:2}};
  const creative={...plan,id:materialId,type:'短视频',cents:60};
  const otherSales={type:'其他素材',values:{'全域成交金额(元)':300,全域成交订单数:1}};
  const global=[date,last].map(day=>({day,cents:80,daily:[plan],hours:[{...plan,hour:12}],media:[creative,otherSales]}));
  for(const media of [[{...creative,id:undefined}],[{...creative,type:'未知'}],[creative,creative],[{...otherSales,cents:0}]]){
    assert.throws(()=>commit(second,[],{platform:'local',days:[global[0],{...global[1],media}]}));
  }
  commit(second,[],{platform:'local',days:global});
  assert.equal(next(),undefined);assert.equal(status().ledger.detailDone,4);
  const summary=status().ledger.rows[0].channels[1].detail;
  assert.equal(summary.mediaCents,60);assert.equal(summary.totals.全域成交订单数,2);
  assert.equal(s.detailSync.placement({...q,channel:second.channel}).media[1].cents,undefined);
  assert.equal(read(planId,'plan',date).totals.cost,0);
  assert.equal(status().total,0);
  const videoTask=()=>run({op:'next',localFinance:true,channels:true,channelDetails:true,channelVideos:true});
  const v=videoTask().task;assert.equal(v.kind,'channelVideos');
  assert.deepEqual(v.gaps,{[date]:120,[last]:120});
  const one={id:materialId,cents:72,impressions:40,clicks:6,conversions:1,plays:31};
  const films=[{day:date,cents:120,empty:false,rows:[one]},{day:last,cents:120,empty:true,rows:[]}];
  for(const bad of [{rows:[]},{rows:[one,one]},{cents:40},{rows:[{...one,clicks:-1}]},{rows:[{...one,id:123456}]},{rows:[{...one,planId}]}]){
    assert.throws(()=>commit(v,[],{platform:'local',days:[{...films[0],...bad},films[1]]}));
  }
  commit(v,[],{platform:'local',days:films});
  const view={...q,channel:'账户视频分析'};
  assert.deepEqual(s.detailSync.placement(view).rows,[one]);
  assert.throws(()=>s.scoped('87654',()=>s.detailSync.placement(view)),/主体/);
  assert.equal(status().ledger.videoDone,2);
  assert.equal(status().ledger.rows[1].videos.count,0);
  assert.equal(videoTask().pending,0);
  assert.equal(read(materialId,'material',date).totals.cost,0);
  s.desktop.link({op:'rescan',account});assert.throws(()=>s.detailSync.placement(q));assert.throws(()=>s.detailSync.placement(view));
});

test('partial local audience data requires plan support and independent matching distributions',t=>{
  const {send,commit,status,take,task,proof,date,run,empty,s,owner}=localHistory(t);
  const next=()=>run({op:'next',localFinance:true,channels:true,channelDetails:true}).task,channel=mobileNames[2];
  commit(task,[],{...proof,spent:date,cents:40,ledger:'财务流水'});
  commit(take(),[{day:date,cents:40}],{...financial,source:'财务流水'});
  send({...empty,start:date,end:date,supplement:next().token});
  const parts=mobileNames.map(channel=>({channel,total:0,rows:[]}));
  parts[2]={channel,total:40,rows:[{day:date,cents:40}]};
  commit(next(),[],{platform:'local',parts});
  const daily=[{id:planId,cents:25,values:{播放量:5}},{id:other,cents:15,values:{播放量:5}}];
  commit(next(),[],{platform:'local',days:[{day:date,cents:40,daily,hours:daily.map(row=>({...row,hour:7})),media:[]}]});
  const view=()=>s.detailSync.audience({account,channel,start:date,end:date});
  const claim=()=>run({op:'audience',channel,days:[date]}).task;
  const push=(value,name='其他',token=claim().token)=>commit({token,kind:'audience',channel},[],{platform:'local',days:[{day:date,cents:value,
    axes:['性别','年龄','省份','城市','区县','平台','网络'].map(key=>({key,rows:[{bucket:name,cents:value,values:{播放量:5}}]}))}]});
  const token=claim().token;
  assert.throws(()=>push(20,'其他',token),/对齐/);
  push(25,'未知',token);
  assert.equal(view().coverage.pending,1);assert.equal(claim(),undefined);
  s.detailSync.reset(owner,false,true);push(25);
  assert.equal(view().coverage.pending,1);
  s.detailSync.reset(owner,false,true);push(25);
  assert.equal(status().audience.partial,1);assert.equal(claim(),undefined);
  const {totals,coverage,days,insights}=view();
  assert.equal(totals.cost,0.25);assert.equal(coverage.baseCents,40);assert.equal(coverage.matchedCents,25);
  assert.equal(coverage.partial,1);assert.equal(coverage.comparable,false);assert.deepEqual(insights,[]);
  assert.equal(days[0].status,'partial');assert.equal(days[0].covered,25);
});

function liveHistory(t,index){
  const api=localHistory(t);
  const {send,commit,take,task,proof,date,run,empty,s}=api;
  const next=liveScopes=>run({op:'next',localFinance:true,channels:true,channelDetails:true,liveScopes}).task;
  commit(task,[],{...proof,spent:date,cents:40,ledger:'财务流水'});
  commit(take(),[{day:date,cents:40}],{...financial,source:'财务流水'});
  send({...empty,start:date,end:date,supplement:next().token});
  const parts=mobileNames.map(channel=>({channel,total:0,rows:[]}));
  const channel=mobileNames[index];
  parts[index]={channel,total:40,rows:[{day:date,cents:40}]};
  commit(next(),[],{platform:'local',parts});
  const daily=[planId,other].map((id,i)=>({id,...index===5?{author:id}:{},cents:i?15:25,values:{'全域成交金额(元)':0,全域成交订单数:0}}));
  const line={day:date,cents:40,daily,hours:daily.map(v=>({...v,hour:7})),media:[]};
  const view=(query={})=>s.detailSync.audience({account,channel,start:date,end:date,...query});
  const claim=()=>run({op:'audience',channel,days:[date],liveScopes:true}).task;
  return {...api,next,channel,line,view,claim};
}
const sourceAxes=(scope,cents,metric,orders)=>['性别','年龄','省份','城市','区县','平台','网络'].map(key=>
  key==='区县'&&cents===15?{key,scope,rows:[],empty:true}:{key,scope,fields:[metric],rows:[['其他',cents,orders]]});

test('mobile live targets share one daily budget but keep separate denominators and metrics',t=>{
  const {date,line,next,claim,commit,view,run,channel}=liveHistory(t,1);
  commit(next(true),[],{platform:'local',days:[line]});
  assert.equal(run({op:'audience',channel,days:[date]}).task,undefined);
  const task=claim(),a='非直播全域商品购买',b='直播全域商品购买';
  assert.deepEqual(task.scopes[date],{[a]:0,[b]:0});
  const d={day:date,cents:40,sources:{[a]:25,[b]:15},axes:[...sourceAxes(a,25,'直播间成交订单数',0),...sourceAxes(b,15,'全域成交订单数',3)]};
  const send=v=>commit(task,[],{platform:'local',days:[v]});
  assert.throws(()=>send({...d,cents:0,axes:[],empty:true,sources:{[a]:0}}));
  for(const patch of [{sources:{[a]:40}},{sources:{[a]:15,[b]:25}},{axes:d.axes.slice(7)},{axes:[...d.axes,...d.axes.slice(0,1)]},
      {axes:d.axes.map(x=>({...x,scope:a}))},{axes:[...d.axes.slice(0,7),...sourceAxes(b,15,'直播间成交订单数',1)]},{empty:true}]){
    assert.throws(()=>send({...d,...patch}));
  }
  send(d);
  assert.equal(claim(),undefined);
  const both=view();
  assert.equal(both.totals.cost,0.40);assert.equal(both.mixed,true);assert.equal(both.totals.conversions,null);
  assert.equal(both.items.length,1);assert.equal(both.coverage.comparable,false);
  assert.equal(view({target:a}).totals.conversions,0);assert.equal(view({target:b}).totals.conversions,3);
  assert.equal(view({target:b}).totals.cpa,0.05);
  const district=view({dimension:'区县'});
  assert.equal(district.coverage.partial,1);assert.equal(district.coverage.matchedCents,25);
  assert.equal(view({target:b,dimension:'区县'}).coverage.empty,1);
  assert.throws(()=>view({target:'其他'}));
});

test('live media repair preserves verified days and hours, validates every author and is idempotent',t=>{
  const {date,line,next,claim,commit,view,channel,s,owner,run}=liveHistory(t,5);
  const push=(task,d)=>commit(task,[],{platform:'local',days:[d]});
  push(next(false),line);
  assert.equal(next(false),undefined);
  let repair=next(true);assert.equal(repair.liveMedia,true);
  run({op:'failed',token:repair.token,reason:'loading'});
  assert.equal(s.detailSync.placement({account,day:date,channel}).hours.length,2);
  s.detailSync.reset(owner,false,true);
  repair=next(true);assert.ok(repair.liveMedia);
  const media=line.daily.map(({author,cents,values})=>({author,id:materialId,type:'短视频',cents,values}));
  const d={...line,authors:[planId,other],media};
  for(const patch of [{authors:[other]},{media:media.map(v=>({...v,author:materialId}))},
    {hours:d.hours.map(v=>({...v,hour:8}))},{media:media.map(v=>({...v,cents:26}))}])assert.throws(()=>push(repair,{...d,...patch}));
  push(repair,d);
  assert.equal(next(true),undefined);
  assert.deepEqual(s.detailSync.placement({account,day:date,channel}).media,media);
  const ticket=claim(),sources={[planId]:25,[other]:15};
  assert.deepEqual(ticket.scopes[date],sources);
  const axes=Object.entries(sources).flatMap(([k,n])=>sourceAxes(k,n,'全域成交订单数',2));
  assert.throws(()=>push(ticket,{day:date,cents:40,axes,sources:{[planId]:15,[other]:25}}));
  push(ticket,{day:date,cents:40,axes,sources});
  assert.equal(claim(),undefined);assert.equal(view().totals.conversions,4);
  assert.equal(view().totals.cost,0.4);
  assert.equal(view({dimension:'区县'}).coverage.partial,1);
});

test('explicit material retry skips newly discovered unrelated plans on the same day',t=>{
  const {s,run,next,owner,commit,status,read}=open(t,'ad');
  const d=next(),date=d.end,known={...row,day:date,planId:other};
  commit(d,[known]);
  commit(next(),[{...known,bucket:'09'}]);
  const p=next();assert.equal(p.kind,'pairs');
  commit(p,[],{empty:true,reportedDays:[]});
  s.detailSync.reset(owner,false,true);
  // A later acquisition adds a plan that sorts before the requested retry.
  s.importRows([{...daily,platform:'ad',day:date}]);
  const retry=run({op:'next',retryRanges:true}).task;
  assert.equal(retry.kind,'pairs');assert.equal(retry.start,date);assert.equal(retry.end,date);
  commit(retry,[{...known,materialId}],{empty:false,reportedDays:[date]});
  assert.equal(status().pairs,1);assert.equal(status().waiting,0);
  assert.equal(read(planId,'plan',date).delivery.related.length,0);
});

for(const platform of ['ad','local'])test(platform+' old plan-report columns do not hide missing columns for a newer day',t=>{
  const {s,run,owner,read,status}=open(t,platform);
  const push=(task,reportRows)=>run({op:'commit',token:task.token,report:{...task,platform,account,verified:true,rows:[],reportRows}});
  const retry=()=>{s.detailSync.reset(owner,false,true);return run({op:'next',settings:true}).task};
  const r={...daily,platform},newer=shift(day,1);
  s.importRows([r]);
  const first=retry();
  push(first,[{objectId:planId,day,reportFields:{投放类型:'搜索'}}]);
  s.importRows([{...r,day:newer}]);
  const second=retry();
  assert.deepEqual(second.reportDays,{[planId]:newer});
  push(second,[{objectId:planId,day:newer,reportFields:{投放类型:'通投'}}]);
  assert.equal(read(planId,'plan',day).delivery.reportSettings.fields.投放类型,'搜索');
  assert.equal(read(planId,'plan',newer).delivery.reportSettings.fields.投放类型,'通投');
  assert.equal(status().settings,0);
  const after=retry();
  assert.deepEqual(after.reportDays,{});assert.equal(!!after.search,false);
});

for(const platform of ['local','ad'])test(platform+' separate historical fields recover the missing middle date, even with saved management settings',t=>{
  const {s,run,owner,read,status}=open(t,platform);
  const a=shift(day,-1),b=day,c=shift(day,1),dailyAt=d=>s.importRows([{...daily,platform,day:d}]);
  // Existing management/backfill protocol seeds independently dated D1 and D3.
  for(const d of [a,c]){
    dailyAt(d);s.detailSync.reset(owner,false,true);
    const task=run({op:'next',settings:true}).task;
    run({op:'commit',token:task.token,report:{...task,platform,account,verified:true,rows:[],
      reportRows:[{objectId:planId,day:d,reportFields:{投放类型:d===a?'搜索':'通投'}}]}});
  }
  dailyAt(b);
  const manual={platform,account,settings:[{planId,fields:{出价:'20 元'}}]};
  s.delivery.apply({...manual,...s.delivery.preview(manual)});
  assert.notEqual(run({op:'next'}).task?.kind,'reportFields');
  const task=run({op:'next',datedFields:true}).task;
  assert.equal(task.kind,'reportFields');assert.equal(task.start,b);assert.equal(task.end,b);
  assert.deepEqual(task.fieldItems,[{day:b,plan:planId}]);
  const row={objectId:planId,day:b,reportFields:{优化目标:'线索'}};
  const send=(items,patch={})=>run({op:'commit',token:task.token,report:{kind:task.kind,start:b,end:b,platform,account,verified:true,rows:items,...patch}});
  for(const invalid of [[{...row,day:a}],[{...row,objectId:other}],[row,row],[{...row,reportFields:{出价:'20 元'}}]])assert.throws(()=>send(invalid));
  assert.throws(()=>send([row],{platform:platform==='local'?'ad':'local'}));
  assert.throws(()=>send([row],{verified:false}));
  send([row]);assert.throws(()=>send([row]),/失效/);
  assert.equal(read(planId,'plan',b).delivery.reportSettings.fields.优化目标,'线索');
  assert.equal(read(planId,'plan',a).delivery.reportSettings.fields.投放类型,'搜索');
  assert.equal(read(planId,'plan',c).delivery.reportSettings.fields.投放类型,'通投');
  assert.equal(read(planId,'plan',b).delivery.settings.fields.出价,'20 元');
  assert.deepEqual({...status().reportFieldCoverage},{total:3,present:3,unavailable:0});
  assert.notEqual(run({op:'next',datedFields:true}).task?.kind,'reportFields');
});

test('history field gaps are bounded, preserve saved facts, and distinguish errors, absent rows and undisclosed columns',t=>{
  const {s,run,owner,read,status}=open(t);
  const d=shift(day,-1),old=shift(dayNow(),-750),fresh=shift(day,1);
  s.importRows([daily,{...daily,day:d,objectId:other},{...daily,day:old},{...daily,account:'999999'}]);
  const next=()=>run({op:'next',datedFields:true}).task;
  const send=(task,rows)=>run({op:'commit',token:task.token,report:{kind:'reportFields',start:task.start,end:task.end,account,platform:'local',verified:true,rows}});
  const one=next();assert.equal(one.fieldItems.length,2);
  send(one,[{day,objectId:planId}]); // missing row vs missing columns
  assert.notEqual(next()?.kind,'reportFields');assert.equal(status().reportFieldCoverage.unavailable,0);
  s.detailSync.reset(owner,false,true);
  const two=next();assert.equal(two.start,two.end);assert.equal(two.end,day);
  run({op:'failed',token:two.token,reason:'timeout'}); // an error cannot confirm a prior empty observation
  const secondDay=next();assert.equal(secondDay.start,secondDay.end);assert.equal(secondDay.end,d);
  send(secondDay,[]);assert.equal(status().reportFieldCoverage.unavailable,1);
  s.detailSync.reset(owner,false,true);send(next(),[{day,objectId:planId}]);
  assert.equal(status().reportFieldCoverage.unavailable,1);s.detailSync.reset(owner,false,true);
  send(next(),[{day,objectId:planId}]);assert.equal(status().reportFieldCoverage.unavailable,2);
  assert.equal(read().delivery.reportSettings,undefined);assert.equal(read().totals.cost,0.72);
  assert.notEqual(next()?.kind,'reportFields'); // two consistent reads do not spin
  const changed={...daily,conversions:1};s.importRows([changed,{...daily,day:fresh}]);
  const reopened=next();assert.deepEqual(reopened.fieldItems.map(r=>r.day),[day,fresh]);
  s.importRows([{...changed,conversions:2}]);
  assert.throws(()=>send(reopened,[{day,objectId:planId,reportFields:{投放类型:'搜索'}}]),/已变化/);
  assert.equal(read().delivery.reportSettings,undefined);
});

test('field tickets cap owners to 64 exact pairs over one week and preserve fields arriving while a ticket is open',t=>{
  const {s,run,read,status}=open(t);
  const dates=Array.from({length:12},(_,i)=>shift(day,-i));
  s.importRows(dates.flatMap(d=>Array.from({length:11},(_,i)=>({...daily,day:d,objectId:String(20000+i)}))));
  const next=()=>run({op:'next',datedFields:true}).task,ticket=next();
  assert.equal(ticket.kind,'reportFields');assert.ok(ticket.fieldItems.length<=64);
  assert.ok(Date.parse(ticket.end)-Date.parse(ticket.start)<=6*86400000);
  // Existing paired daily path can fill a field while the independent read runs.
  const key='f'.repeat(64),fingerprint=createHash('sha256').update(key).digest('hex');
  s.desktop.link({op:'pair',account,fingerprint});
  const date=shift(dayNow(),-1);s.importRows([{...daily,day:date}]);
  const latest=next();assert.equal(latest.end,date);
  const live={...row,day:date,name:'A',objectId:planId,reportFields:{投放类型:'通投'}};
  s.desktop.receive('Bearer '+key,{account,today:dayNow(),start:date,end:date,historyVersion:1,metric:'线索留资数(计费时间)',empty:false,project:[live],video:[]});
  run({op:'commit',token:latest.token,report:{kind:'reportFields',verified:true,start:date,end:date,platform:'local',account,rows:[{day:date,objectId:planId,reportFields:{投放类型:'搜索'}}]}});
  assert.equal(read(planId,'plan',date).delivery.reportSettings.fields.投放类型,'通投');
  assert.equal(status().reportFieldCoverage.present,1);
});

test('current deliveries do not starve the oldest recoverable day; verified absences also stop the management fallback',t=>{
  const {s,run,owner}=open(t),old=shift(day,-300),next=(opts={})=>run({op:'next',datedFields:true,...opts}).task;
  s.importRows([daily,{...daily,day:old}]);
  const send=(task,rows)=>run({op:'commit',token:task.token,report:{kind:'reportFields',start:task.start,end:task.end,account,platform:'local',verified:true,rows}});
  const latest=next();assert.equal(latest.start,day);send(latest,[]);
  const another=shift(day,1);s.importRows([{...daily,day:another,objectId:other}]);
  const historical=next();assert.equal(historical.start,old);send(historical,[{day:old,objectId:planId,reportFields:{投放类型:'搜索'}}]);
  s.detailSync.reset(owner,false,true);
  const repeated=next();assert.equal(repeated.end,day);send(repeated,[]);
  const settings=run({op:'next',settings:true}).task;
  assert.equal(settings.kind,'settings');
  assert.ok(!(planId in settings.reportDays),'two confirmed misses cannot be re-read as a latest-only fallback');
});
