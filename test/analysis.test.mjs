import {fixtureStore} from './fixtures.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluate } from '../src/insights.mjs';
import { openStore } from '../src/store.mjs';
import { rpc } from '../src/protocol.mjs';
import { dayNow,shift } from '../src/domain.mjs';
import { parseBreakdown,breakdownTemplate } from '../public/import.js';

const base={level:'material',account:'123',platform:'ad',objectId:'9007199254740993'};
const day='2025-10-08',scope={...base,start:day,end:day};
const row=(o={})=>({...base,day,name:'园区出入口',cost:300,impressions:2000,clicks:80,conversions:10,...o});
const crm=(o={})=>({leads:10,qualified:5,quoted:2,won:1,pending:0,...o});
const create=(t,samples=false)=>{const db=samples?fixtureStore(t):openStore(':memory:');t.after(()=>db.close());return db};
const call=(db,name,args)=>rpc(db,{jsonrpc:'2.0',method:'tools/call',id:1,params:{name,arguments:args}}).result;
const get=(db,name,args)=>{const r=call(db,name,args);if(r.isError)throw Error(r.content[0].text);return r.structuredContent};
const split=(rows,dimension='province')=>({space:'live',dimension,rows});
const preview=(db,v)=>({...v,snapshot:db.analysis.preview(v).snapshot});
const suggestion=r=>({query:r.query,snapshot:r.snapshot,analysisDimension:r.dimension,...r.analysisFocus?{analysisFocus:r.analysisFocus}:{},analysisSnapshot:r.analysisSnapshot,source:'AdHub test',
  suggestions:[{priority:'medium',title:'核对同口径明细',action:'确认首投时间',evidence:'已导入日报',verify:'复核获客效果'}]});

test('dedicated breakdown parser keeps exact identifiers, reads single-hour timestamps, rejects mixed axes and avoids contact fields',()=>{
  const settings={...base,dimension:'hour'};
  const head=['stat_time_hour','账户 ID','material_id','stat_cost','展示','点击','转化数','联系方式'];
  const data=['2025-10-08 08:00:00','123',base.objectId,'1,000.05',2000,80,10,'PRIVATE'];
  const r=parseBreakdown([['报表'],head,data],settings)[0];
  assert.equal(r.bucket,'08');assert.equal(r.day,day);assert.equal(r.cost,'1000.05');
  assert.equal(r.objectId,base.objectId);assert(!JSON.stringify(r).includes('PRIVATE'));
  assert.throws(()=>parseBreakdown([head,['2025-10-08 24:00',...data.slice(1)]],settings),/小时/);
  assert.throws(()=>parseBreakdown([[...head,'地区','城市'],data],settings),/单一/);
  assert.throws(()=>parseBreakdown([[...head,'获客日期','日期'],[...data,day,'2025-10-09']],settings),/时段/);
  assert.throws(()=>parseBreakdown([[...head,'已成交'],[...data,'2']],settings),/回访/);
  assert.throws(()=>parseBreakdown([[...head,'数据空间'],[...data,'demo']],settings),/正式/);
  const table=breakdownTemplate('material','city');
  const s=parseBreakdown([...table,[day,'123',base.objectId,'济南',80,700,20,8]],{...base,dimension:'city'});
  assert.equal(s[0].bucket,'济南');assert.equal(s[0].leads,undefined);
});

test('breakdowns reconcile by object and day, never increase the ledger and distinguish missing hours from reported zeroes',t=>{
  const db=create(t);
  db.importRows([row(crm()),row({platform:'local',cost:200}),row({level:'plan',cost:400})]);
  const first=db.review(scope),v=split([row({bucket:'9',...crm()}),row({bucket:'00',cost:0,impressions:0,clicks:0,conversions:0,
    leads:0,qualified:0,quoted:0,won:0,pending:0})],'hour');
  const q={...scope,dimension:'hour'};
  assert.equal(db.analysis.read(q).coverage.missing,1);
  assert.equal(db.analysis.apply(preview(db,v)).updated,1);
  const result=get(db,'get_analysis',q);
  assert.equal(result.snapshot,first.snapshot);
  assert.equal(result.total,24);assert.equal(result.items[9].cost,300);
  assert.equal(result.items[0].cost,0);assert.equal(result.items[1].cost,null);
  assert.equal(result.items[9].projectCost,60);assert(result.items[9].projectEligible);
  assert(result.coverage.comparable);
  assert.equal(db.analysis.preview(v).counts.unchanged,1);
  assert.throws(()=>db.analysis.apply(preview(db,v)),/没有需要/);
  assert.equal(db.review(scope).totals.cost,300);assert.equal(db.batches('live').length,1);
  assert.equal(db.analysis.read({...q,level:'plan'}).totals.rowCount,0);
  assert.equal(db.analysis.read({...q,platform:'local'}).totals.rowCount,0);
  assert.equal(db.analysis.read({...q,dimension:'city'}).totals.rowCount,0);
  const wide=get(db,'get_analysis',{dimension:'hour',level:'material',start:day,end:day});
  assert.equal(wide.coverage.missing,1);assert(!wide.coverage.comparable);
  assert.equal(wide.items[9].projectCost,null);
  const week=db.analysis.read({...q,dimension:'weekday'});
  assert.equal(week.items[2].bucket,'周三');assert.equal(week.items[2].cost,300);
  assert.equal(week.items[2].qualified,5);assert.equal(week.items[0].cost,null);
  assert.equal(week.totals.cost,300);
});

test('whole-group replacement needs consent, removed buckets do not linger and changed evidence rejects stale suggestions',t=>{
  const db=create(t);db.importRows([row(crm())]);
  const q={...scope,dimension:'province'};
  const v=split([row({bucket:'山东',cost:100,clicks:50,impressions:900,conversions:6}),row({bucket:'江苏',cost:200,clicks:30,impressions:1100,conversions:4})]);
  db.analysis.apply(preview(db,v));
  const first=get(db,'get_analysis',q);
  assert.equal(first.totals.cpa,30);assert.equal(first.totals.qualified,null);
  const receipt=get(db,'submit_suggestions',suggestion(first));
  assert(receipt.receipts[0].id);
  const changed=preview(db,split([row({bucket:'浙江',cost:240,...crm({qualified:3})})]));
  assert.throws(()=>db.analysis.apply(changed),/替换/);
  assert.throws(()=>db.analysis.apply({...changed,allowReplace:true}),/差额/);
  db.analysis.apply({...changed,allowReplace:true,allowDifference:true});
  const second=get(db,'get_analysis',q);
  assert.equal(second.snapshot,first.snapshot);assert.notEqual(second.analysisSnapshot,first.analysisSnapshot);
  assert.equal(second.coverage.different,1);assert.equal(second.coverage.crmIssues,1);
  assert.equal(second.total,1);assert.equal(second.items[0].bucket,'浙江');
  assert.equal(second.items[0].projectCost,null);assert(!second.items[0].eligible);
  assert(call(db,'submit_suggestions',suggestion(first)).isError);
  const queued=preview(db,v);
  db.importRows([row({cost:400})]);
  assert.throws(()=>db.analysis.apply({...queued,allowReplace:true}),/重新预览/);
  assert.equal(db.analysis.read(q).items[0].bucket,'浙江');
  assert.throws(()=>db.analysis.preview({...v,space:'demo'}),/正式/);
  assert.throws(()=>db.analysis.preview(split([row({bucket:'8'}),row({bucket:'08'})],'hour')),/重复/);
  assert.throws(()=>db.analysis.preview(split([...v.rows,row({objectId:'x',bucket:'山东'})])),/日报/);
  assert.throws(()=>db.analysis.preview(split([row({day:shift(dayNow(),1),bucket:'山东'})])),/今天/);
});

test('lifecycle uses only facts known by the selected end, with paired spend, CRM, CTR and sample thresholds',t=>{
  const db=create(t);
  const facts=[row({objectId:'resume',day:shift(day,-4)})];
  for(const objectId of ['fatigue','rising','improved','pending','small','missing','zero','fresh','resume','idle','stable']){
    for(let n=-3;n<=3;n++){
      if(objectId==='missing'&&n===1||objectId==='fresh'&&n<0)continue;
      const r=row({objectId,day:shift(day,n),...crm()});
      if(n>=0&&['fatigue','rising','pending','small','missing'].includes(objectId))r.cost=480;
      if(n>=0&&objectId!=='rising')r.clicks=40;
      if(objectId==='improved'&&n>=0)r.cost=140;
      if(objectId==='pending'&&n===0)r.pending=1;
      if(objectId==='small')Object.assign(r,{qualified:0,quoted:0,won:0});
      if(objectId==='zero'&&n>=0||objectId==='resume'&&n<0||objectId==='idle')r.cost=0;
      facts.push(r);
    }
  }
  db.importRows(facts);
  const q={platform:'ad',account:'123',start:day,end:shift(day,2),dimension:'lifecycle',focus:'all'};
  const report=get(db,'get_analysis',q);
  const {focus,...ads}=q;
  const adOnly=get(db,'get_analysis',ads);
  assert.equal(adOnly.analysisFocus,'ads');
  assert(adOnly.items.every(i=>i.metric==='cpa'));
  assert.equal(adOnly.items.find(i=>i.objectId==='pending').stage,'fatigue');
  assert.equal(adOnly.items.find(i=>i.objectId==='small').stage,'fatigue');
  assert.notEqual(adOnly.analysisSnapshot,report.analysisSnapshot);
  const stages=Object.fromEntries(report.items.map(r=>[r.objectId,r.stage]));
  assert.deepEqual(stages,{fatigue:'fatigue',rising:'rising',improved:'improved',pending:'waiting',small:'sample',missing:'gap',
    zero:'quiet',fresh:'new',resume:'resumed',idle:'idle',stable:'steady'});
  const f=report.items.find(i=>i.objectId==='fatigue');
  assert.equal(f.lastSpend,q.end);assert.equal(f.spendDays,6);assert.equal(f.age,6);
  assert.equal(f.costDelta,60);assert.equal(f.clickDelta,-50);
  assert.equal(report.items.find(i=>i.objectId==='missing').trend[1],null);
  assert.equal(report.items.find(i=>i.objectId==='zero').zeroDays,3);
  assert(call(db,'get_analysis',{...q,level:'plan'}).isError);
  db.importRows([row({objectId:'fatigue',day:shift(day,-20)})]);
  const after=get(db,'get_analysis',q);
  assert.equal(after.snapshot,report.snapshot);assert.notEqual(after.analysisSnapshot,report.analysisSnapshot);
  assert(call(db,'submit_suggestions',suggestion(report)).isError);
  assert(get(db,'submit_suggestions',suggestion(after)).receipts[0].id);
});

const manual=(extra={})=>({...base,space:'live',op:'record',kind:'budget',from:'PRIVATE BEFORE',to:'PRIVATE AFTER',
  note:'PRIVATE NOTE',days:2,day,goal:'cpa',...extra});
function costs(db){
  db.importRows([-2,-1,0,1,2].map(i=>row({day:shift(day,i),cost:i>0?180:300,...crm()})));
}
test('manual adjustments compare complete windows, exclude execution day, honor revocation, and protect notes from MCP',t=>{
  const db=create(t);costs(db);
  const {id}=db.adjustments.change(manual());
  assert.throws(()=>db.adjustments.change(manual()),/已记录/);
  assert.throws(()=>db.adjustments.change(manual({day:shift(dayNow(),1)})),/今天/);
  assert.throws(()=>db.adjustments.change(manual({objectId:'unknown'})),/日报/);
  assert.equal(get(db,'get_adjustments',{}).total,0);
  const item=db.adjustments.list({},true).items[0];
  assert.equal(item.effect.before.cost,600);assert.equal(item.effect.after.cost,360);
  assert.equal(item.effect.score,90);assert.equal(item.note,'PRIVATE NOTE');
  db.adjustments.change({space:'live',op:'share',share:true,id,expected:item.stamp});
  const response=get(db,'get_adjustments',{type:'manual',...scope});
  assert.equal(response.total,1);assert.equal(response.items[0].from,'PRIVATE BEFORE');
  assert(!JSON.stringify(response).includes('PRIVATE NOTE'));
  assert.equal(get(db,'get_strategy_effects',{}).summary.count,0);
  db.adjustments.change({op:'share',id,share:false,expected:db.adjustments.list({},true).items[0].stamp});
  assert.equal(get(db,'get_adjustments',{}).total,0);
  assert.throws(()=>db.adjustments.list({space:'demo'}),/空间/);
  const latest=db.adjustments.list({},true).items[0];
  db.adjustments.change({op:'void',id,reason:'误记',expected:latest.stamp});
  assert.equal(db.adjustments.list({},true).total,0);
  assert.equal(db.adjustments.list({type:'void'},true).items[0].voidReason,'误记');
  assert(call(db,'get_adjustments',{type:'void'}).isError);
});

test('overlapping interventions suppress isolated scores and voiding a duplicate restores eligibility',t=>{
  const db=create(t,true);
  const applied=get(db,'get_adjustments',{space:'live',type:'ai'}).items[0];
  const {level,platform,account,objectId}=applied;
  assert(applied.effect.score!=null);
  const change=manual({level,platform,account,objectId,day:applied.day,space:'live'});
  const {id}=db.adjustments.change(change);
  const affected=get(db,'get_adjustments',{space:'live'}).items[0];
  assert.equal(affected.effect.status,'overlap');assert.equal(affected.effect.score,null);
  const fx=get(db,'get_strategy_effects',{space:'live'});
  assert.equal(fx.summary.overlap,1);assert.equal(fx.summary.scored,0);
  assert.equal(fx.items[0].count,1);assert(!JSON.stringify(fx).includes('PRIVATE'));
  assert.equal(get(db,'get_adjustments',{group:fx.items[0].group,space:'live'}).items[0].id,applied.id);
  const current=db.adjustments.list({space:'live',type:'manual'},true).items[0];
  db.adjustments.change({op:'void',space:'live',id,expected:current.stamp,reason:'重复执行记录'});
  assert.equal(get(db,'get_strategy_effects',{space:'live'}).summary.scored,1);
  db.decide({id:applied.ideaId,space:'live',status:'accepted',expected:'applied'});
  assert.equal(get(db,'get_strategy_effects',{space:'live'}).total,0);
});

test('AI executions group by shared strategy and window and hide operator-only detail and withdrawn strategy labels',t=>{
  const db=create(t);costs(db);
  const strategy={op:'save',share:true,platform:'ad',metric:'cpa',title:'试用策略',context:'园区',action:'只变更时段',verify:'核实结果量',mode:'retest'};
  const {id}=db.knowledge.change(strategy);
  const s=get(db,'get_strategies',{id}).items[0];
  const v=db.review(scope);
  const receipts=db.submit({source:'Codex',query:v.query,snapshot:v.snapshot,strategyId:id,strategySnapshot:s.snapshot,
    suggestions:[2,7].map(days=>({days,target:v.objects[0].key,priority:'low',title:'尝试分时',evidence:'模拟',action:'核对排期',verify:'检查变化'}))});
  for(const a of receipts){
    db.decide({id:a.id,status:'accepted',expected:'new'});
    db.decide({id:a.id,status:'applied',expected:'accepted',note:'PRIVATE NOTE',change:manual({share:true})});
  }
  const fx=get(db,'get_strategy_effects',{strategyId:id});
  assert.equal(fx.total,2);assert.equal(fx.summary.observing,2);assert.equal(fx.items[0].strategy.title,'试用策略');
  const out=get(db,'get_adjustments',{type:'ai'});
  assert.equal(out.total,2);assert(!JSON.stringify(out).includes('PRIVATE'));
  assert(!JSON.stringify(get(db,'list_suggestions',{status:'applied'})).includes('PRIVATE'));
  db.knowledge.change({op:'archive',id,revision:1});
  assert.equal(get(db,'get_strategy_effects',{strategyId:id}).total,0);
  assert(!JSON.stringify(get(db,'get_strategy_effects',{})).includes('试用策略'));
  assert.equal(get(db,'get_adjustments',{type:'ai'}).total,2);
});

test('mixed platforms or missing individual object days suppress comparisons even if all account dates are present',t=>{
  const db=create(t),end=shift(day,1);
  db.importRows([row(),row({day:end}),row({objectId:'200'}),row({platform:'local'}),row({platform:'local',day:end})]);
  const args={level:'material',dimension:'weekday',start:day,end};
  const mixed=db.analysis.read(args);
  assert(mixed.coverage.mixedPlatforms);
  assert.equal(mixed.coverage.accountDays,mixed.coverage.expected);
  assert.equal(mixed.coverage.missingTargetDays,1);
  assert(!mixed.items.some(i=>i.eligible));
  const ad=db.analysis.read({...args,platform:'ad'});
  assert(!ad.coverage.mixedPlatforms);assert(!ad.coverage.comparable);
  const single=db.analysis.read({...args,...base});
  assert(single.coverage.comparable);assert(single.items.some(i=>i.eligible));
});

test('comparison and strategy scoring require daily rows for every object on both sides of the change',()=>{
  const rows=[-2,-1,1,2].flatMap(n=>['101','102'].map(objectId=>({...row({objectId,day:shift(day,n)}),cents:25000})));
  const idea={days:2,baseline:{},goal:'cpa',history:[{goal:'cpa',minimum:3}],
    observationQuery:{platform:'ad',level:'material',space:'live',account:'123',start:shift(day,1),end:shift(day,2)}};
  assert.equal(evaluate(idea,rows).status,'flat');
  assert.equal(evaluate(idea,rows.slice(1)).status,'incomplete');
});
