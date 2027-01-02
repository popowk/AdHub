import {randomUUID} from 'node:crypto'
import {check,shift} from './domain.mjs'
import {visible} from './subjects.mjs'
import {prices} from '../public/openai.js'

export function openAIStore(db,review,propose,write){
 db.exec('CREATE TABLE IF NOT EXISTS openai_config(owner TEXT PRIMARY KEY, config TEXT NOT NULL) STRICT')
 const get=owner=>JSON.parse(db.prepare('SELECT config FROM openai_config WHERE owner=?').get(owner)?.config||'{}')
 function save(owner,c){
  db.prepare('INSERT OR REPLACE INTO openai_config VALUES(?,?)').run(owner,JSON.stringify(c))
 }
 const target=owner=>({platform:owner.startsWith('ad:')?'ad':'local',account:owner.replace(/^ad:/,'')})
 const clock=()=>new Date(Date.now()+28800000).toISOString()
 function control({owner,op,model,days,time}){
  check(typeof owner==='string'&&visible(target(owner))&&db.prepare('SELECT 1 FROM desktop_links WHERE account=? AND expires>?').get(owner,Date.now()),'请先配对该账户')
  const c=get(owner)
  if(op!=='status'){
   check(['run','schedule','pause'].includes(op),'操作无效')
   if(c.job?.until<=Date.now())delete c.job
   if(op==='pause'){delete c.time;delete c.pending;delete c.job;c.status='已停用'}
   else{
    check(!c.pending&&!(c.job?.until>Date.now()),'已有任务，取消后再操作')
    check(Object.hasOwn(prices,model)&&[1,7,14,30].includes(days),'请选择模型和周期')
    if(op==='schedule'){
     check(typeof time==='string'&&/^([01]\d|2[0-3]):[0-5]\d$/.test(time),'时间无效')
     Object.assign(c,{model,days,time,last:clock().slice(11,16)>=time?clock().slice(0,10):'',status:'已预约'})
    }else{c.pending={model,days};c.status='等待 Mac 领取'}
   }
   save(owner,c)
  }
  return {model:c.model,days:c.days,time:c.time,status:c.job?.until<=Date.now()?'任务已过期，未重试':c.status,at:c.at}
 }
 function worker(owner,b,routeVersion=null){
  const now=clock(),today=now.slice(0,10)
  const due=c=>c.pending||c.time&&c.last!==today&&c.time<=now.slice(11,16)&&!(c.job?.until>Date.now())
  if(b.op==='check')return {ready:db.prepare('SELECT config FROM openai_config JOIN desktop_links ON account=owner WHERE expires>?').all(Date.now()).some(r=>due(JSON.parse(r.config)))}
  const c=get(owner)
  if(b.op==='poll'){
   if(!due(c))return {}
   check(!routeVersion||b.tunnel===1,'需要更新 Mac 分析服务')
   const {model,days}=c.pending||c
   if(!c.pending)c.last=today
   delete c.pending
   const v=review({...target(owner),space:'live',level:'plan',start:shift(today,-days),end:shift(today,-1)})
   c.at=now.slice(0,16).replace('T',' ')
   if(!v.objects.length||v.freshness?.blocked){
    delete c.job;c.status='日报为空或同步未完成，已跳过';save(owner,c);return {}
   }
   const items=v.objects.slice(0,20)
   c.job={routeVersion,id:randomUUID(),until:Date.now()+600000,model,query:v.query,snapshot:v.snapshot,keys:items.map(i=>i.key)}
   c.status='等待 Mac 确认';save(owner,c)
   return {proxy:!!routeVersion,id:c.job.id,model,days,rows:items.map(i=>[Math.round(i.cost*100),i.impressions,i.clicks,i.conversions])}
  }
  const job=c.job
  check(b.op==='finish'&&job&&job.id===b.id&&job.until>Date.now(),'任务已失效')
  delete c.job
  if(b.error)c.status=b.error==='cancel'?'已取消':'分析失败，未重试'
  else{
   check(Array.isArray(b.ideas)&&b.ideas.length>0&&b.ideas.length<=3,'分析格式无效')
   const suggestions=b.ideas.map(({index,title,evidence,action,verify})=>{
    check(Number.isInteger(index)&&job.keys[index-1],'计划编号无效')
    return {target:job.keys[index-1],priority:'medium',title,evidence,action,verify}
   })
   const receipts=propose({...job,source:'OpenAI '+job.model,suggestions})
   c.status='已新增 '+receipts.filter(r=>!r.duplicate).length+' 条建议'
  }
  save(owner,c);return {status:c.status}
 }
 function authorized(owner,id){
  const j=get(owner).job
  return !!(j?.routeVersion&&j.id===id&&j.until>Date.now())
 }
 function route(value){
  if(value===undefined)return db.prepare("SELECT v FROM meta WHERE k='openai-vless'").get()?.v
  if(value===null)return db.prepare("DELETE FROM meta WHERE k='openai-vless'").run()
  db.prepare("INSERT OR REPLACE INTO meta(k,v) VALUES('openai-vless',?)").run(value)
 }
 function claimRoute(owner,id,version){
  return write(()=>{
   const c=get(owner)
   if(!authorized(owner,id)||c.job.routeVersion!==version||c.job.started)return false
   c.job.started=true;save(owner,c);return true
  })
 }
 return {route,authorized,claimRoute,control:b=>write(()=>control(b)),worker:(owner,b,version)=>write(()=>worker(owner,b,version))}
}
