import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {Readable} from 'node:stream';
import {createWeb} from '../src/web.mjs';

const secret=()=>randomBytes(24).toString('hex');
const host='ads.example.test',origin='https://'+host;
function setup(t,{local=false}={}){
  const folder=mkdtempSync(join(tmpdir(),'adhub-credentials-'));
  const dbPath=join(folder,'adhub.sqlite'),initial=secret(),token=secret();
  const sessions=new Map(),states=new Map(),attempts=new Map();
  const env={ADHUB_PASSWORD:process.env.ADHUB_PASSWORD,ADHUB_MCP_TOKEN:process.env.ADHUB_MCP_TOKEN};
  process.env.ADHUB_PASSWORD=local?'':initial;
  process.env.ADHUB_MCP_TOKEN=token;
  let app,previous='0.5.1',rollbacks=0;
  function boot(){
    app?.close();
    app=createWeb({dbPath,host:'127.0.0.1',port:8787,origin:local?'':origin,address:origin,sessions,states,attempts},
      {status:()=>({previous}),action:()=>{rollbacks++;return {}}});
  }
  t.after(()=>{
    app?.close();rmSync(folder,{force:true,recursive:true});
    for(const [k,v] of Object.entries(env))if(v===undefined)delete process.env[k];else process.env[k]=v;
  });
  boot();
  async function call(url,cookie='',body,overrides={}){
    const req=Readable.from(body?[Buffer.from(JSON.stringify(body))]:[]);
    const headers=local?{host:'127.0.0.1:8787',origin:'http://127.0.0.1:8787'}:{host,origin};
    Object.assign(req,{method:body?'POST':'GET',url,socket:{remoteAddress:'127.0.0.1'},
      headers:{...headers,cookie,'content-type':'application/json',...overrides}});
    const result={};
    await app.handle(req,{setHeader(k,v){if(k==='Set-Cookie')result.cookie=v.split(';')[0]},
      writeHead(status){result.status=status},end(text){result.body=JSON.parse(text)}});
    return result;
  }
  const login=password=>call('/api/login','',{password});
  const change=(cookie,currentPassword,newPassword,fields={},headers={})=>
    call('/api/password',cookie,{currentPassword,newPassword,confirmPassword:newPassword,...fields},headers);
  return {initial,token,login,change,call,boot,dbPath,states,sessions,setPrevious:v=>previous=v,rollbacks:()=>rollbacks};
}

test('desktop upload token survives a restart but cannot access other routes or another account',async t=>{
  const {login,call,initial,boot}=setup(t);
  const {cookie}=await login(initial);
  const key=randomBytes(32).toString('hex'),auth={authorization:'Bearer '+key,origin:undefined};
  const body={op:'pair',account:'8888877777',fingerprint:createHash('sha256').update(key).digest('hex')};
  const link='/api/desktop/link',daily='/api/desktop/daily';
  assert.equal((await call(link,'',body)).status,401);
  assert.equal((await call(link,cookie,body,{origin:undefined})).status,400);
  assert.equal((await call(link,cookie,body)).status,200);
  boot();
  assert.equal((await call('/api/info','',undefined,auth)).status,401);
  assert.equal((await call('/api/import','',{},auth)).status,401);
  assert.equal((await call(daily,'',{account:'12345'},auth)).status,400);
  const today=new Date(Date.now()+28800000).toISOString().slice(0,10),start=new Date(Date.parse(today)-86400000).toISOString().slice(0,10);
  const row={day:start,objectId:'9007199254740993',name:'demo',cents:801,impressions:120,clicks:6,conversions:2};
  const report={account:body.account,metric:'转化数',today,start,project:[row],video:[row]};
  assert.equal((await call(daily,'',report,auth)).body.written,2);
  const ext={...auth,origin:'chrome-extension://'+'a'.repeat(32)};
  assert.equal((await call(daily,'',report,ext)).status,403);
  assert.equal((await call(daily,'',report,auth)).body.skipped,2);
  assert.equal((await call(daily,cookie,report,ext)).status,403);
  assert.equal((await call(link,cookie,body,ext)).status,403);
  assert.equal((await call(daily,'',{account:body.account,failure:'login'},auth)).status,200);
  assert.equal((await call(daily,'',{...report,metric:'bad'},auth)).status,400);
  const logs=(await call('/api/info',cookie)).body.desktopLinks[0].logs;
  assert.match(logs[0].status,/转化口径/);
  assert.match(logs[1].status,/重新登录/);
  assert.equal((await call(link,cookie,{op:'revoke',account:body.account})).status,200);
  assert.equal((await call(daily,'',report,auth)).status,401);
});

test('only a logged-in same-origin web session can manage upstream MCP credentials',async t=>{
  const {initial,token,login,call}=setup(t);
  const {cookie}=await login(initial);
  const revoke={op:'disconnect'},url='/api/ocean-mcp';
  assert.equal((await call(url,'',revoke,{authorization:'Bearer '+token})).status,401);
  assert.equal((await call(url,cookie,revoke,{origin:undefined})).status,403);
  assert.equal((await call(url,cookie,revoke,{origin:'https://other.example.test'})).status,403);
  assert.equal((await call(url,cookie,revoke)).status,200);
});

test('changing a password requires the current session, matching Origin and current password',async t=>{
  const {initial,token,login,change,call}=setup(t);
  const cookie=(await login(initial)).cookie;
  const next=secret();
  assert.equal((await change('',initial,next)).status,401);
  assert.equal((await change(cookie,initial,next,{}, {origin:undefined})).status,403);
  assert.equal((await change(cookie,initial,next,{}, {origin:'https://other.example.test'})).status,403);
  assert.equal((await change(cookie,initial,next,{}, {'content-type':'text/plain'})).status,415);
  assert.equal((await change(cookie,'incorrect',next)).status,400);
  for(const value of ['','  ','\t','a\nb','\x00','\ud800',initial,token,true,undefined]){
    assert.equal((await change(cookie,initial,value)).status,400);
  }
  assert.equal((await change(cookie,initial,next,{confirmPassword:'no'})).status,400);
  assert.equal((await call('/api/info',cookie)).status,200);
  assert.equal((await login(initial)).status,200);
  for(let i=0;i<10;i++)assert.equal((await change(cookie,'wrong',next)).status,400);
  assert.equal((await change(cookie,initial,next)).status,429);
});

test('a successful change revokes other sessions, persists across reloads, protects rollback and leaves MCP intact',async t=>{
  const {initial,token,login,change,call,boot,dbPath,states,sessions,rollbacks,setPrevious}=setup(t);
  const first=(await login(initial)).cookie,second=(await login(initial)).cookie;
  const next='新的 # 密码 🌱 '+secret(),last=secret();
  states.set('old-oauth-flow',{});
  const result=await change(first,initial,next);
  assert.equal(result.status,200);
  assert.deepEqual(result.body,{ok:true});
  assert.equal(result.cookie,'adhub=');
  assert.equal(sessions.size,0);
  assert.equal(states.size,0);
  for(const cookie of [first,second])assert.equal((await call('/api/info',cookie)).status,401);
  assert.equal((await login(initial)).status,401);
  const session=(await login(next)).cookie;
  assert(session);
  const db=new DatabaseSync(dbPath,{readOnly:true});
  const stored=db.prepare("SELECT v FROM meta WHERE k='web-password'").get().v;
  db.close();
  assert(stored.startsWith('scrypt1:'));
  assert(![initial,next,token].some(s=>stored.includes(s)));
  boot();
  const info=await call('/api/info',session);
  assert.equal(info.status,200);
  assert(![initial,next,stored,token].some(s=>JSON.stringify(info).includes(s)));
  assert.equal(info.body.updates.rollbackBlocked,true);
  assert.equal((await call('/api/updates',session,{op:'rollback',expected:'0.5.1'})).status,409);
  assert.equal(rollbacks(),0);
  setPrevious('0.5.2');
  assert.equal((await call('/api/updates',session,{op:'rollback',expected:'0.5.2'})).status,200);
  assert.equal(rollbacks(),1);
  const mcp=await call('/mcp','',{jsonrpc:'2.0',id:1,method:'tools/list'},{authorization:'Bearer '+token});
  assert.equal(mcp.status,200);
  assert(mcp.body.result.tools.length>0);
  assert(!JSON.stringify(mcp).includes(stored));
  assert.equal((await login(initial)).status,401);
  assert.equal((await login(next)).status,200);
  assert.equal((await change(session,next,initial)).status,400);
  assert.equal((await change(session,next,last)).status,200);
  boot();
  assert.equal((await login(next)).status,401);
  assert.equal((await login(last)).status,200);
  const reset=secret();
  process.env.ADHUB_PASSWORD=reset;boot();
  assert.equal((await login(last)).status,401);
  assert.equal((await login(reset)).status,200);
});

test('web passwords accept one character and long Unicode without truncation or a legacy rollback lockout',async t=>{
  const {initial,login,change,call,boot,setPrevious,rollbacks}=setup(t);
  setPrevious('0.5.2');
  const first=await login(initial);
  assert.equal((await change(first.cookie,initial,'猫')).status,200);
  boot();
  const short=await login('猫');
  assert.equal(short.status,200);
  const long='🌱'.repeat(4096)+'end';
  assert.equal((await change(short.cookie,'猫',long)).status,200);
  boot();
  assert.equal((await login('猫')).status,401);
  assert.equal((await login(long.slice(0,-1))).status,401);
  const session=await login(long);
  assert.equal(session.status,200);
  const rollback={op:'rollback',expected:'0.5.2'};
  assert.equal((await call('/api/info',session.cookie)).body.updates.rollbackBlocked,true);
  assert.equal((await call('/api/updates',session.cookie,rollback)).status,409);
  assert.equal(rollbacks(),0);
  assert.equal((await change(session.cookie,long,'x')).status,200);
  boot();
  const again=await login('x');
  assert.equal(again.status,200);
  assert.equal((await call('/api/updates',again.cookie,rollback)).status,200);
});

test('concurrent changes cannot both commit, and a failed write keeps the last credential and session',async t=>{
  const {initial,login,change,dbPath,call}=setup(t);
  const {cookie}=await login(initial),next=secret();
  const db=new DatabaseSync(dbPath);
  db.exec("CREATE TRIGGER fail_change BEFORE INSERT ON meta WHEN NEW.k='web-password' BEGIN SELECT RAISE(ABORT,'fail'); END");
  assert.equal((await change(cookie,initial,next)).status,500);
  db.exec('DROP TRIGGER fail_change');db.close();
  assert.equal((await call('/api/info',cookie)).status,200);
  assert.equal((await login(initial)).status,200);
  const candidates=[next,secret()];
  const results=await Promise.all(candidates.map(value=>change(cookie,initial,value)));
  assert.deepEqual(results.map(r=>r.status).sort(),[200,429]);
  for(let i=0;i<2;i++)assert.equal((await login(candidates[i])).status,results[i].status===200?200:401);
});

test('local mode without a password does not allow anonymous password setup',async t=>{
  const {change,call}=setup(t,{local:true});
  assert.equal((await call('/api/info')).body.hasPassword,false);
  assert.equal((await change('','',secret())).status,403);
});

test('subscription route requires a valid workbench session, origin and explicit billing consent',async t=>{
  const {call,login,initial}=setup(t);
  const url='/api/ai/subscriptions';
  assert.equal((await call(url,'',{op:'list'})).status,401);
  const {cookie}=await login(initial);
  assert.equal((await call(url,cookie,{op:'list'},{origin:'https://unrelated.test'})).status,403);
  const data=(await call(url,cookie,{op:'list'})).body;
  assert.deepEqual(data.subscriptions,[]);
  assert.equal(data.serverKey,false);
  assert.equal((await call(url,cookie,{op:'save',kind:'account',target:'10001',cadence:'day',confirmed:false})).status,400);
});
