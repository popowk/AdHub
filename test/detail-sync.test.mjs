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
