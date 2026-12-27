import { check, pick, num, ident, platforms, levels, shift, resolveQuery, digest, BadInput } from './domain.mjs';
import { getReport, getBreakdown, discoverAccounts } from './ocean.mjs';

const bj=now=>new Date(now+8*3600000).toISOString();
export function jobStore(db){
  db.exec(`CREATE TABLE IF NOT EXISTS schedules (
    id INTEGER PRIMARY KEY, platform TEXT NOT NULL,account TEXT NOT NULL,level TEXT NOT NULL,
    mode TEXT NOT NULL,days INTEGER NOT NULL,at TEXT NOT NULL,enabled INTEGER NOT NULL DEFAULT 1,
    runDay TEXT,status TEXT,message TEXT,lastAt INTEGER, attempts INTEGER NOT NULL DEFAULT 0,
    UNIQUE(platform,account,level)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS review_tasks (
    id INTEGER PRIMARY KEY, scope TEXT NOT NULL UNIQUE, query TEXT NOT NULL, snapshot TEXT NOT NULL,
    createdAt INTEGER NOT NULL, completedAt INTEGER, signature TEXT
  ) STRICT;
  CREATE INDEX IF NOT EXISTS review_waiting ON review_tasks(completedAt,id);`);
  const find=id=>db.prepare('SELECT * FROM schedules WHERE id=?').get(num(id,'任务编号'));
  function save(v){
    const id=v.id?num(v.id,'编号'):null,prev=id&&find(id);
    check(!id||prev,'找不到该任务');
    const platform=pick(v.platform,platforms,'平台'),level=pick(v.level,levels,'层级');
    const account=ident(v.account),mode=pick(v.mode,['sync','review'],'任务类型');
    check(mode!=='sync'||/^\d{1,25}$/.test(account),'自动同步需要数字广告账户 ID');
    const days=num(v.days,'复盘天数',30);
    check(days>0&&typeof v.at==='string'&&/^([01]\d|2[0-3]):[0-5]\d$/.test(v.at),'请填写 1–30 天和合法的北京时间');
    const duplicate=db.prepare('SELECT id FROM schedules WHERE platform=? AND account=? AND level=?').get(platform,account,level);
    check(!duplicate||duplicate.id===id,'此账户和层级已配置任务，请编辑已有任务');
    const args=[platform,account,level,mode,days,v.at];
    if(id){
      db.prepare(`UPDATE schedules SET platform=?,account=?,level=?,mode=?,days=?,at=?,runDay=NULL,status=NULL,
        attempts=0,lastAt=NULL,message=NULL WHERE id=?`).run(...args,id);
      return {id};
    }
    check(db.prepare('SELECT count(*) n FROM schedules').get().n<100,'最多配置 100 个任务');
    return {id:db.prepare('INSERT INTO schedules(platform,account,level,mode,days,at) VALUES(?,?,?,?,?,?)').run(...args).lastInsertRowid};
  }
  function set({id,op}){
    check(find(id),'找不到该任务');
    pick(op,['enable','pause','remove'],'操作');
    if(op==='remove')db.prepare('DELETE FROM schedules WHERE id=?').run(id);
    else db.prepare('UPDATE schedules SET enabled=? WHERE id=?').run(Number(op==='enable'),id);
    return {ok:true};
  }
  function begin(id,t,manual){
    const day=bj(t).slice(0,10),time=bj(t).slice(11,16);
    const r=db.prepare(`UPDATE schedules SET status='running',message='正在处理',attempts=CASE WHEN runDay=? THEN attempts+1 ELSE 1 END,
      runDay=?,lastAt=? WHERE id=? AND (? OR (enabled=1 AND at<=? AND
      (runDay IS NULL OR runDay!=? OR (status='error' AND attempts<3 AND lastAt<=?)))) RETURNING *`)
      .get(day,day,t,id,Number(manual),time,day,t-15*60000);
    if(!r)return null;
    const {platform,level,account,days}=r;
    return {mode:r.mode,query:{space:'live',platform,account,level,start:shift(day,-days),end:shift(day,-1)}};
  }
  function finish(id,status,message,time){
    db.prepare('UPDATE schedules SET status=?,message=?,lastAt=? WHERE id=?').run(status,message,time,id);
  }
  function enqueue(view,t){
    const scope=digest(view.query);
    db.prepare(`INSERT INTO review_tasks(scope,query,snapshot,createdAt) VALUES(?,?,?,?)
      ON CONFLICT(scope) DO UPDATE SET snapshot=excluded.snapshot,createdAt=excluded.createdAt,completedAt=NULL,signature=NULL
      WHERE excluded.snapshot<>review_tasks.snapshot`).run(scope,JSON.stringify(view.query),view.snapshot,t);
    return db.prepare('SELECT id,completedAt FROM review_tasks WHERE scope=?').get(scope);
  }
  function tasks(limit=20,offset=0,all=false){
    const filter=all?'':' WHERE completedAt IS NULL';
    const items=db.prepare('SELECT id,query,createdAt,completedAt FROM review_tasks'+filter+' ORDER BY createdAt DESC,id DESC LIMIT ? OFFSET ?')
      .all(limit,offset).map(t=>({...t,query:JSON.parse(t.query)}));
    return {total:db.prepare('SELECT count(*) n FROM review_tasks'+filter).get().n,items};
  }
  // Called inside the same transaction as suggestion insertion.
  function complete(input,receipts){
    if(input.taskId==null)return;
    const task=db.prepare('SELECT scope,signature FROM review_tasks WHERE id=?').get(num(input.taskId,'复盘编号'));
    check(task&&task.scope===digest(resolveQuery(input.query)),'待复盘任务与查询范围不一致');
    const signature=digest(receipts.map(r=>r.id));
    check(!task.signature||task.signature===signature,'该复盘任务已完成，请刷新列表');
    if(!task.signature)db.prepare('UPDATE review_tasks SET signature=?,completedAt=?,snapshot=? WHERE id=?')
      .run(signature,Date.now(),input.snapshot,input.taskId);
  }
  return {save,set,begin,finish,enqueue,tasks,complete,find,
    recover:()=>db.exec("UPDATE schedules SET status='error',message='上次运行被中断，请重新执行' WHERE status='running'"),
    list:()=>db.prepare('SELECT * FROM schedules ORDER BY at,id').all()};
}

export function automation(store,auth,{request=fetch,clock=Date.now}={}){
  const jobs=store.jobs;
  const running=new Set();
  let timer,stopped=false,ticking=false;
  const active=new Set(),axisLabel={province:'省份',city:'城市',hour:'小时'};
  const safe=e=>e instanceof BadInput?e.message:'处理失败，请稍后重试';
  let batching=false;
  async function sync(query){
    const {platform,account,level,start,end}=query;
    pick(platform,platforms,'平台');pick(level,levels,'层级');ident(account);
    const k=[platform,account,level].join('/');
    check(!active.has(k),'该账户当前层级正在同步');
    active.add(k);
    try{
      const {dimensions}=store.accounts.find(platform,account);
      const token=await auth.token(platform);
      const rows=await getReport(query,token,request);
      const result=store.importRows(rows,platform==='ad'?'巨量营销 API':'本地推 API');
      const warnings=[],details=[];
      for(const axis of dimensions){
        if(platform==='local'&&level==='material'&&axis!=='hour')continue;
        try{
          const data=await getBreakdown(query,axis,rows,token,request);
          details.push({axis,...store.analysis.sync(axis,data)});
        }catch(e){warnings.push(axisLabel[axis]+' · '+safe(e))}
      }
      const message=['日报 '+result.records+' 行',...details.map(d=>axisLabel[d.axis]+' '+d.rows+' 行'),...warnings].join(' / ');
      const status=warnings.length?'partial':'success';
      store.accounts.finish(query,status,message,clock());
      return {...result,details,warnings,status,message};
    }catch(e){
      if(typeof start==='string'&&typeof end==='string'&&start.length===10&&end.length===10&&/^\d{1,25}$/.test(account))
        store.accounts.finish(query,'error',safe(e),clock());
      throw e;
    }finally{active.delete(k)}
  }
  async function accounts(v){
    if(['save','edit'].includes(v.op))return store.accounts.save(v);
    pick(v.op,['discover','sync','schedule'],'操作');
    check(!batching,'正在处理其他账户，请稍后再试');
    batching=true;
    try{
      if(v.op==='discover'){
        pick(v.platform,platforms,'平台');
        return await discoverAccounts(v.platform,await auth.token(v.platform),request);
      }
      const targets=store.accounts.targets(v);
      if(v.op==='schedule'){
        check(targets.every(t=>auth.canUse(t.platform)),'请先在数据来源完成平台授权');
        return store.accounts.schedule(targets,v);
      }
      const items=[];
      for(const r of targets){
        try{
          const result=await sync({...r,start:v.start,end:v.end});
          items.push({...r,...result});
        }catch(e){items.push({...r,status:'error',message:safe(e)})}
      }
      return {items};
    }finally{batching=false}
  }
  async function run(id,manual=true){
    id=num(id,'任务编号');
    check(!running.has(id),'任务正在运行，请稍后再试');
    const task=jobs.begin(id,clock(),manual);
    if(!task){check(!manual,'任务不存在');return}
    running.add(id);
    try{
      const {mode,query}=task;
      const result=mode==='sync'?await sync(query):null;
      const view=store.review(query);
      check(view.totals.rowCount,'所选复盘期没有投放记录，未创建任务');
      const item=jobs.enqueue(view,clock());
      const message=`覆盖 ${view.totals.days} 天 · ${view.totals.rowCount} 行 · ${item.completedAt?'已复盘':'等待 AI'} #${item.id}`+(result?.warnings.length?' · 部分明细未更新，详见账户管理':'');
      jobs.finish(id,'success',message,clock());
      return {message,taskId:item.id};
    }catch(e){
      const message=e instanceof BadInput?e.message:'处理失败，请稍后重试';
      jobs.finish(id,'error',message,clock());
      if(manual)throw new BadInput(message);
    }finally{running.delete(id)}
  }
  async function tick(){
    if(stopped||ticking)return;
    ticking=true;
    try{
      store.reports.update();
      await auth.maintain().catch(()=>{});
      for(const {id,enabled} of jobs.list()){
        if(stopped)break;
        if(enabled&&!running.has(id))await run(id,false);
      }
    }catch(e){console.error('AdHub schedule failed',e.code??e.name)}
    finally{ticking=false}
  }
  function change(v){
    check(!running.has(Number(v.id)),'任务正在运行，请稍后操作');
    if(v.op==='save'){
      check(v.mode!=='sync'||auth.canUse(v.platform),'请先在数据来源完成平台授权');
      return jobs.save(v);
    }
    return jobs.set(v);
  }
  function start(){
    jobs.recover();
    const repeat=()=>{if(!stopped)tick()};
    timer=setInterval(repeat,60000);timer.unref();setImmediate(repeat);
  }
  return {sync,accounts,run,change,start,tick,close(){stopped=true;clearInterval(timer)},busy:()=>batching||active.size>0||ticking||running.size>0};
}
