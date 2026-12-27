// The upstream Ocean Engine client is separate from AdHub's own /mcp server.
// Only the report adapter can choose a tool. No free-form RPC or shell commands.
import {BadInput,check} from './domain.mjs';
import {parseAPI} from './ocean.mjs';

const tools=new Map([
  ['oauth2/advertiser/get/',['oauth2_advertiser_get','oauth_advertiser_get']],
  ['customer_center/account/list/',['customer_center_account_list_v3']],
  ['report/custom/config/get/',['report_custom_config_get_v3']],
  ['report/custom/get/',['report_custom_get_v3']],
  ['local/life/advertiser/list/',['local_life_advertiser_list_v3']],
  ...['promotion','material','audience'].map(k=>['local/report/'+k+'/get/',['local_report_'+k+'_get_v3']])
]);
const hosts=['open.oceanengine.com','api.oceanengine.com','ad.oceanengine.com','mcp.oceanengine.com'];
const record=o=>!!o&&typeof o==='object'&&!Array.isArray(o);
export function parseConnection(input){
  check(typeof input==='string'&&input.trim()&&input.length<=24576,'请粘贴巨量官方提供的单个 MCP 配置');
  let item;
  try{item=input.trim().startsWith('https://')?{url:input.trim()}:JSON.parse(input)}
  catch{throw new BadInput('连接配置格式有误，请复制完整的 JSON 或 HTTPS 服务地址')}
  if(record(item?.mcpServers)){
    const entries=Object.values(item.mcpServers);
    check(entries.length===1,'一次仅粘贴一个巨量 MCP 服务');
    item=entries[0];
  }
  check(record(item)&&!('command' in item)&&!('args' in item)&&!('env' in item),'仅支持巨量官方远程 HTTP 服务');
  const raw=item.url??item.serverUrl??item.server_url;
  const url=typeof raw==='string'&&URL.parse(raw);
  check(url&&url.protocol==='https:'&&!url.port&&!url.username&&!url.password&&!url.hash&&
    hosts.includes(url.hostname)&&/(?:^|[/_-])mcp(?:$|[/_-])/i.test(url.pathname),
    '请使用巨量官方配置中的 HTTPS MCP 服务地址，仅支持巨量官方域名');
  check(!(url.origin==='https://open.oceanengine.com'&&/^\/mcp\/?$/.test(url.pathname)&&
    (!url.search||[...url.searchParams.keys()].every(k=>k==='app_id'))&&!item.headers),
    '这是授权页面，请在登录授权后复制客户端配置');
  const supplied=item.headers??{};
  check(record(supplied),'请检查巨量配置中的请求头');
  const headers={};
  for(const [k,v] of Object.entries(supplied)){
    if(/^(content-type|accept)$/i.test(k))continue;
    check(/^(?:authorization|(?:x[-_])?(?:mcp[-_])?(?:api[-_]?key|access[-_]?token|token|app[-_]?id))$/i.test(k)&&
      typeof v==='string'&&/^[\x20-\x7e]{1,8192}$/.test(v)&&v.trim()&&!v.includes('$'+'{')&&
      !Object.hasOwn(headers,k.toLowerCase()),'配置包含不支持的请求头或未替换的凭证');
    headers[k.toLowerCase()]=v;
  }
  return {url:url.href,headers};
}

const responseError='巨量 MCP 未返回可用数据，请检查授权账户、报表权限和配置';
function matchMessage(raw,id){
  const reply=parseAPI(raw);
  if(reply?.id!==id)return;
  check(reply.jsonrpc==='2.0'&&!reply.error&&record(reply.result),responseError);
  return reply.result;
}
async function readMessage(res,id){
  const stream=res.headers.get('content-type')?.toLowerCase().startsWith('text/event-stream');
  check(res.body,responseError);
  const decoder=new TextDecoder();
  let buffer='',size=0;
  const event=frame=>frame.split(/\r?\n/).filter(x=>x.startsWith('data:')).map(x=>x.slice(5).trimStart()).join('\n');
  for await(const chunk of res.body){
    size+=chunk.length;
    check(size<=8*1024*1024,'巨量单次响应过大，请缩短日期范围');
    buffer+=decoder.decode(chunk,{stream:true});
    if(!stream)continue;
    const frames=buffer.split(/\r?\n\r?\n/);
    buffer=frames.pop();
    for(const frame of frames){
      const data=event(frame),result=data&&matchMessage(data,id);
      if(result)return result;
    }
  }
  buffer+=decoder.decode();
  const data=stream?event(buffer):buffer;
  const result=data&&matchMessage(data,id);
  check(result,responseError);
  return result;
}
function argumentsFor(params,schema){
  const properties=schema?.properties??{},keys=Object.keys(properties);
  if(keys.length===1&&['params','query','request','parameters'].includes(keys[0])){
    const k=keys[0],inner=properties[k];
    return {[k]:inner?.type==='string'?JSON.stringify(params):argumentsFor(params,inner)};
  }
  return Object.fromEntries(Object.entries(params).map(([k,value])=>{
    const type=properties[k]?.type;
    if((type==='integer'||type==='number')&&typeof value==='string'&&/^[1-9]\d{0,24}$/.test(value))
      return [k,JSON.rawJSON(value)];
    if(type==='string'&&typeof value!=='string')return [k,typeof value==='object'?JSON.stringify(value):String(value)];
    return [k,value];
  }));
}
function output(result){
  check(!result.isError,responseError);
  let body=result.structuredContent;
  if(body==null){
    const parts=result.content?.filter(v=>v?.type==='text'&&typeof v.text==='string');
    check(parts?.length,responseError);
    body=parts.map(v=>v.text).join('');
  }
  if(typeof body==='string')body=parseAPI(body.replace(/^ *\x60{3}(?:json)?\s*|\s*\x60{3}\s*$/gi,''));
  check(record(body)&&(!('code' in body)||body.code===0||body.code==='0'),responseError);
  const value=body.data??body;
  check(record(value),responseError);
  return value;
}
const protocols=['2025-06-18','2025-11-25','2025-03-26'];
export async function oceanClient(config,request=fetch){
  const {url,headers}=config,available=new Map();
  let session='',version='',counter=0,closed=false;
  const header=()=>({...headers,'content-type':'application/json',accept:'application/json, text/event-stream',
    ...(session?{'mcp-session-id':session}:{}),...(version?{'mcp-protocol-version':version}:{})});
  async function send(method,params,notify=false){
    const id=notify?undefined:++counter;
    try{
      check(!closed,responseError);
      const res=await request(url,{method:'POST',redirect:'error',credentials:'omit',signal:AbortSignal.timeout(20000),
        headers:header(),body:JSON.stringify({jsonrpc:'2.0',id,method,params})});
      if(!res.ok||notify)await res.body?.cancel();
      check(res.ok,'巨量 MCP 连接失败（HTTP '+Number(res.status)+'），请检查服务地址和授权');
      if(notify)return;
      if(method==='initialize'){
        session=res.headers.get('mcp-session-id')||'';
        check(!session||/^[!-~]{1,512}$/.test(session),responseError);
      }
      return await readMessage(res,id);
    }catch(e){
      if(e instanceof BadInput)throw e;
      throw new BadInput('巨量 MCP 连接超时或响应格式异常，请检查官方配置');
    }
  }
  async function close(){
    if(closed)return;
    closed=true;
    if(session)try{
      const res=await request(url,{method:'DELETE',headers:header(),redirect:'error',credentials:'omit',signal:AbortSignal.timeout(2500)});
      await res.body?.cancel();
    }catch{}
  }
  const find=path=>tools.get(path)?.find(name=>available.has(name));
  const supports=()=>({
    ad:!!find('report/custom/get/'),
    local:!!(find('local/report/promotion/get/')||find('local/report/material/get/')),
    localPlan:!!find('local/report/promotion/get/'),localMaterial:!!find('local/report/material/get/'),
    accounts:!!find('oauth2/advertiser/get/')
  });
  async function read(path,params){
    const name=find(path);
    check(name,'巨量 MCP 未开放此项读取工具，请改用开放平台授权或文件导入');
    try{
      return output(await send('tools/call',{name,arguments:argumentsFor(params,available.get(name))}));
    }catch(e){
      if(e instanceof BadInput)throw e;
      throw new BadInput(responseError);
    }
  }
  try{
    const result=await send('initialize',{protocolVersion:protocols[0],capabilities:{},clientInfo:{name:'AdHub',version:'1.0.0'}});
    check(protocols.includes(result.protocolVersion),'巨量服务使用了不支持的 MCP 版本');
    version=result.protocolVersion;
    await send('notifications/initialized',{},true);
    let cursor;
    for(let i=0;i<10;i++){
      const page=await send('tools/list',cursor?{cursor}:{});
      check(Array.isArray(page.tools),responseError);
      for(const tool of page.tools)if(typeof tool?.name==='string')available.set(tool.name,tool.inputSchema);
      cursor=page.nextCursor;
      if(!cursor)break;
      check(i<9&&typeof cursor==='string'&&cursor.length<=2048,'巨量工具目录过长或分页异常');
    }
    return {read,close,supports:supports()};
  }catch(e){await close();throw e}
}
