import {Agent,request} from 'node:https'
import {connect} from 'node:tls'
import {check} from './domain.mjs'
import {pack,unpack,keyFile} from './vault.mjs'

const host='api.openai.com'
export async function sendAnalysis(socket,key,{rows,model,subscription}){
 const agent=new Agent({keepAlive:false,maxSockets:1})
 let connected=false
 agent.createConnection=()=>{
  if(connected)throw Error('duplicate')
  connected=true
  return connect({socket,servername:host,rejectUnauthorized:true,ALPNProtocols:['http/1.1']})
 }
 const input=subscription?'你是广告投放分析师。仅根据以下匿名数字，用中文为已结束周期写报告。days=自然日数；importOnly 是仅手工导入的账户数；非零时须说明仅分析已入库的值，不能证明上游完整性。totals 为全部账户按平台的 [平台、账户数、消耗分、展示、点击]；sample 仅为消耗最高的至多20个账户，[编号、平台、消耗分、展示、点击、平台转化或留资]。平台0=本地推，1=巨量营销。不要跨账户合计转化数、比较不同口径的转化成本或把样本说成全部。不要臆测原因、趋势或更改预算；金额转元。只输出 JSON 对象 {"summary":"有实际数字的总结","actions":["建议或复核事项"]}，至多4条。'+JSON.stringify(subscription):'你是投放分析师。每行按 1 开始编号，列为消耗分、展示、点击、转化。每条建议对应单个计划，不使用行号描述，不合并计划。用实际指标分析效率，不推测原因，不自动调价。中文，金额转元。仅输出 JSON 数组，最多 3 条，格式 [{"index":正整数,"title":"标题","evidence":"数字依据","action":"建议","verify":"复核方式"}]。'+JSON.stringify(rows)
 try{
  const res=await new Promise((resolve,reject)=>{
   const req=request({hostname:host,path:'/v1/responses',method:'POST',agent,signal:AbortSignal.timeout(90000),
    headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'}},resolve)
   req.on('error',reject)
   req.end(JSON.stringify({model,store:false,max_output_tokens:1600,input}))
  })
  if(res.statusCode!==200){res.destroy();return {error:'OpenAI 返回 HTTP '+res.statusCode+'，未重试'}}
  res.setEncoding('utf8')
  let raw=''
  for await(const chunk of res){raw+=chunk;if(raw.length>1048576)throw Error('size')}
  const data=JSON.parse(raw),u=data.usage
  const usage=Number.isSafeInteger(u?.input_tokens)&&Number.isSafeInteger(u?.output_tokens)?{input:u.input_tokens,output:u.output_tokens,cached:Number.isSafeInteger(u.input_tokens_details?.cached_tokens)?u.input_tokens_details.cached_tokens:null,model}:null
  try{
   if(data.status!=='completed')throw Error('incomplete')
   const text=data.output.flatMap(o=>o.content||[]).filter(o=>o.type==='output_text').map(o=>o.text).join('')
   const ideas=JSON.parse(text.replace(/^\s*```(?:json)?|```\s*$/g,''))
   return subscription?{usage,report:ideas}:{usage,ideas}
  }catch{return {usage,error:'分析未完成或格式异常，未重试'}}
 }finally{agent.destroy()}
}

export function serverAnalysis(ai,proxy,path,send=sendAnalysis){
 const vault=keyFile(path,'.ai-server-key')
 let running=false,closed=false,timer
 const status=()=>({serverKey:!!ai.credential(),serverProxy:!!ai.route()})
 function manage({op,secret}){
  if(op==='remove')ai.credential(null)
  else if(op==='save'){
   check(typeof secret==='string'&&/^sk-[a-zA-Z0-9_-]{20,512}$/.test(secret),'请填写有效格式的服务端专用密钥')
   ai.credential(pack(vault(true),{secret}))
  }else check(op==='status','未知操作')
  return status()
 }
 async function tick(){
  if(closed||running)return
  running=true
  try{
   if(!ai.credential()||!ai.route())return
   const jobs=[...ai.server(null,{op:'queue'}).map(id=>[id,false]),...ai.subQueue().map(id=>[id,true])]
   for(const [owner,sub] of jobs){
    const current=id=>sub?ai.subCurrent(owner,id,task.lease):ai.current(owner,id)
    const finish=r=>sub?ai.subFinish(owner,{...r,lease:task.lease}):ai.server(owner,{op:'finish',...r})
    if(closed||!ai.credential()||!ai.route())break
    let task,socket,usage,stage='代理连接失败，未发送'
    try{
     task=sub?ai.subPoll(owner):ai.server(owner,{op:'poll'})
     if(!task.id)continue
     const version=proxy.version(),credential=ai.credential()
     socket=await proxy.dial()
     if(closed||!current(task.id))continue
     stage='配置已变更或无法解密，未发送'
     if(!version||version!==proxy.version()||credential!==ai.credential())throw Error('changed')
     const {secret}=unpack(vault(false),credential)
     if(sub&&!ai.subBeginSend(owner,task.id,task.lease))continue
     stage='OpenAI 请求结果未知，未重试'
     const result=await send(socket,secret,task)
     usage=result.usage
     if(sub&&usage&&!closed)ai.subUsage(owner,task.id,task.lease,usage) // an already-sent request can still be billed after pause
     stage='建议格式错误或日报已变化，未重试'
     if(!closed&&current(task.id))finish({id:task.id,...result})
    }catch{
     if(!closed&&task?.id&&current(task.id))finish({id:task.id,error:stage,usage})
    }finally{socket?.destroy()}
   }
  }finally{running=false}
 }
 const wake=()=>{tick().catch(()=>console.error('AdHub server analysis unavailable'))}
 return {manage,status,tick,wake,busy:()=>running,start(){if(!timer){timer=setInterval(wake,30000).unref();wake()}},close(){closed=true;clearInterval(timer)}}
}
