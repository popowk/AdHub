import {randomBytes, scrypt, scryptSync, timingSafeEqual} from 'node:crypto';
import {promisify} from 'node:util';
import {check} from './domain.mjs';

const derive=promisify(scrypt);
const params={N:32768,r:8,p:3,maxmem:64*1024*1024};
const equal=(a,b)=>a.length===b.length&&timingSafeEqual(a,b);
const format=/^scrypt1(?:-wide)?:([0-9a-f]{32}):([0-9a-f]{64}):([0-9a-f]{32}):([0-9a-f]{64})$/;
const hex=s=>Buffer.from(s,'hex');
async function verifier(password){
  const salt=randomBytes(16);
  const hash=await derive(password,salt,32,params);
  return salt.toString('hex')+':'+hash.toString('hex');
}

// The service account has read-only access to .env. Keep the web credential in
// SQLite, independently salted from the marker for an admin reset via .env.
export function webPassword(store,bootstrap,token){
  let raw=store.readWebPassword();
  let saved=raw===undefined?null:format.exec(raw);
  const invalid=raw!==undefined&&!saved;
  // Only a deliberate replacement of the configured password enables recovery.
  // Clearing the variable or corrupting the record must never disable the login.
  if(saved&&bootstrap.length>=12&&!equal(scryptSync(bootstrap,hex(saved[1]),32,params),hex(saved[2])))saved=null;

  async function matches(value){
    if(invalid||typeof value!=='string'||!value||!value.isWellFormed())return false;
    const entry=saved;
    if(!entry)return !!bootstrap&&equal(Buffer.from(value),Buffer.from(bootstrap));
    const key=await derive(value,hex(entry[3]),32,params);
    return saved===entry&&equal(key,hex(entry[4]));
  }
  function commit(value){
    check(store.replaceWebPassword(raw,value),'密码已发生变化，请刷新后重新登录');
    raw=value;
    saved=value===undefined?null:format.exec(value);
  }
  function loggedIn(){
    // Consume a reset only after the administrator has used the new password.
    if(raw!==undefined&&!saved&&!invalid)commit(undefined);
  }
  async function change({currentPassword,newPassword,confirmPassword},stillSignedIn){
    check(typeof newPassword==='string'&&newPassword.isWellFormed()&&newPassword.trim()&&
      !/[\x00-\x1f\x7f]/.test(newPassword),'新密码不能为空、全为空格或包含控制字符');
    check(newPassword===confirmPassword,'两次输入的新密码不一致');
    check(newPassword!==currentPassword,'新密码不能与当前密码相同');
    check(newPassword!==token&&newPassword!==bootstrap,'请换用独立的新密码，不能使用初始密码或 MCP 令牌');
    check(bootstrap.length>=12,'请先为服务配置至少 12 位的初始密码');
    const marker=saved?saved[1]+':'+saved[2]:await verifier(bootstrap);
    const next=await verifier(newPassword);
    check(stillSignedIn(),'登录已失效，请重新登录');
    // 0.5.2 rejects login inputs over 512 UTF-16 units before verifying them.
    // Tag only those records so a rollback cannot lock the user out.
    const scheme=newPassword.length>512?'scrypt1-wide':'scrypt1';
    commit(scheme+':'+marker+':'+next);
  }
  return {matches,loggedIn,change,get enabled(){return !!bootstrap||raw!==undefined},get changed(){return raw!==undefined},
    get requiresWideInput(){return raw?.startsWith('scrypt1-wide:')===true}};
}
