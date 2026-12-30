import { followupWorkbook } from '../src/followup.mjs';
import { inflateRawSync,crc32 } from 'node:zlib';
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync,rmSync } from 'node:fs';
import { openStore } from '../src/store.mjs';
import { periodEnd } from '../src/reports.mjs';
import { dayNow,shift } from '../src/domain.mjs';
import { rpc } from '../src/protocol.mjs';
import { parseFeedback,feedbackTemplate } from '../public/import.js';
import { reportText } from '../public/reports.js';

const day='2025-11-03',account='9007199254740993',objectId='001',platform='local',level='material';
const base={day,platform,level,account,objectId};
const row=(o={})=>({...base,name:'站房  实拍',cost:140,impressions:1200,clicks:50,conversions:7,...o});
const crm=(o={})=>({leads:8,qualified:4,pending:1,quoted:2,won:1,...o});
const create=t=>{const db=openStore(':memory:');t.after(()=>db.close());return db};
const call=(db,name,args={})=>rpc(db,{jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:JSON.parse(JSON.stringify(args))}}).result;
const read=(db,name,args={})=>{const c=call(db,name,args);assert(!c.isError,c.content[0].text);return c.structuredContent};
const add=(db,rows,options={})=>db.feedback.apply({rows,snapshot:db.feedback.preview({rows}).snapshot,...options});
const summary=(o={})=>({period:'week',date:day,platform,level,account,...o});

test('summary templates preserve exact IDs, ignore private columns, reject ambiguous headers and block demo files',()=>{
  const head=['获客日期','账号ID','素材ID','素材名称','留资数','有效项目','待核实','已报价','已成交','姓名','电话','内部备注'];
  const line=['2025/11/3 16:20:00',account,'001','站房  实拍',8,4,1,2,1,'PRIVATE','PRIVATE','PRIVATE'];
  const a=parseFeedback([['导出信息'],head,line,[day,account,'002']]);
  assert.equal(a.rows.length,1);assert.equal(a.empty,1);assert.equal(a.lines[0],3);
  assert.equal(a.rows[0].level,'material');assert.equal(a.rows[0].day,day);
  assert.equal(a.rows[0].account,account);assert.equal(a.rows[0].objectId,'001');
  assert(!JSON.stringify(a).includes('PRIVATE'));
  const two=[[...head,'计划ID'],[...line,'101']];
  assert.throws(()=>parseFeedback(two),/唯一归因/);
  assert.equal(parseFeedback(two,{level:'material'}).rows[0].objectId,'001');
  assert.throws(()=>parseFeedback([[...head,'日期'],line]),/重复/);
  assert.throws(()=>parseFeedback([[...head,'数据空间'],[...line,'demo']]),/演示/);
  assert.throws(()=>parseFeedback([head,line],{account:'119'}),/不一致/);
  const b=parseFeedback([...feedbackTemplate(),[day,'巨量本地推',account,'视频素材',objectId,'',8,4,1,2,1]]);
  assert.equal(b.rows[0].platform,'local');
  assert.equal(b.rows[0].level,'material');
});

test('line-level CRM collapses identical leads locally and blocks conflicting status or attribution without leaking identifiers',()=>{
  const input=(id,stage,key=objectId)=>[day,'巨量本地推',account,'素材',key,'',id,stage,'PRIVATE PHONE'];
  const matrix=feedbackTemplate('detail');
  matrix[0].push('电话');
  for(const [i,s] of ['未联系','无效','有效项目','已报价','已成交'].entries())matrix.push(input('PRIVATE-'+i,s));
  matrix.push(input('PRIVATE-4','已成交'));
  const ambiguous=parseFeedback([['获客时间','计划ID','线索ID','回访状态','名称','name'],['45964.79','001','1','待核实','PRIVATE','PRIVATE']]);
  assert.equal(ambiguous.rows[0].day,day);
  assert.equal(ambiguous.rows[0].name,'');
  assert(!JSON.stringify(ambiguous).includes('PRIVATE'));
  const parsed=parseFeedback(matrix);
  assert(parsed.detail);assert.equal(parsed.duplicates,1);
  assert.deepEqual(parsed.rows,[{...base,name:'',leads:5,qualified:3,pending:1,quoted:1,won:1}]);
  assert(!JSON.stringify(parsed).includes('PRIVATE'));
  assert.throws(()=>parseFeedback([...matrix,input('PRIVATE-1','已成交')]),/冲突/);
  assert.throws(()=>parseFeedback([...matrix,input('PRIVATE-1','无效','007')]),/冲突/);
  assert.throws(()=>parseFeedback([...matrix,input('x','未知')]),/状态/);
});

test('matching is live-only, exact ID wins over name, cross-platform or level ambiguity needs a matching manual choice',t=>{
  const db=create(t);
  db.importRows([row(),row({level:'plan'}),row({platform:'ad'}),row({account:'42'}),row({objectId:'002',name:'车牌识别'})]);
  const input={day,objectId,...crm()};
  const a=db.feedback.preview({rows:[input]}).items[0];
  assert.equal(a.status,'ambiguous');assert.equal(a.options.length,4);
  assert.throws(()=>add(db,[{...input,resolution:'material/ad/x/88'}]),/异常/);
  const result=add(db,[{...input,resolution:'material/local/'+account+'/'+objectId}]);
  assert.equal(result.records,1);
  assert.equal(db.review({level,platform,account,objectId,end:day}).totals.qualified,4);
  assert.equal(db.review({level:'plan',platform,account,end:day}).totals.qualified,null);
  const b=db.feedback.preview({rows:[{...base,name:'车牌识别',...crm()},
    {day,level,platform,account,name:'车牌识别',...crm()},
    {...base,objectId:'003',name:'车牌识别',...crm()},
    {...base,name:'站房 实拍',...crm()}]});
  assert.deepEqual(b.items.map(x=>x.status),['ambiguous','ready','missing','unchanged']);
  assert.equal(b.items[1].method,'name');
  assert.throws(()=>db.feedback.preview({space:'demo',rows:[input]}));
  assert.throws(()=>db.catalog('demo'),/空间/);
  const testDay=day;
  assert.equal(db.feedback.preview({rows:[{day:testDay,objectId:'8000',...crm()}]}).counts.missing,1);
});

test('duplicate attribution, invalid counters and overwrites are explicit, re-preview required after changes and identical retries do nothing',t=>{
  const db=create(t);
  db.importRows([row(),row({objectId:'002'}),row({objectId:'003',...crm()})]);
  const first={...base,...crm()};
  const rows=[first,{day,platform,account,level,name:'站房 实拍',objectId:'001',...crm()}, {...first,objectId:'002'},
    {...first,objectId:'003',qualified:5},{...first,day:'2025-02-30'}, {...first,objectId:'9'}];
  const result=db.feedback.preview({rows});
  assert.deepEqual(result.counts,{ready:1,replace:1,unchanged:0,ambiguous:0,missing:1,invalid:1,duplicate:2,blocked:4});
  assert.throws(()=>add(db,rows),/异常/);
  assert.throws(()=>add(db,rows,{skipBlocked:true}),/覆盖/);
  assert.equal(db.batches('live').length,1);
  const c=add(db,rows,{skipBlocked:true,allowReplace:true});
  assert.equal(c.records,2);
  assert.equal(db.review({level,account,platform,objectId,end:day}).totals.qualified,null);
  assert.equal(db.feedback.preview({rows:[{...first,qualified:8}]}).counts.invalid,1);
  const snapshot=db.feedback.preview({rows:[first]}).snapshot;
  db.importRows([{...row(),...crm({pending:0})}]);
  assert.throws(()=>db.feedback.apply({snapshot,rows:[first],allowReplace:true}),/变化/);
  add(db,[first],{allowReplace:true});
  assert.throws(()=>add(db,[first]),/没有需要/);
  assert.equal(db.review({level,account,platform,objectId,end:day}).totals.cost,140);
});

test('quality tracks closed days, keeps zero-spend records, scopes cross-layer differences and exports follow-ups separately',t=>{
  const db=create(t);
  db.importRows([row({impressions:20}),row({day:shift(day,2),cost:0,...crm()}),row({level:'plan',cost:165}),
    row({account:'42',cost:777}),row({day:shift(dayNow(),1)})]);
  const q={platform,level,account,start:day,end:shift(day,2)};
  const data=read(db,'get_data_quality',q);
  assert.deepEqual(data.summary.counts,{missing:1,feedback:1,pending:1,difference:1,traffic:1,future:0});
  assert.deepEqual([data.summary.covered,data.summary.expected,data.summary.pending],[2,3,1]);
  assert.equal(read(db,'get_data_quality',{...q,kind:'difference'}).items[0].costDiff,25);
  assert.equal(read(db,'get_data_quality',{...q,objectId,kind:'difference'}).total,0);
  assert.equal(read(db,'get_data_quality',{...q,start:dayNow(),end:shift(dayNow(),1)}).summary.counts.future,1);
  assert.equal(db.quality.exportRows({...q,mode:'feedback'}).length,2);
  assert.equal(db.quality.exportRows({...q,mode:'issues',kind:'pending'}).length,1);
  assert.equal(read(db,'get_data_quality',{...q,limit:1,offset:2}).items.length,1);
  assert(call(db,'get_data_quality',{...q,mode:'write'}).isError);
});

test('automatic daily and Monday-Sunday periods use pooled ratios and suppress unreliable deltas after incomplete feedback',t=>{
  const db=create(t);
  assert.equal(periodEnd(day,'week'),'2025-11-09');
  assert.equal(periodEnd('2025-11-09','week'),'2025-11-09');
  assert.equal(periodEnd('2025-12-31','week'),'2026-01-04');
  assert(read(db,'get_report',summary({date:undefined})).empty);
  const facts=Array.from({length:14},(_,i)=>row({day:shift(day,i-7),cost:i<7?100:140,conversions:i===8?14:7,...crm({pending:0})}));
  db.importRows([...facts,row({level:'plan',cost:400}),row({platform:'ad',cost:888})]);
  const r=read(db,'get_report',summary());
  assert.equal(r.totals.cost,980);assert.equal(r.totals.cpa,17.5);
  assert.equal(r.history.length,2);assert.equal(r.history[0].cost,980);
  assert.equal(r.query.start,day);assert.equal(r.query.end,'2025-11-09');
  assert.equal(r.deltas.cost,40);assert.equal(r.deltas.projectCost,40);
  assert.equal(r.reviewSnapshot,db.review(r.query).snapshot);
  assert(reportText(r).includes('投放周报'));
  assert.equal(db.reports.read(summary({period:'day'}),true).history.length,14);
  add(db,[{...base,...crm({qualified:3})}],{allowReplace:true});
  const after=read(db,'get_report',summary());
  assert.equal(after.deltas.projectCost,null);assert.equal(after.deltas.cost,40);
  assert.equal(after.history[0].pending,1);assert.equal(after.history[0].qualified,27);
  assert.notEqual(r.snapshot,after.snapshot);
  assert(call(db,'get_report',{date:dayNow()}).isError);
  assert(call(db,'get_report',{period:'week',date:dayNow()}).isError);
});

test('a separate report snapshot rejects stale cross-layer evidence and links only the matching scope to suggestions',t=>{
  const db=create(t);
  db.importRows([row(),row({level:'plan'})]);
  const q=summary({period:'day'}),r=read(db,'get_report',q);
  const input={query:r.query,snapshot:r.reviewSnapshot,reportPeriod:'day',reportSnapshot:r.snapshot,source:'test',
    suggestions:[{priority:'medium',target:r.top[0].key,title:'核查回访',evidence:'待回填',action:'补回访',verify:'查看项目数'}]};
  db.importRows([row({level:'plan',cost:380})]);
  assert.equal(r.reviewSnapshot,db.review(r.query).snapshot);
  assert.throws(()=>db.submit(input),/报告或数据质量/);
  assert.equal(db.list().total,0);
  input.reportSnapshot=read(db,'get_report',q).snapshot;
  assert.throws(()=>db.submit({...input,reportPeriod:'week'}),/周期/);
  const receipt=read(db,'submit_suggestions',input).receipts[0];
  assert.equal(read(db,'get_report',q).suggestions[0].id,receipt.id);
  assert.equal(read(db,'get_report',{...q,platform:'all',account:undefined}).suggestions.length,0);
  assert.equal(read(db,'submit_suggestions',input).receipts[0].duplicate,true);
  add(db,[{...base,...crm()}]);
  assert.equal(read(db,'get_report',q).suggestions[0].stale,true);
});

test('closed reports persist over restarts, skip partial dates and regenerate after an old database is reopened',t=>{
  const dir=mkdtempSync(join(tmpdir(),'adhub-periods-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'data.sqlite');
  const db=openStore(file,false);
  db.importRows([row(),row({day:dayNow(),cost:200})]);
  const q=summary({period:'day',date:undefined});
  assert.equal(db.reports.read(q).query.end,day);
  assert(db.reports.update(shift(dayNow(),1))>=1);
  assert.equal(db.reports.update(shift(dayNow(),1)),0);
  db.close();
  const next=openStore(file,false);
  assert.equal(next.reports.read(q).history.length,1);
  next.importRows([row({cost:11})]);
  assert.equal(next.reports.read(q).history[0].cost,11);
  next.close();
});

test('return worksheet keeps long IDs as text, empty feedback blank, demo provenance and untrusted names as strings',async()=>{
  await assert.rejects(followupWorkbook([],'live'),/没有/);
  await assert.rejects(followupWorkbook(Array(30001),'live'),/3 万/);
  const book=await followupWorkbook([row({name:'=1+2 & 站房 <test>',objectId:'0009007199254740993'}),row({...crm(),objectId:'002'})],'demo');
  const parts={};
  for(let i=0;book.readUInt32LE(i)===0x04034b50;){
    const n=book.readUInt16LE(i+26),key=book.toString('utf8',i+30,i+30+n),start=i+30+n+book.readUInt16LE(i+28);
    const end=start+book.readUInt32LE(i+18),body=inflateRawSync(book.subarray(start,end));
    assert.equal(crc32(body),book.readUInt32LE(i+14));
    parts[key]=body.toString();
    i=end;
  }
  assert.equal(Object.keys(parts).length,6);
  const xml=parts['xl/worksheets/sheet1.xml'];
  assert.match(xml,/r="E2" t="inlineStr"[^>]*><is><t [^>]+>0009007199254740993</);
  assert.match(xml,/=1\+2 &amp; 站房 &lt;test&gt;/);
  assert.doesNotMatch(xml,/<f[ >]/);
  assert.match(xml,/r="G2" s="3"><\/c>/);
  assert.match(xml,/r="G3" s="3"><v>8<\/v>/);
  assert.match(xml,/>demo<\/t>/);
});

test('ad-only reviews and exports stay free of unrelated follow-up gaps, even in a mixed workspace',t=>{
  const db=create(t);
  assert.deepEqual(db.savedPages(),[]);
  db.importRows([row(),row({day:shift(day,-1),impressions:600}),row({level:'plan',cost:185})]);
  const q={platform,account,level,start:day,end:day};
  const result=read(db,'get_data_quality',q);
  assert.equal(result.summary.counts.feedback,0);
  assert.equal(result.summary.counts.difference,1);
  const report=read(db,'get_report',summary({period:'day'}));
  assert.equal(report.deltas.impressions,100);
  const text=reportText(report);
  assert.match(text,/展示量.*点击量.*点击率.*平台转化.*转化成本/);
  assert.doesNotMatch(text,/回访|成交|有效项目|未回填|项目成本/);
  db.importRows([row({level:'plan',day:shift(day,-1),...crm()}),row({account:'456'}),
    row({account:'456',day:shift(day,-1),...crm()}),row({platform:'ad',...crm()})]);
  assert.equal(read(db,'get_data_quality',q).summary.counts.feedback,0);
  assert.equal(read(db,'get_data_quality',{...q,level:'plan'}).summary.counts.feedback,1);
  const mixed=read(db,'get_data_quality',{...q,account:undefined,kind:'feedback'});
  assert.deepEqual(mixed.items.map(r=>r.account),['456']);
  const exportScope={...q,account:undefined,mode:'feedback'};
  assert.deepEqual(db.quality.exportRows({...exportScope,trackedOnly:'1'}).map(r=>r.account),['456']);
  assert.equal(db.quality.exportRows(exportScope).length,2);
});
