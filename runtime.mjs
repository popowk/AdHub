// This bootstrap remains part of the base installation. Updated code is
// installed side by side with the previous runtime, never over local sources.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, rmSync, lstatSync, readdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join, resolve } from 'node:path';
import { parseEnv } from 'node:util';
import meta from './package.json' with {type:'json'};

export const root=fileURLToPath(new URL('.',import.meta.url));
// Keep environment loading out of library imports and test fixtures. Both
// services resolve relative paths from the installed project, not the PM2 cwd.
export function requireNode26(version=process.versions.node){
  if(!/^26\.\d+\.\d+$/.test(version))throw Error('AdHub 仅支持 Node.js 26.x，当前版本为 '+version+'。请在宝塔项目设置或终端切换 Node 版本。');
}
export function launchSettings(dir=root,env=process.env){
  requireNode26();
  let contents='';
  try{contents=readFileSync(join(dir,'.env'),'utf8')}
  catch(err){
    if(err.code!=='ENOENT')throw Error('无法读取 AdHub 项目目录中的 .env，请检查运行用户权限。');
  }
  const vars=parseEnv(contents);
  for(const [key,value] of Object.entries(vars)){
    if((key.startsWith('ADHUB_')||key==='PORT')&&env[key]===undefined)env[key]=value;
  }
  const dataDir=resolve(dir,env.ADHUB_DATA_DIR||'data');
  const dbPath=env.ADHUB_DB===':memory:'?':memory:':
    env.ADHUB_DB?resolve(dir,env.ADHUB_DB):join(dataDir,'adhub.sqlite');
  return {dataDir,dbPath,updateDir:join(dataDir,'updates')};
}
export function webSettings(env=process.env){
  const host=env.ADHUB_HOST||'127.0.0.1',raw=env.ADHUB_PORT||env.PORT||'8787';
  if(!/^\d{1,5}$/.test(raw)||Number(raw)<1||Number(raw)>65535)
    throw Error('AdHub 监听端口无效，ADHUB_PORT 或 PORT 应在 1 至 65535 之间。');
  const port=Number(raw);
  let origin='';
  if(env.ADHUB_ORIGIN){
    const u=URL.parse(env.ADHUB_ORIGIN);
    if(!u||!['http:','https:'].includes(u.protocol)||u.username||u.password||u.pathname!=='/'||u.search||u.hash)
      throw Error('ADHUB_ORIGIN 应填写完整访问地址，仅含 http(s) 协议、主机和可选端口。');
    origin=u.origin;
  }
  const address=origin||'http://'+(host==='::1'?'[::1]':host)+':'+port;
  return {host,port,origin,address};
}
// Only unpacked Lite builds provision a password. Existing explicit access
// settings always take precedence, including on a hot restart.
export function prepareBundle(){
  if(!meta.adhubLite)return null;
  const env=process.env,file=join(root,'.env');
  if(!existsSync(file)&&!env.ADHUB_PASSWORD){
    const {origin}=webSettings();
    const values={ADHUB_PASSWORD:randomBytes(24).toString('hex'),
      ...(!env.ADHUB_MCP_TOKEN?{ADHUB_MCP_TOKEN:randomBytes(32).toString('hex')}:{}),
      ADHUB_ORIGIN:origin,...(!origin?{ADHUB_FIRST_LOGIN:'1'}:{})};
    const body=Object.entries(values).map(([k,v])=>k+'='+v+'\n').join('');
    try{writeFileSync(file,body,{flag:'wx',mode:0o600,flush:true})}
    catch{throw Error('无法创建 .env，请将项目目录的写入权限授予运行用户后重试。')}
    Object.assign(env,values);
    console.log('首次启动，已将网页登录密码和 MCP 配置写入项目目录的 .env。');
  }
  if(!env.ADHUB_PASSWORD||env.ADHUB_PASSWORD.length<12)throw Error('请在 .env 中设置至少 12 位的 ADHUB_PASSWORD。');
  if(env.ADHUB_ORIGIN||env.ADHUB_FIRST_LOGIN!=='1')return null;
  const initial=readFileSync(file,'utf8');
  return site=>{
    if(!site||webSettings({ADHUB_ORIGIN:site}).origin!==site||readFileSync(file,'utf8')!==initial)
      throw Error('配置已发生变化，请重启后再登录。');
    const next=initial.replace(/^ADHUB_FIRST_LOGIN=1\r?\n/m,'').replace(/^ADHUB_ORIGIN=\r?$/m,()=> 'ADHUB_ORIGIN='+site);
    if(parseEnv(next).ADHUB_ORIGIN!==site)throw Error('请在 .env 中手动设置 ADHUB_ORIGIN。');
    const tmp=file+'.'+randomUUID();
    try{
      writeFileSync(tmp,next,{flag:'wx',mode:0o600,flush:true});
      renameSync(tmp,file);
    }finally{rmSync(tmp,{force:true})}
    env.ADHUB_ORIGIN=site;
    delete env.ADHUB_FIRST_LOGIN;
  };
}
const updateDir=join(root,'data/updates');
const repo='popowk/AdHub',api='https://api.github.com/repos/'+repo;
const base={version:meta.version,id:'base',sha:null};
const valid=h=>typeof h==='string'&&/^[a-f0-9]{64}$/.test(h);
const sem=v=>typeof v==='string'&&/^(0|[1-9]\d{0,5})(\.(0|[1-9]\d{0,5})){2}$/.test(v);
export const hotName=version=>'AdHub-Lite-'+version+'-hot.json';
const slot=id=>typeof id==='string'&&/^v[a-f0-9]{32}$/.test(id);
export const allowed=p=>p==='package.json'||/^(src\/[a-z0-9_-]+\.mjs|public\/[a-z0-9_-]+\.(js|css|html|svg))$/.test(p);
const required=['package.json','src/web.mjs','src/store.mjs','src/protocol.mjs','src/domain.mjs','public/index.html','public/app.js','public/style.css'];
const bootstrap=['runtime.mjs','server.mjs','mcp.mjs','app.js'];
const sum=bytes=>createHash('sha256').update(bytes).digest('hex');
const stateFile=d=>join(d,'active.json');
const fail=message=>{throw new UpdateError(message)};
export class UpdateError extends Error {}
function newer(v,old){
  if(!sem(v)||!sem(old))fail('版本格式错误');
  const a=v.split('.').map(Number),b=old.split('.').map(Number);
  return (a[0]-b[0]||a[1]-b[1]||a[2]-b[2])>0;
}
export function moduleAt(d,entry,file){
  if(entry.id!=='base'&&!slot(entry.id))fail('版本目录无效');
  return pathToFileURL(join(entry.id==='base'?root:join(d,entry.id),'src',file+'.mjs')).href;
}
function verifySlot(d,entry){
  if(entry?.id==='base')return base;
  if(!slot(entry?.id)||!valid(entry.sha)||!sem(entry.version)||!newer(entry.version,base.version))fail('热更新版本信息无效');
  const dir=join(d,entry.id);
  if(!lstatSync(dir).isDirectory())fail('无效的版本目录');
  const bytes=readFileSync(join(dir,'manifest.json'));
  if(sum(bytes)!==entry.integrity)fail('版本清单校验失败');
  const list=JSON.parse(bytes);
  if(!Array.isArray(list)||!required.every(p=>list.some(x=>x.path===p)))fail('版本文件不足');
  for(const {path,digest} of list){
    if(!allowed(path)||!lstatSync(join(dir,path)).isFile()||sum(readFileSync(join(dir,path)))!==digest)fail('本地运行文件校验失败');
  }
  return entry;
}
export function readState(d=updateDir){
  const empty={active:base,previous:null};
  if(!existsSync(stateFile(d)))return empty;
  let doc;
  try{
    doc=JSON.parse(readFileSync(stateFile(d)));
    if(doc.baseVersion!==base.version)return empty;
    const active=verifySlot(d,doc.active);
    let previous=null;
    if(doc.previous)try{previous=verifySlot(d,doc.previous)}catch{}
    return {active,previous};
  }catch{
    try{if(doc?.previous)return {active:verifySlot(d,doc.previous),previous:null,warning:'已切回上一个完整版本'}}catch{}
    return {...empty,warning:'更新文件异常，已使用基础版本'};
  }
}
function persist(d,next){
  mkdirSync(d,{recursive:true,mode:0o700});
  const tmp=join(d,randomUUID()+'.tmp');
  try{
    writeFileSync(tmp,JSON.stringify({...next,baseVersion:base.version}),{mode:0o600,flag:'wx',flush:true});
    renameSync(tmp,stateFile(d));
  }finally{rmSync(tmp,{force:true})}
}
// The four launch files are never overwritten by a live update.
export function launcherId(){
  return sum(JSON.stringify([meta.adhubRuntime,meta.engines.node,...bootstrap.map(p=>sum(readFileSync(join(root,p))))]));
}
const maxPackage=8*1024*1024;
export function verifyHotPackage(bytes,version,sha){
  if(!valid(sha)||bytes.length>maxPackage||sum(bytes)!==sha)fail('热更新包 SHA-256 校验失败');
  const doc=JSON.parse(bytes);
  if(!sem(version)||doc.format!==1||doc.name!=='adhub'||doc.channel!=='stable'||doc.version!==version||
     !valid(doc.launcher)||!Array.isArray(doc.files)||doc.files.length>100)fail('热更新包信息无效');
  const files=new Map();
  for(const {path,data} of doc.files){
    if(typeof path!=='string'||!allowed(path)||files.has(path)||typeof data!=='string')fail('热更新包包含不支持的文件');
    const body=Buffer.from(data,'base64');
    if(!body.length||body.length>1_000_000||body.toString('base64')!==data)fail('更新文件异常');
    files.set(path,body);
  }
  if(!required.every(p=>files.has(p)))fail('更新文件不足');
  const pkg=JSON.parse(files.get('package.json'));
  if(pkg.name!==meta.name||pkg.version!==version||!pkg.adhubLite||pkg.type!=='module')fail('热更新包与发布版本不一致');
  const compatible=doc.launcher===launcherId()&&pkg.adhubRuntime===meta.adhubRuntime&&pkg.engines?.node===meta.engines.node;
  return {version,sha,compatible,files};
}
async function download(request,url,max,asset=false){
  const signal=AbortSignal.timeout(35000);
  const opts={redirect:asset?'manual':'error',signal,headers:{'User-Agent':'AdHub/'+base.version}};
  let res=await request(url,opts);
  if(asset&&[301,302,303,307,308].includes(res.status)){
    const next=URL.parse(res.headers.get('location')||'');
    await res.body?.cancel();
    if(!next||next.protocol!=='https:'||next.username||next.password||next.port||
       !['release-assets.githubusercontent.com','objects.githubusercontent.com'].includes(next.hostname))
      fail('热更新下载地址异常');
    res=await request(next.href,{...opts,redirect:'error'});
  }
  if(!res.ok)fail('GitHub 返回 HTTP '+res.status+'，请稍后重试');
  const chunks=[];let n=0;
  for await(const chunk of res.body){
    n+=chunk.length;if(n>max)fail('更新文件过大');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
async function latest(request,current){
  const release=JSON.parse(await download(request,api+'/releases/latest',1024*1024));
  const tag=release.tag_name,version=tag?.slice(1);
  if(!sem(version)||tag!=='v'+version||release.draft!==false||release.prerelease!==false)fail('没有可用的稳定版本');
  const name=hotName(version),url='https://github.com/'+repo+'/releases/download/'+tag+'/'+name;
  const asset=release.assets?.find(a=>a.name===name&&a.state==='uploaded');
  const sha=asset?.digest?.slice(7);
  if(!asset||asset.browser_download_url!==url||!valid(sha)||asset.digest!=='sha256:'+sha||
     !Number.isSafeInteger(asset.size)||asset.size<=0||asset.size>maxPackage)fail('发布包或校验信息不完整');
  if(!newer(version,current))return {version,sha,compatible:true};
  const bytes=await download(request,url,asset.size,true);
  return verifyHotPackage(bytes,version,sha);
}
function stage(d,candidate){
  const id='v'+randomUUID().replaceAll('-',''),dir=join(d,id);
  mkdirSync(dir,{mode:0o700,recursive:true});
  try{
    for(const p of ['public','src'])mkdirSync(join(dir,p),{mode:0o700});
    const list=[];
    for(const [path,bytes] of candidate.files){
      writeFileSync(join(dir,path),bytes,{flag:'wx',mode:0o600});
      list.push({path,digest:sum(bytes)});
    }
    const manifest=JSON.stringify(list);
    writeFileSync(join(dir,'manifest.json'),manifest,{flag:'wx',mode:0o600});
    return verifySlot(d,{version:candidate.version,sha:candidate.sha,id,integrity:sum(manifest)});
  }catch(e){rmSync(dir,{recursive:true,force:true});throw e}
}

// prepare() opens and probes a candidate before the atomic pointer change.
// Asynchronous requests already in progress keep a reference to the old app.
export function createUpdater({dir=updateDir,request=fetch,prepare,busy=()=>false,disabled=false}){
  let state=readState(dir),candidate=null,checkedAt=null,running=false,app=null;
  const status=()=>({
    current:state.active.version,base:base.version,previous:state.previous?.version??null,
    warning:state.warning,checkedAt,running,disabled,
    latest:candidate?{version:candidate.version,sha:candidate.sha,compatible:candidate.compatible,
      newer:newer(candidate.version,state.active.version)}:null
  });
  async function replace(next,save){
    let fresh;
    try{
      fresh=await prepare(next.active,dir);
      if(fresh.version!==next.active.version||busy())fail('工作台正在处理任务或版本不匹配');
      fresh.start();
      if(save)persist(dir,next);
    }catch(e){fresh?.close();throw e}
    const old=app;
    app=fresh;state=next;
    old?.close();
  }
  async function start(){
    try{await replace(state,!!state.warning)}
    catch(e){
      if(state.active.id==='base')throw e;
      const backup=state.previous??base;
      try{await replace({active:backup,previous:null,warning:'更新版本启动失败，已回退'},true)}
      catch{await replace({active:base,previous:null,warning:'已恢复基础版本'},true)}
    }
  }
  async function action(op,expected){
    if(disabled)fail('管理员已停用在线更新');
    if(running)fail('已有更新操作进行中');
    running=true;
    let staged;
    try{
      if(op==='check'){
        candidate=null;
        candidate=await latest(request,state.active.version);checkedAt=new Date().toISOString();
      }else{
        if(op==='install'){
          if(!candidate?.files||!candidate.compatible||!newer(candidate.version,state.active.version)||expected!==candidate.sha)fail('请重新检查版本后再确认更新');
          staged=stage(dir,candidate);
        }else if(op!=='rollback'||!state.previous||expected!==state.previous.version)fail('无可回退版本');
        if(busy())fail('同步或授权正在进行，请完成后重试');
        const target=staged??verifySlot(dir,state.previous);
        await replace({active:target,previous:state.active},true);
        staged=null;
        // A check on an already installed version skips downloading the asset.
        if(candidate&&!candidate.files&&newer(candidate.version,state.active.version))candidate=null;
        try{
          for(const id of readdirSync(dir)){
            if(slot(id)&&id!==state.active.id&&id!==state.previous.id)rmSync(join(dir,id),{recursive:true,force:true});
          }
        }catch{}
      }
    }catch(e){
      if(staged)rmSync(join(dir,staged.id),{recursive:true,force:true});
      if(e instanceof UpdateError)throw e;
      fail(op==='check'?'无法获取版本，请检查 GitHub 连接':'更新未生效，已保留原版本。请检查网络、目录权限和版本兼容性');
    }finally{running=false}
    return status();
  }
  return {start,status,action,get app(){return app}};
}
