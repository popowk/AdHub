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
  assert.throws(()=>send({...data,video:[]}),/冲突/);
  store.desktop.link({op:'revoke',account});
  assert(!store.desktop.owner(auth));
  assert.throws(()=>send(data),/账户/);
});
test('later manual corrections cannot be overwritten by a recurring task',t=>{
  const {store,send}=setup(t);
  send(data);
  const input={source:'CSV',rows:[{...row,account,cost:9,level:'plan',platform:'local'}]};
  store.daily.apply({...input,snapshot:store.daily.preview(input).snapshot});
  assert.throws(()=>send(data),/人工更正/);
});
