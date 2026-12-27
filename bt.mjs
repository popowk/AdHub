// One-time setup for a native BaoTa Node project. Never run as part of startup.
import {execFileSync} from 'node:child_process';
import {randomBytes,randomUUID} from 'node:crypto';
import {chmodSync,chownSync,lstatSync,mkdirSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {parseEnv,isDeepStrictEqual} from 'node:util';
import {requireNode26,root,webSettings} from './runtime.mjs';

const config=join(root,'.env'),data=join(root,'data');
const stat=file=>lstatSync(file,{throwIfNoEntry:false});
const fail=message=>{throw Error(message)};
const secret=()=>randomBytes(24).toString('hex');
function panelUser(){
  if(process.getuid()!==0)return {uid:process.getuid(),gid:process.getgid()};
  const id=flag=>Number(execFileSync('id',[flag,'www'],{encoding:'utf8'}));
  return {uid:id('-u'),gid:id('-g')};
}
function check(user,env=process.env){
  execFileSync(process.execPath,['app.js','--check'],{cwd:root,...user,env,stdio:'inherit'});
}
function save(file,contents,user){
  writeFileSync(file,contents,{mode:0o600,flag:'wx',flush:true});
  if(process.getuid()===0){
    chownSync(file,0,user.gid);
    chmodSync(file,0o640);
  }
}

// Only move the explicitly named directory. Never combine two databases or
// silently start with an empty one. Keep all media, WAL and update files together.
function merge(source,user){
  if(!source||!stat(config)?.isFile())fail('请指定旧数据目录，并确认项目中已有 .env');
  const original=readFileSync(config,'utf8'),before=parseEnv(original),old=resolve(source);
  if(!before.ADHUB_DATA_DIR||resolve(root,before.ADHUB_DATA_DIR)!==old||before.ADHUB_DB)
    fail('旧目录与 .env 中的数据路径不一致，或使用了自定义数据库。已停止迁移。');
  if(stat(data))fail('项目内已有 data，请先核对两处数据。不会合并或覆盖已有数据库。');
  if(!stat(old)?.isDirectory()||!stat(join(old,'adhub.sqlite'))?.isFile())
    fail('未找到原数据目录或 adhub.sqlite，已停止迁移。');
  const next=original.replace(/^[ \t]*(?:export[ \t]+)?ADHUB_DATA_DIR[ \t]*=.*(?:\r?\n|$)/gm,'');
  delete before.ADHUB_DATA_DIR;
  if(!isDeepStrictEqual(parseEnv(next),before))fail('无法安全移除旧路径，请核对 .env。');
  const temp=config+'.'+randomUUID();
  try{
    save(temp,next,user);
    renameSync(old,data);
    try{
      // Probe the new location as the panel user before committing the change.
      check(user,{...process.env,ADHUB_DATA_DIR:data});
      renameSync(temp,config);
    }catch(error){renameSync(data,old);throw error}
  }finally{rmSync(temp,{force:true})}
  console.log('原数据库、原片和热更新文件已一并迁入 '+data);
}

function setup(){
  requireNode26();
  const [arg,source,...extra]=process.argv.slice(2);
  if(process.env.ADHUB_DB||process.env.ADHUB_DATA_DIR)fail('请先清除终端中覆盖数据路径的环境变量。');
  if(extra.length||source&&arg!=='--merge-data')fail('请提供一个访问地址，或使用 --merge-data 旧目录');
  const user=panelUser();
  if(arg==='--merge-data')return merge(source,user);
  const saved=stat(config);
  if(saved&&!saved.isFile())fail('.env 必须为普通文件');
  const origin=arg&&webSettings({ADHUB_ORIGIN:arg}).origin;
  if(saved){
    const env=parseEnv(readFileSync(config,'utf8'));
    if(env.ADHUB_DB||env.ADHUB_DATA_DIR&&resolve(root,env.ADHUB_DATA_DIR)!==data)
      fail('已保留原有数据路径。请先停服备份，再按宝塔迁移说明处理。');
    if(origin&&origin!==webSettings(env).origin)fail('访问地址与已有 .env 不同。请在原文件中修改。');
  }else if(!origin)fail('首次配置请填写访问地址，例如 node bt.mjs https://ads.example.com');
  if(!stat(data)){
    mkdirSync(data,{mode:0o700});
    if(process.getuid()===0)chownSync(data,user.uid,user.gid);
  }else if(!stat(data).isDirectory())fail('data 必须为项目内的普通目录');
  if(!saved)save(config,[
    'ADHUB_HOST=127.0.0.1','ADHUB_PORT=8787','ADHUB_ORIGIN='+origin,
    'ADHUB_PASSWORD='+secret(),'ADHUB_MCP_TOKEN='+secret(),''
  ].join('\n'),user);
  check(user);
  console.log((saved?'已保留原配置 ':'登录密码和 MCP 令牌已写入 ')+config);
}
try{setup()}catch(error){
  console.error('宝塔配置失败 · '+(error.code==='EXDEV'?'跨磁盘迁移请先停服并完整复制备份。':error.message));
  process.exitCode=1;
}
