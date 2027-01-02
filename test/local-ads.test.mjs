import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {openStore} from '../src/store.mjs';
import {dayNow,shift} from '../src/domain.mjs';
import {accountFrom,reportURL,reportFields} from '../runner/local-report.cjs';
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
test('dated project fields are allowlisted, scoped, and never overwrite a budget',t=>{
  const cols=['营销场景','投放类型','其他','预算','出价方式','出价方式'];
  const cells=['收集线索','标准投放','不提交','123','A','B'].map(innerText=>({innerText}));
  const pick=reportFields(cols,cells);
  assert.deepEqual(pick,{reportFields:{营销场景:'收集线索',投放类型:'标准投放'}});
  assert.deepEqual(reportFields(cols,cells.slice(1)),{});
  const {send,store}=setup(t);
  send({...data,historyVersion:1,project:[{...row,...pick}]});
  const read=()=>store.review({account,platform:'local',level:'plan',objectId:row.objectId,start:yesterday,end:yesterday}).delivery;
  assert.deepEqual(read().reportSettings.fields,pick.reportFields);
  assert.equal(read().settings,null);
  assert.throws(()=>send({...data,historyVersion:1,project:[{...row,cents:2,reportFields:{预算:'2'}}]}),/字段/);
  assert.deepEqual(read().reportSettings.fields,pick.reportFields);
});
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
  for(let i=0;i<26;i++)send(revised);
  assert.equal(store.desktop.list()[0].logs.length,24);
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

test('subject totals deduplicate IDs, separate same names and levels, exclude missing rows and refuse unknown IDs',t=>{
  const {store}=setup(t);
  const second='9999123400000002',third='9999123400000003',credentials=new Map();
  for(const [i,id] of [account,second,third].entries()){
    const key=randomBytes(32).toString('hex');
    store.desktop.link({op:'pair',account:id,merchant:i<2?'55555':'55556',merchantName:'同名',accountName:'账户 '+i,
      fingerprint:createHash('sha256').update(key).digest('hex')});
    if(i===2)continue;
    credentials.set(id,'Bearer '+key);
    const preview={project:{cents:100,impressions:5,clicks:2,conversions:1},video:null};
    store.desktop.receive('Bearer '+key,{...data,metric:i?'转化数':data.metric,account:id,preview,video:[{...row,cents:90}]});
  }
  const stats=(accounts,level='plan',days=7)=>store.desktop.statistics({accounts,level,days});
  const result=stats([account,account,second,third]);
  assert.equal(result.total.cents,602);
  assert.equal(result.total.count,2);
  assert.equal(result.groups.length,2);
  assert.equal(result.groups[1].total,null);
  assert.equal(result.groups[0].rows.length,2);
  assert.equal(result.total.conversions,null); // Do not turn two unknown historical bases into one.
  assert.equal(result.groups[0].total.conversions,null);
  assert.deepEqual(result.total.byBasis,[{platform:'local',metric:null,count:2,cents:602,impressions:170,clicks:12,conversions:null}]);
  assert.deepEqual(result.groups[0].rows.map(r=>r.stats.conversions),[1,1]);
  const single=stats([second],'material',1).total;
  assert.equal(single.cents,90);assert.equal(single.metric,null);assert.equal(single.conversions,1);
  assert.equal(stats([account,second],'plan',0).total.cents,200);
  const distinct=stats([account,second],'plan',0).total;
  assert.equal(distinct.conversions,null);
  assert.deepEqual(distinct.byBasis.map(b=>[b.metric,b.conversions]),[[data.metric,1],['转化数',1]]);
  store.desktop.receive(credentials.get(second),{...data,account:second,preview:{project:{cents:100,impressions:5,clicks:2,conversions:0},video:null}});
  const common=stats([account,second],'plan',0).total;
  assert.equal(common.conversions,1);assert.equal(common.metric,data.metric);
  assert.equal(common.byBasis.length,1);
  assert.equal(stats([account,second],'plan',1).total.conversions,null); // No borrowing of today's metric.
  assert.equal(stats([account],'material',0).total,null);
  assert.throws(()=>stats([]),/勾选/);
  assert.throws(()=>stats(['987654']),/配对/);
  assert.throws(()=>stats([second],'unknown'),/维度/);
  store.desktop.link({op:'revoke',account:second});
  assert.throws(()=>stats([second]),/配对/);
});

test('ad and local can share the same numeric ID without sharing uploads, spend, attribution or revocation',t=>{
  const {store,send,auth}=setup(t);
  const ad='ad:'+account,key=randomBytes(32).toString('hex'),adAuth='Bearer '+key;
  const link={op:'pair',account:ad,merchant:'ad:测试企业',merchantName:'测试企业',accountName:'测试竞价',fingerprint:createHash('sha256').update(key).digest('hex')};
  assert.throws(()=>store.desktop.link({...link,merchant:'99999'}),/不完整/);
  store.desktop.link(link);
  const v={...data,metric:'转化数',start:yesterday,account:ad,project:[{...row,cents:400}],video:[]};
  const upload=p=>store.desktop.receive(adAuth,p);
  assert.throws(()=>send(v),/授权/);
  assert.throws(()=>upload(data),/授权/);
  assert.throws(()=>upload({...v,video:[row]}),/巨量广告/);
  assert.equal(send(data).written,2);
  assert.equal(upload(v).written,1);
  assert.equal(upload(v).written,0);
  assert.equal(upload({...v,project:[{...row,cents:505}]}).updated,1);
  const stats=accounts=>store.desktop.statistics({accounts,days:1,level:'plan'});
  assert.equal(stats([account]).total.cents,301);
  assert.equal(stats([ad]).total.cents,505);
  const history=stats([ad,account]);
  assert.equal(history.total.cents,806);assert.equal(history.groups.length,2);
  assert.equal(history.total.conversions,null);
  assert.deepEqual(history.total.byBasis.map(b=>[b.platform,b.metric,b.cents,b.conversions]).sort(),
    [['ad',null,505,1],['local',null,301,1]]);
  const preview={project:{cents:100,impressions:8,clicks:2,conversions:1},video:null};
  send({...data,metric:'转化数',preview});upload({...v,project:[{...row,cents:505}],preview});
  const current=store.desktop.statistics({accounts:[ad,account],days:0,level:'plan'}).total;
  assert.equal(current.conversions,null);assert.equal(current.cents,200);
  assert.deepEqual(current.byBasis.map(b=>[b.platform,b.metric,b.conversions]).sort(),
    [['ad','转化数',1],['local','转化数',1]]);
  assert.equal(store.review({account,space:'live',level:'plan',platform:'ad',start:yesterday,end:yesterday}).objects[0].cost,5.05);
  store.desktop.link({op:'revoke',account:ad});
  assert(!store.desktop.owner(adAuth));
  assert.equal(store.desktop.owner(auth),account);
});

const blank={account,today,historyVersion:1,start:shift(today,-6),end:yesterday,empty:true,metric:null,project:[],video:[]};
const gap=next=>({...blank,backfill:true,...next});
test('cleared windows are checkpoints, not fabricated spend; gaps resume through the oldest selectable date',t=>{
  const {store,send}=setup(t);
  assert.equal(send(data).history,undefined);
  assert.equal(store.desktop.list()[0].history.checked,0);
  const result=send({...blank,merchant:'123456',merchantName:'老配对',accountName:'示例户'});
  assert.equal(result.written,0);
  assert.equal(result.conflicts,2);
  assert.match(result.status,/暂无投放数据/);
  assert.equal(store.desktop.list()[0].merchant,'123456');
  assert.throws(()=>send({...blank,merchant:'123457',merchantName:'新',accountName:'新'}),/归属/);
  assert.equal(result.history.checked,6);
  assert.deepEqual(result.history.next,{start:shift(today,-36),end:shift(today,-7)});
  assert.deepEqual(send(blank).history,result.history);
  let h=result.history;
  const seen=new Set();
  const earliest=shift(today,-749);
  for(let count=1;h.next;count++){
    assert(count<=25);
    const part=gap(h.next);
    for(let d=part.start;d<=part.end;d=shift(d,1)){
      assert(!seen.has(d));seen.add(d);
    }
    if(count===2){
      send({account,failure:'history'});
      assert.deepEqual(store.desktop.list()[0].history,h);
    }
    if(part.start===earliest){
      part.empty=false;part.metric=data.metric;
      part.project=[{...row,day:earliest,cents:0},{...row,day:shift(earliest,1)}];
      part.video=[{...row,day:earliest,cents:900}];
    }
    h=send(part).history;
  }
  assert.equal(seen.size,743);
  assert.equal(h.checked,749);
  assert.equal(h.first,shift(earliest,1));
  assert.equal(send(blank).history.next,null);
  const stats=days=>store.desktop.statistics({accounts:[account],days,level:'plan'});
  assert.equal(stats(749).total.cents,602);
  assert.equal(stats(365).total.cents,301);
  assert.equal(stats(90).total.cents,301);
  assert.equal(stats(749).groups[0].rows[0].stats.covered,3);
  store.desktop.link({op:'rescan',account});
  assert.equal(store.desktop.list()[0].history.checked,0);
  assert.equal(stats(749).total.cents,602);
  assert.deepEqual(send(blank).history.next,result.history.next);
});
test('out-of-scope, stale, malformed or partial history batches cannot move the checkpoint or erase preview',t=>{
  const {store,send}=setup(t);
  const preview={project:{cents:78,impressions:4,clicks:0,conversions:0},video:null};
  const h=send({...data,historyVersion:1,preview}).history;
  const correct=gap(h.next);
  for(const bad of [{backfill:false},{historyVersion:undefined},{start:shift(today,-750)},{end:yesterday},{preview},
    {empty:false,metric:'转化数'},{project:[row]},{today:yesterday},{empty:false,metric:'转化数',project:[row]},
    {empty:false,metric:'转化数',project:[{...row,day:correct.start,cents:-1}]}]){
    assert.throws(()=>send({...correct,...bad}));
    assert.deepEqual(store.desktop.list()[0].history,h);
  }
  const success=send(correct);
  assert.equal(success.history.checked,36);
  assert.equal(success.conflicts,0);
  assert.throws(()=>send(correct),/进度已变化/);
  assert.equal(store.desktop.list()[0].preview.project.cents,78);
  assert.deepEqual(send({...data,historyVersion:1}).history,success.history);
  assert.throws(()=>send({...data,start:shift(today,-31)}),/日期/);
  assert.throws(()=>store.desktop.link({op:'rescan',account:'ad:'+account}),/本地推/);
});
test('history skips seeded conflicts while adding missing rows in that same window',t=>{
  const {store,send}=setup(t);
  const next=send(blank).history.next;
  const old={...row,account,day:next.start,cost:4.81,name:'先前数据',level:'plan',platform:'local'};
  const input={source:'CSV',rows:[old]};
  store.daily.apply({...input,snapshot:store.daily.preview(input).snapshot});
  const result=send({...data,...next,backfill:true,historyVersion:1,project:[{...row,day:next.start},{...row,day:next.end}],video:[]});
  assert.equal(result.created,1);
  assert.equal(result.conflicts,1);
  assert.equal(result.history.first,next.start);
  assert.equal(store.desktop.statistics({accounts:[account],days:749,level:'plan'}).total.cents,782);
});

test('opt-in login notes are paired, subordinate to web edits and isolated from report logs',t=>{
  const {store,send,auth}=setup(t);
  const profile={account,loginId:'7'.repeat(32),remark:'运营组'};
  const current=()=>store.desktop.list()[0];
  for(const payload of [{...profile,account:'12345'},{...profile,loginId:''},{...profile,remark:'a\n置信'},{...profile,remark:''}])
    assert.throws(()=>store.desktop.syncLogin(auth,payload));
  assert.throws(()=>store.desktop.syncLogin(null,profile));
  assert(store.desktop.syncLogin(auth,profile).ok);
  assert.equal(current().loginRemark,profile.remark);
  assert.equal(current().logs.length,0);
  store.desktop.saveLogin({id:current().loginId,priorRemark:profile.remark,previous:[account],accounts:[account],remark:'网页备注'});
  store.desktop.syncLogin(auth,{...profile,remark:'设备备注'});
  assert.equal(current().loginRemark,'网页备注');
  send({account,failure:'report',reason:'columns'});
  assert.match(current().status,/报表列/);
  send({account,failure:'history',reason:'secret detail'});
  assert(!JSON.stringify(current()).includes('secret detail'));
  assert.equal(current().history.checked,0);
});
