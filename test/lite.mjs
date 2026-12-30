// Smoke-test the published bytes with no dependency on a source checkout at run time.
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {createHash,randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {chmodSync,cpSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {request} from 'node:http';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {parseEnv} from 'node:util';
import {releaseFixture} from './channel.mjs';
import meta from '../package.json' with {type:'json'};

const {version}=meta;
const temp=mkdtempSync(join(tmpdir(),'AdHub Lite ')),project=join(temp,'AdHub');
const file=p=>join(project,p);
const read=p=>readFileSync(file(p),'utf8');
const site='https://ads.example.test',host=new URL(site).host;
let server,port,log='',service;
function call(path,headers={},body){
  return new Promise((resolve,reject)=>{
    const req=request({host:'127.0.0.1',port,path,method:body?'POST':'GET',headers:{host,
      ...(body?{'content-type':'application/json'}:{}),...headers},signal:AbortSignal.timeout(3000)},res=>{
      let text='';res.setEncoding('utf8');res.on('data',s=>text+=s);
      res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,text}));
    });
    req.on('error',reject);req.end(body&&JSON.stringify(body));
  });
}
async function boot(entry){
  server=spawn(entry,entry===process.execPath?[file('app.js')]:[],{cwd:temp,env:{PATH:process.env.PATH,PORT:String(port)}});
  for(const stream of [server.stdout,server.stderr])stream.on('data',s=>log+=s);
  for(let i=0;i<150;++i){
    if(server.exitCode!==null)break;
    try{if((await call('/healthz')).status===200)return}catch{}
    await sleep(80);
  }
  throw Error('Lite failed to start: '+log.slice(-420));
}
async function stop(){
  if(!server||server.exitCode!==null)return;
  const closed=once(server,'close',{signal:AbortSignal.timeout(6000)});
  server.kill('SIGTERM');
  try{assert.equal((await closed)[0],0)}finally{server.kill('SIGKILL');server=null}
}
async function run(){
  const archive=resolve('dist/AdHub-Lite-'+version+'-linux.tar.gz');
  execFileSync('tar',['-xzf',archive,'-C',temp]);
  assert.deepEqual(readdirSync(temp),['AdHub']);
  const runtime=await import(pathToFileURL(file('runtime.mjs')));
  const pkg=JSON.parse(read('package.json'));
  assert.equal(pkg.version,version);
  assert(pkg.adhubLite&&!pkg.dependencies&&!pkg.devDependencies);
  assert.equal(statSync(file('start.sh')).mode&0o111,0o111);
  const bytes=readFileSync(resolve('dist',runtime.hotName(version)));
  const hash=createHash('sha256').update(bytes).digest('hex');
  const hot=runtime.verifyHotPackage(bytes,version,hash);
  assert(hot.compatible);
  for(const [path,body] of hot.files)assert(body.equals(readFileSync(file(path))),path);
  const expected=new Set(['src','public','start.sh','RUN.md','bt.mjs','app.js','server.mjs','runtime.mjs',
    'mcp.mjs','ecosystem.config.cjs','LICENSE-LUCIDE','.env.example',...hot.files.keys()]);
  assert.deepEqual(new Set(readdirSync(project,{recursive:true})),expected);
  console.log('OK: release archive and hot update contain matching runtime files');
  // Test the actual JSON on an older, compatible bootstrap in this disposable copy.
  const previous=join(temp,'previous');
  cpSync(project,previous,{recursive:true});
  writeFileSync(join(previous,'package.json'),JSON.stringify({...pkg,version:'0.0.0'}));
  const older=await import(pathToFileURL(join(previous,'runtime.mjs')));
  const dir=join(temp,'trial');
  service=older.createUpdater({dir,request:releaseFixture(bytes,version),prepare:async entry=>{
    const {createWeb}=await import(older.moduleAt(dir,entry,'web'));
    return createWeb({host:'127.0.0.1',port:8787,origin:'',address:'http://127.0.0.1:8787',
      dbPath:join(temp,'test.sqlite'),sessions:new Map(),states:new Map(),attempts:new Map()},service);
  }});
  await service.start();
  assert.equal(service.status().base,'0.0.0');
  assert((await service.action('check')).latest.compatible);
  assert.equal((await service.action('install',hash)).current,version);
  assert.equal(older.readState(dir).active.version,version);
  assert(!(await service.action('check')).latest.newer);
  const rolled=await service.action('rollback','0.0.0');
  assert.equal(rolled.current,'0.0.0');assert.equal(rolled.latest,null);
  service.app.close();service=null;
  console.log('OK: real hot package activation, version check and rollback');
  // First offline upgrade uses the tool from the new archive in the OLD cwd.
  const inbox=join(previous,'data','updates');
  mkdirSync(inbox,{recursive:true});
  writeFileSync(join(inbox,runtime.hotName(version)),bytes);
  const runOffline=()=>execFileSync(process.execPath,[file('src/offline.mjs'),'--stopped',version,hash],
    {cwd:previous,env:{PATH:process.env.PATH},stdio:'pipe'});
  runOffline();
  assert.equal(older.readState(inbox).active.version,version);
  assert.equal(older.readState(inbox).previous.version,'0.0.0');
  assert.throws(runOffline);
  console.log('OK: stopped older Lite upgraded offline with the real package and retained rollback');
  if(process.argv.includes('--package-only'))return;
  const listener=createServer();
  listener.listen(0,'127.0.0.1');await once(listener,'listening');
  port=listener.address().port;listener.close();await once(listener,'close');
  await boot(file('start.sh'));
  assert.equal(statSync(file('.env')).mode&0o777,0o600);
  const env=read('.env');
  const {ADHUB_PASSWORD:password,ADHUB_MCP_TOKEN:token}=parseEnv(env);
  assert(password.length>=24&&token.length>=24&&token!==password);
  assert.equal((await call('/')).status,200);
  assert(JSON.parse((await call('/api/info')).text).setup);
  const rpc={jsonrpc:'2.0',id:1,method:'tools/list'};
  assert.equal((await call('/mcp',{authorization:'Bearer '+token},rpc)).status,401);
  const login=(origin=site,value=password)=>call('/api/login',{origin},{password:value});
  assert.equal((await login('https://other.example.test')).status,403);
  assert.equal((await login(site,'wrong')).status,401);
  assert(read('.env')===env);
  const res=await login();
  assert.equal(res.status,200);
  const cookie=res.headers['set-cookie'][0];
  assert.match(cookie,/; Secure/);
  const saved=read('.env');
  assert.equal(parseEnv(saved).ADHUB_ORIGIN,site);
  assert(!saved.includes('ADHUB_FIRST_LOGIN'));
  const data=JSON.parse((await call('/api/info',{cookie:cookie.split(';')[0]})).text);
  assert.equal(data.version,version);
  assert.equal(data.oauth.redirect,site+'/oauth/ocean/callback');
  assert.equal(data.localSetup,null);
  assert.equal((await call('/',{host:'other.example.test'})).status,403);
  const response=await call('/mcp',{authorization:'Bearer '+token},rpc);
  assert(JSON.parse(response.text).result.tools.length>4);
  const next=randomBytes(26).toString('hex');
  chmodSync(file('.env'),0o400);
  const before=cookie.split(';')[0];
  const change=await call('/api/password',{cookie:before,origin:site},
    {currentPassword:password,newPassword:next,confirmPassword:next});
  assert.equal(change.status,200);
  assert.equal((await call('/api/info',{cookie:before})).status,401);
  assert.equal((await login()).status,401);
  assert.equal((await login(site,next)).status,200);
  await stop();
  await boot(process.execPath);
  assert(read('.env')===saved);
  assert.equal(statSync(file('.env')).mode&0o777,0o400);
  assert.equal((await login()).status,401);
  assert.equal((await login(site,next)).status,200);
  assert.equal((await call('/mcp',{authorization:'Bearer '+token},rpc)).status,200);
  assert(!log.includes(password)&&!log.includes(token)&&!log.includes(next));
  console.log('OK: web password change with read-only .env survives app.js restart without rotating MCP');
  assert(statSync(file('data/adhub.sqlite')).isFile());
  console.log('OK: Lite on '+process.platform+' '+process.arch+' Node '+process.versions.node+' | start.sh, password, origin, HTTP MCP and app.js restart');
}
try{await run()}finally{
  service?.app?.close();
  try{await stop()}finally{rmSync(temp,{recursive:true,force:true})}
}
