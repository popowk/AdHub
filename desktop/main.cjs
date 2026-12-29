'use strict';
const {app,BrowserWindow,Menu,Tray,ipcMain,session,dialog,nativeImage,shell}=require('electron');
const {readFileSync,writeFileSync,mkdtempSync}=require('node:fs');
const {open}=require('node:fs/promises');
const {join,basename}=require('node:path');
const {pathToFileURL}=require('node:url');
const {createHash}=require('node:crypto');
const {sites,workspace,report,official}=require('./guard.cjs');

const smoke=process.argv.includes('--smoke-test');
module.exports=function launchAssistant(runtime){
  app.setName('AdHub');
  app.on('second-instance',()=>showHome());
  app.on('activate',()=>showHome());
  app.on('window-all-closed',()=>{});
  app.whenReady().then(start).catch(runtime.fail);
const local=pathToFileURL(join(__dirname,'home.html')).href;
let home,tray,settings,config,background;
const preview=new Map(),sessions=new Set(),windows=new Set();
const prefs={nodeIntegration:false,contextIsolation:true,sandbox:true,webSecurity:true,webviewTag:false};
const platformName=k=>k==='local'?'巨量本地推':'巨量营销';
const profileID=name=>createHash('sha256').update(name).digest('hex');
function showHome(){
  if(!home||home.isDestroyed())return;
  if(home.isMinimized())home.restore();
  home.show();home.focus();
}
function protect(s){
  s.setPermissionCheckHandler(()=>false);
  s.setPermissionRequestHandler((_w,_p,cb)=>cb(false));
  s.setDevicePermissionHandler(()=>false);
}
function restrict(wc,allowed,blocked){
  for(const event of ['will-navigate','will-redirect'])wc.on(event,e=>{
    if(e.isMainFrame&&!allowed(e.url)){
      e.preventDefault();
      blocked?.();
    }
  });
  wc.on('will-attach-webview',e=>e.preventDefault());
  wc.setWindowOpenHandler(()=>({action:'deny'}));
}
function launch(options,allowed,title){
  const w=new BrowserWindow({title,width:1280,height:850,autoHideMenuBar:true,
    webPreferences:{...prefs,...options}});
  track(w,allowed,title);
  return w;
}
function track(w,allowed,title,blocked){
  windows.add(w);
  w.on('closed',()=>windows.delete(w));
  w.on('page-title-updated',e=>e.preventDefault());
  restrict(w.webContents,allowed,blocked);
  w.webContents.on('did-fail-load',(_e,code,_desc,_url,main)=>{
    if(main&&code!==-3&&!w.isDestroyed())dialog.showErrorBox('页面未打开','请检查网络和地址。也可在常用浏览器导出，再用助手选择已有报表。');
  });
}
async function work(origin,profile,item){
  const s=session.fromPartition('persist:hub-'+profileID(profile));
  protect(s);
  const allow=url=>{try{return new URL(url).origin===origin}catch{return false}};
  const w=launch({session:s,...(item?{preload:join(__dirname,'report.cjs')}:{})},allow,'AdHub · '+profile);
  // The official consent page must open in a real browser outside the preview bridge.
  w.webContents.setWindowOpenHandler(({url})=>{
    const grant='https://open.oceanengine.com/mcp?app_id=1841425772187712';
    if(url===sites.local)site(profile,'local',origin);
    if(url===grant)shell.openExternal(grant).catch(()=>dialog.showErrorBox('无法打开浏览器','请在浏览器中登录工作台，打开官方授权页面。'));
    return {action:'deny'};
  });
  if(item){
    const id=w.webContents.id;
    const timer=setTimeout(()=>{
      if(preview.delete(id)&&!w.isDestroyed())dialog.showMessageBox(w,{message:'预览已过期',detail:'请回到桌面助手，点击「选择已有报表」。'});
    },10*60*1000);
    preview.set(id,{origin,item});
    w.on('closed',()=>{clearTimeout(timer);preview.delete(id)});
  }
  await w.loadURL(origin+'/#data').catch(()=>{});
  return w;
}
// Never accept a filename, destination, or credential from a remote renderer.
ipcMain.handle('report:claim',event=>{
  const wc=event.sender,entry=preview.get(wc.id);
  if(!entry||event.senderFrame!==wc.mainFrame||new URL(wc.getURL()).origin!==entry.origin)return null;
  preview.delete(wc.id);
  const {name,bytes,platform}=entry.item;
  return {name,platform,data:bytes.toString('base64')};
});
async function offer(file,profile,platform,origin){
  if(!origin)return dialog.showMessageBox({message:'报表已保存到电脑',detail:'在助手填写工作台地址，再点击「选择已有报表」。'});
  const name=basename(file);
  const {response}=await dialog.showMessageBox({type:'question',message:'在 AdHub 预览这份报表？',
    detail:profile+(platform?' · '+platformName(platform):'')+'\n'+name+'\n\n目标工作台 '+origin+'\n仅此文件会交给该网站处理。核对预览后还需确认导入。',
    buttons:['仅保留在电脑','送到工作台'],defaultId:0,cancelId:0,noLink:true});
  if(response!==1)return;
  let fd;
  try{
    const {lstat}=require('node:fs/promises');
    const info=await lstat(file);
    if(!info.isFile()||!report(name,info.size))throw Error();
    fd=await open(file,'r');
    const stat=await fd.stat();
    if(stat.ino!==info.ino||stat.dev!==info.dev||!stat.isFile()||!report(name,stat.size))throw Error();
    const bytes=Buffer.alloc(stat.size);
    let offset=0;
    while(offset<bytes.length){
      const {bytesRead}=await fd.read(bytes,offset,bytes.length-offset,offset);
      if(!bytesRead)throw Error();
      offset+=bytesRead;
    }
    await fd.close();fd=null;
    await work(origin,profile,{name,bytes,platform});
  }catch{dialog.showErrorBox('无法预览','请检查文件是否完整。仅支持不超过 12 MB 的 CSV、TSV 或 XLSX 文件。')}
  finally{await fd?.close()}
}
// Keep the native opener, POST body and named window across official login redirects.
function officialWindow(w,profile,platform,origin,s){
  const wc=w.webContents;
  wc.adhubTarget=origin;
  if(platform==='local')background.observe(w,profile);
  let pending=false;
  const blocked=async()=>{
    if(pending||w.isDestroyed())return;
    pending=true;
    try{
      const {response}=await dialog.showMessageBox(w,{message:'此跳转不在允许的官方地址中',
        detail:'可用系统浏览器从官方入口重新登录。导出后在助手选择已有报表。',
        buttons:['取消','打开官方入口'],defaultId:0,cancelId:0});
      if(response===1)await shell.openExternal(sites[platform]);
    }catch{showHome()}finally{pending=false}
  };
  const title=platformName(platform)+' · '+profile;
  track(w,official,title,blocked);
  wc.setWindowOpenHandler(({url})=>{
    if(!official(url)&&url!=='about:blank'){
      void blocked();
      return {action:'deny'};
    }
    return {action:'allow',overrideBrowserWindowOptions:{title,autoHideMenuBar:true,show:true,
      webPreferences:{...prefs,session:s}}};
  });
  wc.on('did-create-window',child=>officialWindow(child,profile,platform,origin,s));
}
async function site(profile,platform,origin){
  const key='persist:'+platform+'-'+profileID(profile);
  const s=session.fromPartition(key);
  if(!sessions.has(s)){
    sessions.add(s);protect(s);
    s.on('will-download',(_event,item,source)=>{
      if(!source||source.isDestroyed()||!official(source.getURL()))return;
      const target=source.adhubTarget;
      item.once('done',(_event,state)=>{
        const file=item.getSavePath();
        if(state==='completed'&&report(file,item.getReceivedBytes()))offer(file,profile,platform,target);
      });
    });
  }
  const w=new BrowserWindow({title:platformName(platform)+' · '+profile,width:1280,height:850,
    autoHideMenuBar:true,webPreferences:{...prefs,session:s}});
  officialWindow(w,profile,platform,origin,s);
  await w.loadURL(sites[platform]).catch(()=>{});
  return w;
}
const trusted=e=>e.sender===home.webContents&&e.senderFrame===home.webContents.mainFrame&&e.senderFrame.url===local;
async function start(){
  config=join(app.getPath('userData'),'profiles.json');
  settings={origin:'',profile:'默认',profiles:['默认']};
  try{
    const s=JSON.parse(readFileSync(config,'utf8'));
    if(Array.isArray(s.profiles)&&s.profiles.every(x=>typeof x==='string')&&s.profiles.includes(s.profile))
      settings={origin:workspace(s.origin),profile:s.profile,profiles:s.profiles};
  }catch{}
  home=new BrowserWindow({width:620,height:835,minWidth:485,minHeight:570,autoHideMenuBar:true,
    webPreferences:{...prefs,preload:join(__dirname,'home.cjs')}});
  protect(home.webContents.session);
  restrict(home.webContents,url=>url===local);
  let quitting=false;
  app.on('before-quit',()=>{quitting=true});
  home.on('close',e=>{if(!quitting){e.preventDefault();home.hide()}});
  const icon=nativeImage.createFromPath(runtime.icon);
  if(icon.isEmpty())throw Error();
  tray=new Tray(icon.resize({width:18,height:18}));
  tray.setToolTip('AdHub 桌面助手');
  tray.setContextMenu(Menu.buildFromTemplate([{label:'打开 AdHub 助手',click:showHome},{type:'separator'},{label:'退出',click:()=>app.quit()}]));
  tray.on('click',showHome);
  background=require('./background.cjs').background({profileID,work,site,protect,restrict,prefs,showHome});
  ipcMain.handle('home:read',e=>trusted(e)?{...settings,version:runtime.version,canRollback:runtime.canRollback,tasks:background.list()}:null);
  ipcMain.handle('home:task',(e,op,origin,account,options)=>{
    if(trusted(e))return background.control(op,origin,account,options);
  });
  ipcMain.handle('home:run',async(e,op,value,profile)=>{
    if(!trusted(e))return;
    if(op==='update'||op==='rollback'&&runtime.canRollback)return runtime.update(home,op==='rollback',()=>background.list().some(t=>t.running));
    if(op==='browser'){
      await shell.openExternal(sites.local);
      return '请在浏览器中导出报表，然后点击「选择已有报表」。';
    }
    if(!['auto','work','file','ad','local'].includes(op))return;
    if(!profile||profile.length>40)return '请输入公司或团队名称。';
    const origin=workspace(value);
    if(!origin&&['auto','file','work'].includes(op))return '请填写工作台 HTTPS 地址，只填写域名和端口。';
    if(!origin&&value){
      await site(profile,op,'');
      return '已打开官网。请检查工作台地址后再交接报表。';
    }
    settings={origin,profile,profiles:[...new Set([profile,...settings.profiles])].slice(0,100)};
    writeFileSync(config,JSON.stringify(settings),{mode:0o600});
    if(op==='auto')return background.enable(profile,origin);
    if(op==='work')await work(origin,profile);
    else if(op==='file'){
      const result=await dialog.showOpenDialog(home,{properties:['openFile'],filters:[{name:'投放报表',extensions:['csv','tsv','xlsx']}]});
      if(!result.canceled)await offer(result.filePaths[0],profile,'',origin);
    }else void site(profile,op,origin).catch(()=>dialog.showErrorBox('无法打开投放后台','请使用系统浏览器登录。'));
    return '';
  });
  await home.loadURL(local);
  if(!await home.webContents.executeJavaScript("window.launcher.read().then(s=>!!s.version&&!!document.querySelector('button[data-op=update]'))"))throw Error('助手未能启动');
  if(!smoke)background.start();
  runtime.ready();
  if(smoke){
    const ready=await home.webContents.executeJavaScript("window.launcher.read().then(s=>s.version&&!!document.querySelector('button[data-op=auto]'))");
    const profile='Smoke';
    const s=session.fromPartition('persist:hub-'+profileID(profile));
    s.protocol.handle('https',()=>new Response('<!doctype html><title>AdHub</title>',{headers:{'Content-Type':'text/html'}}));
    const w=await work('https://preview.invalid',profile,{name:'test.csv',bytes:Buffer.from('ABC'),platform:'ad'});
    const proof=await w.webContents.executeJavaScript(`(async()=>{
      const file=await window.adhubDesktop.claim();
      return file?.platform==='ad'&&file.name==='test.csv'&&atob(file.data)==='ABC'&&
        await window.adhubDesktop.claim()===null&&typeof window.launcher==='undefined'&&typeof require==='undefined';
    })()`);
    const ads=session.fromPartition('persist:local-'+profileID(profile));
    const urls=[];
    ads.protocol.handle('https',req=>{
      urls.push(req.url);
      if(req.url.includes('/lamp/pc/data2/standard'))return new Response(`<!doctype html><body>
        <button class="ovui-dropdown-button">总部账户 ID：9000000012345678</button>
        <input class="ovui-input" value="分日"><input placeholder="开始时间" value="2026-10-01"><input placeholder="结束时间" value="2026-10-07">
        <button class="ovui-tabs__tab">项目</button><button class="ovui-tabs__tab">素材</button>
        <div class="ovui-radio-item ovui-radio-item--checked">视频</div><div class="data-wrap-new"></div><div class="oc-pagination"></div>
        <script>
        const tabs=[...document.querySelectorAll('.ovui-tabs__tab')];
        function draw(tab,page){
          tabs.forEach(t=>t.classList.toggle('ovui-tabs__tab--active',t===tab));
          const table=document.createElement('table');table.className='ovui-table';
          const line=arr=>{const r=table.insertRow();arr.forEach(a=>r.insertCell().innerText=a);return r};
          const type=tab.innerText;
          line([type,'时间-天','消耗(元)','展示次数','点击次数','线索留资数(计费时间)']);
          line(['共3条数据','','13.23','1,500','30','3']).className='ovui-t-summary';
          line(['样例 ID:900000000000000000'+page,'2026-10-0'+(8-page),'4.41','500','10','1']);
          document.querySelector('.data-wrap-new').replaceChildren(table);
          document.querySelector('.oc-pagination').replaceChildren(...[1,2,3].map(i=>{
            const b=document.createElement('button');b.className='ovui-page-turner__item'+(i===page?' ovui-page-turner__item--active':'');
            b.innerText=i;b.onclick=()=>draw(tab,i);return b;
          }));
        }
        tabs.forEach(t=>t.onclick=()=>draw(t,1));
        </script></body>`,{headers:{'Content-Type':'text/html; charset=utf-8'}});
      return new Response('<!doctype html><title>Local</title>',{headers:{'Content-Type':'text/html'}});
    });
    const login=await site(profile,'local','https://preview.invalid');
    const next='https://localads.chengzijianzhan.cn/fixture';
    const popup=new Promise(resolve=>login.webContents.once('did-create-window',child=>{
      child.webContents.on('did-finish-load',()=>{
        if(child.webContents.getURL()===next)resolve(child.webContents.session===ads&&child.webContents.adhubTarget==='https://preview.invalid');
      });
    }));
    await login.webContents.executeJavaScript(`const reportWindow=window.open('about:blank');reportWindow.location.href='${next}';true`);
    const jumped=await popup;
    const daily=await background.scrape(profile,'9000000012345678','2026-10-07');
    const collected=daily?.project?.length===2&&daily.video.length===2&&daily.video[0].objectId==='9000000000000000002'&&daily.project[1].cents===441;
    if(!collected)console.error('Daily report smoke failed',daily?.error);
    app.exit(ready&&proof&&jumped&&collected&&urls[0]==='https://business.oceanengine.com/login?appKey=10168'&&urls.includes(next)&&tray&&!tray.isDestroyed()?0:1);
  }
}

};
