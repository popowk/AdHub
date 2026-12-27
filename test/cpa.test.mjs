import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../src/store.mjs';
import {rpc} from '../src/protocol.mjs';
import {dayNow,shift} from '../src/domain.mjs';
import {defaults} from '../src/insights.mjs';
import {kpis} from '../public/view.js';

const today=dayNow(),end=shift(today,-2),previous=shift(end,-1);
const scope={space:'live',platform:'local',account:'99',level:'plan',start:end,end};
const base={platform:'local',account:'99',level:'plan',impressions:4000,clicks:100};
const row=(day,objectId,cost,conversions,extra={})=>({...base,day,objectId,name:'计划 '+objectId,cost,conversions,...extra});
const sample=()=>[row(previous,'a',400,10),row(previous,'b',200,10),row(end,'a',500,10),row(end,'b',150,10)];
function setup(t,rows){
  const db=openStore(':memory:',false);t.after(()=>db.close());db.importRows(rows);return db;
}
function call(db,name,args){
  const r=rpc(db,{jsonrpc:'2.0',method:'tools/call',id:1,params:{name,arguments:args}}).result;
  assert(!r.isError,r.content[0].text);
  return r.structuredContent;
}
function proposal({query,snapshot,cpaSnapshot},target='local/99/a'){
  return {query,snapshot,cpaSnapshot,source:'Codex',suggestions:[{target,priority:'medium',title:'检查计划点击率',
    action:'核对流量结构',evidence:'成本变化',verify:'比较相同自然日'}]};
}
const cents=x=>Math.round(x*100);

test('contributions use account conversions, isolate accounts and levels, and reconcile across MCP pages',t=>{
  const crm={leads:12,pending:6,qualified:5,quoted:3,won:2};
  const db=setup(t,[...sample().map(r=>({...r,...crm})),row(end,'a',900,1,{platform:'ad'}),
    row(end,'a',800,1,{account:'199'}),row(end,'a',700,1,{level:'material'})]);
  const a=call(db,'get_cpa_breakdown',{...scope,limit:1});
  const b=call(db,'get_cpa_breakdown',{...scope,limit:1,offset:1});
  assert(a.comparable);
  assert.equal(a.total,2);
  assert.equal(a.cpaSnapshot,b.cpaSnapshot);
  assert.equal(a.snapshot,db.review(scope).snapshot);
  assert.equal(a.difference,2.5);
  assert.equal(a.up,5);
  assert.equal(a.down,-2.5);
  assert.equal(a.items[0].contribution,5);
  assert.equal(b.items[0].contribution,-2.5);
  assert.doesNotMatch(JSON.stringify(a),/qualified|quoted|won|pending|leads|projectCost/);
  assert.throws(()=>db.cpa.read({...scope,account:''}),/账户/);
  assert.throws(()=>db.cpa.read({...scope,objectId:'a'}),/账户/);
  const v=db.review({...scope,focus:'ads'},true);
  const html=kpis(v,'cost');
  assert.match(html,/data-value="ctr"/);
  assert.doesNotMatch(html,/回访|项目成本/);
  assert.equal(v.insights.alerts.some(r=>r.code==='pending'),false);
  assert.equal(call(db,'get_insights',{...scope,focus:'ads',section:'alerts'}).items.some(r=>r.code==='pending'),false);
});

test('retains one-sided coverage and zero conversions without inventing a pause or an object CPA',t=>{
  const db=setup(t,[row(previous,'a',400,10),row(previous,'b',200,10),row(end,'a',500,0),row(end,'c',550,30)]);
  const data=db.cpa.read(scope),rows=Object.fromEntries(data.items.map(o=>[o.objectId,o]));
  assert.equal(rows.a.current.cpa,null);
  assert.equal(rows.a.canCompare,false);
  assert.equal(rows.b.coverage,'previousOnly');
  assert.equal(rows.b.current,null);
  assert.equal(rows.c.coverage,'currentOnly');
  assert.equal(rows.c.previous,null);
  assert.equal(data.incomplete,2);
  assert.equal(data.difference,5);
  assert.equal(data.items.reduce((s,r)=>s+cents(r.contribution),0),500);
  assert.equal(cents(data.up)+cents(data.down),500);
  assert.throws(()=>db.submit(proposal(data,'local/99/b')),/不在本次/);
  db.importRows([row(shift(previous,-2),'a',100,3),row(shift(previous,-1),'b',100,3)]);
  const multi=db.cpa.read({...scope,start:previous});
  assert.equal(multi.items.find(o=>o.objectId==='a').coverage,'partial');
});

test('cent reconciliation remains exact with dozens of positive and negative terms and a changing denominator',t=>{
  const db=setup(t,sample());
  for(let n=1;n<=18;n++){
    const rows=[];
    for(let i=0;i<37;i++){
      const id=String(i);
      rows.push(row(previous,id,(31396+i*71+n*3)/100,(i*7+2*n)%18),row(end,id,(47330-i*304+n*5)/100,(i*5+n)%12));
    }
    db.importRows(rows);
    const x=db.cpa.read(scope),delta=cents(x.current.cpa)-cents(x.previous.cpa);
    assert(x.comparable);
    assert.equal(x.items.reduce((n,o)=>n+cents(o.contribution),0),delta);
    assert.equal(cents(x.up)+cents(x.down),delta);
    for(const o of x.items){
      const exact=(o.costChange-x.previous.cost/x.previous.conversions*o.conversionChange)/x.current.conversions;
      assert(Math.abs(o.contribution-exact)<=0.010001);
    }
  }
});

test('open dates, missing days, low volumes or a failed comparison period suspend attribution and block stale adoption',t=>{
  const db=setup(t,sample());
  for(const q of [{...scope,start:previous},{...scope,end:today}]){
    const data=db.cpa.read(q);
    assert(!data.comparable);assert(data.items.every(o=>o.contribution==null));
    assert.equal(data.difference,null);
  }
  const data=db.cpa.read(scope),payload=proposal(data);
  const {receipts}=call(db,'submit_suggestions',payload);
  const id=receipts[0].id;
  assert.equal(db.idea('live',id).goal,'cpa');
  assert(!db.idea('live',id).stale);
  assert.throws(()=>db.submit({...payload,suggestions:[{...payload.suggestions[0],goal:'projectCost'}]}),/平台转化成本/);
  db.saveRules({space:'live',values:{...defaults,minConversions:21}});
  assert.match(db.cpa.read(scope).reason,/至少 21/);
  assert.throws(()=>db.submit(payload),/拆解/);
  assert(db.idea('live',id).stale);
  assert.throws(()=>db.decide({id,space:'live',expected:'new',status:'accepted'}),/依据已变化/);
  db.saveRules({space:'live',values:defaults});
  assert(!db.idea('live',id).stale);
  const run=db.journal.start({...scope,start:previous,end:previous},{axes:['daily'],origin:'manual'},Date.now());
  assert.equal(db.cpa.read(scope).comparable,false);
  run.parts=[{axis:'daily',status:'error',rows:0,message:'PRIVATE'}];
  db.journal.finish(run,'error','PRIVATE',Date.now());
  assert.match(db.cpa.read(scope).reason,/同步/);
  assert(db.idea('live',id).stale);
  db.importRows(sample());
  assert.equal(db.idea('live',id).stale,false);
});

test('material trends stay scoped to the account with a missing sync day; snapshots survive retry only for identical reports',t=>{
  const records=['99','77'].flatMap(account=>sample().map(r=>({...r,account,level:'material'})));
  const db=setup(t,records);
  const q={space:'live',level:'material',platform:'local',dimension:'lifecycle',start:end,end};
  const a=call(db,'get_analysis',q);
  const req={query:a.query,snapshot:a.snapshot,analysisSnapshot:a.analysisSnapshot,analysisDimension:a.dimension,analysisFocus:a.analysisFocus,
    source:'Codex',suggestions:proposal(a).suggestions};
  const id=db.submit(req)[0].id;
  assert(!db.idea('live',id).stale);
  const run=db.journal.start({...scope,level:'material',start:previous,end:previous},{axes:['daily'],origin:'manual'},Date.now());
  const report=call(db,'get_analysis',q);
  assert(report.items.filter(o=>o.account==='99').every(o=>o.stage==='gap'));
  assert(report.items.filter(o=>o.account==='77').every(o=>o.stage!=='gap'));
  assert(db.idea('live',id).stale);
  db.journal.finish(run,'error','中断',Date.now());
  db.importRows(records);
  assert(!db.idea('live',id).stale);
});
