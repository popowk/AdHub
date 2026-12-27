// A plain .js entry works for both the panel's file picker and npm start.
// Keep top-level await out of this entry for process managers that use require().
async function run(){
  if(!process.argv.includes('--check'))return import('./server.mjs');
  const {launchSettings,webSettings}=await import('./runtime.mjs');
  const {dbPath,updateDir}=launchSettings();
  const config=webSettings();
  const {validateAccess}=await import('./src/web.mjs');
  const {local,password,token}=validateAccess(config);
  const {mkdirSync,mkdtempSync,rmSync,existsSync}=await import('node:fs');
  const {dirname,join}=await import('node:path');
  const {DatabaseSync}=await import('node:sqlite');
  if(dbPath===':memory:')throw Error('宝塔部署请使用持久化数据库，不能选择 :memory:。');
  const checkDir=(dir,sqlite=false)=>{
    mkdirSync(dir,{recursive:true,mode:0o700});
    const temp=mkdtempSync(join(dir,'.adhub-check-'));
    try{
      if(sqlite){
        const db=new DatabaseSync(join(temp,'probe.sqlite'));
        try{
          const mode=db.prepare('PRAGMA journal_mode=WAL').get().journal_mode;
          if(mode!=='wal')throw Error('数据目录不支持 SQLite WAL。');
          db.exec('CREATE TABLE probe(v INTEGER); INSERT INTO probe VALUES (1)');
        }finally{db.close()}
      }
    }finally{rmSync(temp,{recursive:true,force:true})}
  };
  checkDir(dirname(dbPath),true);
  if(existsSync(dbPath)){
    const db=new DatabaseSync(dbPath,{open:true,readOnly:true});
    try{db.prepare('SELECT count(*) FROM sqlite_schema').get()}finally{db.close()}
    const {accessSync,constants}=await import('node:fs');
    accessSync(dbPath,constants.W_OK);
  }
  if(process.env.ADHUB_DISABLE_UPDATES!=='1')checkDir(updateDir);
  console.log('AdHub · Node '+process.versions.node+' · SQLite WAL 正常');
  console.log('监听 '+config.host+':'+config.port+' · 访问地址 '+config.address);
  console.log('数据库 '+dbPath+' · 更新目录 '+updateDir);
  console.log('网页登录'+(password?'已启用':'未启用')+' · 远程 MCP '+(token?'已启用':'未启用'));
  if(local)console.log('当前为本机模式。绑定宝塔域名前，请设置 ADHUB_ORIGIN 和 ADHUB_PASSWORD。');
}
run().catch(err=>{
  console.error('AdHub 启动检查失败 · '+err.message);
  process.exitCode=1;
});
