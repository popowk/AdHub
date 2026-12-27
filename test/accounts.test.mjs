import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../src/store.mjs';
import {automation} from '../src/automation.mjs';
import {discoverAccounts,getBreakdown} from '../src/ocean.mjs';
import {dayNow,shift} from '../src/domain.mjs';

const day=shift(dayNow(),-1),id='9007199254740997';
const local={platform:'local',account:id},q={...local,level:'plan',start:day,end:day};
const sample={...local,level:'plan',day,objectId:id,name:'样例',cost:230,impressions:3000,clicks:140,conversions:10};
const m={stat_cost:230,show_cnt:3000,click_cnt:140,convert_cnt:10};
const auth={async token(){return 'private-token'},canUse:()=>true};
const reply=data=>Response.json({code:0,data});
function setup(t,request){
  const db=openStore(':memory:',false);
  const runner=automation(db,auth,{request});
  t.after(()=>{runner.close();db.close()});
  return {db,runner};
}
test('discovery separates life managers, customer centers, direct, revoked and unknown roles',async()=>{
  const request=async(u,o)=>{
    assert.equal(o.redirect,'error');
    if(u.pathname.endsWith('/oauth2/advertiser/get/')){
      assert.equal(u.searchParams.get('access_token'),'private-token');
      return new Response(JSON.stringify({code:0,data:{list:[
        {account_type:'CUSTOMER_ADMIN',account_id:'33'},
        {account_type:'PLATFORM_ROLE_LIFE',account_id:'44'},
        {account_type:'AGENT',account_id:'55',advertiser_id:'53'},
        {account_type:'ADVERTISER',account_id:'22',is_valid:false},
        {account_type:'ADVERTISER',account_id:id,account_name:'直接授权'},
        {account_type:'CUSTOMER_OPERATOR',account_id:'66'}
      ]}}).replace('"'+id+'"',id));
    }
    assert.equal(o.headers['Access-Token'],'private-token');
    assert(!u.href.includes('private-token'));
    if(u.pathname.includes('/life/')){
      assert.equal(u.searchParams.get('life_account_id'),'44');
      return reply({adv_list:[{local_account_id:'123'}]});
    }
    if(u.searchParams.get('account_id')==='66')throw Error('private-token');
    const {account_type}=JSON.parse(u.searchParams.get('filter'));
    const page=Number(u.searchParams.get('page'));
    return reply({accounts:[{account_id:account_type==='LOCAL'?'123':String(880+page),account_type}],page_info:{total_page:2,total_number:2}});
  };
  const r=await discoverAccounts('ad','private-token',request);
  assert.deepEqual(r.items.map(v=>v.account),['881','882',id]);
  assert.equal(r.warnings.length,1);
  assert(!JSON.stringify(r).includes('private-token'));
  const life=await discoverAccounts('local','private-token',request);
  assert.deepEqual(life.items.map(v=>v.account),['123']);
});
test('accounts are platform-scoped, batch schedules atomic, duplicate jobs cannot overwrite',async t=>{
  const {db,runner}=setup(t);
  const accounts=[{...local,alias:'一组',team:'门店',dimensions:['hour']},{...local,platform:'ad',alias:'二组'}];
  await runner.accounts({op:'save',accounts});
  assert.equal(db.accounts.list().items.length,2);
  assert.equal(db.accounts.find('ad',id).alias,'二组');
  assert.equal(db.catalog().length,0);
  await assert.rejects(()=>runner.accounts({op:'save',accounts:[{...local,account:'55'},local]}),/已在/);
  await assert.rejects(()=>runner.accounts({op:'edit',accounts:[{...local,dimensions:['hour','hour']}]}),/重复/);
  assert.equal(db.accounts.list().items.length,2);
  const config={op:'schedule',levels:['plan','material'],at:'22:03',days:3};
  await runner.accounts({...config,accounts:[accounts[1]]});
  await assert.rejects(()=>runner.accounts({...config,accounts}),/已配置/);
  assert.equal(db.jobs.list().length,2);
  const added=await runner.accounts({...config,accounts:[local]});
  assert.equal(added.created.length,2);
  assert(db.accounts.list().items.every(v=>v.tasks.length===2));
  assert.deepEqual(db.accounts.find('local',id).dimensions,['hour']);
});
test('batch sync isolates a failing account, reads exact int64 plan-day regions and hours, never adds spend across dimensions',async t=>{
  let wrong=false;
  const {db,runner}=setup(t,async(u,o)=>{
    assert.equal(o.headers['Access-Token'],'private-token');
    if(u.searchParams.get('local_account_id')==='2')return Response.json({code:4401,message:'private-token'});
    if(u.pathname.includes('audience')){
      assert.equal(u.searchParams.get('start_date'),day);assert.equal(u.searchParams.get('end_date'),day);
      assert.equal(u.searchParams.get('filtering'),'{"promotion_ids":['+id+']}');
      assert.equal(u.searchParams.get('data_dimension'),'CDP_PROMOTION');
      const province=u.searchParams.get('audience_dimension')==='PROVINCE';
      return reply({list:[{[province?'province_name':'city_name']:province?'山东':'济南',fields:{...m,stat_cost:wrong&&province?29:230}}]});
    }
    const hour=u.searchParams.get('time_granularity')==='TIME_GRANULARITY_HOURLY';
    return reply({promotion_list:[{...m,stat_time_day:day,promotion_id:id,...(hour?{stat_time_hour:day+' 08:00:00'}:{})}]});
  });
  const accounts=[{...local,account:'2'},{...local,dimensions:['hour','city','province']}];
  await runner.accounts({op:'save',accounts});
  const config={op:'sync',accounts,levels:['plan'],start:day,end:day};
  const batch=await runner.accounts(config);
  assert.deepEqual(batch.items.map(r=>r.status),['error','success']);
  assert.equal(batch.items[1].details.length,3);
  assert.equal(db.review(q).totals.cost,230);
  assert(!JSON.stringify(db.accounts.list()).includes('private-token'));
  for(const dimension of accounts[1].dimensions){
    const analysis=db.analysis.read({...q,dimension});
    assert.equal(analysis.totals.cost,230);
    assert(analysis.coverage.comparable);
  }
  const crm={leads:10,qualified:3,quoted:1,pending:0,won:0};
  db.importRows([{...sample,...crm}],'CRM',true);
  const data={space:'live',dimension:'city',rows:[{...sample,...crm,bucket:'青岛'}]};
  db.analysis.apply({...data,snapshot:db.analysis.preview(data).snapshot,allowReplace:true});
  wrong=true;
  const rerun=await runner.sync(q);
  assert.equal(rerun.status,'partial');assert.equal(rerun.warnings.length,2);
  assert.equal(db.analysis.read({...q,dimension:'province'}).totals.cost,230);
  assert.equal(db.analysis.read({...q,dimension:'city'}).items[0].bucket,'青岛');
  assert.equal(db.analysis.read({...q,dimension:'city'}).totals.qualified,3);
  assert.equal(db.review(q).totals.qualified,3);
  assert.equal(db.accounts.list().items.find(r=>r.account===id).latest[0].status,'partial');
});
test('hour requests split 8 days without guessing dates, region fan-out and material restrictions checked before requesting',async()=>{
  const start=shift(day,-7),dates=[];
  const rows=await getBreakdown({...q,start},'hour',[{...sample,day:start},sample],'token',async u=>{
    const a=u.searchParams.get('start_date'),b=u.searchParams.get('end_date');dates.push([a,b]);
    return reply({promotion_list:[{...m,promotion_id:id,stat_time_day:a,stat_time_hour:'7'}]});
  });
  assert.deepEqual(dates,[[start,shift(day,-1)],[day,day]]);
  assert.equal(rows[0].bucket,'07');
  await assert.rejects(()=>getBreakdown(q,'hour',[sample],'token',async()=>reply({promotion_list:[{...m,promotion_id:id,stat_time_hour:'23:00'}]})),/日期/);
  await assert.rejects(()=>getBreakdown({...q,level:'material'},'city',[sample],'token',assert.fail),/计划/);
  await assert.rejects(()=>getBreakdown(q,'province',Array.from({length:61},(_,i)=>({...sample,objectId:String(i+1)})),'token',assert.fail),/60/);
});
test('marketing query checks field conflicts and complete day coverage before storing any dimension',async t=>{
  let denied=true,calls=0;
  const {db,runner}=setup(t,async u=>{
    if(u.pathname.includes('config')){
      return reply({list:[{data_topic:'BASIC_DATA',dimensions:['stat_time_day','stat_time_hour','city_name','cdp_promotion_id'].map(field=>({
        field,exclusion_metrics:denied&&field==='city_name'?['stat_cost']:[]
      })),metrics:Object.keys(m).map(field=>({field}))}]});
    }
    const dims=JSON.parse(u.searchParams.get('dimensions'));
    if(dims.includes('city_name'))calls++;
    const dimensions={cdp_promotion_id:id};
    if(dims.includes('stat_time_hour'))dimensions.stat_time_hour=day+' 16:00:00';
    else dimensions.stat_time_day=day;
    if(dims.includes('city_name'))dimensions.city_name='济南';
    return reply({rows:[{dimensions,metrics:m}]});
  });
  const query={...q,platform:'ad'};
  await runner.accounts({op:'save',accounts:[{...query,dimensions:['hour','city']}]});
  assert.equal((await runner.sync(query)).status,'partial');
  assert.equal(calls,0);denied=false;
  assert.equal((await runner.sync(query)).status,'success');
  assert.equal(calls,1);
  assert.equal(db.analysis.read({...query,dimension:'city'}).items[0].bucket,'济南');
  await assert.rejects(()=>getBreakdown(q,'hour',[sample,{...sample,objectId:'43'}],'token',async()=>reply({
    promotion_list:[{...m,promotion_id:id,stat_time_hour:day+' 08:00:00'}]})),/未覆盖/);
});
test('sync is busy while remote I/O is pending and scheduled runs respect account dimensions',async t=>{
  let release,first=true;
  const wait=new Promise(res=>{release=res});
  const {db,runner}=setup(t,async u=>{
    if(first){first=false;await wait}
    const hour=u.searchParams.get('time_granularity')==='TIME_GRANULARITY_HOURLY';
    return reply({promotion_list:[{...m,promotion_id:id,stat_time_day:day,...(hour?{stat_time_hour:'08'}:{})}]});
  });
  const pending=runner.sync(q);assert(runner.busy());
  await assert.rejects(()=>runner.sync(q),/正在同步/);
  release();await pending;assert(!runner.busy());
  await runner.accounts({op:'edit',accounts:[{...local,dimensions:['hour']}]});
  const {created}=await runner.accounts({op:'schedule',accounts:[local],days:1,at:'12:30',levels:['plan']});
  await runner.run(created[0]);
  assert.equal(db.jobs.tasks().total,1);
  assert.equal(db.analysis.read({...q,dimension:'hour'}).coverage.covered,1);
});
