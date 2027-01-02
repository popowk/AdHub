import {spawn} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import net from 'node:net'
import tls from 'node:tls'
import {lookup} from 'node:dns/promises'
import {once} from 'node:events'
import {setTimeout as sleep} from 'node:timers/promises'
import {check} from './domain.mjs'
import {pack,unpack,keyFile} from './vault.mjs'

const host='api.openai.com'
const blocked=new net.BlockList()
for(const cidr of ['0.0.0.0/8','10.0.0.0/8','100.64.0.0/10','127.0.0.0/8','169.254.0.0/16','172.16.0.0/12','192.0.0.0/24','192.0.2.0/24','192.168.0.0/16','198.18.0.0/15','198.51.100.0/24','203.0.113.0/24','224.0.0.0/3']){
 const [ip,n]=cidr.split('/');blocked.addSubnet(ip,+n)
}
const name=s=>/^[a-zA-Z0-9.-]{1,253}$/.test(s)
export function parseNode(link){
 check(typeof link==='string'&&link.length<4096,'请粘贴单条 VLESS 链接')
 const u=URL.parse(link.trim())
 check(u?.protocol==='vless:'&&name(u.hostname)&&u.port&&+u.port>0&&!u.password&&/^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(u.username),'请检查 VLESS 地址、端口和 UUID')
 const q=k=>u.searchParams.get(k)||''
 const network=q('type')||'tcp',security=q('security'),serverName=q('sni')||u.hostname
 check(['tcp','raw','ws','grpc','xhttp'].includes(network)&&['tls','reality'].includes(security),'仅支持 TLS 或 REALITY 的 TCP、WS、gRPC、XHTTP')
 check(!['1','true'].includes(q('allowInsecure'))&&(!q('encryption')||q('encryption')==='none')&&(!q('headerType')||q('headerType')==='none'),'不支持此加密或伪装参数，必须验证证书')
 check(name(serverName)&&(!q('host')||name(q('host')))&&!/[\r\n\0]/.test(link.trim()+q('path')+q('serviceName')),'节点参数无效')
 const flow=q('flow')
 check(!flow||flow==='xtls-rprx-vision'&&['tcp','raw'].includes(network),'不支持该流控')
 const streamSettings={network,security}
 if(security==='reality'){
  check(/^[A-Za-z0-9_-]{43}$/.test(q('pbk'))&&/^(?:[a-f0-9]{2}){0,8}$/i.test(q('sid')),'请检查 REALITY 公钥和 short ID')
  streamSettings.realitySettings={serverName,password:q('pbk'),shortId:q('sid'),fingerprint:q('fp')||'chrome'}
 }else streamSettings.tlsSettings={serverName,fingerprint:q('fp')||undefined,alpn:q('alpn')?q('alpn').split(','):undefined}
 if(network==='ws')streamSettings.wsSettings={path:q('path')||'/',host:q('host')||serverName}
 if(network==='grpc')streamSettings.grpcSettings={serviceName:q('serviceName'),multiMode:q('mode')==='multi'}
 if(network==='xhttp')streamSettings.xhttpSettings={host:q('host')||serverName,path:q('path')||'/',mode:q('mode')||'auto'}
 return {address:u.hostname,port:+u.port,id:u.username,flow,streamSettings}
}
export async function config(node,port,resolve=lookup){
 const {address,port:destination,id,flow,streamSettings}=node
 const ip=(await resolve(address,{family:4})).address
 check(net.isIPv4(ip)&&!blocked.check(ip),'节点需要公网 IPv4 地址')
 return {log:{loglevel:'none'},inbounds:[{listen:'127.0.0.1',port,protocol:'dokodemo-door',settings:{address:host,port:443,network:'tcp'}}],
 outbounds:[{protocol:'vless',settings:{address:ip,port:destination,id,flow,encryption:'none'},streamSettings}]}
}
async function open(node){
 const server=net.createServer()
 server.listen(0,'127.0.0.1');await once(server,'listening')
 const port=server.address().port
 let cfg
 try{cfg=await config(node,port)}finally{server.close()}
 const child=spawn('/usr/local/bin/adhub-xray',['run','-c','stdin:'],{stdio:['pipe','ignore','ignore'],timeout:110000})
 child.on('error',()=>{});child.stdin.on('error',()=>{});child.stdin.end(JSON.stringify(cfg))
 for(let i=0;i<40&&child.pid&&child.exitCode===null;i++){
  await sleep(50)
  const socket=net.connect(port,'127.0.0.1')
  try{await once(socket,'connect')}catch{socket.destroy();continue}
  socket.on('error',()=>{});socket.on('close',()=>child.kill())
  socket.setTimeout(95000,()=>socket.destroy())
  return socket
 }
 child.kill();throw Error('proxy')
}

// The server relays opaque TLS records for one claimed job. Only the Mac
// authenticates the OpenAI peer and supplies the Authorization header.
export function aiRoute(store,path,dial=open){
 const key=keyFile(path,'.ai-key'),sessions=new Map()
 let testing=false
 const state=()=>({enabled:!!store.ai.route()})
 const read=()=>unpack(key(false),store.ai.route())
 async function manage({op,link}){
  if(op==='status')return state()
  if(op==='remove'){store.ai.route(null);return state()}
  if(op==='save'){
   const node=parseNode(link)
   try{await config(node,1)}catch{check(false,'请检查节点域名或公网 IPv4 地址')}
   store.ai.route(pack(key(true),{node,version:randomUUID()}));return state()
  }
  check(op==='test'&&state().enabled,'尚未配置节点')
  check(!testing,"已有连接测试正在运行")
  testing=true
  let socket
  try{
   socket=await dial(read().node)
   const secure=tls.connect({socket,servername:host,rejectUnauthorized:true,signal:AbortSignal.timeout(9000)})
   await once(secure,'secureConnect');secure.destroy()
   return {verified:true}
  }catch{check(false,'连接未通过，请检查节点、SNI 和服务端 Xray')}
  finally{testing=false;socket?.destroy()}
 }
 async function exchange(owner,{id,data,seq}){
  check(store.ai.authorized(owner,id)&&typeof data==='string'&&data.length<=65536&&Number.isSafeInteger(seq),'分析任务无效')
  let s=sessions.get(id)
  if(!s){
   check(seq===0&&data.length&&sessions.size<4&&state().enabled,'代理会话无效')
   const route=read()
   check(store.ai.claimRoute(owner,id,route.version),'代理已变更，请重新发起')
   s={seq:0,bytes:0};sessions.set(id,s)
   const timer=s.timer=setTimeout(()=>{s.socket?.destroy();sessions.delete(id)},105000).unref()
   try{s.socket=await dial(route.node)}
   catch{clearTimeout(timer);sessions.delete(id);check(false,'无法启动专用代理')}
  }
  check(s.socket&&!s.busy&&s.seq===seq&&seq<160,'代理请求顺序错误')
  s.seq++;s.busy=true
  try{
   const sock=s.socket
   s.bytes+=data.length;check(s.bytes<=131072,'请求过大')
   if(data)sock.write(Buffer.from(data,'base64'))
   if(!sock.readableLength&&!sock.destroyed)await new Promise(resolve=>{
    const done=()=>{clearTimeout(timer);sock.off('readable',done);sock.off('close',done);resolve()}
    const timer=setTimeout(done,1800);sock.once('readable',done);sock.once('close',done)
   })
   const chunk=sock.read()
   return {data:chunk?.toString('base64')||'',end:sock.destroyed||sock.readableEnded}
  }finally{s.busy=false}
 }
 return {dial:()=>dial(read().node),manage,exchange,close:id=>{clearTimeout(sessions.get(id)?.timer);sessions.get(id)?.socket?.destroy();sessions.delete(id)},version:()=>state().enabled?read().version:null}
}
