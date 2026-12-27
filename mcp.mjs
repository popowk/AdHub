import { createInterface } from 'node:readline';
import { openStore } from './src/store.mjs';
import { rpc, failure } from './src/protocol.mjs';

const db=openStore();
const input=createInterface({input:process.stdin,crlfDelay:Infinity});
for await (const line of input){
  if(!line.trim())continue;
  let response;
  try { response=rpc(db,JSON.parse(line)) }
  catch(e){response=failure(null,e instanceof SyntaxError?-32700:-32603,'Invalid MCP request')}
  if(response)process.stdout.write(JSON.stringify(response)+'\n');
}
db.close();
