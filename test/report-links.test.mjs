import assert from 'node:assert/strict';
import test from 'node:test';
import {openStore} from '../src/store.mjs';

const day='2025-11-03',next='2025-11-04',account='00111',planId='9007199254740993123',materialId='00072';
const stats={impressions:12,clicks:3,conversions:1};
const row=(extra={})=>({platform:'local',account,day,level:'plan',objectId:planId,name:'同名计划',cost:3,...stats,...extra});
function create(t){
  const db=openStore(':memory:');
  t.after(()=>db.close());
  return db;
}
test('report list searches past the first page without moving report totals or AI snapshots',t=>{
  const db=create(t);
  const rows=Array.from({length:8},(_,i)=>row({objectId:'00'+i,cost:20+i}));
  db.importRows([...rows,row({name:'低消耗 AbC <计划>'}),row({day:next,objectId:'404'})]);
  const q={period:'day',date:day,level:'plan'};
  const base=db.reports.read(q);
  assert.equal(base.top.length,6);
  assert.equal(base.ranking,undefined);
  const web=extra=>db.reports.read({...q,...extra},true);
  const last=web({rankPage:'5'});
  assert.equal(last.ranking.page,1);
  assert.equal(last.ranking.total,9);
  assert.equal(last.ranking.items.length,3);
  assert.equal(last.ranking.items.at(-1).objectId,planId);
  for(const find of ['abc',planId,'低消耗']){
    const r=web({find,rankPage:1});
    assert.equal(r.ranking.page,0);
    assert.equal(r.ranking.count,9);
    assert.deepEqual(r.ranking.items.map(o=>o.objectId),[planId]);
    assert.equal(r.snapshot,base.snapshot);
    assert.deepEqual(r.totals,base.totals);
    assert.deepEqual(r.top,base.top);
  }
  assert.equal(web({find:account}).ranking.total,9);
  assert.equal(web({find:'404'}).ranking.total,0);
  assert.throws(()=>web({rankPage:'-1'}),/页码/);
  assert.throws(()=>web({find:'a'.repeat(161)}),/搜索/);
});
test('coverage and one-to-many video jumps are scoped by period, platform and exact account',t=>{
  const db=create(t);
  const scope={platform:'local',account};
  const other='9007199254740993124';
  const variants=[{}, {day:next,objectId:other}, {account:'111'}, {platform:'ad'}];
  db.importRows(variants.flatMap(x=>[row(x),row({...x,level:'material',name:'素材',objectId:materialId})]));
  const save=(day,id)=>{
    const item={day,planId:id,cents:300,...stats};
    db.delivery.apply({...scope,hours:[{...item,bucket:'09'}],pairs:[{...item,materialId}]},account);
  };
  save(day,planId);
  const read=(level,extra={})=>db.reports.read({level,period:'day',date:day,...scope,...extra},true).ranking.items[0];
  const plan=read('plan');
  assert.equal(plan.linkedCount,1);
  assert.equal(plan.hourDays,1);
  assert.deepEqual(read('material').onlyPlan,{objectId:planId,name:'同名计划'});
  for(const extra of [{platform:'ad'},{account:'111'},{date:next}]){
    assert.equal(read('plan',extra).hourDays,0);
    assert.equal(read('material',extra).linkedCount,0);
    assert.equal(read('material',extra).onlyPlan,null);
  }
  save(next,other);
  assert.equal(read('material',{date:next}).onlyPlan.objectId,other);
  const week=read('material',{period:'week'});
  assert.equal(week.onlyPlan,null);
  assert.equal(week.linkedDays,2);
  assert.equal(week.linkedCount,2);
  assert.equal(read('material').onlyPlan.objectId,planId);
});
