import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../src/store.mjs';
import {rpc} from '../src/protocol.mjs';

const day='2025-10-03',day2='2025-10-04',platform='local',account='10001';
const planId='9990000000000000001',other='9990000000000000002',materialId='9990000000000000003';
const q={platform,account,objectId:planId,level:'plan',start:day,end:day2};
const row={day,planId,cents:321,impressions:100,clicks:10,conversions:2};
const settings=[{planId,fields:{项目预算:'按日 60 元',地域:'A < B',投放时段:'星期一：09:00-20:00\n星期二：全天'}}];
const data={platform,account,settings,hours:[{...row,bucket:'09'}],pairs:[{...row,materialId}]};
function setup(t){
  const s=openStore(':memory:');
  t.after(()=>s.close());
  const base={platform,account,level:'plan',day,cost:3.21,name:'same',impressions:100,clicks:10,conversions:2};
  s.importRows([...[planId,other].map(objectId=>({...base,objectId})),
    {...base,objectId:planId,day:day2},{...base,objectId:planId,platform:'ad'},
    {...base,objectId:planId,account:'10002'},
    {...base,objectId:materialId,level:'material',cost:6.42},
    {...base,objectId:materialId,level:'material',day:day2}]);
  return s;
}
test('full ID plan/video edges, settings and hourly rows use the object scope without changing daily totals',t=>{
  const s=setup(t),before=s.review(q);
  assert.deepEqual(before.delivery.related,[]);
  const input={...data,pairs:[...data.pairs,{...row,day:day2,materialId},{...row,planId:other,materialId}]};
  const {snapshot}=s.delivery.preview(input);
  assert.equal(s.delivery.apply({...input,snapshot}).counts.pairs,3);
  const after=s.review(q);
  assert.equal(after.snapshot,before.snapshot);
  assert.notEqual(after.deliverySnapshot,before.deliverySnapshot);
  assert.equal(after.totals.cost,before.totals.cost);
  const {delivery:d}=after;
  assert.deepEqual(d.settings.fields,settings[0].fields);
  assert.equal(d.hours.length,1);assert.equal(d.hours[0].bucket,'09');
  assert.deepEqual(d.hourly,{days:1,cost:3.21,gap:0});
  assert.equal(d.related[0].cost,6.42);assert.equal(d.related[0].objectId,materialId);
  const reverse={...q,level:'material',objectId:materialId,end:day};
  const result=rpc(s,{jsonrpc:'2.0',method:'tools/call',id:1,params:{name:'get_review',arguments:reverse}}).result;
  assert.ok(!result.isError,result.content[0].text);
  const r=result.structuredContent.delivery;
  assert.equal(r.settings,null);assert.equal(r.hours.length,0);
  assert.deepEqual(r.related.map(p=>p.objectId),[planId,other]);
  assert.equal(r.linked.cost,6.42);assert.equal(r.linked.gap,0);
  for(const opt of [{platform:'ad'},{account:'10002'}]){
    const a=s.review({...q,...opt}).delivery;
    assert.equal(a.related.length+a.hours.length,0);assert.equal(a.settings,null);
  }
  assert.equal(s.review({...q,objectId:undefined}).delivery,undefined);
});
test('invalid, duplicate, stale, unpaired and incomplete automatic inputs cannot replace a manual report',t=>{
  const s=setup(t);
  for(const pairs of [[...data.pairs,...data.pairs],[{...row,materialId:'123'}],[{...row,materialId:Number(materialId)}]])assert.throws(()=>s.delivery.preview({...data,pairs}));
  assert.throws(()=>s.delivery.preview({...data,settings:[{planId,fields:{无关:'secret'}}]}));
  assert.throws(()=>s.delivery.apply(data,'ad:'+account));
  assert.throws(()=>s.delivery.apply(data,null));
  const pending=s.delivery.preview(data);
  assert.throws(()=>s.delivery.apply({...data,pairs:[],snapshot:pending.snapshot}),/预览/);
  assert.equal(s.review(q).delivery.settings,null);
  s.delivery.apply({...data,...pending});
  const changes={...data,hours:[{...row,bucket:'10'}],pairs:[{...row,materialId,cents:320}]};
  const preview=s.delivery.preview(changes);
  assert.equal(preview.counts.replace,2);assert.equal(preview.counts.different,1);
  assert.throws(()=>s.delivery.apply({...changes,...preview}),/确认/);
  assert.equal(s.delivery.apply(changes,account).counts.kept,2);
  assert.equal(s.review(q).delivery.hours[0].bucket,'09');
  s.delivery.apply({...changes,...preview,confirm:true});
  assert.equal(s.review(q).delivery.linked.gap,-0.01);
  assert.equal(s.review(q).delivery.hours[0].bucket,'10');
});
test('automatic detail retries are idempotent, replace whole days and retain prior verified hours on discrepancy',t=>{
  const s=setup(t);
  const push=input=>s.delivery.apply({...data,...input},account).counts;
  assert.equal(push({}).hours,1);
  assert.equal(push({}).hours,0);
  assert.equal(push({hours:[{...row,bucket:11}]}).hours,1);
  assert.equal(push({hours:[{...row,bucket:12,cents:250}]}).kept,1);
  const d=s.review(q).delivery;
  assert.equal(d.hours.length,1);assert.equal(d.hours[0].bucket,'11');
  assert.equal(d.settings.source,'runner');
});

test('a change to delivery evidence invalidates only suggestions that rely on it',t=>{
  const s=setup(t);
  s.delivery.apply(data,account);
  const {query,snapshot,deliverySnapshot}=s.review(q);
  const input={query,snapshot,deliverySnapshot,source:'review',suggestions:[{priority:'medium',title:'调整排期',evidence:'当天小时明细',action:'先复核',verify:'按小时复核'}]};
  const [{id}]=s.submit(input);
  assert.equal(s.idea('live',id).stale,false);
  s.delivery.apply({...data,hours:[{...row,bucket:'12'}]},account);
  assert.throws(()=>s.submit(input),/重新读取/);
  assert.equal(s.review(q).snapshot,snapshot);
  assert.ok(s.idea('live',id).staleReasons.some(x=>x.includes('关联消耗')));
});
