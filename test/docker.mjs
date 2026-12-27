// Run on a native Linux Docker host. Use a unique Compose project and a fresh
// directory so neither the developer's .env nor their named volumes are used.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {cpSync,existsSync,mkdtempSync,readFileSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {request} from 'node:http';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parseEnv} from 'node:util';

const dir=mkdtempSync(join(tmpdir(),'adhub-compose-'));
const project='adhub-test-'+randomUUID(),arch=process.arch==='x64'?'amd64':process.arch;
const probe=createServer().listen(0,'127.0.0.1');
await new Promise(resolve=>probe.once('listening',resolve));
const port=probe.address().port;
await new Promise(resolve=>probe.close(resolve));
const env={PATH:process.env.PATH,HOME:process.env.HOME,COMPOSE_PROJECT_NAME:project,
  ADHUB_IMAGE:process.env.TEST_IMAGE||project+':local',ADHUB_PORT:String(port),
  ADHUB_REVISION:process.env.GITHUB_SHA||'f'.repeat(40)};
const exec=(bin,args,params={})=>execFileSync(bin,args,{cwd:dir,env,encoding:'utf8',...params});
const compose=(...args)=>exec('docker',['compose',...args]).trim();
const host='ads.example.test',origin='https://'+host;
const config=join(dir,'.env');
let password,token;
function call(path,headers={},data,status=200){
  const body=!data||Buffer.isBuffer(data)?data:JSON.stringify(data);
  return new Promise((resolve,reject)=>{
    const req=request({host:'127.0.0.1',port,path,method:body?'POST':'GET',
      headers:{host,origin,...body?{'content-length':Buffer.byteLength(body),'content-type':'application/json'}:{},...headers}},
    res=>{
      const buffers=[];
      res.on('data',chunk=>buffers.push(chunk));
      res.on('end',()=>{
        const bytes=Buffer.concat(buffers);
        if(res.statusCode!==status)return reject(Error(path+' expected HTTP '+status+' got '+res.statusCode));
        resolve({headers:res.headers,bytes,json:()=>JSON.parse(bytes)});
      });
    });
    req.on('error',reject);
    req.setTimeout(8000,()=>req.destroy(Error('Timed out '+path)));
    req.end(body);
  });
}
async function login(){
  const res=await call('/api/login',{}, {password});
  const cookie=res.headers['set-cookie'][0];
  assert.match(cookie,/; Secure/);
  return {cookie:cookie.split(';')[0]};
}
const rpc=(name,args)=>({jsonrpc:'2.0',method:'tools/call',id:1,params:{name,arguments:args}});
async function mcp(name,args){
  const data=await call('/mcp',{authorization:'Bearer '+token,accept:'application/json, text/event-stream',
    'mcp-protocol-version':'2025-11-25'},rpc(name,args));
  const {result}=data.json();
  assert(result&&!result.isError,'MCP call failed for '+name);
  return result.structuredContent;
}
try{
  for(const name of ['.dockerignore','Dockerfile','compose.yaml','docker.sh','LICENSE-LUCIDE','package.json',
    'app.js','runtime.mjs','server.mjs','mcp.mjs','src','public'])cpSync(name,join(dir,name),{recursive:true});
  writeFileSync(join(dir,'src/private.sqlite'),'must not be shipped');
  exec('sh',['docker.sh','--build','--mcp',origin],{stdio:'inherit'});
  const initial=readFileSync(config,'utf8');
  ({ADHUB_PASSWORD:password,ADHUB_MCP_TOKEN:token}=parseEnv(initial));
  assert(password.length>=12&&token.length>=24&&password!==token);
  assert.equal(statSync(config).mode&0o077,0);
  const cid=compose('ps','-q','adhub');
  assert(cid);
  assert.equal(compose('port','adhub','8787'),'127.0.0.1:'+port);
  assert.equal(exec('docker',['inspect','-f','{{.State.Health.Status}} {{.HostConfig.ReadonlyRootfs}}',cid]).trim(),'healthy true');
  assert.equal(compose('exec','-T','adhub','id','-u'),'1000');
  compose('exec','-T','adhub','sh','-ec',
    'test ! -e .env && test ! -e src/private.sqlite && test ! -w /app && test -w /app/data/updates && test -f /app/data/adhub.sqlite');
  assert.deepEqual((await call('/healthz',{host:'127.0.0.1'})).json(),{ok:true});
  await call('/api/info',{host:'wrong.example.test'},null,403);
  await call('/api/info',{},null,401);
  await call('/mcp',{},rpc('get_catalog',{}),401);
  const auth=await login();
  const info=(await call('/api/info',auth)).json();
  assert.match(info.runtime.node,/^26\./);
  assert.deepEqual(info.container,{arch:process.arch,revision:env.ADHUB_REVISION});
  assert(info.remoteMcp&&info.hasPassword&&!info.updates.disabled);
  assert(!JSON.stringify(info).includes(password)&&!JSON.stringify(info).includes(token));
  console.log('Passed: Docker '+arch+' non-root, read-only root, health, port, HTTPS proxy and login');

  const day='2026-01-15',row={day,platform:'local',account:'999',level:'plan',objectId:'009',
    name:'投放示例',cost:420,impressions:3200,clicks:160,conversions:10};
  const batch={space:'live',source:'CSV',rows:[row]};
  const {snapshot}=(await call('/api/import/preview',auth,batch)).json();
  await call('/api/import',auth,{...batch,snapshot});
  const v=await mcp('get_review',{space:'live',level:'plan',platform:'local',account:'999',start:day,end:day});
  assert.equal(v.totals.cpa,42);
  const result=await mcp('submit_suggestions',{query:v.query,snapshot:v.snapshot,source:'Docker integration',
    suggestions:[{target:v.objects[0].key,goal:'cpa',priority:'low',title:'复核成本',action:'保持预算',
      evidence:'平台转化成本 42 元',verify:'三天后对比'}]});
  const asset=(await call('/api/studio/asset',auth,{space:'live',op:'save',title:'示例',share:false,targets:[]})).json();
  const sample=Buffer.from('000000186674797069736f6d0000000069736f6d6d703432','hex');
  const media=(await call('/api/studio/video?space=live&name=demo.mp4&id='+asset.id+'&revision='+asset.revision,
    {...auth,'content-type':'video/mp4'},sample)).json();
  compose('down');
  assert.equal(compose('ps','-q','adhub'),'');
  exec('sh',['docker.sh','--local'],{stdio:'inherit'});
  assert.equal(readFileSync(config,'utf8'),initial);
  assert.notEqual(compose('ps','-q','adhub'),cid);
  const again=await login();
  assert((await call('/api/studio/video?space=live&mediaId='+media.id,again)).bytes.equals(sample));
  assert.equal((await mcp('get_review',v.query)).snapshot,v.snapshot);
  const output=exec('docker',['compose','exec','-T','adhub','node','mcp.mjs'],
    {input:JSON.stringify(rpc('list_suggestions',{space:'live'}))+'\n'});
  assert.equal(JSON.parse(output).result.structuredContent.items[0].id,result.receipts[0].id);
  console.log('Passed: Docker '+arch+' recreated with retained config, SQLite, original media and HTTP / STDIO MCP advice');

  // Test the default standalone deployment using the already built image.
  compose('down');
  rmSync(config);
  exec('sh',['docker.sh','--local'],{stdio:'inherit'});
  const standalone=parseEnv(readFileSync(config,'utf8'));
  assert(standalone.ADHUB_PASSWORD.length>=12&&!standalone.ADHUB_MCP_TOKEN);
  const loopback={host:'127.0.0.1:'+port,origin:'http://127.0.0.1:'+port};
  await call('/api/login',loopback,{password:standalone.ADHUB_PASSWORD});
  await call('/mcp',loopback,rpc('get_catalog',{}),404);
  console.log('Passed: Docker '+arch+' local access on custom host port, optional remote MCP disabled');
}finally{
  try{
    if(existsSync(config)&&existsSync(join(dir,'compose.yaml')))compose('down','--volumes','--remove-orphans');
  }finally{rmSync(dir,{recursive:true,force:true})}
}
