import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { check, pick, BadInput, platforms } from './domain.mjs';
import { parseAPI } from './ocean.mjs';
import { readFileSync, writeFileSync } from 'node:fs';
import { oceanClient,parseConnection } from './ocean-mcp.mjs';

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
export function createAuth(store,{address,dbPath=':memory:',states=new Map(),env=process.env,request=fetch,clock=Date.now}){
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
  // Use a separate per-installation key. Password changes and app-secret rotation
  // must not turn a valid official connection into a new authorization prompt.
  let record=null,connecting=false,mcpProblem='',memoryKey;
  const upstream=store.readOceanMcp?.();
  function vault(create){
    if(dbPath===':memory:')return memoryKey??=randomBytes(32);
    const path=dbPath+'.ocean-key';
    if(create)try{writeFileSync(path,randomBytes(32),{flag:'wx',mode:0o600})}
    catch(e){if(e.code!=='EEXIST')throw e}
    const bytes=readFileSync(path);
    check(bytes.length===32,'巨量 MCP 密钥文件异常');
    return bytes;
  }
  if(upstream)try{
    const saved=unpack(vault(false),upstream);
    record={...saved,config:parseConnection(JSON.stringify(saved.config))};
  }catch{mcpProblem='无法解锁巨量 MCP 配置，请恢复数据目录中的密钥文件或重新连接'}
  const uses=k=>!!record?.platforms.includes(k)&&!fixed[k]&&secure;
  const source=()=>({
    stored:!!record||!!store.readOceanMcp?.(),problem:mcpProblem,connected:!!record,
    platforms:record?.platforms??[],supports:record?.supports??{},checked:record?.checked,
    ad:uses('ad'),local:uses('local')
  });
  async function changeSource(input,permitted=()=>true){
    check(secure,'请从 HTTPS 工作台连接巨量 MCP');
    check(!connecting,'正在验证巨量连接，请稍候');
    check(permitted(),'会话已过期或有同步任务正在运行，请稍后重试');
    if(input?.op==='disconnect'){
      store.saveOceanMcp(null);record=null;mcpProblem='';return source();
    }
    check(input?.op==='connect'||input?.op==='test','请选择连接操作');
    const testing=input.op==='test';
    check(!testing||record,'尚未连接巨量 MCP');
    const config=testing?record.config:parseConnection(input.config);
    const selected=testing?record.platforms:input.platforms;
    check(Array.isArray(selected)&&selected.length>=1&&selected.length<=2&&
      selected.every(v=>platforms.includes(v)&&!fixed[v])&&new Set(selected).size===selected.length,
      '请选择未配置固定令牌的平台');
    connecting=true;
    let client;
    try{
      client=await oceanClient(config,request);
      const {supports}=client;
      check(!selected.includes('ad')||supports.ad,'此连接没有巨量营销自定义报表工具，请核对官方授权');
      check(!selected.includes('local')||supports.local,'此连接没有本地推报表工具，请用桌面助手导入或配置本地推开放平台授权');
      check(permitted(),'会话已过期或有同步任务正在运行，请稍后重试');
      const value={config,platforms:selected,supports,checked:new Date(clock()).toISOString()};
      try{store.saveOceanMcp(pack(vault(true),value))}
      catch{throw new BadInput('巨量配置保存失败，请核对数据目录权限和密钥文件')}
      record=value;mcpProblem='';
      return source();
    }catch(e){
      if(testing)mcpProblem=message(e);
      throw e;
    }finally{await client?.close();connecting=false}
  }
  const active=()=>!!grant&&(grant.until>clock()||grant.refreshUntil>clock());
  const canUse=k=>!!fixed[k]||uses(k)||active();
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
    if(uses(platform))return oceanClient(record.config,request);
    try{await maintain()}catch(e){if(!grant||grant.until<=clock()+30000)throw e}
    check(grant&&grant.until>clock()+30000,problem||'请先完成巨量授权或设置平台凭证');
    return grant.access;
  }
  function unlink(){
    check(!flight,'凭证正在刷新，请稍后重试');
    store.saveGrant(null);grant=null;problem='';nextAttempt=0;states.clear();
  }
  return {begin,cookie,complete,token,unlink,status,canUse,maintain,source,changeSource,busy:()=>!!flight||connecting};
}
