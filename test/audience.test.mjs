import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../src/store.mjs';
import {dayNow,shift} from '../src/domain.mjs';
import {adAxes,localAxes} from '../src/audience.mjs';
import {rpc} from '../src/protocol.mjs';

const account='1234567',day=shift(dayNow(),-2),channel='标准投放';
const raw={platform:'local',account,day,level:'plan',objectId:'123456',cost:10,name:'计划',impressions:100,clicks:30,conversions:12};
const report=(ads=false)=>({account,platform:ads?'ad':'local',kind:'audience',channel:ads?'巨量广告':channel,verified:true,
  days:[{day,cents:1000,axes:(ads?adAxes:localAxes).map(key=>({key,rows:[
    {bucket:'A',cents:600,values:{展示次数:50,点击次数:15,转化数:2}},
    {bucket:'B',cents:400,values:{展示次数:50,点击次数:15,转化数:10}}
  ]}))}]});
function fixture(t,ads=false){
  const s=openStore(':memory:'),owner=ads?'ad:'+account:account;
  t.after(()=>s.close());
  s.desktop.link({op:'pair',account:owner,merchant:ads?'ad:品牌':'98765',merchantName:'品牌',accountName:'账户',fingerprint:'f'.repeat(64)});
  s.importRows([{...raw,platform:ads?'ad':'local'}]);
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
