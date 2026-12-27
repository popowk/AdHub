import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { createUpdater, moduleAt, root, dbPath } from './runtime.mjs';

const host=process.env.ADHUB_HOST||'127.0.0.1',port=Number(process.env.ADHUB_PORT||8787);
const origin=process.env.ADHUB_ORIGIN?new URL(process.env.ADHUB_ORIGIN).origin:'';
const address=origin||'http://'+(host==='::1'?'[::1]':host)+':'+port;
const shared={host,port,origin,address,dbPath,mcpPath:join(root,'mcp.mjs'),sessions:new Map(),attempts:new Map(),states:new Map()};
let inflight=0;
const updates=createUpdater({
  disabled:process.env.ADHUB_DISABLE_UPDATES==='1',
  busy:()=>inflight>1||updates.app?.busy(),
  prepare:async(entry,dir)=>{
    const {createWeb}=await import(moduleAt(dir,entry,'web'));
    return createWeb(shared,updates);
  }
});
await updates.start();
const server=createServer(async(req,res)=>{
  inflight++;
  try{await updates.app.handle(req,res)}
  catch{if(!res.headersSent)res.writeHead(500);res.end()}
  finally{inflight--}
});
server.on('error',e=>{
  console.error(e.code==='EADDRINUSE'?'AdHub 端口已占用，请检查已启动的工作台或修改 ADHUB_PORT。':'AdHub 启动失败 '+e.code);
  updates.app.close();
  process.exitCode=1;
});
server.listen(port,host,()=>{
  console.log('AdHub '+updates.app.version+'  '+address);
  if(process.platform==='darwin'&&process.argv.includes('--open')&&!origin){
    execFile('/usr/bin/open',[address],err=>{if(err)console.log('请在浏览器打开 '+address)});
  }
});
const stop=()=>{server.close(()=>{updates.app.close();process.exit(0)});server.closeIdleConnections()};
process.on('SIGTERM',stop);process.on('SIGINT',stop);
