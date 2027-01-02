import {execFileSync} from 'node:child_process'
import {readFileSync} from 'node:fs'
import {homedir} from 'node:os'
import {analyze} from './openai-local.mjs'
import {prices} from '../public/openai.js'

function paired(id){
 const raw=execFileSync('/usr/bin/security',['find-generic-password','-s','AdHub Runner · ad.tmd.pet','-a',id,'-w'],{encoding:'utf8',timeout:15000,stdio:['ignore','pipe','ignore']}).trim()
 const token=raw.startsWith('go-keyring-base64:')?Buffer.from(raw.slice(18),'base64').toString():raw
 if(!/^[a-f0-9]{64}$/.test(token))throw Error('配对失效')
 return async body=>{
  const r=await fetch('https://ad.tmd.pet/api/desktop/ai',{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(body)})
  if(!r.ok)throw Error('工作台请求失败')
  return r.json()
 }
}
function dialog(text,confirm=false){
 const script='on run argv\ndisplay dialog (item 1 of argv) with title "AdHub · OpenAI" '+(confirm?'buttons {"取消","确认分析"} default button "取消" cancel button "取消"':'buttons {"好"}')+' giving up after 120\nreturn button returned of result\nend run'
 try{return execFileSync('/usr/bin/osascript',['-e',script,text],{encoding:'utf8',stdio:['ignore','pipe','ignore'],timeout:125000}).trim()==='确认分析'}catch{return false}
}
async function run(){
 const cfg=JSON.parse(readFileSync(homedir()+'/Library/Application Support/AdHub Runner/accounts.json','utf8'))
 const ids=cfg.Catalog.filter(a=>a.active&&/^(ad:)?\d+$/.test(a.id)).map(a=>a.id)
 let ready=false
 for(const owner of ids){
  let call,task
  try{
   call=paired(owner)
   if(!ready){
    ready=(await call({op:'check'})).ready
    if(!ready)return
   }
   task=await call({op:'poll',tunnel:1})
  }catch{continue}
  if(!task.id)continue
  const {id,model,rows,days}=task
  const finish=payload=>call({op:'finish',id,...payload})
  try{
   if(!Object.hasOwn(prices,model)||![1,7,14,30].includes(days)||!Array.isArray(rows)||rows.length>20)throw Error()
   const [i,o]=prices[model],input=300+rows.length*30
   if(!dialog(`账户尾号 ${owner.slice(-4)} · 近 ${days} 天 · ${rows.length} 个计划\n${task.proxy?'经工作台 VLESS 节点转发，密钥仅在本机使用。':'本机直连 OpenAI。'}只发送匿名消耗、展示、点击和转化。\n本次使用本机 ${process.argv[2]} 密钥调用 ${model} 一次。\n标准短上下文每百万输入 $${i}，输出 $${o}。预估输入 ${input}、输出 800 tokens，约 $${((input*i+800*o)/1e6).toFixed(6)}，输出上限 1600。\n取消或失败不重试。`,true)){
    await finish({error:'cancel'});return
   }
   const {rec,ideas,error}=await analyze(rows,model,task.proxy?part=>call({...part,id}):undefined)
   const usage=rec.usage
   const msg=usage?`实际输入 ${usage.input_tokens}、输出 ${usage.output_tokens} tokens，账单金额未知。`:'实际用量及费用未知。'
   let status='回传失败，请核对工作台'
   try{status=(await finish(error?{error:'failed'}:{ideas})).status}catch{await finish({error:'failed'}).catch(()=>{})}
   dialog(model+' · '+status+'\n'+msg)
  }catch{
   await finish({error:'failed'}).catch(()=>{})
   dialog('未完成，未自动重试。实际用量未知，请核对钥匙串与网络。')
  }
  return
 }
}
run().catch(()=>{process.exitCode=1})
