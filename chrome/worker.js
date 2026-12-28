'use strict';
importScripts('local-report.js');
const origin='https://ad.tmd.pet',running=new Set();
const secure=chrome.storage.local.setAccessLevel({accessLevel:'TRUSTED_CONTEXTS'});
const jobs=async()=>{await secure;return Object.values(await chrome.storage.local.get(null)).filter(t=>t&&/^\d{5,25}$/.test(t.account))};
const save=t=>chrome.storage.local.set({[t.account]:t});
const current=async()=>accountFrom((await chrome.tabs.query({active:true,lastFocusedWindow:true}))[0]?.url);
const hex=b=>Array.from(new Uint8Array(b),n=>n.toString(16).padStart(2,'0')).join('');
const now=()=>new Date(Date.now()+28800000).toISOString();
class Notice extends Error{}
async function pair(account){
  if(!account||account!==await current())throw new Notice('当前账户已变化');
  const [tab]=await chrome.tabs.query({url:origin+'/*'});
  if(!tab)throw new Notice('请先打开并登录 ad.tmd.pet');
  const key=hex(crypto.getRandomValues(new Uint8Array(32)));
  const fingerprint=hex(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(key)));
  const [{result}]=await chrome.scripting.executeScript({target:{tabId:tab.id},args:[origin,{op:'pair',account,fingerprint}],
    func:async(expected,body)=>{
      if(location.origin!==expected)return;
      const r=await fetch('/api/desktop/link',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),redirect:'error'});
      if(r.ok)return (await r.json()).account;
    }});
  if(result!==account)throw new Notice('请登录 ad.tmd.pet 并更新到 0.6.2 后重试');
  const t={account,key,logs:[]};await save(t);return t;
}
async function scrape(account,today){
  const url=reportURL(account);
  const tab=await chrome.tabs.create({url,active:false});
  try{
    for(let i=0;i<60;i++){
      const state=await chrome.tabs.get(tab.id);
      if(state.status==='complete'&&state.url&&state.url!=='about:blank'){
        if(accountFrom(state.url)!==account)throw new Notice('请重新登录本地推');
        const [{result}]=await chrome.scripting.executeScript({target:{tabId:tab.id},func:collect,args:[account,today]});
        if(result?.error)throw new Notice(result.error);
        if(result?.account!==account||result.today!==today)throw new Notice('报表读取未完成');
        return result;
      }
      await new Promise(r=>setTimeout(r,500));
    }
    throw new Notice('打开报表超时');
  }finally{
    const state=await chrome.tabs.get(tab.id).catch(()=>null);
    if(state&&!state.active&&(!state.url||state.url===url||accountFrom(state.url)===account))await chrome.tabs.remove(tab.id).catch(()=>{});
  }
}
async function run(t){
  const {account}=t,today=now().slice(0,10);
  if(running.has(account))return '正在整理';
  running.add(account);
  let phase='read',status,details=[];
  const send=body=>fetch(origin+'/api/desktop/daily',{method:'POST',redirect:'error',credentials:'omit',signal:AbortSignal.timeout(24000),
    headers:{'Content-Type':'application/json',Authorization:'Bearer '+t.key},body:JSON.stringify(body)});
  try{
    const data=await scrape(account,today);
    phase='upload';
    if(t.offline&&(await send({account,failure:'network'})).ok)t.offline=false;
    const r=await send(data);phase='response';
    const result=await r.json().catch(()=>({}));
    if(!r.ok||!result.ok)throw new Notice('HTTP '+r.status+' · '+(result.error||'请检查工作台版本和配对'));
    status=result.status;details=result.details||[];
    t.completed=now().slice(11,16)>='08:00'?today:'';t.retry=0;
  }catch(e){
    if(phase==='read'){
      try{await send({account,failure:e instanceof Notice&&e.message.includes('登录')?'login':'report'})}catch{t.offline=true}
    }
    if(phase==='upload')t.offline=true;
    status=(e instanceof Notice?e.message:'连接或读取失败')+' · 15 分钟后重试';
    t.completed='';t.retry=Date.now()+900000;
  }finally{
    t.logs=[{status,details,at:Date.now()},...t.logs].slice(0,12);
    try{await save(t)}finally{running.delete(account)}
  }
  return status;
}
async function handle({op,account}){
  const all=await jobs();
  if(op==='read')return {current:await current(),jobs:all.map(({account,logs,paused})=>({account,logs,paused,running:running.has(account)}))};
  if(running.has(account))return '正在整理';
  if(op==='pair')return run(await pair(account));
  const t=all.find(v=>v.account===account);
  if(!t)return '请重新打开扩展';
  if(op==='pause'){t.paused=true;await save(t);return '已暂停'}
  if(op==='remove'&&t.paused){await chrome.storage.local.remove(account);return '已移除本机任务，可在工作台撤销配对'}
  if(op==='run'){t.paused=false;return run(t)}
}
chrome.runtime.onMessage.addListener((m,s,reply)=>{
  if(s.url!==chrome.runtime.getURL('popup.html'))return false;
  handle(m).then(reply,err=>reply(err instanceof Notice?err.message:'操作失败，请检查登录状态和网站权限'));return true;
});
async function tick(){
  const time=now();
  if(time.slice(11,16)<'08:00')return;
  for(const t of await jobs())if(!t.paused&&t.completed!==time.slice(0,10)&&!(t.retry>Date.now()))await run(t);
}
async function start(){
  await chrome.alarms.create('daily',{periodInMinutes:5});
  await tick();
}
chrome.runtime.onInstalled.addListener(start);
chrome.runtime.onStartup.addListener(start);
chrome.alarms.onAlarm.addListener(a=>{if(a.name==='daily')return tick()});
