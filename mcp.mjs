import { createInterface } from 'node:readline';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { launchSettings, readState, moduleAt } from './runtime.mjs';

const {dbPath,updateDir}=launchSettings();

let runtime,last;
async function refresh(){
  const stamp=statSync(join(updateDir,'active.json'),{throwIfNoEntry:false,bigint:true});
  const marker=stamp?String(stamp.ino)+'/'+stamp.mtimeNs:'base';
  if(runtime&&marker===last)return;
  const {active}=readState(updateDir);
  const {openStore}=await import(moduleAt(updateDir,active,'store'));
  const {rpc,failure}=await import(moduleAt(updateDir,active,'protocol'));
  const before=runtime;
  runtime={db:openStore(dbPath),rpc,failure};
  before?.db.close();last=marker;
}
await refresh();
const input=createInterface({input:process.stdin,crlfDelay:Infinity});
for await(const line of input){
  if(!line.trim())continue;
  let response;
  try{
    await refresh();
    response=runtime.rpc(runtime.db,JSON.parse(line));
  }catch(e){response=runtime.failure(null,e instanceof SyntaxError?-32700:-32603,'Invalid MCP request')}
  if(response)process.stdout.write(JSON.stringify(response)+'\n');
}
runtime.db.close();
