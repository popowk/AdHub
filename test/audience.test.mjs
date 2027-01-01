import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../src/store.mjs';
import {dayNow,shift} from '../src/domain.mjs';
import {DatabaseSync} from 'node:sqlite';
import {adAxes,localAxes,audienceStore} from '../src/audience.mjs';
import {rpc} from '../src/protocol.mjs';

const account='1234567',day=shift(dayNow(),-2),channel='标准投放';
const raw={platform:'local',account,day,level:'plan',objectId:'123456',cost:10,name:'计划',impressions:100,clicks:30,conversions:12};
const report=(ads=false)=>({account,platform:ads?'ad':'local',kind:'audience',channel:ads?'巨量广告':channel,verified:true,
  days:[{day,cents:1000,axes:(ads?adAxes:localAxes).map(key=>({key,rows:[
    {bucket:'A',cents:600,values:{展示次数:50,点击次数:15,转化数:2}},
    {bucket:'B',cents:400,values:{展示次数:50,点击次数:15,转化数:10}}
  ]}))}]});
function fixture(t,ads=false,cost=raw.cost){
  const s=openStore(':memory:'),owner=ads?'ad:'+account:account;
  t.after(()=>s.close());
  s.desktop.link({op:'pair',account:owner,merchant:ads?'ad:品牌':'98765',merchantName:'品牌',accountName:'账户',fingerprint:'f'.repeat(64)});
  s.importRows([{...raw,cost,platform:ads?'ad':'local'}]);
  const run=body=>s.detailSync.call(owner,{account:owner,...body});
  const take=()=>run({op:'audience',channel:ads?'巨量广告':channel,days:[day]}).task;
  const commit=(token,report)=>run({op:'commit',token,report});
  const read=(input={})=>s.detailSync.audience({start:day,end:day,...input});
  return {s,owner,run,take,commit,read};
}
test('audience receipts accept only a complete matching account-day and never sum across axes',t=>{
  const {s,owner,take,commit,read}=fixture(t);
  const task=take(),r=report();assert.equal(task.gaps[day],1000);
  for(const mutate of [v=>v.account='12345',v=>v.platform='ad',v=>v.channel='移动端线索获取',v=>v.days[0].day=shift(day,-1),
    v=>v.days[0].axes.pop(),v=>v.days[0].axes[0].rows[0].cents++,v=>v.days[0].axes[0].rows[0].values.电话='号码',
    v=>v.days[0].axes[0].rows[0].bucket='B',v=>v.days[0].axes[0].key='年龄',v=>v.verified=false]){
    const bad=structuredClone(r);mutate(bad);assert.throws(()=>commit(task.token,bad));
    assert.equal(read().coverage.pending,1);
  }
  commit(task.token,r);
  assert.equal(take(),undefined);assert.throws(()=>commit(task.token,r));
  const a=read();
  assert.deepEqual(a.totals,{cost:10,conversions:12,clicks:30,cpa:0.83,cvr:40});
  assert.equal(a.items[1].cpa,0.4);assert.equal(a.items[0].share,60);
  assert.equal(a.insights.length,2);assert.equal(a.coverage.comparable,true);
  assert.equal(s.detailSync.status(owner).audience.rows,14);
  assert.equal(s.review({start:day,end:day,level:'plan'}).totals.cost,10);
  const answer=rpc(s,{id:1,jsonrpc:'2.0',method:'tools/call',params:{name:'get_audience',arguments:{subject:'98765',start:day,end:day,limit:1}}}).result;
  assert.equal(answer.structuredContent.items.length,1);assert.equal(answer.structuredContent.total,2);
  s.desktop.link({op:'pair',account:'1234568',merchant:'98766',merchantName:'乙',accountName:'二',fingerprint:'a'.repeat(64)});
  s.scoped('98766',()=>{assert.equal(read().coverage.total,0);assert.throws(()=>read({account}))});
  s.importRows([{...raw,cost:11}]);
  assert.equal(read().coverage.pending,1);
  const again=take();assert.equal(again.gaps[day],1100);
  assert.throws(()=>commit(again.token,r),/对齐/);
  s.desktop.link({op:'revoke',account:owner});
  assert.equal(read().coverage.total,0);
});
test('missing groups and absent metrics do not manufacture zero conversion efficiency',t=>{
  const {take,commit,read}=fixture(t),v=report();
  v.days[0].axes[0]={key:'性别',empty:true,rows:[]};
  delete v.days[0].axes[1].rows[0].values.转化数;
  commit(take().token,v);
  assert.equal(read().coverage.empty,1);
  const a=read({dimension:'年龄'});
  assert.equal(a.totals.conversions,null);assert.equal(a.coverage.comparable,false);assert.deepEqual(a.insights,[]);
  assert.equal(read({dimension:'省份'}).coverage.comparable,true);
});
test('a full empty day must be confirmed again, and stale ad tasks cannot override new totals',t=>{
  const {s,owner,read,take,commit}=fixture(t,true),r=report(true),first=take();
  s.importRows([{...raw,platform:'ad',clicks:31}]);assert.throws(()=>commit(first.token,r),/变化/);
  const v={...r,days:[{day,cents:0,empty:true,axes:[]}]};
  commit(take().token,v);assert.equal(read().coverage.pending,1);assert.equal(take(),undefined);
  s.detailSync.reset(owner,false,true);
  commit(take().token,v);
  assert.equal(read().coverage.empty,1);assert.equal(take(),undefined);
  s.detailSync.reset(owner);assert.equal(read().coverage.pending,1);
  commit(take().token,r);assert.equal(read({dimension:'年龄细分'}).coverage.present,1);
});
test('compact audience columns preserve explicit zeros and unavailable metrics and enforce schema',t=>{
  const {take,commit,read}=fixture(t),t1=take(),r=report();
  assert.equal(t1.compact,true);
  r.days[0].axes[0]={key:'性别',fields:['转化数','展示次数'],rows:[['甲',600,0,5],['乙',400,null,7]]};
  for(const bad of [{fields:['转化数','转化数']},{fields:['转化数','其他指标']},{rows:[['甲',1000,0]]},{rows:[['甲',1000,-1,0]]},
    {rows:[['甲',900,0,7]]},{empty:false}]){
    const clone=structuredClone(r);Object.assign(clone.days[0].axes[0],bad);
    assert.throws(()=>commit(t1.token,clone));
  }
  commit(t1.token,r);
  const p=read();
  assert.deepEqual(p.items.map(r=>[r.cost,r.conversions,r.impressions]),[[6,0,5],[4,null,7]]);
  assert.equal(p.totals.conversions,null);
});
test('the ad calendar closes only older missing audience dates, with adjacent verified dates and a matching ticket',t=>{
  const {s,owner,run,commit,read}=fixture(t,true);
  const first=shift(day,-731),old=shift(first,-5),closed=shift(first,-1),channel='巨量广告';
  for(const d of [old,closed,first])s.importRows([{...raw,platform:'ad',day:d}]);
  const claim=d=>run({op:'audience',days:[d],channel}).task;
  const known=report(true);known.days[0].day=old;
  commit(claim(old).token,known);
  const r=report(true);delete r.days;
  const ticket=claim(closed),proof={first,previous:closed,day:closed};
  for(const patch of [{day:old},{previous:first},{first:closed},{first:day,previous:shift(day,-1)}]){
    assert.throws(()=>commit(ticket.token,{...r,boundary:{...proof,...patch}}));
  }
  assert.throws(()=>commit(ticket.token,{...r,account:'other',boundary:proof}));
  commit(ticket.token,{...r,boundary:proof});
  assert.equal(claim(closed),undefined);
  assert.equal(claim(first).gaps[first],1000);
  const res=read({start:old,end:first});
  assert.deepEqual(res.days.map(v=>v.status),['pending','expired','present']);
  assert.equal(res.coverage.expired,1);assert.equal(res.coverage.pending,1);
  assert.equal(res.totals.cost,10);assert.equal(s.detailSync.status(owner).audience.expired,1);
  s.detailSync.reset(owner);
  assert.ok(claim(closed));
});

test('zero-spend ad activity requires eight reconciled exports even when the portrait is empty',t=>{
  const {run,commit,read}=fixture(t,true,0);
  const channel='巨量广告',take=()=>run({op:'audience',channel,days:[day],extended:true}).task;
  const {token,zero}=take();
  assert.equal(zero,true);
  const r=report(true);
  assert.throws(()=>commit(token,{...r,days:[{day,cents:0,axes:[],empty:true}]}),/下载明细/);
  const d=r.days[0];d.cents=0;
  for(const a of d.axes)for(const v of a.rows)v.cents=0;
  d.axes[7].rows[0].values.展示次数--;
  assert.throws(()=>commit(token,r),/活动未对齐/);
  d.axes[7].rows[0].values.展示次数++;
  commit(token,r);
  assert.equal(read({channel}).coverage.present,1);
  assert.equal(take(),undefined);
});

test('only legacy blanks on active zero spend ad days are reopened',t=>{
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  db.exec('CREATE TABLE channel_details(owner,day,channel,report)');
  const a=audienceStore(db),owner='ad:'+account;
  const target=()=>a.targets([{...raw,cents:0}],null,true)[0];
  const original=target(),key='audience/'+day+'/'+original.plan;
  const inspect=(stamp)=>{
    const item=target(),status={},pending=[];
    a.progress(owner,[item],new Map([[key,{stamp,attempt:0}]]),status,(kind,r)=>pending.push(r));
    return {pending,done:status.audience.done};
  };
  a.persist(owner,original,[],0,0);
  const [retry]=inspect(original.stamp).pending;
  assert.notEqual(retry.stamp,original.stamp);
  for(const r of [retry,original]){
    a.persist(owner,r,[{key:'性别',rows:[{bucket:'A',cents:0}]}],1,0);
    assert.deepEqual(inspect(r.stamp),{pending:[],done:1});
  }
});
