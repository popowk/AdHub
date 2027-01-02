import {execFileSync} from 'node:child_process'
import {userInfo,homedir} from 'node:os'
import {mkdirSync,chmodSync,openSync,fchmodSync,writeSync,closeSync,constants} from 'node:fs'
import {tunnelAgent} from './openai-tunnel.mjs'
import {request} from 'node:https'
import {prices} from '../public/openai.js'
export async function analyze(rows,model,exchange){
 if(!Object.hasOwn(prices,model)||!Array.isArray(rows)||!rows.length||rows.length>20||!rows.every(r=>r.length===4&&r.every(Number.isFinite)))throw Error('参数错误')
 const service=process.argv[2]
 if(!/^openai-[a-z0-9-]{1,40}$/.test(service))throw Error('未配置钥匙串服务')
 const dir=homedir()+'/Library/Application Support/'+service
 mkdirSync(dir,{recursive:true,mode:0o700});chmodSync(dir,0o700)
 const fd=openSync(dir+'/usage.jsonl',constants.O_CREAT|constants.O_APPEND|constants.O_WRONLY|constants.O_NOFOLLOW,0o600)
 const rec={time:new Date().toISOString(),model,request_id:null,status:'unknown',usage:null,cost_usd:null}
 try{
 fchmodSync(fd,0o600)
 let key
 try{key=execFileSync('/usr/bin/security',['find-generic-password','-s',service,'-a',userInfo().username,'-w'],{encoding:'utf8',timeout:120000,stdio:['ignore','pipe','ignore']}).trim()}catch{rec.status='not_sent';throw Error('钥匙串不可用')}
 if(!key||/\s/.test(key))throw Error('密钥格式错误')
 const body=JSON.stringify({model,store:false,max_output_tokens:1600,input:'你是投放分析师。各行按1起始编号，列为消耗分、展示、点击、转化。一条建议只分析一个计划，index 指向该计划。不要在正文使用行号或合并多个计划。分析效率和数据缺口，不推测原因，不自动调价。仅输出JSON数组，最多3项，格式 [{"index":正整数,"title":"标题","evidence":"数字依据","action":"建议","verify":"复核方式"}]，中文，金额转元。'+JSON.stringify(rows)})
 let data
 try{data=await new Promise((resolve,reject)=>{
 const req=request('https://api.openai.com/v1/responses',{method:'POST',agent:exchange?tunnelAgent(exchange):false,headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},signal:AbortSignal.timeout(90000)},res=>{
 rec.request_id=res.headers['x-request-id']||null;rec.status=res.statusCode
 let s='';res.on('data',d=>s+=d);res.setEncoding('utf8');res.on('error',reject);res.on('end',()=>{try{resolve(JSON.parse(s))}catch{reject()}})
 });req.on('error',reject);req.end(body)
 })}catch{rec.status=rec.status==='unknown'?'network_error':rec.status;throw Error('请求未确认')}
 const u=data.usage
 if(u)rec.usage=JSON.parse(JSON.stringify(u,(k,v)=>typeof v==='object'||Number.isInteger(v)?v:undefined))
 if(data.error||data.status!=='completed')return {rec,error:String(data.error?.code||data.status||'unknown').replace(/[^a-z0-9_]/gi,'').slice(0,50)}
 const s=data.output.flatMap(o=>o.content||[]).filter(c=>c.type==='output_text').map(c=>c.text).join('')
 try{return {rec,ideas:JSON.parse(s.replace(/^\s*```(?:json)?|```\s*$/g,''))}}catch{return {rec,error:'invalid_json'}}
 }finally{writeSync(fd,JSON.stringify(rec)+'\n');closeSync(fd)}
}
