import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {openStore} from '../src/store.mjs';
import {dayNow,shift} from '../src/domain.mjs';
import {accountFrom,reportURL} from '../desktop/local-report.cjs';
const account='9999123400000001',today=dayNow(),yesterday=shift(today,-1);
const row={day:yesterday,objectId:'9999123456789000001',name:'示例',cents:301,impressions:85,clicks:6,conversions:1};
const data={account,start:shift(today,-6),today,metric:'线索留资数(计费时间)',project:[row],video:[{...row,objectId:'9999123456789000002'}]};
function setup(t){
  const store=openStore(':memory:',false);
  const key=randomBytes(32).toString('hex');
  const fingerprint=createHash('sha256').update(key).digest('hex');
  const auth='Bearer '+key;
  t.after(()=>store.close());
  store.desktop.link({op:'pair',account,fingerprint});
  return {store,auth,send:v=>store.desktop.receive(auth,v)};
}
test('local ads recognizes only an unambiguous account from the trusted portal',()=>{
  const url=reportURL(account);
  assert.equal(accountFrom(url),account);
  for(const value of [url+'&advid=99999',url.replace('.cn/','.cn.test/'),url.replace('https:','http:'),url.replace(account,'1e8')])
    assert.equal(accountFrom(value),'');
});
test('desktop daily import is scoped, idempotent and excludes sales and today',t=>{
  const {store,send,auth}=setup(t);
  assert.equal(store.desktop.owner(auth),account);
  assert(!JSON.stringify(store.desktop.list()).includes(auth.slice(7)));
  assert.throws(()=>send({...data,account:'99999'}),/账户/);
  assert.throws(()=>send({...data,video:[{...row,day:today}]}),/日期/);
  assert.throws(()=>send({...data,project:[row,row]}),/重复/);
  assert.equal(store.catalog('live').length,0);
  assert.equal(send({...data,project:[{...row,leads:8,won:8}]}).written,2);
  assert.equal(send(data).written,0);
  const facts=store.review({account,space:'live',level:'plan',platform:'local',start:yesterday,end:yesterday});
  assert.equal(facts.objects[0].objectId,row.objectId);
  assert.equal(facts.objects[0].cost,3.01);
  assert.equal(facts.objects[0].crmRows,0);
  assert.equal(store.batches('live').length,1);
  assert.equal(send({...data,project:[{...row,cents:499}]}).written,1);
  assert.equal(send({...data,video:[]}).conflicts,1);
  store.desktop.link({op:'revoke',account});
  assert(!store.desktop.owner(auth));
  assert.throws(()=>send(data),/账户/);
});
test('later manual corrections cannot be overwritten by a recurring task',t=>{
  const {store,send}=setup(t);
  send(data);
  const input={source:'CSV',rows:[{...row,account,cost:9,level:'plan',platform:'local'}]};
  store.daily.apply({...input,snapshot:store.daily.preview(input).snapshot});
  const result=send({...data,video:[{...data.video[0],cents:888}]});
  assert.equal(result.updated,1);
  assert.equal(result.conflicts,1);
  assert.match(result.details[0],/人工更正/);
  assert.equal(store.review({account,space:'live',level:'plan',platform:'local',start:yesterday,end:yesterday}).objects[0].cost,9);
  assert.equal(store.desktop.list()[0].logs[0].status,result.status);
});
test('seeded rows join only after exact match, preserve missing items and limit history',t=>{
  const {store,send}=setup(t);
  const input={source:'CSV',rows:[{...row,name:'[项目] '+row.name,account,cost:3.01,level:'plan',platform:'local'}]};
  store.daily.apply({...input,snapshot:store.daily.preview(input).snapshot});
  const revised={...data,project:[{...row,cents:400}]};
  const first=send(revised);
  assert.equal(first.created,1);assert.equal(first.conflicts,1);
  assert.match(first.details[0],/其他来源.*消耗/);
  assert.equal(send(data).skipped,2);
  assert.equal(send(revised).updated,1);
  for(let i=0;i<13;i++)send(revised);
  assert.equal(store.desktop.list()[0].logs.length,12);
  assert.equal(store.batches('live').length,3);
});
test('merchant grouping uses verified string IDs and separates account credentials',t=>{
 const {store}=setup(t);
 const link=(id,merchant)=>store.desktop.link({op:'pair',account:id,merchant,accountName:'测试户',merchantName:'同名商家',fingerprint:randomBytes(32).toString('hex')});
 link(account,'9999912345678901234');
 link('9999123400000002','9999912345678901234');
 link('9999123400000003','9999912345678901235');
 assert.deepEqual(store.desktop.list().map(t=>t.merchant),['9999912345678901234','9999912345678901234','9999912345678901235']);
 assert.throws(()=>link(account,'9999912345678901235'),/归属/);
 assert.throws(()=>link(account,'xyz'),/不完整/);
 store.desktop.link({op:'revoke',account});
 assert.equal(store.desktop.list().length,2);
});

import {schedule,due} from '../desktop/guard.cjs';
test('hourly, legacy 08:00 and user-defined daily slots observe Beijing time and retry windows',()=>{
  const at=clock=>Date.parse('2026-12-29T'+clock+':00+08:00');
  assert.equal(due({},at('07:59')),false);
  assert.equal(due({},at('08:00')),true);
  const timing=schedule({clock:'08:15',minutes:60,preview:true});
  const job={timing,lastSuccess:at('10:16')};
  assert.equal(due(job,at('11:14')),false);
  assert.equal(due(job,at('11:15')),true);
  assert.equal(due({...job,retry:at('11:30')},at('11:16')),false);
  assert.equal(due({...job,timing:{...timing,minutes:0,clock:'13:00'}},at('12:55')),false);
  assert.equal(schedule({...timing,clock:'25:00'}),null);
  assert.equal(schedule({...timing,minutes:1}),null);
});
test('hourly preview replaces per-level totals without affecting daily reports',t=>{
  const {store,send}=setup(t);
  const totals={cents:301,impressions:85,clicks:6,conversions:1};
  const snap={project:totals,video:null};
  assert.equal(send({...data,preview:snap}).written,2);
  assert.equal(send({...data,preview:{...snap,project:{...totals,cents:900}}}).written,0);
  assert.throws(()=>send({...data,preview:{...snap,project:{...totals,cents:-1}}}),/汇总/);
  const {preview}=store.desktop.list()[0];
  assert.equal(preview.project.cents,900);
  assert.equal(preview.video,null);
  assert.equal(store.batches('live').length,1);
  assert.equal(store.review({account,space:'live',level:'plan',platform:'local',start:today,end:today}).objects.length,0);
  send({...data,preview:{project:null,video:null}});
  assert.equal(store.desktop.list()[0].preview,null);
});
