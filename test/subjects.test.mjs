import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {openStore} from '../src/store.mjs';
import {rpc} from '../src/protocol.mjs';

const day='2025-04-15',first='90071992547409931',second='90071992547409932',ad='ad:同名主体';
const row=(account,cost,platform='local',level='plan')=>({day,platform,level,account,cost,objectId:'123',
  name:'项目'+account,impressions:100,clicks:12,conversions:2});
const pair=(db,account,merchant)=>db.desktop.link({op:'pair',account,merchant,merchantName:'同名主体',
  accountName:'账户 '+account,fingerprint:randomBytes(32).toString('hex')});
function setup(t){
  const store=openStore(':memory:');
  t.after(()=>store.close());
  pair(store,'11001',first);pair(store,'11002',first);pair(store,'11003',second);
  pair(store,'ad:11001',ad);pair(store,'11004','90005');
  store.importRows([row('11001',10),row('11002',20),row('11003',15),row('11001',45,'ad'),row('11009',70)]);
  const call=(name,args={})=>rpc(store,{jsonrpc:'2.0',method:'tools/call',id:1,params:{name,arguments:args}}).result;
  function get(name,args){
    const r=call(name,args);assert(!r.isError,r.content[0].text);return r.structuredContent;
  }
  return {get,call,store};
}
test('subject IDs preserve exact merchant and platform memberships, including empty and unassigned accounts',async t=>{
  const {store,get,call}=setup(t);
  const groups=get('get_catalog').subjects;
  assert.equal(groups.length,5);
  assert.deepEqual(groups.find(r=>r.id===first).accounts.map(a=>a.account),['11001','11002']);
  for(const [subject,cost] of [[first,30],[second,15],[ad,45],['unassigned',70],['90005',0]]){
    const q={subject,start:day,end:day};
    const result=get('get_review',q);
    assert.equal(result.totals.cost,cost);
    assert.equal(result.query.subject,subject);
    assert.equal(get('get_analysis',{...q,dimension:'weekday'}).totals.cost,cost);
    assert.equal(get('get_catalog',{subject}).subjects.length,1);
    const report=get('get_report',{subject});
    if(cost){
      assert.equal(report.history[0].cost,cost);
      assert.equal(report.query.subject,subject);
    }else assert(report.empty);
  }
  assert(call('get_review',{subject:'missing'}).isError);
  assert(call('get_review',{subject:first,platform:'ad',account:'11001'}).isError);
  const costs=await Promise.all([ad,first,second].map(id=>store.scoped(id,async()=>{
    await new Promise(resolve=>setImmediate(resolve));
    return store.review().totals.cost;
  })));
  assert.deepEqual(costs,[45,30,15]);
  assert.equal(store.review().totals.cost,160);
  assert.equal(store.scoped(first,()=>store.accounts.list().items.length),2);
  assert.equal(store.accounts.list().items.length,6);
  const empty=store.scoped('90005',()=>store.accounts.list().items);
  assert.equal(empty.length,1);
  assert.equal(empty[0].account,'11004');
  assert.deepEqual(empty[0].data,[]);
  assert.equal(store.scoped(ad,()=>store.accounts.list().items[0].platform),'ad');
  const rows=store.scoped(first,()=>store.quality.exportRows({start:day,end:day,mode:'feedback'}));
  assert.deepEqual(rows.map(r=>r.account).sort(),['11001','11002']);
});
test('MCP advice, dashboard counts, pagination and report snapshots follow the selected subject',t=>{
  const {store,call,get}=setup(t);
  const report=get('get_report',{subject:first});
  const view=get('get_review',report.query);
  const payload={query:view.query,snapshot:view.snapshot,source:'Test',reportPeriod:'day',reportSnapshot:report.snapshot,
    suggestions:[{title:'复核',priority:'high',action:'查看报表',evidence:'已导入数据',verify:'检查消耗'}]};
  assert(call('submit_suggestions',{...payload,query:{...payload.query,subject:second}}).isError);
  get('submit_suggestions',payload);
  assert.equal(get('list_suggestions',{subject:first}).total,1);
  assert.equal(get('list_suggestions',{subject:second}).total,0);
  assert.equal(get('get_report',{subject:first}).suggestions.length,1);
  assert.equal(get('get_report',{subject:second}).suggestions.length,0);
  assert.equal(store.review(view.query,true,true).pendingIdeas.length,1);
  assert.equal(store.review({...view.query,subject:second},true,true).pendingIdeas.length,0);
  assert.equal(store.list().items[0].stale,false);
  store.importRows([row('11003',25)]);
  assert.equal(store.list().items[0].stale,false);
  store.importRows([row('11001',12)]);
  assert.equal(store.list().items[0].stale,true);
});
test('shared creative links from other subjects survive a scoped edit',t=>{
  const {store,get}=setup(t);
  store.importRows([row('11001',12,'local','material'),row('11003',18,'local','material')]);
  const asset={op:'save',title:'素材',share:true,targets:['local/11001/123','local/11003/123']};
  const saved=store.studio.assetAction(asset);
  assert.equal(get('get_assets',{subject:second,id:saved.id}).items[0].totals.cost,18);
  assert.equal(get('get_assets',{subject:ad}).total,0);
  assert.equal(get('get_creative_review',{id:saved.id,subject:first}).items.length,1);
  store.scoped(first,()=>store.studio.assetAction({...asset,...saved,title:'更新',targets:[]}));
  assert.equal(get('get_assets',{subject:second}).items[0].targets[0].key,asset.targets[1]);
});
test('upgrade removes only the legacy demo space and retains matching real IDs and credentials on restart',t=>{
  const dir=mkdtempSync(join(tmpdir(),'adhub-migrate-')),path=join(dir,'upgrade.sqlite');
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  let store=openStore(path);
  assert.deepEqual(store.catalog(),[]);assert.equal(store.list().total,0);
  store.importRows([row('8001',91)]);pair(store,'80010',first);
  store.replaceWebPassword(undefined,'test-credential');store.close();
  const db=new DatabaseSync(path);
  db.exec(`DELETE FROM meta WHERE k='live-only-v1';
    INSERT INTO meta VALUES('demo','1'),('policy:demo','{}');
    INSERT INTO facts SELECT 'demo',day,platform,level,account,objectId,name,cents,impressions,clicks,conversions,leads,qualified,pending,quoted,won FROM facts;
    INSERT INTO ideas(space,ts,hash,payload) VALUES('demo','','x','{}');
    INSERT INTO creatives(space,title,product,variant,script,share,created,updated) VALUES('demo','sample','','','',0,'','');
    INSERT INTO creative_links VALUES('demo','local','8001','123',1)`);
  db.close();
  for(let i=0;i<2;i++){
    store=openStore(path);
    assert.equal(store.review().totals.cost,91);
    assert.equal(store.readWebPassword(),'test-credential');
    assert.equal(store.desktop.list()[0].merchant,first);
    assert.throws(()=>store.review({space:'demo'}));
    store.close();
  }
  const check=new DatabaseSync(path,{readOnly:true});
  for(const table of ['facts','creatives','creative_links','ideas','report_periods','report_queue'])
    assert.equal(check.prepare("SELECT count(*) n FROM "+table+" WHERE space='demo'").get().n,0);
  assert.equal(check.prepare("SELECT count(*) n FROM meta WHERE k LIKE '%demo%'").get().n,0);
  check.close();
});

test('a login note groups selected pairs, separate from advertiser aliases, facts and MCP',t=>{
  const {store,get}=setup(t);
  const links=()=>store.desktop.list();
  const save=o=>store.desktop.saveLogin({id:'',previous:[],remark:'登录 A',accounts:['11001','ad:11001','11004'],...o});
  const catalog=get('get_catalog');
  store.accounts.save({op:'edit',accounts:[{account:'11001',platform:'local',alias:'广告 A',team:'组',dimensions:[]}]});
  const initial=store.accounts.list().items;
  assert.equal(save({}).count,3);
  const group=links().filter(t=>t.loginRemark==='登录 A'),id=group[0].loginId;
  assert.equal(group.length,3);
  assert(group.every(t=>t.loginId===id));
  const previous=group.map(t=>t.account),priorRemark='登录 A';
  for(const input of [{accounts:['11003','11003']},{accounts:['11003','99999']},{accounts:['11003','11001']},
    {remark:'a\nb',accounts:['11002']},{remark:'x'.repeat(41),accounts:['11002']},{accounts:['11002']},
    {id,priorRemark,previous:previous.slice(0,1)},{id,priorRemark:'stale',previous}]){
    assert.throws(()=>save(input));
  }
  save({id,previous,priorRemark,remark:'新备注',accounts:['11001','11004']});
  assert.equal(links().find(t=>t.account==='ad:11001').loginRemark,null);
  assert.equal(links().filter(t=>t.loginRemark==='新备注').length,2);
  assert.deepEqual(store.accounts.list().items,initial);
  assert.deepEqual(get('get_catalog'),catalog);
  assert.equal(store.review().totals.cost,160);
  store.desktop.link({op:'revoke',account:'11001'});
  pair(store,'11001',first);
  assert.equal(links().find(t=>t.account==='11001').loginRemark,null);
  save({id,previous:['11004'],priorRemark:'新备注',remark:'',accounts:[]});
  assert(!links().some(t=>t.loginId));
});
