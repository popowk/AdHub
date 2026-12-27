// Exercise BaoTa's two launch modes without installing anything in a real panel.
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {mkdtempSync,existsSync,cpSync,mkdirSync,readFileSync,statSync,writeFileSync,rmSync} from 'node:fs';
import {parseEnv} from 'node:util';
import {request} from 'node:http';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {once} from 'node:events';
import {setTimeout as sleep} from 'node:timers/promises';
import {randomBytes} from 'node:crypto';

const tmp=mkdtempSync(join(tmpdir(),'adhub-panel-'));
const project=join(tmp,'wwwroot','AdHub Project'),data=join(tmp,'store');
const pm2=resolve('node_modules/pm2/bin/pm2');
const env={PATH:process.env.PATH,HOME:tmp,PM2_HOME:join(tmp,'pm2'),PORT:'18789',LANG:'C.UTF-8'};
const origin='https://ads.example.test:8443',host=new URL(origin).host;
const password=randomBytes(18).toString('hex'),token=randomBytes(24).toString('hex');
const exec=(bin,args,options={})=>execFileSync(bin,args,{env,cwd:tmp,encoding:'utf8',timeout:50000,...options});
const pm=(...args)=>exec(process.execPath,[pm2,...args]);

function call(path,headers={},body){
  return new Promise((resolve,reject)=>{
    const r=request({hostname:'127.0.0.1',port:Number(env.PORT),path,headers,
      method:body?'POST':'GET',agent:false,timeout:3000},res=>{
      let text='';res.setEncoding('utf8');
      res.on('data',piece=>text+=piece);
      res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,text}));
    });
    r.on('error',reject);
    r.on('timeout',()=>r.destroy(Error('Timed out contacting the panel upstream')));
    r.end(body?JSON.stringify(body):undefined);
  });
}
async function ready(){
  for(let i=0;i<80;i++){
    const res=await call('/healthz').catch(()=>null);
    if(res?.status===200){assert.deepEqual(JSON.parse(res.text),{ok:true});return}
    await sleep(125);
  }
  throw Error('No ready AdHub process on the selected panel port');
}
async function verify(){
  await ready();
  assert.equal((await call('/api/info')).status,403);
  assert.equal((await call('/api/info',{host})).status,401);
  const headers={host,origin,'content-type':'application/json'};
  assert.equal((await call('/api/login',{...headers,origin:'https://unrelated.example.test'},{password})).status,403);
  const login=await call('/api/login',headers,{password});
  assert.equal(login.status,200);
  const cookie=login.headers['set-cookie'][0];
  assert.match(cookie,/; Secure/);
  const auth={...headers,cookie:cookie.split(';')[0]};
  const res=await call('/api/info',auth);
  assert.equal(res.status,200);
  const info=JSON.parse(res.text);
  assert.equal(info.localSetup,null);
  assert.equal(info.oauth.redirect,origin+'/oauth/ocean/callback');
  assert.deepEqual(info.runtime,{node:process.versions.node,port:Number(env.PORT),local:false});
  assert.equal(info.remoteMcp,true);
  for(const value of [password,token,project,data])assert(!res.text.includes(value));
  assert.equal((await call('/.env',auth)).status,404);
  assert.equal((await call('/data/adhub.sqlite',auth)).status,404);
  const mcp=await call('/mcp',{...headers,authorization:'Bearer '+token,accept:'application/json, text/event-stream',
    'mcp-protocol-version':'2025-11-25'},{jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'get_catalog',arguments:{}}});
  assert.equal(mcp.status,200);
  return {headers:auth,accounts:JSON.parse(mcp.text).result.structuredContent.accounts};
}
let npm,started=false;
async function stopNpm(){
  if(!npm||npm.exitCode!=null||npm.signalCode)return;
  const done=once(npm,'exit');
  process.kill(-npm.pid,'SIGTERM');
  await done;
  for(let i=0;i<50;i++){
    if(!await call('/healthz').catch(()=>null))return;
    await sleep(100);
  }
  throw Error('npm start left an orphan service');
}
try{
  mkdirSync(project,{recursive:true});
  for(const file of ['package.json','app.js','bt.mjs','server.mjs','mcp.mjs','runtime.mjs','ecosystem.config.cjs','src','public'])
    cpSync(join(process.env.ADHUB_TEST_ROOT||'.',file),join(project,file),{recursive:true});
  writeFileSync(join(tmp,'.env'),'ADHUB_PORT=invalid\n');
  const setup=(...args)=>exec(process.execPath,[join(project,'bt.mjs'),...args],{stdio:'pipe'});
  const settings=join(project,'.env'),inside=join(project,'data');
  assert.throws(()=>setup('https://ads.example.test/wrong-path'));
  assert(!existsSync(settings));
  const message=setup(origin);
  const initial=readFileSync(settings,'utf8'),vars=parseEnv(initial);
  assert.equal(vars.ADHUB_ORIGIN,origin);
  assert.equal(vars.ADHUB_DATA_DIR,undefined);
  assert(vars.ADHUB_PASSWORD.length>=12&&vars.ADHUB_MCP_TOKEN.length>=24&&vars.ADHUB_MCP_TOKEN!==vars.ADHUB_PASSWORD);
  assert(!message.includes(vars.ADHUB_MCP_TOKEN)&&!message.includes(vars.ADHUB_PASSWORD));
  assert.equal(statSync(settings).mode&0o007,0);
  assert.equal(statSync(inside).mode&0o077,0);
  assert(message.includes(join(inside,'adhub.sqlite')));
  setup(origin);
  assert.throws(()=>setup('https://another.example.test'));
  assert.equal(readFileSync(settings,'utf8'),initial);
  assert(!existsSync(join(inside,'adhub.sqlite')));
  rmSync(inside,{recursive:true});
  console.log('Passed: single-root BaoTa setup, private config, preserved credentials and idempotent checks');
  writeFileSync(join(project,'.env'),[
    'ADHUB_HOST=127.0.0.1','PORT=18788','ADHUB_DATA_DIR=../../store','ADHUB_ORIGIN='+origin,
    'ADHUB_PASSWORD='+password,'ADHUB_MCP_TOKEN='+token
  ].join('\n'),{mode:0o600});
  const diagnostic=exec(process.execPath,[join(project,'app.js'),'--check']);
  assert.match(diagnostic,/SQLite WAL/);
  assert(diagnostic.includes('127.0.0.1:'+env.PORT));
  assert(!diagnostic.includes(password)&&!diagnostic.includes(token));
  assert(!existsSync(join(data,'adhub.sqlite')));
  npm=spawn('npm',['start'],{env,cwd:project,detached:true,stdio:'inherit'});
  const {headers,accounts}=await verify();
  assert.equal(accounts.length,0);
  const payload={space:'live',source:'CSV',rows:[{platform:'local',account:'888',day:'2026-01-02',
    level:'plan',objectId:'01',name:'PM2 测试',cost:123,impressions:1000,clicks:25,conversions:4}]};
  const preview=await call('/api/import/preview',headers,payload);
  assert.equal(preview.status,200);
  assert.equal((await call('/api/import',headers,{...payload,snapshot:JSON.parse(preview.text).snapshot})).status,200);
  await stopNpm();
  assert(existsSync(join(data,'adhub.sqlite')));
  assert(!existsSync(join(project,'data')));
  const input=JSON.stringify({jsonrpc:'2.0',method:'tools/call',id:1,params:{name:'get_catalog',arguments:{}}})+'\n';
  const stdio=exec(process.execPath,[join(project,'mcp.mjs')],{input});
  assert.equal(JSON.parse(stdio).result.structuredContent.accounts[0].account,'888');
  console.log('Passed: npm start, proxy host and HTTPS login, health, custom data folder and STDIO from a different cwd');
  // Prove a stopped installation migrates as a unit with no credential changes.
  const oldConfig=readFileSync(settings,'utf8');
  writeFileSync(join(data,'updates','example.txt'),'update');
  mkdirSync(join(data,'media'),{recursive:true});
  writeFileSync(join(data,'media','video.mp4'),'video');
  assert.throws(()=>setup('--merge-data',project));
  mkdirSync(inside);
  assert.throws(()=>setup('--merge-data',data));
  assert.equal(readFileSync(settings,'utf8'),oldConfig);
  assert(existsSync(join(data,'adhub.sqlite')));
  rmSync(inside,{recursive:true});
  writeFileSync(settings,oldConfig+'\nADHUB_PORT=invalid\n');
  assert.throws(()=>setup('--merge-data',data));
  assert(!existsSync(inside)&&existsSync(join(data,'adhub.sqlite')));
  writeFileSync(settings,oldConfig);
  setup('--merge-data',data);
  assert(!existsSync(data));
  assert.equal(readFileSync(settings,'utf8'),oldConfig.replace('ADHUB_DATA_DIR=../../store\n',''));
  assert.equal(readFileSync(join(inside,'media','video.mp4'),'utf8'),'video');
  assert.equal(readFileSync(join(inside,'updates','example.txt'),'utf8'),'update');
  const migrated=exec(process.execPath,[join(project,'mcp.mjs')],{input});
  assert.equal(JSON.parse(migrated).result.structuredContent.accounts[0].account,'888');
  console.log('Passed: migrate database, media and updates, reject conflicts, roll back failed probes and verify MCP');
  started=true;
  pm('start',join(project,'ecosystem.config.cjs'));
  assert.equal((await verify()).accounts[0].account,'888');
  const first=Number(pm('pid','AdHub').trim());
  assert(first>0);
  pm('restart','AdHub');
  const second=Number(pm('pid','AdHub').trim());
  assert(second>0&&second!==first);
  assert.equal((await verify()).accounts[0].account,'888');
  console.log('Passed: PM2 single instance readiness, restart and retained SQLite data via HTTP MCP');
}finally{
  await stopNpm();
  if(started)pm('kill');
  rmSync(tmp,{recursive:true,force:true});
}
