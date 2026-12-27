import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { createUpdater, moduleAt, root, launchSettings, webSettings } from './runtime.mjs';

const {dbPath,updateDir}=launchSettings();
const {host,port,origin,address}=webSettings();
const shared={host,port,origin,address,dbPath,mcpPath:join(root,'mcp.mjs'),sessions:new Map(),attempts:new Map(),states:new Map()};
let inflight=0;
const updates=createUpdater({
  dir:updateDir,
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
  console.log('AdHub '+updates.app.version+'  '+address+'  ·  Node '+process.versions.node+'  ·  监听 '+host+':'+port);
  if(process.send&&process.connected)process.send('ready');
  if(process.platform==='darwin'&&process.argv.includes('--open')&&!origin){
    execFile('/usr/bin/open',[address],err=>{if(err)console.log('请在浏览器打开 '+address)});
  }
});
let closing=false;
const stop=()=>{
  if(closing)return;
  closing=true;
  server.close(()=>{updates.app.close();process.exit(0)});
  server.closeIdleConnections();
};
process.on('SIGTERM',stop);process.on('SIGINT',stop);
