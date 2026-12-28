'use strict';
const {app,dialog}=require('electron');
const {join}=require('node:path');
const hot=require('./hot.cjs');
const smoke=process.argv.includes('--smoke-test');
if(smoke)app.setPath('userData',require('node:fs').mkdtempSync(join(app.getPath('temp'),'adhub-smoke-')));
if(!app.requestSingleInstanceLock())app.quit();
else{
  const slots=hot.slots(join(app.getPath('userData'),'updates'),app.getVersion());
  if(smoke){
    const files=Object.fromEntries(hot.files.map(f=>[f,require('node:fs').readFileSync(join(__dirname,f),'utf8')]));
    const version='999.0.0',bytes=Buffer.from(JSON.stringify({runtime:1,version,files}));
    slots.stage({version,sha:hot.hash(bytes)},bytes);
  }
  const active=slots.start();
  if(smoke&&!active.entry)throw Error('Hot boot failed');
  let busy=false;
  function restart(){app.relaunch();app.quit()}
  async function update(home,rollback,running){
    if(busy||running())return '请等待当前整理或更新完成。';
    busy=true;
    try{
      const meta=rollback?null:hot.select(JSON.parse(await hot.download('https://api.github.com/repos/popowk/AdHub/releases/latest')),active.version);
      if(!rollback&&!meta)return '当前已是最新稳定版。';
      const {response}=await dialog.showMessageBox(home,{type:'question',buttons:['取消','确认并重启'],defaultId:0,cancelId:0,
        message:rollback?'回退至上一个助手版本？':'安装桌面助手 v'+meta.version+'？',
        detail:'仅重启桌面助手，保留登录、配对和任务。'+(meta?'\npopowk/AdHub · SHA-256 '+meta.sha:'')});
      if(response!==1)return '已取消。';
      const bytes=meta&&await hot.download(meta.url,true);
      if(running())return '正在整理，请完成后再试。';
      if(rollback)slots.rollback();else slots.stage(meta,bytes);
      restart();return '正在重启助手…';
    }catch(e){return ['更新包校验失败','请下载完整新版助手'].includes(e.message)?e.message:'无法获取或校验 GitHub 更新，仍使用当前版本。'}
    finally{busy=false}
  }
  let ready=false;
  function fail(){if(active.entry&&!ready)app.relaunch();app.exit(1)}
  try{
    require(active.entry||'./main.cjs')({version:active.version,icon:join(__dirname,'icon.png'),canRollback:!!active.entry,update,fail,
      ready(){active.ready();ready=true}});
  }catch{fail()}
}
