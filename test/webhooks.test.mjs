import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync,unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHmac} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {openStore} from '../src/store.mjs';
import {dayNow,shift} from '../src/domain.mjs';
import {createWebhooks,webhookRequest} from '../src/webhooks.mjs';

const links={
  feishu:'https://open.feishu.cn/open-apis/bot/v2/hook/fixture-robot-key',
  dingtalk:'https://oapi.dingtalk.com/robot/send?access_token=fixture-robot-key',
  wecom:'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=fixture-robot-key'
};
const account='12345678901234567',today=dayNow(),yesterday=shift(today,-1);
const config=(kind,more={})=>({op:'save',kind,url:links[kind],enabled:true,recovery:true,idle:0,...more});
function setup(t){
  const dir=mkdtempSync(join(tmpdir(),'adhub-hook-test-')),dbPath=join(dir,'app.sqlite');
  const s=openStore(dbPath),db=new DatabaseSync(dbPath),calls=[];
  let now=Date.now();
  const api={dbPath,clock:()=>now,request:async (url,opts)=>{
    const payload=JSON.parse(opts.body);
    calls.push({url,opts,text:payload.content?.text??payload.text.content});
    return api.response?api.response(url):Response.json(url===links.feishu?{code:0}:{errcode:0});
  }};
  const start=()=>createWebhooks(s.webhooks,api);
  const hooks=start();
  t.after(()=>{hooks.close();db.close();s.close();rmSync(dir,{recursive:true,force:true})});
  const desktop=(status,id=account,at=now,expires=now+90*86400000)=>db.prepare(
    'INSERT OR REPLACE INTO desktop_links VALUES(?,?,?,?,?)').run(id,'fingerprint-'+id,expires,new Date(at).toISOString(),status);
  return {s,db,dbPath,api,start,hooks,calls,desktop,advance:ms=>now+=ms};
}

test('robot formats, signatures and strictly bounded official destinations',()=>{
  const now=1760000012345,text='AdHub',secret='testSignatureKey',sign=(key,body)=>createHmac('sha256',key).update(body).digest('base64');
  const make=(kind,k=secret)=>webhookRequest({kind,url:links[kind],secret:k},text,now);
  const fs=make('feishu'),stamp=String(Math.floor(now/1000));
  assert.equal(fs.url,links.feishu);
  assert.deepEqual(fs.payload,{msg_type:'text',content:{text},timestamp:stamp,sign:sign(stamp+'\n'+secret,'')});
  const ding=make('dingtalk'),parsed=new URL(ding.url);
  assert.equal(parsed.searchParams.get('timestamp'),String(now));
  assert.equal(parsed.searchParams.get('sign'),sign(secret,now+'\n'+secret));
  assert.deepEqual(ding.payload,{msgtype:'text',text:{content:text}});
  assert.deepEqual(make('wecom',''),{url:links.wecom,payload:ding.payload});
  assert.throws(()=>make('wecom'),/密钥/);
  for(const [kind,url] of Object.entries(links))for(const bad of [
    url.replace('https:','http:'),url.replace('.com/','.com.example/').replace('.cn/','.cn.example/'),
    url.replace('https://','https://127.0.0.1@'),url.replace('https://','https://127.0.0.1/'),
    url+'#part',url+'&timestamp=1',url+'/../other',url+'%0A',url+'?key=fake',url+'\\more'
  ])assert.throws(()=>webhookRequest({kind,url:bad},text,now),/地址/);
});

test('off by default, encrypted storage, isolated explicit tests and optimistic edits',async t=>{
  const {hooks,desktop,calls,db,dbPath,start}=setup(t);
  assert(hooks.status().every(x=>!x.configured&&!x.enabled));
  desktop('同步失败 · Private page title');
  await hooks.action(config('feishu',{enabled:false,secret:'TEST_SIGNING_KEY'}));
  const {rev}=hooks.status()[0];
  const serialized=JSON.stringify([hooks.status(),db.prepare('SELECT * FROM webhook_channels').all()]);
  assert(!/TEST_SIGNING_KEY|fixture-robot-key/.test(serialized));
  assert.equal(readFileSync(dbPath+'.webhook-key').length,32);
  await hooks.tick();assert.equal(calls.length,0);
  await assert.rejects(hooks.action(config('feishu')),/已变化/);
  await assert.rejects(hooks.action({op:'test',kind:'feishu',rev:'stale'}),/已变化/);
  const testCall={op:'test',kind:'feishu',rev};
  assert.equal((await hooks.action(testCall)).ok,true);
  assert.match(calls[0].text,/测试/);assert(!calls[0].text.includes('4567'));
  await assert.rejects(hooks.action(testCall),/频繁/);
  await hooks.action(config('feishu',{rev,url:''}));
  assert(hooks.status()[0].signed);
  const restarted=start();
  await restarted.tick();assert.equal(calls.length,2);
  assert.match(calls[1].text,/尾号 4567/);
  assert(!calls[1].text.includes('Private'));
  await restarted.action({op:'remove',kind:'feishu',rev:restarted.status()[0].rev});
  assert(!restarted.status()[0].configured);
  restarted.close();
});

test('group failures and recovery survive restarts, ignore removed links, with no credentials or full identifiers',async t=>{
  const {hooks,desktop,db,calls,start}=setup(t);
  for(const kind in links)await hooks.action(config(kind));
  desktop('同步失败 · 未读取到计费时间留资数或转化数列');
  desktop('同步失败 · 请重新登录巨量广告','ad:123451234');
  db.prepare("INSERT INTO sync_issues VALUES(?,?,?,?,?,?,?)").run('ad','123456780','plan',yesterday,'hour',7,'PRIVATE');
  await Promise.all([hooks.tick(),hooks.tick()]);
  assert.equal(calls.length,3);
  for(const {opts,text} of calls){
    assert.equal(opts.redirect,'error');assert.equal(opts.method,'POST');assert(opts.signal);
    assert.match(text,/异常 3 项/);assert.match(text,/转化指标/);assert.match(text,/平台接口/);
    assert(!/PRIVATE|12345|fixture-robot-key/.test(text));
  }
  hooks.close();
  const other=start();
  await other.tick();assert.equal(calls.length,3);
  desktop('日报成功');db.exec("DELETE FROM desktop_links WHERE account LIKE 'ad:%';DELETE FROM sync_issues");
  await other.tick();await other.tick();
  assert.equal(calls.length,6);assert.match(calls[3].text,/恢复 2 项/);
  assert(!calls[3].text.includes('1234'));
  other.close();
});

test('failed provider backs off independently and never echoes a URL or response body',async t=>{
  const {hooks,desktop,api,advance,calls}=setup(t);
  for(const kind in links)await hooks.action(config(kind,{recovery:false}));
  desktop('同步失败 · 读取超时');
  api.response=url=>url===links.feishu?Response.json({code:19021,StatusCode:0,msg:'PRIVATE'}):
    url===links.dingtalk?Promise.reject(new Error('PRIVATE '+url)):Response.json({errcode:0});
  await hooks.tick();await hooks.tick();
  assert.equal(calls.length,3);
  const s=hooks.status();
  assert.match(s[0].last.problem,/19021/);assert(s[1].next);assert(!s[2].next);
  assert(!/PRIVATE|fixture-robot/.test(JSON.stringify(s)));
  advance(60001);api.response=()=>new Response('invalid');
  await hooks.tick();assert.equal(calls.length,5);
  advance(299999);await hooks.tick();assert.equal(calls.length,5);
  advance(10);delete api.response;await hooks.tick();assert.equal(calls.length,7);
  assert(hooks.status().every(r=>!r.next&&!r.last.problem));
  desktop('OK');await hooks.tick();assert.equal(calls.length,7);
});

test('only repeated active detail failures trigger an incident, then a single verified recovery',async t=>{
  const {hooks,desktop,db,calls,s}=setup(t);
  await hooks.action(config('wecom'));
  desktop('已同步');
  const row={platform:'local',account,day:yesterday,level:'plan',objectId:'234567',name:'PRIVATE',cost:1,impressions:5,clicks:1,conversions:0};
  s.importRows([row]);
  const issue=db.prepare("INSERT OR REPLACE INTO detail_state VALUES(?,?,?,?,?, ?,0,?)");
  issue.run(account,'hours',yesterday,row.objectId,'',1,'totals');
  issue.run(account,'pairs',shift(today,-800),row.objectId,'',7,'report');
  issue.run(account,'recheck',yesterday,'','',2,'empty');
  await hooks.tick();assert.equal(calls.length,0);
  issue.run(account,'hours',yesterday,row.objectId,'',2,'totals');
  issue.run(account,'pairs',yesterday,row.objectId,'',2,'report');
  await hooks.tick();assert.equal(calls.length,1);
  assert.match(calls[0].text,/明细与日报待核对.*共 2 组/);
  assert(!calls[0].text.includes('PRIVATE'));
  issue.run(account,'hours',yesterday,row.objectId,'',3,'totals');
  await hooks.tick();assert.equal(calls.length,1);
  db.exec('DELETE FROM detail_state');
  await hooks.tick();assert.equal(calls.length,2);assert.match(calls[1].text,/恢复 1 项/);
});

test('optional silent runner, expired pairing and failed schedules are independent of the browser',async t=>{
  const {hooks,desktop,db,api,calls,advance}=setup(t);
  desktop('OK');
  await hooks.action(config('dingtalk',{idle:2}));
  await hooks.tick();assert.equal(calls.length,0);
  advance(7200001);
  db.prepare("INSERT INTO schedules(platform,account,level,mode,days,at,status) VALUES('local',?,'plan','review',7,'12:00','error')").run(account);
  await hooks.tick();assert.match(calls[0].text,/超过 2 小时/);assert.match(calls[0].text,/定时任务失败/);
  db.exec("UPDATE schedules SET status='running'");await hooks.tick();assert.equal(calls.length,1);
  db.exec("UPDATE schedules SET status='success'");desktop('OK',account,api.clock(),api.clock()-1);
  await hooks.tick();assert.match(calls[1].text,/配对已过期/);assert.match(calls[1].text,/定时复盘 · 已恢复/);
});

test('a missing local key or revoked endpoint never falls back to an unconfigured URL',async t=>{
  const {hooks,desktop,dbPath,calls}=setup(t);
  await hooks.action(config('wecom'));desktop('同步失败');
  unlinkSync(dbPath+'.webhook-key');
  await hooks.tick();assert.equal(calls.length,0);
  const last=hooks.status()[2];assert.match(last.last.problem,/无法读取/);
  await hooks.action({kind:'wecom',op:'remove',rev:last.rev});
  await hooks.tick();assert.equal(calls.length,0);
});

test('an existing error cannot conceal a later silent runner or trigger a false report recovery',async t=>{
  const {hooks,desktop,calls,advance}=setup(t);
  await hooks.action(config('wecom',{idle:2}));
  desktop('同步失败 · 请重新登录本地推');
  await hooks.tick();assert.equal(calls.length,1);
  advance(7200001);await hooks.tick();await hooks.tick();
  assert.equal(calls.length,2);assert.match(calls[1].text,/超过 2 小时未上报/);
  desktop('同步失败 · 请重新登录本地推');
  await hooks.tick();assert.equal(calls.length,3);
  assert.match(calls[2].text,/助手上报 · 已恢复/);
  assert.doesNotMatch(calls[2].text,/助手 · 已恢复/);
  desktop('日报已核对');await hooks.tick();
  assert.match(calls[3].text,/助手 · 已恢复/);
});

test('a recovered undelivered failure is dropped before retry and is not reported as a recovery',async t=>{
  const {hooks,desktop,calls,api,advance}=setup(t);
  await hooks.action(config('feishu'));
  desktop('同步失败');
  api.response=()=>new Response(null,{status:429});
  await hooks.tick();assert.match(hooks.status()[0].last.problem,/HTTP 429/);
  desktop('已核对');advance(61000);await hooks.tick();
  assert.equal(calls.length,1);assert.equal(hooks.status()[0].next,null);
});
