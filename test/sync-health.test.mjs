import assert from 'node:assert/strict';
import test from 'node:test';
import {automation} from '../src/automation.mjs';
import {BadInput,dayNow,shift} from '../src/domain.mjs';
import {rpc} from '../src/protocol.mjs';
import {openStore} from '../src/store.mjs';

const today=dayNow(),day=shift(today,-1),prior=shift(day,-1);
const account={platform:'local',account:'3100'},scope={...account,level:'plan'};
const query={...scope,space:'live',start:day,end:day};
const id='9007199254740997',target='local/3100/'+id;
const row=(extra={})=>({...scope,day,objectId:id,cost:240,impressions:2000,clicks:80,conversions:8,...extra});
const crm={leads:8,qualified:3,pending:0,quoted:1,won:0};
const stats=r=>({stat_cost:r.cost,show_cnt:r.impressions,click_cnt:r.clicks,convert_cnt:r.conversions});
const ok=data=>Response.json({code:0,data});
const call=(db,name,args)=>rpc(db,{jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}}).result;
const advice=view=>({source:'sync test',query:view.query,snapshot:view.snapshot,suggestions:[
  {target,title:'核对成本',priority:'medium',action:'复核日期',evidence:'日报和获客数据',verify:'检查计划消耗'}
]});
const hourly=view=>({...advice(view),analysisDimension:'hour',analysisSnapshot:view.analysisSnapshot});

function setup(t){
  const db=openStore(':memory:',false);
  const api={rows:[row()],hour:'08',failHour:false,calls:[],time:Date.parse(today+'T09:00:00+08:00')};
  const auth={canUse:()=>true,token:async()=> 'test-credential',maintain:async()=>{}};
  const runner=automation(db,auth,{clock:()=>api.time,request:async u=>{
    const p=u.searchParams;
    const axis=p.get('audience_dimension')?.toLowerCase()||
      (p.get('time_granularity')==='TIME_GRANULARITY_HOURLY'?'hour':'daily');
    api.calls.push(axis);
    if(axis==='daily'&&api.beforeReply)await api.beforeReply();
    if(axis==='hour'&&api.failHour)return Response.json({code:45001,message:'test-credential'});
    if(axis==='province')return ok({list:[{province_name:'山东',fields:stats(api.rows[0])}]});
    return ok({promotion_list:api.rows.map(r=>({
      promotion_id:r.objectId,stat_time_day:r.day,...stats(r),
      ...(axis==='hour'?{stat_time_hour:r.day+' '+api.hour+':00:00'}:{})
    }))});
  }});
  t.after(()=>{runner.close();db.close()});
  const enable=dimensions=>runner.accounts({op:'save',accounts:[{...account,dimensions}]});
  const schedule=()=>runner.change({...scope,mode:'sync',days:1,at:'09:00',op:'save'}).id;
  return {db,runner,api,enable,schedule};
}

for(const missing of ['plan','date']){
  test('daily sync cannot mix fresh rows with a previously recorded but omitted '+missing,async t=>{
    const {db,runner,api}=setup(t);
    const omitted=missing==='plan'?row({objectId:'72',cost:111}):row({day:prior,cost:111});
    const q={...query,start:missing==='date'?prior:day};
    db.importRows([{...row(),...crm},omitted]);
    const before=db.review(q);
    assert.equal(before.totals.cost,351);
    api.rows=[row({cost:300})];
    await assert.rejects(runner.sync(q),BadInput);
    const stale=db.review(q);
    assert.equal(stale.totals.cost,351);
    assert.equal(stale.objects.find(r=>r.key===target).cost,missing==='plan'?240:351);
    assert.equal(stale.freshness.blocked,true);
    assert(db.quality.list({...q,kind:'sync'}).total>0);
    assert.equal(call(db,'submit_suggestions',advice(stale)).isError,true);
    assert.equal(db.list().total,0);
    assert.throws(()=>db.allocate({...q,goal:'cpa'}),BadInput);
    api.rows.push(omitted);
    await runner.sync(q);
    const fresh=db.review(q);
    assert.equal(fresh.totals.cost,411);
    assert.equal(fresh.totals.qualified,3);
    assert(!fresh.freshness?.blocked);
    assert.equal(db.quality.list({...q,kind:'sync'}).total,0);
    assert(db.allocate({...q,goal:'cpa'}).total>0);
    assert(call(db,'submit_suggestions',advice(fresh)).structuredContent.receipts[0].id);
  });
}

test('failed hour refresh invalidates old evidence, targeted retry preserves successful parts and is single-use',async t=>{
  const {runner,db,api,enable}=setup(t);
  await enable(['hour','province']);
  await runner.sync(query);
  const q={...query,dimension:'hour'};
  const original=db.analysis.read(q);
  assert(original.coverage.comparable&&original.items[8].eligible);
  api.failHour=true;
  await runner.sync(query);
  const failed=db.accounts.list().runs[0];
  assert.equal(failed.status,'partial');
  assert.equal(failed.retryable,true);
  assert.equal(failed.parts.find(p=>p.axis==='hour').status,'error');
  for(const axis of ['daily','province'])assert.equal(failed.parts.find(p=>p.axis===axis).status,'success');
  assert(!JSON.stringify(failed).includes('test-credential'));
  const stale=call(db,'get_analysis',q).structuredContent;
  assert.equal(stale.coverage.comparable,false);
  assert.equal(stale.items.find(r=>r.bucket==='08').eligible,false);
  assert.equal(call(db,'submit_suggestions',hourly(original)).isError,true);
  assert(db.analysis.read({...query,dimension:'province'}).coverage.comparable);
  api.failHour=false;api.hour='09';api.calls.length=0;
  const retry=()=>runner.accounts({op:'retry',id:failed.id});
  assert.equal((await retry()).status,'success');
  assert.deepEqual(api.calls,['hour']);
  assert.equal(db.accounts.list().runs.find(r=>r.id===failed.id).retryable,false);
  await assert.rejects(retry());
  assert.deepEqual(api.calls,['hour']);
  const fresh=db.analysis.read(q);
  assert(fresh.coverage.comparable&&fresh.items[9].eligible);
  assert.equal(fresh.items[8].cost,null);
  assert.equal(db.review(query).totals.cost,240);
  assert(call(db,'submit_suggestions',hourly(fresh)).structuredContent.receipts[0].id);
});

test('Beijing scheduler retries only the failed dimension exactly after 15 minutes',async t=>{
  const {db,runner,api,enable,schedule}=setup(t);
  await enable(['hour']);
  const job=schedule();
  api.failHour=true;
  await runner.tick();
  assert.deepEqual(api.calls,['daily','hour']);
  api.failHour=false;
  api.time+=15*60000-1;
  await runner.tick();
  assert.deepEqual(api.calls,['daily','hour']);
  api.time++;
  await runner.tick();await runner.tick();
  assert.deepEqual(api.calls,['daily','hour','hour']);
  assert.equal(db.jobs.find(job).status,'success');
  assert.equal(db.jobs.tasks().total,1);
  assert(db.analysis.read({...query,dimension:'hour'}).coverage.comparable);
});

test('completed task stays closed on identical content and reopens once when distribution changes at fixed spend',async t=>{
  const {db,runner,api,enable,schedule}=setup(t);
  await enable(['hour']);
  const job=schedule();
  await runner.run(job);
  const task=db.jobs.tasks().items[0];
  const first=db.analysis.read({...task.query,dimension:'hour'});
  const submit={...hourly(first),taskId:task.id};
  assert(call(db,'submit_suggestions',submit).structuredContent.receipts[0].id);
  assert.equal(db.jobs.tasks().total,0);
  api.time+=60000;
  await runner.run(job);
  assert.equal(db.jobs.tasks().total,0);
  api.hour='09';api.time+=60000;
  await runner.run(job);await runner.run(job);
  const pending=db.jobs.tasks();
  assert.equal(pending.total,1);
  assert.deepEqual(pending.items[0].query,task.query);
  assert.equal(call(db,'submit_suggestions',submit).isError,true);
  assert.equal(db.jobs.tasks().total,1);
  const next=db.analysis.read({...task.query,dimension:'hour'});
  assert.equal(next.totals.cost,first.totals.cost);
  assert.notEqual(next.analysisSnapshot,first.analysisSnapshot);
  assert(call(db,'submit_suggestions',{...hourly(next),taskId:pending.items[0].id}).structuredContent.receipts[0].id);
  assert.equal(db.jobs.tasks().total,0);
});

test('an in-flight daily response cannot overwrite a newer manual correction to the same plan',async t=>{
  const {runner,db,api}=setup(t);
  db.importRows([row()]);
  const started=Promise.withResolvers(),resume=Promise.withResolvers();
  api.rows=[row({cost:222})];
  api.beforeReply=()=>{started.resolve();return resume.promise};
  const pending=runner.sync(query);
  await started.promise;
  try{db.importRows([row({cost:555,...crm})])}finally{resume.resolve()}
  await assert.rejects(pending,BadInput);
  const result=db.review(query);
  assert.equal(result.totals.cost,555);
  assert.equal(result.totals.qualified,3);
});

test('suspended tasks reject stale receipts, a manual retry completes the same scheduled range',async t=>{
  const {runner,db,api,enable,schedule}=setup(t);
  await enable(['hour']);
  const id=schedule();
  await runner.run(id);
  const pending=db.jobs.tasks().items[0];
  assert(pending);
  api.failHour=true;
  await assert.rejects(runner.run(id),/部分同步失败/);
  assert.equal(db.jobs.tasks().total,0);
  const stale=db.review(query);
  assert(stale.freshness.stale.includes('hour'));
  assert(call(db,'submit_suggestions',{...advice(stale),taskId:pending.id}).isError);
  const bad=db.accounts.list().runs[0];
  api.failHour=false;
  const restored=await runner.accounts({op:'retry',id:bad.id});
  assert.equal(restored.status,'success');assert.equal(db.jobs.find(id).status,'success');
  assert.equal(db.jobs.tasks().items[0].id,pending.id);
  assert.equal(db.accounts.list().runs[0].parentId,bad.id);
  assert.equal(db.accounts.list().issues.length,0);
  assert.equal(db.batches().length,2);
});

test('reimport clears only completely verified days, including no changes to preserved sales results',async t=>{
  const {db,runner,api}=setup(t);
  const other=row({objectId:'72'});
  db.importRows([row(),other]);
  api.rows=[row({cost:100})];
  await assert.rejects(runner.sync(query));
  db.importRows([{...row(),...crm}],'CRM',true);
  assert(db.review(query).freshness.blocked);
  db.importRows([row()]);
  assert(db.review(query).freshness.blocked);
  db.importRows([row(),other]);
  assert(!db.review(query).freshness.blocked);
  assert.equal(db.review(query).totals.qualified,3);
  assert.equal(db.accounts.list().issues.length,0);
});

test('identical platform buckets retain manual CRM, changed buckets cannot silently replace it',async t=>{
  const {runner,db,api,enable}=setup(t);
  await enable(['hour']);
  db.importRows([{...row(),...crm}]);
  const data={space:'live',dimension:'hour',rows:[{...row(),...crm,bucket:'08'}]};
  db.analysis.apply({...data,snapshot:db.analysis.preview(data).snapshot});
  assert.equal((await runner.sync(query)).status,'success');
  const inspect=()=>db.analysis.read({...query,dimension:'hour'});
  assert(inspect().coverage.projectReady);
  api.hour='11';
  assert.equal((await runner.sync(query)).status,'partial');
  assert(!inspect().coverage.comparable);
  assert.equal(inspect().items[8].qualified,3);
  assert.equal(inspect().items[11].cost,null);
});

test('in-flight fetch prevents stale submissions during updates, then releases the scope',async t=>{
  const {db,runner,api}=setup(t);
  db.importRows([row()]);
  const start=Promise.withResolvers(),finish=Promise.withResolvers();
  api.beforeReply=()=>{start.resolve();return finish.promise};
  const pending=runner.sync(query);
  await start.promise;
  try{
    const view=db.review(query);
    assert(view.freshness.blocked);
    assert(call(db,'submit_suggestions',advice(view)).isError);
    assert.equal(db.accounts.list().runs[0].status,'running');
    assert.equal(db.quality.list({...query,kind:'sync'}).total,1);
    assert(!db.review({...query,platform:'ad'}).freshness.blocked);
  }finally{finish.resolve()}
  await pending;
  assert(!db.review(query).freshness.blocked);
});
