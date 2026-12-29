'use strict';
const {app,dialog,Notification,BrowserWindow,session,safeStorage}=require('electron');
const {randomBytes,createHash}=require('node:crypto');
const {readFileSync,writeFileSync,renameSync}=require('node:fs');
const {join}=require('node:path');
const {workspace,schedule,due}=require('./guard.cjs');
const {accountFrom,reportURL,collect}=require('./local-report.cjs');
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const beijing=()=>new Date(Date.now()+28800000).toISOString();
const day=()=>beijing().slice(0,10);
class Notice extends Error{}
function background({profileID,work,site,protect,restrict,prefs,showHome}){
  const file=join(app.getPath('userData'),'local-jobs.json');
  const discovered=new Map(),waiting=new Map(),pairing=new Set();
  let tasks=[],active=false;
  try{
    const data=JSON.parse(readFileSync(file,'utf8'));
    if(Array.isArray(data))tasks=data.filter(t=>t&&typeof t.profile==='string'&&workspace(t.origin)===t.origin&&
      t.origin&&typeof t.secret==='string'&&typeof t.account==='string'&&/^[1-9]\d{4,24}$/.test(t.account));
  }catch(e){if(e.code!=='ENOENT')dialog.showErrorBox('桌面任务配置异常','请检查本机任务配置后重新配对。')}
  function save(){
    writeFileSync(file+'.tmp',JSON.stringify(tasks),{mode:0o600});
    renameSync(file+'.tmp',file);
  }
  function notify(body){
    if(!Notification.isSupported())return;
    const n=new Notification({title:'AdHub · 本地推',body});
    n.on('click',showHome);n.show();
  }
  function list(){
    return tasks.map(({account,profile,origin,paused,status,at,running,logs,timing})=>({timing,account,profile,origin,paused,status,at,logs,running:!!running}));
  }
  async function scrape(profile,account,today,preview=false){
    const s=session.fromPartition('persist:local-'+profileID(profile));
    protect(s);
    const w=new BrowserWindow({show:false,width:1600,height:960,webPreferences:{...prefs,session:s,backgroundThrottling:false}});
    restrict(w.webContents,url=>accountFrom(url)===account&&new URL(url).pathname==='/lamp/pc/data2/standard');
    const deadline=setTimeout(()=>{if(!w.isDestroyed())w.destroy()},180000);
    try{
      try{await w.loadURL(reportURL(account))}
      catch{throw new Notice('报表页面未打开，请检查网络或重新登录本地推')}
      if(w.isDestroyed()||accountFrom(w.webContents.getURL())!==account)throw new Notice('请重新登录本地推');
      const code='('+collect.toString()+')('+JSON.stringify(account)+','+JSON.stringify(today)+','+JSON.stringify(preview)+')';
      const data=await w.webContents.executeJavaScriptInIsolatedWorld(112,[{code}]);
      if(data?.error)throw new Notice(data.error);
      if(data?.account!==account||data.today!==today||!Array.isArray(data.project)||!Array.isArray(data.video))
        throw new Notice('未拿到完整的项目和视频报表');
      return data;
    }finally{clearTimeout(deadline);if(!w.isDestroyed())w.destroy()}
  }
  async function run(t){
    t.running=true;
    const today=day();
    let details=[],phase='report';
    const send=payload=>fetch(t.origin+'/api/desktop/daily',{method:'POST',redirect:'error',credentials:'omit',
      signal:AbortSignal.timeout(25000),headers:{'Content-Type':'application/json',Authorization:'Bearer '+safeStorage.decryptString(Buffer.from(t.secret,'base64'))},
      body:JSON.stringify(payload)});
    try{
      if(t.expires<=Date.now())throw new Notice('桌面授权到期，请重新配对');
      const data=await scrape(t.profile,t.account,today,t.timing?.preview===true);
      if(t.paused||!tasks.includes(t))return;
      phase='upload';
      if(t.offline){
        if((await send({account:t.account,failure:'network'})).ok)t.offline=false;
      }
      const res=await send(data);
      phase='response';
      if(res.status===401)throw new Notice('授权已失效，请重新配对');
      if(!res.ok){
        const reason=(await res.json().catch(()=>null))?.error;
        throw new Notice('工作台 HTTP '+res.status+' · '+(typeof reason==='string'?reason.slice(0,120):'请检查服务状态'));
      }
      const result=await res.json();
      if(!result.ok||typeof result.status!=='string')throw new Notice('未收到工作台确认');
      if(Array.isArray(result.details))details=result.details.slice(0,21).filter(d=>typeof d==='string').map(d=>d.slice(0,200));
      t.status=result.status.slice(0,180);t.completed=today;t.failures=0;t.retry=0;
      t.lastSuccess=Date.now();
    }catch(e){
      if(phase==='upload')t.offline=true;
      if(phase==='report'&&tasks.includes(t)&&!t.paused&&t.expires>Date.now()){
        try{await send({account:t.account,failure:e instanceof Notice&&e.message.includes('登录')?'login':'report'})}catch{t.offline=true}
      }
      t.failures=(t.failures||0)+1;
      t.retry=Date.now()+Math.min(120,15*2**Math.min(3,t.failures-1))*60000;
      t.status=(e instanceof Notice?e.message:'读取失败，请检查网络和登录状态')+' · 将自动重试';
      if(t.failures===1||t.failures%12===0)notify(t.profile+' · '+t.status);
    }finally{
      t.running=false;t.at=Date.now();
      t.logs=[{at:t.at,status:t.status,details},...(t.logs||[])].slice(0,12);
      save();
    }
  }
  async function tick(){
    if(active)return;
    active=true;
    try{
      for(const t of [...tasks])if(tasks.includes(t)&&!t.paused&&
        (t.manual||due(t,Date.now()))){
        t.manual=false;
        await run(t);
      }
    }finally{active=false}
  }
  const kick=()=>tick().catch(()=>notify('任务状态保存失败，请检查磁盘权限'));
  async function pair(profile,account,origin){
    if(pairing.has(profile))return;
    pairing.add(profile);
    try{
      const {response}=await dialog.showMessageBox({type:'question',message:'开启本地推后台整理？',
        detail:profile+' · 账户 '+account+'\n目标 '+origin+'\n首次立即运行，之后默认每天北京时间 08:00 自动读取近期已结束的项目和视频日报。仅发送投放指标和对象信息。配对有效期 90 天，替换此账户原有桌面授权。可在工作台撤销。',
        buttons:['取消','开启自动整理'],defaultId:1,cancelId:0,noLink:true});
      if(response!==1)return;
      if(!safeStorage.isEncryptionAvailable())throw new Notice('系统钥匙串不可用，未开启自动整理');
      const key=randomBytes(32).toString('hex'),secret=safeStorage.encryptString(key).toString('base64');
      const fingerprint=createHash('sha256').update(key).digest('hex');
      const win=await work(origin,profile);
      const code='('+ (async function(expected,body){
        if(location.origin!==expected)return 403;
        const r=await fetch('/api/desktop/link',{method:'POST',redirect:'error',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
        return r.ok?await r.json():r.status;
      }).toString()+')('+JSON.stringify(origin)+','+JSON.stringify({account,fingerprint,op:'pair'})+')';
      const end=Date.now()+600000;
      while(Date.now()<end&&!win.isDestroyed()){
        if(new URL(win.webContents.getURL()).origin!==origin)break;
        const result=await win.webContents.executeJavaScriptInIsolatedWorld(113,[{code}]);
        if(result===401){await delay(2500);continue}
        if(result?.account!==account||!Number.isFinite(result.expires))throw new Notice('请将工作台更新到 0.6.1 或更高版本并登录');
        tasks=tasks.filter(t=>t.origin!==origin||t.account!==account);
        tasks.push({profile,account,origin,secret,expires:result.expires,manual:true,status:'等待读取'});
        save();kick();showHome();return;
      }
      throw new Notice('配对未完成，请登录 AdHub 后重试');
    }catch(e){dialog.showErrorBox('自动整理未开启',e instanceof Notice?e.message:'请检查工作台地址、版本和登录状态。')}
    finally{pairing.delete(profile)}
  }
  function observe(w,profile){
    const inspect=()=>{
      if(w.isDestroyed())return;
      const account=accountFrom(w.webContents.getURL());
      if(!account)return;
      discovered.set(profile,account);
      const request=waiting.get(profile);
      if(request){
        waiting.delete(profile);
        if(request.until>Date.now())void pair(profile,account,request.origin);
      }
      for(const t of tasks)if(!t.paused&&t.profile===profile&&t.account===account&&t.failures)t.manual=true;
      kick();
    };
    w.webContents.on('did-finish-load',inspect);
    w.webContents.on('did-navigate-in-page',(_e,_url,main)=>{if(main)inspect()});
  }
  async function enable(profile,origin){
    const account=discovered.get(profile);
    if(account){void pair(profile,account,origin);return '在确认窗口核对账户与工作台地址。'}
    waiting.set(profile,{origin,until:Date.now()+600000});
    void site(profile,'local',origin).catch(()=>waiting.delete(profile));
    return '请登录本地推并进入投放账户，助手将自动识别账户。';
  }
  function control(op,origin,account,options){
    const t=tasks.find(t=>t.origin===origin&&t.account===account);
    if(!t||t.running)return false;
    if(op==='schedule'){
      const next=schedule(options);
      if(!next)return false;
      t.timing=next;t.lastSuccess=Date.now();t.retry=0;t.failures=0;
    }
    if(op==='pause')t.paused=true;
    if(op==='run'){t.paused=false;t.manual=true}
    if(op==='remove')tasks=tasks.filter(v=>v!==t);
    save();kick();return true;
  }
  function start(){
    for(const task of tasks){
      task.running=false;
      if(task.lastSuccess===undefined&&task.settled&&task.completed===day())task.lastSuccess=task.at;
    }
    setInterval(kick,60000).unref();kick();
  }
  return {list,enable,observe,control,start,scrape};
}
module.exports={background};
