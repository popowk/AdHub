import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { check, pick, BadInput, platforms } from './domain.mjs';
import { parseAPI } from './ocean.mjs';

const tokenURL='https://api.oceanengine.com/open_api/oauth2/';
const maxAge=600000;
const secretText=v=>typeof v==='string'&&v.length<=8192&&/^\S+$/.test(v);
const message=e=>e instanceof BadInput?e.message:'巨量授权连接失败，请稍后重试';
const random=()=>randomBytes(32).toString('hex');
function pack(key,record){
  const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);
  const bytes=Buffer.concat([cipher.update(JSON.stringify(record),'utf8'),cipher.final()]);
  return Buffer.concat([iv,cipher.getAuthTag(),bytes]).toString('base64');
}
function unpack(key,text){
  const b=Buffer.from(text,'base64');
  const cipher=createDecipheriv('aes-256-gcm',key,b.subarray(0,12));
  cipher.setAuthTag(b.subarray(12,28));
  return JSON.parse(Buffer.concat([cipher.update(b.subarray(28)),cipher.final()]).toString('utf8'));
}
export function createAuth(store,{address,states=new Map(),env=process.env,request=fetch,clock=Date.now}){
  const app=env.ADHUB_OCEAN_APP_ID||'',secret=env.ADHUB_OCEAN_SECRET||'';
  const fixed={ad:env.ADHUB_AD_TOKEN,local:env.ADHUB_LOCAL_TOKEN};
  const redirect=address+'/oauth/ocean/callback';
  const url=new URL(address);
  const secure=url.protocol==='https:'||['127.0.0.1','[::1]','localhost'].includes(url.hostname);
  const enabled=secure&&/^[1-9]\d{0,18}$/.test(app)&&secretText(secret);
  const key=enabled?hkdfSync('sha256',secret,app,'adhub:oauth:v1',32):null;
  let grant=null,problem='',flight=null,nextAttempt=0;
  const saved=store.readGrant();
  if(saved){
    try{grant=unpack(key,saved)}catch{problem='无法解锁原授权，请检查应用 ID 和密钥或重新授权'}
  }
  const active=()=>!!grant&&(grant.until>clock()||grant.refreshUntil>clock());
  const canUse=k=>!!fixed[k]||active();
  const status=()=>({
    configured:enabled,secure,redirect,linked:!!grant,stored:!!grant||!!store.readGrant(),
    problem:grant&&!active()?'授权已过期，请重新授权':problem,
    validUntil:grant?.until,refreshUntil:grant?.refreshUntil,accounts:grant?.accounts??[],
    fixed:{ad:!!fixed.ad,local:!!fixed.local}
  });
  function begin(){
    check(enabled,'请配置巨量应用 ID、密钥和回调地址');
    for(const [k,v] of states)if(v.expires<=clock())states.delete(k);
    check(states.size<24,'授权请求较多，请稍后再试');
    const state=random(),nonce=random();
    const consent=new URL('https://ad.oceanengine.com/openapi/audit/oauth.html');
    consent.searchParams.set('app_id',app);consent.searchParams.set('state',state);
    consent.searchParams.set('redirect_uri',redirect);
    if(env.ADHUB_OCEAN_SCOPE){
      check(/^\[\s*\d+(\s*,\s*\d+)*\s*\]$/.test(env.ADHUB_OCEAN_SCOPE),'授权范围应为数字数组');
      consent.searchParams.set('scope',env.ADHUB_OCEAN_SCOPE);
    }
    states.set(state,{nonce,expires:clock()+maxAge});
    return {nonce,url:consent.href};
  }
  function cookie(nonce){
    return 'adhub_oauth='+nonce+'; Path=/oauth/ocean/callback; HttpOnly; SameSite=Lax; Max-Age='+(nonce?600:0)+(url.protocol==='https:'?'; Secure':'');
  }
  async function exchange(kind,value){
    const isRefresh=kind==='refresh_token';
    // The API requires an integer app_id, which may exceed JS safe integer precision.
    const data={app_id:JSON.rawJSON(app),secret,[isRefresh?'refresh_token':'auth_code']:value};
    const response=await request(tokenURL+kind+'/',{method:'POST',redirect:'error',
      headers:{'Content-Type':'application/json'},body:JSON.stringify(data),signal:AbortSignal.timeout(15000)});
    check(response.ok,'授权服务 HTTP '+response.status+'，请核对应用配置');
    const result=parseAPI(await response.text()),v=result.data;
    check(Number(result.code)===0,'巨量授权返回错误 '+Number(result.code)+'，请重新授权或核对应用权限');
    check(secretText(v?.access_token)&&secretText(v?.refresh_token)&&
      Number.isSafeInteger(+v.expires_in)&&v.expires_in>0&&v.expires_in<=31536000&&
      Number.isSafeInteger(+v.refresh_token_expires_in)&&v.refresh_token_expires_in>0&&v.refresh_token_expires_in<=315360000,
      '授权响应缺少有效凭证或有效期');
    const ids=Array.isArray(v.advertiser_ids)?v.advertiser_ids:isRefresh?grant.accounts:[];
    const fresh={access:v.access_token,refresh:v.refresh_token,until:clock()+v.expires_in*1000,
      refreshUntil:clock()+v.refresh_token_expires_in*1000,accounts:[...new Set(ids.map(String).filter(x=>/^\d{1,25}$/.test(x)))].slice(0,500)};
    store.saveGrant(pack(key,fresh));
    grant=fresh;problem='';nextAttempt=0;
  }
  function run(kind,value){
    flight=exchange(kind,value).catch(e=>{
      nextAttempt=clock()+5*60000;problem=message(e);throw new BadInput(problem);
    }).finally(()=>{flight=null});
    return flight;
  }
  async function complete({auth_code,state},nonce){
    const pending=states.get(state);
    check(enabled&&pending&&pending.nonce===nonce&&pending.expires>clock(),'授权请求已过期或来源不符');
    states.delete(state);
    check(secretText(auth_code),'未收到授权码');
    if(flight)await flight.catch(()=>{});
    check(!flight,'已有授权请求正在处理');
    await run('access_token',auth_code);
    states.clear();
  }
  async function maintain(){
    if(flight)return flight;
    if(!grant||clock()<nextAttempt||grant.refreshUntil<=clock())return;
    if(grant.until-clock()>600000&&grant.refreshUntil-clock()>600000)return;
    await run('refresh_token',grant.refresh);
  }
  async function token(platform){
    pick(platform,platforms,'平台');
    if(fixed[platform])return fixed[platform];
    try{await maintain()}catch(e){if(!grant||grant.until<=clock()+30000)throw e}
    check(grant&&grant.until>clock()+30000,problem||'请先完成巨量授权或设置平台凭证');
    return grant.access;
  }
  function unlink(){
    check(!flight,'凭证正在刷新，请稍后重试');
    store.saveGrant(null);grant=null;problem='';nextAttempt=0;states.clear();
  }
  return {begin,cookie,complete,token,unlink,status,canUse,maintain,busy:()=>!!flight};
}
