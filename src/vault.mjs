import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {check} from './domain.mjs';

export function pack(key,record){
  const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);
  const bytes=Buffer.concat([cipher.update(JSON.stringify(record),'utf8'),cipher.final()]);
  return Buffer.concat([iv,cipher.getAuthTag(),bytes]).toString('base64');
}
export function unpack(key,text){
  const b=Buffer.from(text,'base64');
  const cipher=createDecipheriv('aes-256-gcm',key,b.subarray(0,12));
  cipher.setAuthTag(b.subarray(12,28));
  return JSON.parse(Buffer.concat([cipher.update(b.subarray(28)),cipher.final()]).toString('utf8'));
}

// Each integration keeps a distinct local key across restarts and password changes.
export function keyFile(dbPath,suffix){
  let memoryKey;
  return create=>{
    if(dbPath===':memory:')return memoryKey??=randomBytes(32);
    const path=dbPath+suffix;
    if(create)try{writeFileSync(path,randomBytes(32),{flag:'wx',mode:0o600})}
    catch(e){if(e.code!=='EEXIST')throw e}
    const bytes=readFileSync(path);
    check(bytes.length===32,'本机密钥文件异常');
    return bytes;
  };
}
