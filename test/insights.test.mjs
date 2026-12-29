import test from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store.mjs';
import { evaluate,defaults } from '../src/insights.mjs';
import { normalize } from '../src/domain.mjs';
import { rpc } from '../src/protocol.mjs';
import { csv,parseRows,template } from '../public/import.js';

const base={day:'2026-02-10',platform:'ad',account:'1',objectId:'1',level:'material',cost:400,impressions:5000,clicks:100,conversions:10};
const row=(v={})=>({...base,...v});
const crm={leads:10,qualified:5,pending:0,quoted:1,won:1};
const q={space:'live',start:'2026-02-10',end:'2026-02-10',level:'material',platform:'all'};
const setup=t=>{const s=openStore(':memory:',false);t.after(()=>s.close());return s};
const call=(db,name,args)=>rpc(db,{jsonrpc:'2.0',id:2,method:'tools/call',params:{name,arguments:args}}).result;
const insights=(db,section,extra={})=>call(db,'get_insights',{...q,section,...extra}).structuredContent;
test('aligned platforms intersect real days, keep zero-cost rows, and never average daily CPAs',t=>{
  const db=setup(t),end='2026-02-12';
  db.importRows([row(),row({platform:'local',...crm}),row({day:'2026-02-11',cost:0,conversions:0}),
    row({day:'2026-02-11',platform:'local',cost:500,conversions:20}),
    row({day:end,cost:550,conversions:1}),row({platform:'local',day:end,level:'plan',cost:700})]);
  const {comparison}=insights(db,'comparison',{end});
  assert.deepEqual(comparison.commonDates,[base.day,'2026-02-11']);
  assert.equal(comparison.matched.ad.cost,400);
  assert.equal(comparison.full.ad.cost,950);
  assert.equal(comparison.matched.local.cpa,30);
  assert.equal(comparison.matched.local.projectCost,null);
  assert.equal(comparison.matched.local.crmRows,1);
  assert.equal(comparison.matched.ad.days,2);
  assert.equal(call(db,'get_insights',{section:'comparison',platform:'ad'}).isError,true);
  assert.equal(insights(db,'comparison',{start:end,end}).comparison.matched.ad.rowCount,0);
});

test('alerts require comparable windows, obey per-space thresholds and can be resolved for exact evidence',t=>{
  const db=setup(t);
  db.importRows([row({day:'2026-02-09',...crm,cost:300}),row({...crm,clicks:60}),row({objectId:'2',conversions:0})]);
  const flags=()=>insights(db,'alerts').items;
  assert.deepEqual(new Set(flags().map(f=>f.code)),new Set(['cpa','ctr','quality','unconverted','missing']));
  assert(!insights(db,'alerts',{start:'2026-02-09'}).items.some(f=>['cpa','ctr','quality'].includes(f.code)));
  const original=flags().find(f=>f.code==='cpa');
  db.resolveAlert({query:q,id:original.id,resolved:true});
  assert(!flags().some(f=>f.code==='cpa'));
  assert(insights(db,'alerts',{includeResolved:true}).items.some(f=>f.resolvedAt));
  assert(!insights(db,'alerts',{platform:'ad',account:'1'}).items.some(f=>f.code==='cpa'));
  db.importRows([row({...crm,clicks:60,cost:410})]);
  assert(flags().some(f=>f.code==='cpa'));
  assert.throws(()=>db.resolveAlert({query:q,id:original.id,resolved:false}));
  assert.throws(()=>db.saveRules({space:'demo',values:{...defaults,changePct:90}}),/空间/);
  assert(flags().some(f=>f.code==='cpa'));
  db.saveRules({space:'live',values:{...defaults,changePct:90}});
  assert(!flags().some(f=>f.code==='cpa'));
  assert.throws(()=>db.saveRules({space:'live',values:{...defaults,pendingPct:101}}));
});

test('material references exclude self, other accounts, incomplete feedback and incomplete days',t=>{
  const db=setup(t);
  const batch=[row({...crm,cost:200}),row({...crm,objectId:'2',cost:600}),row({...crm,objectId:'3',cost:300,qualified:3}),
    row({...crm,objectId:'4',pending:1,cost:999}),row({...crm,account:'2',cost:9000})];
  db.importRows([...batch,...batch.map(r=>({...r,day:'2026-02-11'})),row({...crm,objectId:'5',cost:5000})]);
  const {items}=insights(db,'materials',{end:'2026-02-11'});
  const primary=items.find(m=>m.target==='ad/1/1');
  assert.equal(primary.peer.count,3);
  assert.equal(primary.peer.projectCount,2);
  assert.equal(primary.peer.projectCost,112.5);
  assert.equal(primary.kind,'reference');
  assert.equal(items.find(m=>m.target==='ad/2/1').peer,null);
  assert.equal(items.find(m=>m.objectId==='5').kind,'partial');
  assert.equal(items.find(m=>m.objectId==='4').kind,'waiting');
});

test('tag edits are scoped, invalidate stale snapshots, survive reimports and group without double counting',t=>{
  const db=setup(t);
  const text='日期,账户ID,素材ID,消耗,展示,点击,平台转化,应用场景,开场形式\n2026-02-10,1,1,400,1000,10,1,电梯,实拍';
  assert(template('material',false)[0].includes('开场形式'));
  assert(!template('plan',false)[0].includes('开场形式'));
  db.importRows([...parseRows(csv(text),{platform:'ad',level:'material'}),row({objectId:'2',scene:'电梯'}),row({account:'2'})]);
  const original=db.review(q);
  const getGroups=()=>insights(db,'groups').items.filter(r=>r.dimension==='scene'&&r.account==='1');
  assert.equal(getGroups().length,1);assert.equal(getGroups()[0].count,2);
  assert.equal(getGroups()[0].cost,800);
  db.setTags({...base,space:'live',scene:'园区',opening:'问题'});
  const args={...original,source:'AI',suggestions:[{title:'旧建议',action:'测试',verify:'测试',evidence:'测试',priority:'high'}]};
  assert.throws(()=>db.submit(args),/报表已更新/);
  db.importRows([row()]);
  assert.equal(getGroups().length,2);
  assert.equal(db.review(q).objects.find(r=>r.key==='ad/1/1').tags.scene,'园区');
  assert.equal(db.review(q).objects.find(r=>r.key==='ad/2/1').tags,undefined);
  assert.throws(()=>db.importRows([row({scene:'A'}),row({scene:'B',day:'2026-02-11'})]),/标签不一致/);
  assert.throws(()=>db.setTags({...base,space:'demo',scene:'电梯'}));
});

test('scoring excludes the execution day, uses an equal window and suppresses unreliable numbers',()=>{
  const idea={days:2,observationQuery:{...q,start:'2026-02-12',end:'2026-02-13'},history:[{goal:'projectCost',minimum:3}]};
  const dates=['2026-02-09','2026-02-10','2026-02-11','2026-02-12','2026-02-13'];
  const build=change=>dates.map((day,i)=>normalize(row({...crm,day,cost:[500,500,99999,400,400][i],...(i>=3?change:{})})));
  const score=(rows,day='2026-02-14')=>evaluate(idea,rows,day);
  const clean=build();
  const result=score(clean);
  assert.equal(result.score,70);assert.equal(result.changePct,-20);
  assert.equal(result.before.cost,1000);assert.equal(result.after.cost,800);
  assert.equal(score(clean,'2026-02-13').score,null);
  assert.equal(score(clean.slice(1)).status,'incomplete');
  assert.equal(score(build({pending:1})).status,'feedback');
  assert.equal(score(build({objectId:'2'})).status,'mix');
  assert.equal(score(build({qualified:1})).status,'sample');
  assert.equal(score(build({cost:2000})).score,0);
  assert.equal(score(build({cost:1})).score,100);
  const countLoss=score(build({cost:200,qualified:3}));
  assert.equal(countLoss.volumeChangePct,-40);
  assert.match(countLoss.reason,/数量下降/);
});
test('MCP cannot modify rules or mark alerts and does not receive private decision notes',t=>{
  const db=setup(t);db.importRows([row(crm)]);
  const view=db.review(q);
  const data={query:view.query,snapshot:view.snapshot,source:'external',
    suggestions:[{title:'短期测试',priority:'low',goal:'cpa',action:'检查',verify:'复核',evidence:'样本较小'}]};
  const [{id}]=call(db,'submit_suggestions',data).structuredContent.receipts;
  db.decide({space:'live',expected:'new',status:'accepted',id});
  db.decide({space:'live',expected:'accepted',status:'applied',id,goal:'projectCost',note:'PRIVATE'});
  const items=call(db,'list_suggestions',{status:'applied'}).structuredContent.items;
  assert.equal(items[0].effect.goal,'projectCost');
  assert.equal(items[0].effect.status,'observing');
  assert(!JSON.stringify(items).includes('PRIVATE'));
  assert.equal(call(db,'get_insights',{section:'alerts',resolved:true}).isError,true);
  assert.equal(call(db,'get_insights',{section:'alerts',minSpend:1}).isError,true);
  db.decide({id,space:'live',status:'accepted',expected:'applied'});
  assert.equal(db.list().items[0].effect,undefined);
});
