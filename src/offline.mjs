// Keep the four Lite launcher files unchanged. Feed a server-staged file to the
// installed updater, including its normal version, manifest and rollback checks.
import {constants,openSync,closeSync,readSync,fstatSync,readdirSync,lstatSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const limit=8*1024*1024;
const match=/^AdHub-Lite-((?:0|[1-9]\d{0,5})(?:\.(?:0|[1-9]\d{0,5})){2})-hot\.json$/;
const newer=(a,b)=>a.localeCompare(b,'en',{numeric:true})>0;
const missing='未找到可读的离线包。请把完整的 -hot.json 文件上传至数据目录的 updates 文件夹，保留原文件名并授予运行用户读取权限。';

function list(dir,current){
  try{
    return readdirSync(dir,{withFileTypes:true}).filter(f=>f.isFile()).map(f=>match.exec(f.name)?.[1])
      .filter(v=>v&&newer(v,current)).sort((a,b)=>newer(a,b)?-1:1).slice(0,25);
  }catch(e){if(e.code==='ENOENT')return [];throw Error(missing)}
}
function readPackage(path){
  let fd;
  try{
    if(!lstatSync(path).isFile())throw Error();
    fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    const s=fstatSync(fd);
    if(!s.isFile()||!s.size||s.size>limit)throw Error();
    const bytes=Buffer.alloc(s.size);
    let offset=0;
    while(offset<s.size){
      const n=readSync(fd,bytes,offset,s.size-offset,null);
      if(!n)throw Error();
      offset+=n;
    }
    if(fstatSync(fd).size!==offset)throw Error();
    return bytes;
  }catch{throw Error(missing+' 文件须为 1 字节至 8 MB。')}
  finally{if(fd!==undefined)closeSync(fd)}
}

function selection(expected){
  const version=expected?.version,sha=typeof expected?.sha==='string'?expected.sha.trim().toLowerCase().replace(/^sha256:/,''):'';
  if(typeof version!=='string'||match.exec('AdHub-Lite-'+version+'-hot.json')?.[1]!==version)throw Error('请选择离线包版本');
  if(!/^[0-9a-f]{64}$/.test(sha))throw Error('请从正式发布页复制此离线包的完整 SHA-256 校验值');
  return {version,sha};
}

// This is an in-memory transport. Until check completes even an unexpected
// request fails locally. No URL, file path or package bytes come from the client.
async function checked(runtime,dir,{version,sha},options={}){
  const name=runtime.hotName(version),tag='v'+version;
  const url='https://github.com/popowk/AdHub/releases/download/'+tag+'/'+name;
  let bytes=readPackage(join(dir,name));
  const request=(input,init)=>{
    if(!bytes)return fetch(input,init);
    if(input==='https://api.github.com/repos/popowk/AdHub/releases/latest')
      return Response.json({tag_name:tag,draft:false,prerelease:false,assets:[
        {name,state:'uploaded',size:bytes.length,browser_download_url:url,digest:'sha256:'+sha}]});
    if(input===url)return new Response(bytes);
    throw Error('不支持的离线更新请求');
  };
  const driver=runtime.createUpdater({...options,dir,request});
  try{
    const {latest}=await driver.action('check');
    if(!latest.newer)throw Error('离线包必须高于当前运行版本');
    if(!latest.compatible)throw Error('启动器不兼容，请备份后使用完整包升级');
    return driver;
  }catch(e){
    if(/GitHub/.test(e.message))throw Error('离线包格式异常，请重新下载正式版 -hot.json 文件');
    throw e;
  }finally{bytes=null}
}

async function prepare(runtime,shared,driver,entry,dir){
  const {createWeb}=await import(runtime.moduleAt(dir,entry,'web'));
  return createWeb(shared,driver);
}

// Existing launchers hold their app reference until the next online swap.
// After a local swap forward that same reference to the newly active updater.
// Further swaps reuse this bridge, with a single live app and no wrapper chain.
export function offlineBridge(shared,updates){
  if(updates.offlineBridge)return {wrap:app=>app,action:updates.offlineBridge};
  let initial,active,inflight=0,switching=false,pending;
  const live=()=>active?.app??initial;
  const busy=()=>inflight>1||live().busy();
  const wrap=app=>{
    initial=app;
    return {
      get version(){return live().version},
      start:()=>app.start(),close:()=>live().close(),busy:()=>switching||live().busy(),
      async handle(req,res){
        inflight++;
        try{return await live().handle(req,res)}finally{inflight--}
      }
    };
  };
  async function action(op,expected,session){
    if(switching)throw Error('已有更新操作进行中');
    const primary=active||updates;
    if(!['offline-list','offline-check','offline-install'].includes(op)){
      pending=null;
      return primary.action(op,expected);
    }
    const status=primary.status();
    if(status.disabled||!shared.mcpPath)throw Error('管理员已停用更新');
    if(status.running)throw Error('已有更新操作进行中');
    const root=dirname(shared.mcpPath),dir=resolve(root,process.env.ADHUB_DATA_DIR||'data','updates');
    if(op==='offline-list')return {versions:list(dir,status.current)};
    const choice=selection(expected);
    const before=pending;
    pending=null;
    if(op==='offline-install'&&(!before||before.session!==session||before.version!==choice.version||
       before.sha!==choice.sha||before.current!==status.current||before.expires<Date.now()))throw Error('请重新核对离线包后再确认安装');
    switching=true;
    try{
      const runtime=await import(pathToFileURL(join(root,'runtime.mjs')));
      const driver=await checked(runtime,dir,choice,{busy,prepare:(entry,d)=>prepare(runtime,shared,driver,entry,d)});
      if(driver.status().current!==status.current)throw Error('磁盘版本已变化，请重启工作台后重试');
      if(op==='offline-check'){
        pending={...choice,session,current:status.current,expires:Date.now()+10*60000};
        return choice;
      }
      if(!session||!(shared.sessions.get(session)>Date.now()))throw Error('请重新登录');
      driver.offlineBridge=action;
      const old=live();
      const result=await driver.action('install',choice.sha);
      active=driver;
      initial=null;
      old.close();
      return result;
    }finally{switching=false}
  }
  return {wrap,action};
}

// One-time upgrade for older installations. Run from the stopped project's
// root as the service user. Probe the new web app without starting any timers.
export async function installStopped(root,version,sha){
  const runtime=await import(pathToFileURL(join(root,'runtime.mjs')));
  const {updateDir,dbPath}=runtime.launchSettings();
  if(process.env.ADHUB_DISABLE_UPDATES==='1')throw Error('管理员已停用更新');
  const shared={...runtime.webSettings(),dbPath,mcpPath:join(root,'mcp.mjs'),sessions:new Map(),attempts:new Map(),states:new Map()};
  const choice=selection({version,sha});
  const driver=await checked(runtime,updateDir,choice,{prepare:async(entry,d)=>{
    const app=await prepare(runtime,shared,driver,entry,d);
    return {version:app.version,start(){},close:()=>app.close()};
  }});
  try{return await driver.action('install',choice.sha)}
  finally{driver.app?.close()}
}

if(import.meta.main){
  const [mode,version,sha]=process.argv.slice(2);
  if(mode!=='--stopped')throw Error('请先停服备份，再在原项目目录执行 node /解压目录/AdHub/src/offline.mjs --stopped 版本号 SHA-256');
  const result=await installStopped(process.cwd(),version,sha);
  console.log('已离线切换 v'+result.previous+' → v'+result.current+'，请启动工作台并检查 /healthz。');
}
