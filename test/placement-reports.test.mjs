import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {insightStore} from '../src/placement-reports.mjs';
import {openStore} from '../src/store.mjs';
import {dayNow,shift} from '../src/domain.mjs';
import {localAxes,audienceGroups} from '../src/audience.mjs';
const account='1234567',day=shift(dayNow(),-4);
function setup(t,cost=10){
  const store=openStore(':memory:');t.after(()=>store.close());
  store.desktop.link({op:'pair',account,merchant:'98765',merchantName:'主体',accountName:'账号',fingerprint:'f'.repeat(64)});
  store.importRows([{platform:'local',account,day,level:'plan',objectId:'123456',cost,name:'项目',impressions:7,clicks:1,conversions:1}]);
  const send=b=>store.detailSync.call(account,{account,...b});
  const take=(channel,kind='insights')=>send({op:kind==='audience'?'audience':'extra',channel,kind,days:[day],extended:true}).task;
  const commit=(task,report)=>send({op:'commit',token:task.token,report});
  const query={start:day,end:day};
  const reference={bucket:'女',cents:cost*100,values:{展示次数:7,点击次数:1,转化数:2}};
  const report={kind:'audience',channel:'标准投放',account,verified:true,platform:'local',days:[{day,cents:cost*100,
    axes:localAxes.map(key=>({key,rows:[structuredClone(reference)]}))}]};
  return {store,send,take,commit,query,report};
}
test('active zero spend is opt-in, validates activity and does not imply zero CPA',t=>{
  const {store,send,take,commit,query,report}=setup(t,0);
  assert.equal(send({op:'audience',channel:'标准投放',days:[day]}).task,undefined);
  const task=take('标准投放','audience');assert.equal(task.zero,true);
  const wrong=structuredClone(report);wrong.days[0].axes[0].rows[0].values.展示次数++;
  assert.throws(()=>commit(task,wrong));
  commit(task,report);
  const view=store.detailSync.audience(query);
  assert.equal(view.totals.cost,0);assert.equal(view.totals.clicks,1);assert.equal(view.totals.cpa,null);
  assert.equal(view.coverage.present,1);assert.equal(view.coverage.comparable,false);
  assert.equal(take('标准投放','audience'),undefined);
});
test('chart repair only appends one independently reconciled axis',t=>{
  const {store,take,commit,query,report}=setup(t);
  commit(take('标准投放','audience'),report);
  const before=store.detailSync.audience(query),task=take('标准投放','chart');
  assert.equal(task.refs[day].values.转化数,2);
  const chart={...report,kind:'chart',days:[{day,cents:1000,axes:[{key:'八大人群',rows:audienceGroups.map((bucket,i)=>({bucket,cents:i?100:200,values:{点击次数:i?0:1}}))}]}]};
  const bad=structuredClone(chart);bad.days[0].axes[0].rows[1].values.点击次数=1;
  assert.throws(()=>commit(task,bad));
  commit(task,chart);assert.equal(take('标准投放','chart'),undefined);
  assert.deepEqual(store.detailSync.audience(query),before);
  const v=store.detailSync.audience({...query,dimension:'八大人群'});
  assert.equal(v.items.length,9);assert.equal(v.totals.cost,10);assert.equal(v.totals.conversions,null);
});
for(const channel of ['投放单元','门店分析','关键词','搜索词'])test('daily source validation, replay and isolated totals '+channel,t=>{
  const {store,take,commit,query}=setup(t);
  const task=take(channel),r={account,channel,platform:'local',kind:'insights',verified:true,...query,
    rows:[{name:'原始对象',keyword:'原词',id:'12345678901234567',day,values:{'消耗(元)':0,'线索留资数(计费时间)':1}}],count:1,totals:{'线索留资数(计费时间)':1}};
  for(const patch of [{account:'789123'},{verified:false},{count:2},{start:shift(day,-1)},{totals:{'线索留资数(计费时间)':2}},{channel:'其它'}]){
    assert.throws(()=>commit(task,{...r,...patch}));
  }
  commit(task,r);
  assert.throws(()=>commit(task,r));
  assert.equal(take(channel),undefined);
  const view=store.detailSync.insights({channel,...query});
  assert.equal(view.rows.length,1);assert.equal(view.rows[0].values['线索留资数(计费时间)'],1);
  assert.equal(store.detailSync.audience(query).coverage.baseCents,1000);
  assert.throws(()=>store.detailSync.insights({...query,channel,account:'1234568'}));
});
test('sparse platform categories keep their raw labels without fabricated zeros',t=>{
  const {store,take,commit,query,report}=setup(t);
  commit(take('标准投放','audience'),report);
  const task=take('标准投放','chart');
  const axis={key:'八大人群',sparse:true,rows:audienceGroups.slice(1).map(bucket=>({bucket,cents:125,values:{}}))};
  const r={...report,kind:'chart',days:[{day,cents:1000,axes:[axis]}]};
  axis.rows[0].cents=100;assert.throws(()=>commit(task,r));axis.rows[0].cents=125;
  commit(task,r);
  const data=store.detailSync.audience({...query,dimension:'八大人群'});
  assert.equal(data.items.length,8);assert.equal(data.totals.cost,10);
  assert(!data.items.some(i=>i.bucket===audienceGroups[0]));
});
test('legacy chart enrichment rejects changed values and keeps unrelated fields',t=>{
  const {store,take,commit,query,report}=setup(t);
  const axis={key:'八大人群',rows:audienceGroups.map((bucket,i)=>({bucket,cents:i?100:200,values:{点击次数:i?0:1}}))};
  report.days[0].axes.push(axis);commit(take('标准投放','audience'),report);
  const task=take('标准投放','chart'),view=()=>store.detailSync.audience({...query,dimension:'八大人群'});
  const bad=structuredClone(axis);bad.rows[0].values.点击次数=0;bad.rows[1].values.点击次数=1;
  const put=a=>commit(task,{...report,kind:'chart',days:[{day,cents:1000,axes:[a]}]});
  assert.throws(()=>put(bad));assert.equal(view().items[0].clicks,1);
  for(const [i,r]of axis.rows.entries())r.values={展示次数:i?0:7,转化数:i?0:2};
  put(axis);assert.equal(view().items[0].clicks,1);assert.equal(view().items[0].impressions,7);
  assert.equal(view().totals.conversions,2);assert.equal(take('标准投放','chart'),undefined);
});

test('zero spend chart backfill needs a positive activity total and keeps sparse groups',t=>{
  const {store,take,commit,query,report}=setup(t,0);
  commit(take('标准投放','audience'),report);
  const task=take('标准投放','chart');
  assert.equal(task.gaps[day],0);
  assert.equal(task.refs[day].values.展示次数,7);
  const bucket=audienceGroups[1];
  const put=values=>commit(task,{...report,kind:'chart',days:[{day,cents:0,
    axes:[{key:'八大人群',sparse:true,rows:[{bucket,cents:0,values}]}]}]});
  assert.throws(()=>put({}),/活动/);
  assert.throws(()=>put({展示次数:8}),/合计/);
  put({展示次数:7,点击次数:1});
  assert.equal(take('标准投放','chart'),undefined);
  const view=store.detailSync.audience({...query,dimension:'八大人群'});
  assert.equal(view.totals.clicks,1);
  assert.equal(view.totals.cost,0);
  assert.equal(view.totals.cpa,null);
});

test('mobile live chart orders must match the verified scope and total',t=>{
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  db.exec('CREATE TABLE detail_state(owner,kind,day,plan,stamp,attempt,due,reason);CREATE TABLE audience_reports(owner,day,channel,basis,rows,covered,report)');
  const charts=insightStore(db),channel='移动端直播投放';
  const spec={kind:'chart',channel,items:[{day,stamp:'base',gap:1000,plan:channel}]};
  const put=values=>charts.commit(account,spec,{account,kind:'chart',channel,verified:true,platform:'local',
    days:[{day,cents:1000,axes:[{key:'八大人群',sparse:true,rows:[{bucket:audienceGroups[0],cents:1000,values}]}]}]},()=>{});
  for(const key of ['直播间成交订单数','全域成交订单数']){
    db.exec('DELETE FROM audience_reports');
    const scope=key==='直播间成交订单数'?'非直播全域商品购买':'直播全域商品购买';
    const base=[{key:'性别',scope,rows:[{bucket:'女',cents:1000,values:{[key]:2}}]}];
    db.prepare('INSERT INTO audience_reports VALUES(?,?,?,?,?,?,?)').run(account,day,channel,'base',1,1000,JSON.stringify(base));
    assert.throws(()=>put({转化数:2}));
    assert.throws(()=>put({[key]:1}));
    put({[key]:2});
    const stored=JSON.parse(db.prepare('SELECT report FROM audience_reports').get().report);
    assert.deepEqual(stored[0],base[0]);assert.equal(stored[1].scope,scope);
    assert.equal(stored[1].rows[0].values[key],2);
  }
});
