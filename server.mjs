import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { openStore, spaceOf, defaultDB } from './src/store.mjs';
import { BadInput, check, version, dayNow, pick } from './src/domain.mjs';
import { failure, rpc, protocolOf, supported, modern } from './src/protocol.mjs';
import { getReport } from './src/ocean.mjs';

const env=process.env;
const host=env.ADHUB_HOST||'127.0.0.1', port=Number(env.ADHUB_PORT||8787);
const password=env.ADHUB_PASSWORD||'', token=env.ADHUB_MCP_TOKEN||'';
const origin=env.ADHUB_ORIGIN?new URL(env.ADHUB_ORIGIN).origin:'';
const localHost=h=>['localhost','127.0.0.1','::1','[::1]'].includes(h);
if((!localHost(host)||(origin&&!localHost(new URL(origin).hostname)))&&(!origin||password.length<12))throw Error('非本机部署须设置 ADHUB_ORIGIN 和至少 12 位 ADHUB_PASSWORD');
if(token&&token.length<24)throw Error('ADHUB_MCP_TOKEN 至少 24 位');
if(password&&token===password)throw Error('MCP 令牌和网页登录密码不能相同');
const store=openStore();
const sessions=new Map(), attempts=new Map();
const types={html:'text/html',css:'text/css',js:'text/javascript',svg:'image/svg+xml'};
const assets=new Map(['index.html','app.js','view.js','import.js','style.css','icons.svg','mark.svg'].map(f=>[
  f==='index.html'?'/':'/'+f,[types[f.split('.').pop()],readFileSync(new URL('./public/'+f,import.meta.url))]
]));
const same=(a,b)=>Buffer.byteLength(a)===Buffer.byteLength(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
const keyOf=req=>req.headers.cookie?.match(/(?:^|; *)adhub=([a-f0-9]{64})(?:;|$)/)?.[1];
function loginOK(req){return !password || (sessions.get(keyOf(req))??0)>Date.now()}
function cookie(t,age){
  return 'adhub='+t+'; Path=/; HttpOnly; SameSite=Strict; Max-Age='+age+(origin.startsWith('https:')?'; Secure':'');
}
const apiTokens={local:env.ADHUB_LOCAL_TOKEN,ad:env.ADHUB_AD_TOKEN};
const server=createServer(async(req,res)=>{
  res.setHeader('Cache-Control','no-store');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('Content-Security-Policy',"default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  const send=(status,value)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(value===undefined?undefined:JSON.stringify(value))};
  const ok=value=>send(200,value);
  try{
    let uri;
    try {uri=new URL(req.url,'http://localhost')}catch{return send(400,{error:'请求地址无效'})}
    const path=uri.pathname;
    const allowed=origin?[origin]:['http://127.0.0.1:'+port,'http://localhost:'+port,'http://[::1]:'+port];
    if(!allowed.some(s=>new URL(s).host===req.headers.host) || (req.headers.origin&& !allowed.includes(req.headers.origin)))
      return send(403,{error:'来源未获准，请使用配置的访问地址'});
    const get=req.method==='GET',post=req.method==='POST',mcp=path==='/mcp';
    if(mcp){
      if(!token)return send(404,{error:'未启用远程 MCP'});
      if(!same(req.headers.authorization||'','Bearer '+token)){
        res.setHeader('WWW-Authenticate','Bearer');return send(401,{error:'MCP 令牌无效'});
      }
      if(!post){res.setHeader('Allow','POST');return send(405,{error:'POST only'})}
    }else if(get&&assets.has(path)){
      const [type,data]=assets.get(path);
      res.writeHead(200,{'Content-Type':type+'; charset=utf-8'});return res.end(data);
    }else if(!loginOK(req)&&path!=='/api/login')return send(401,{error:'请登录'});
    const q=Object.fromEntries(uri.searchParams);
    if(get){
      const space=spaceOf(q.space);
      if(path==='/api/info')return ok({version,today:dayNow(),live:store.catalog('live'),demo:store.catalog('demo'),
        hasPassword:!!password,remoteMcp:!!token,apiEnabled:{ad:!!apiTokens.ad,local:!!apiTokens.local},
        localSetup:localHost(host)?{node:process.execPath,path:fileURLToPath(new URL('./mcp.mjs',import.meta.url)),db:env.ADHUB_DB?defaultDB:null}:null});
      if(path==='/api/review')return ok(store.review(q));
      if(path==='/api/suggestions')return ok({...store.list(space,q.status,q.limit,q.offset),unread:store.list(space,'new',0).total,last:store.last(space)});
      if(path==='/api/batches')return ok(store.batches(space));
    }
    if(!post)return send(404,{error:'地址不存在'});
    if(req.headers['content-type']?.split(';')[0].trim()!=='application/json')return send(415,{error:'请提交 JSON'});
    const chunks=[];let bytes=0;
    for await(const buf of req){
      bytes+=buf.length;
      if(bytes>(path==='/api/import'?16:1)*1024*1024)return send(413,{error:'请求过大，请分批导入'});
      chunks.push(buf);
    }
    let body;
    try{body=JSON.parse(Buffer.concat(chunks).toString())}
    catch{return send(400,mcp?failure(null,-32700,'Parse error'):{error:'JSON 格式错误'})}
    if(mcp){
      const proto=req.headers['mcp-protocol-version'];
      if(proto&&!supported.includes(proto))return send(400,failure(body?.id??null,-32022,'Unsupported protocol version',{supported,requested:proto}));
      if((proto===modern||protocolOf(body)===modern)&&(proto!==protocolOf(body)||req.headers['mcp-method']!==body.method||
        (body.method==='tools/call'&&req.headers['mcp-name']!==body.params?.name)))
        return send(400,failure(body?.id??null,-32600,'MCP header mismatch'));
      const out=rpc(store,body,'http');
      return out===null?send(202):send(out.error?.code===-32600?400:200,out);
    }
    check(body&&typeof body==='object'&&!Array.isArray(body),'需要 JSON 对象');
    if(path==='/api/login'){
      const addr=req.socket.remoteAddress,ts=Date.now();
      const hits=(attempts.get(addr)||[]).filter(t=>t>ts-60000);
      if(hits.length>=10)return send(429,{error:'尝试过于频繁，请稍候'});
      if(typeof body.password!=='string'||!password||!same(body.password,password)){
        attempts.set(addr,[...hits,ts]);return send(401,{error:'密码错误'});
      }
      for(const [k,v] of sessions)if(v<=ts)sessions.delete(k);
      const s=randomBytes(32).toString('hex');
      sessions.set(s,ts+43200000);attempts.delete(addr);
      res.setHeader('Set-Cookie',cookie(s,43200));return ok({ok:true});
    }
    if(path==='/api/logout'){sessions.delete(keyOf(req));res.setHeader('Set-Cookie',cookie('',0));return ok({ok:true})}
    if(path==='/api/import')return ok(store.importRows(body.rows,body.crmOnly?'CRM':pick(body.source??'CSV',['CSV','XLSX'],'来源'),body.crmOnly===true));
    if(path==='/api/decision')return ok(store.decide(body));
    if(path==='/api/sync'){
      const rows=await getReport(body,apiTokens[body.platform]);
      const result=store.importRows(rows,body.platform==='ad'?'巨量营销 API':'本地推 API');
      return ok(result);
    }
    send(404,{error:'地址不存在'});
  }catch(e){
    if(e instanceof BadInput)return send(400,{error:e.message});
    console.error('AdHub request failed',e.code??e.name);
    send(500,{error:'服务暂不可用，请检查数据库或服务配置'});
  }
});
server.on('error',e=>{
  console.error(e.code==='EADDRINUSE'?'AdHub 端口已占用，请检查已启动的工作台或修改 ADHUB_PORT。':'AdHub 启动失败 '+e.code);
  store.close();
  process.exitCode=1;
});
server.listen(port,host,()=>{
  const address=origin||'http://'+(host==='::1'?'[::1]':host)+':'+port;
  console.log('AdHub '+version+'  '+address);
  if(process.platform==='darwin'&&process.argv.includes('--open')&&localHost(host)&&!origin){
    execFile('/usr/bin/open',[address],err=>{if(err)console.log('请在浏览器打开 '+address)});
  }
});
const stop=()=>{server.close(()=>{store.close();process.exit(0)});server.closeIdleConnections()};
process.on('SIGTERM',stop);process.on('SIGINT',stop);
