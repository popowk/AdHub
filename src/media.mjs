import { randomUUID } from 'node:crypto';
import { mkdir,open,unlink } from 'node:fs/promises';
import { dirname,join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { BadInput,check,num,word } from './domain.mjs';

export const videoLimit=512*1024*1024;
const folder=dbPath=>{
  check(dbPath&&dbPath!==':memory:','保存原片需要持久化数据库');
  return join(dirname(dbPath),'media');
};
function pathFor(dbPath,file){
  check(/^[0-9a-f-]{36}$/.test(file),'原片标识无效');
  return join(folder(dbPath),file);
}
function format(name,header){
  const ext=name.split('.').pop().toLowerCase();
  if(ext==='webm'&&header.length>=4&&header.readUInt32BE(0)===0x1a45dfa3)return 'video/webm';
  if(header.toString('ascii',4,8)==='ftyp'&&header.length>=12){
    if(ext==='mp4')return 'video/mp4';
    if(ext==='mov')return 'video/quicktime';
  }
  throw new BadInput('文件头与视频格式不符，请选择 MP4、MOV 或 WebM 原片');
}
export async function upload(studio,dbPath,req,q){
  const size=num(req.headers['content-length'],'原片大小',videoLimit);
  check(size>0,'原片为空');
  const revision=num(q.revision,'档案版本'),asset=studio.readAsset(q.space,q.id);
  check(asset.revision===revision,'档案已变化，请重新打开');
  let filename=q.name;
  if(req.headers['x-adhub-filename']){
    try{filename=decodeURIComponent(req.headers['x-adhub-filename'])}
    catch{throw new BadInput('文件名编码无效')}
  }
  const name=word(filename,200,'原片文件名');
  check(!/[\\/\r\n]/.test(name)&&/\.(mp4|mov|webm)$/i.test(name),'请选择 MP4、MOV 或 WebM 原片');
  await mkdir(folder(dbPath),{recursive:true,mode:0o700});
  const file=randomUUID(),path=pathFor(dbPath,file);
  const handle=await open(path,'wx',0o600);
  try{
    let count=0,header=Buffer.alloc(0);
    try{
      for await(const part of req){
        count+=part.length;check(count<=size,'原片大小不符');
        if(header.length<64)header=Buffer.concat([header,part.subarray(0,64-header.length)]);
        await handle.writeFile(part);
      }
      check(count===size,'原片上传中断，请重试');
    }finally{await handle.close()}
    const mime=format(name,header);
    return studio.attach({...q,revision},{file,size,name,mime});
  }catch(err){
    await unlink(path).catch(()=>{});
    throw err;
  }
}
export function byteRange(value,size){
  if(!value)return {start:0,end:size-1};
  const m=/^bytes=(\d*)-(\d*)$/.exec(value);
  if(!m||(!m[1]&&!m[2]))return null;
  const start=m[1]?Number(m[1]):Math.max(0,size-Number(m[2]));
  const end=m[1]&&m[2]?Math.min(size-1,Number(m[2])):size-1;
  return start<=end&&start<size?{start,end}:null;
}
export async function serve(studio,dbPath,req,res,q){
  const {file,mime,size,id}=studio.media(q.space,q.mediaId);
  const handle=await open(pathFor(dbPath,file),'r').catch(()=>{throw new BadInput('找不到原片，请核对数据目录')});
  try{
    check((await handle.stat()).size===size,'原片大小异常，请核对备份');
    res.setHeader('Accept-Ranges','bytes');
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    const range=byteRange(req.headers.range,size);
    if(!range){
      res.writeHead(416,{'Content-Range':'bytes */'+size});return res.end();
    }
    const {start,end}=range;
    if(req.headers.range)res.setHeader('Content-Range',`bytes ${start}-${end}/${size}`);
    const ext=mime==='video/quicktime'?'mov':mime.split('/')[1];
    if(q.download==='1')res.setHeader('Content-Disposition',`attachment; filename="AdHub-${id}.${ext}"`);
    res.writeHead(req.headers.range?206:200,{'Content-Type':mime,'Content-Length':end-start+1});
    if(req.method==='HEAD')return res.end();
    await pipeline(handle.createReadStream({start,end,autoClose:false}),res);
  }finally{await handle.close()}
}
export async function remove(studio,dbPath,body){
  const file=studio.detach(body);
  try{await unlink(pathFor(dbPath,file))}
  catch(err){
    if(err.code!=='ENOENT')return {warning:'已移除记录，但原片未能从数据目录删除，请检查磁盘权限。'};
  }
  return {removed:true};
}
