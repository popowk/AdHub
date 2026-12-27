// This bootstrap remains part of the base installation. Updated code is
// installed side by side with the previous runtime, never over local sources.
import { createHash, randomUUID } from 'node:crypto';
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
const updateDir=join(root,'data/updates');
const repo='popowk/AdHub',api='https://api.github.com/repos/'+repo;
const raw='https://raw.githubusercontent.com/'+repo+'/';
const base={version:meta.version,id:'base',sha:null};
const valid=h=>typeof h==='string'&&/^[a-f0-9]{40}$/.test(h);
const sem=v=>typeof v==='string'&&/^(0|[1-9]\d{0,5})(\.(0|[1-9]\d{0,5})){2}$/.test(v);
const slot=id=>typeof id==='string'&&/^v[a-f0-9]{32}$/.test(id);
const allowed=p=>p==='package.json'||/^(src\/[a-z0-9_-]+\.mjs|public\/[a-z0-9_-]+\.(js|css|html|svg))$/.test(p);
const required=['package.json','src/web.mjs','src/store.mjs','src/protocol.mjs','src/domain.mjs','public/index.html','public/app.js','public/style.css'];
const bootstrap=['runtime.mjs','server.mjs','mcp.mjs','app.js'];
const hash=bytes=>createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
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
async function download(request,url,max=1024*1024){
  const res=await request(url,{redirect:'error',signal:AbortSignal.timeout(20000),headers:{'User-Agent':'AdHub/'+base.version}});
  if(!res.ok)fail('GitHub 返回 HTTP '+res.status+'，请稍后重试');
  const chunks=[];let n=0;
  for await(const chunk of res.body){
    n+=chunk.length;if(n>max)fail('更新文件过大');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
async function latest(request){
  const get=async suffix=>JSON.parse(await download(request,api+suffix));
  const {workflow_runs:runs}=await get('/actions/runs?branch=main&event=push&status=success&per_page=30');
  const run=runs?.find(r=>r.path==='.github/workflows/check.yml'),sha=run?.head_sha;
  if(!valid(sha)||run.head_branch!=='main'||run.event!=='push'||run.conclusion!=='success'||run.head_repository?.full_name!==repo)
    fail('暂无通过测试的主分支版本');
  const {tree,truncated}=await get('/git/trees/'+sha+'?recursive=1');
  if(truncated||!Array.isArray(tree))fail('无法读取完整版本清单');
  const files=tree.filter(x=>allowed(x.path)||bootstrap.includes(x.path));
  if(files.length>100||files.reduce((n,f)=>n+f.size,0)>5_000_000||
     !required.every(p=>files.some(f=>f.path===p))||
     files.some(f=>f.type!=='blob'||f.mode!=='100644'||!valid(f.sha)||!Number.isSafeInteger(f.size)||f.size<0||f.size>1_000_000))
    fail('新版本包含不支持的文件，请完整安装');
  async function fetchFile(f){
    const data=await download(request,raw+sha+'/'+f.path,f.size);
    if(data.length!==f.size||hash(data)!==f.sha)fail('下载内容与 GitHub 提交不一致，已取消更新');
    return data;
  }
  const info=JSON.parse(await fetchFile(files.find(f=>f.path==='package.json')));
  if(info.name!=='adhub'||!sem(info.version))fail('不是有效的 AdHub 版本');
  const compatible=info.adhubRuntime===meta.adhubRuntime&&info.engines?.node===meta.engines.node&&
    bootstrap.every(p=>hash(readFileSync(join(root,p)))===files.find(f=>f.path===p)?.sha);
  return {version:info.version,sha,compatible,fetchFile,files:files.filter(f=>allowed(f.path))};
}
async function stage(d,candidate){
  const id='v'+randomUUID().replaceAll('-',''),dir=join(d,id);
  mkdirSync(dir,{mode:0o700,recursive:true});
  try{
    for(const p of ['public','src'])mkdirSync(join(dir,p),{mode:0o700});
    const list=[];
    for(let i=0;i<candidate.files.length;i+=5){
      const group=candidate.files.slice(i,i+5);
      const bytes=await Promise.all(group.map(candidate.fetchFile));
      for(const [j,{path}] of group.entries()){
        writeFileSync(join(dir,path),bytes[j],{flag:'wx',mode:0o600});
        list.push({path,digest:sum(bytes[j])});
      }
    }
    const manifest=JSON.stringify(list);
    writeFileSync(join(dir,'manifest.json'),manifest,{mode:0o600});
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
        candidate=await latest(request);checkedAt=new Date().toISOString();
      }else{
        if(op==='install'){
          if(!candidate||!candidate.compatible||!newer(candidate.version,state.active.version)||expected!==candidate.sha)fail('请重新检查版本后再确认更新');
          staged=await stage(dir,candidate);
        }else if(op!=='rollback'||!state.previous||expected!==state.previous.version)fail('无可回退版本');
        if(busy())fail('同步或授权正在进行，请完成后重试');
        const target=staged??verifySlot(dir,state.previous);
        await replace({active:target,previous:state.active},true);
        staged=null;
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
