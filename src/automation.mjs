import {selected,visible} from './subjects.mjs';
import { check, pick, num, ident, platforms, levels, shift, span, windowDays, resolveQuery, digest, BadInput } from './domain.mjs';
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
    return {attempt:r.attempts,mode:r.mode,query:{space:'live',platform,account,level,start:shift(day,-days),end:shift(day,-1)}};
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
    let filter=all?'':` WHERE completedAt IS NULL AND NOT EXISTS (
      SELECT 1 FROM sync_runs r WHERE r.status='running' AND r.platform=json_extract(query,'$.platform')
        AND r.account=json_extract(query,'$.account') AND r.level=json_extract(query,'$.level')
        AND r.start<=json_extract(query,'$.end') AND r.end>=json_extract(query,'$.start')) AND NOT EXISTS (
      SELECT 1 FROM sync_issues i WHERE i.platform=json_extract(query,'$.platform') AND i.account=json_extract(query,'$.account')
        AND i.level=json_extract(query,'$.level') AND i.day BETWEEN json_extract(query,'$.start') AND json_extract(query,'$.end')
        AND (i.axis='daily' OR i.axis IN (SELECT value FROM ad_accounts a,json_each(a.dimensions)
          WHERE a.platform=i.platform AND a.account=i.account)))`;
    if(selected())filter+=(all?' WHERE ':' AND ')+"visible_account(json_extract(query,'$.platform'),json_extract(query,'$.account'))";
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
    list:()=>db.prepare('SELECT * FROM schedules ORDER BY at,id').all().filter(visible)};
}

export function automation(store,auth,{request=fetch,clock=Date.now}={}){
  const jobs=store.jobs;
  const running=new Set();
  let timer,stopped=false,ticking=false;
  const active=new Set(),axisLabel={province:'省份',city:'城市',hour:'小时'};
  const safe=e=>e instanceof BadInput?e.message:'处理失败，请稍后重试';
  let batching=false;
  const journal=store.journal;
  async function sync(query,options={origin:'manual'}){
    const {platform,account,level,start,end}=query;
    pick(platform,platforms,'平台');pick(level,levels,'层级');
    check(/^\d{1,25}$/.test(ident(account)),'请输入原始广告账户数字 ID');
    check(windowDays(start,end)<=30,'单次最多同步 30 天');
    const k=[platform,account,level].join('/');
    check(!active.has(k),'该账户当前层级正在同步');
    const r=journal.start(query,options,clock());
    active.add(k);
    let token;
    try{
      const daily=r.axes.includes('daily'),warnings=[],details=[];
      let rows,result={records:0,created:0,updated:0,start,end};
      try{
        token=await auth.token(platform);
        if(daily){
          rows=await getReport(r,token,request);
          result=journal.saveDaily(r,rows);
          r.parts.push({axis:'daily',status:'success',rows:rows.length,message:'日报已核对'});
        }else rows=journal.rowsForRetry(r);
      }catch(e){
        const message=safe(e);
        for(const axis of daily?['daily']:r.axes)r.parts.push({axis,status:'error',rows:0,message});
        journal.finish(r,'error',message,clock());
        throw new BadInput(message);
      }
      for(const axis of r.axes.filter(a=>a!=='daily')){
        try{
          const guard=journal.guard(r,axis);
          const data=await getBreakdown(r,axis,rows,token,request);
          details.push({axis,...store.analysis.sync(axis,data,guard)});
          r.parts.push({axis,status:'success',rows:data.length,message:'已与日报核对'});
        }catch(e){
          const message=safe(e);
          warnings.push(axisLabel[axis]+' · '+message);
          r.parts.push({axis,status:'error',rows:0,message});
        }
      }
      const missing=span(start,end)-new Set(rows.map(o=>o.day)).size;
      const message=[daily?'日报 '+result.records+' 行':'沿用已核对日报',...details.map(d=>axisLabel[d.axis]+' '+d.rows+' 行'),
        ...(missing?[missing+' 天无报表，未按零消耗填充']:[]),...warnings].join(' / ');
      const status=warnings.length?'partial':'success';
      journal.finish(r,status,message,clock());
      return {...result,runId:r.id,details,warnings,status,message};
    }finally{await token?.close?.();active.delete(k)}
  }
  function enqueue(query){
    const view=store.review(query);
    check(view.totals.rowCount,'所选复盘期没有投放记录，未创建任务');
    const dims=store.accounts.find(query.platform,query.account).dimensions;
    check(!view.freshness?.blocked&&!view.freshness?.stale.some(a=>dims.includes(a)),'同步未完成，请在账户管理补跑');
    const item=jobs.enqueue(view,clock());
    return {message:`覆盖 ${view.totals.days} 天 · ${view.totals.rowCount} 行 · ${item.completedAt?'已复盘':'等待 AI'} #${item.id}`,taskId:item.id};
  }
  async function retry(id){
    const plan=journal.retry(id),q=plan.query,job=plan.jobId&&jobs.find(plan.jobId);
    check(!job||!running.has(job.id),'任务正在运行，请稍后再试');
    const linked=job&&job.enabled&&job.mode==='sync'&&job.platform===q.platform&&job.account===q.account&&job.level===q.level&&job.days===span(q.start,q.end);
    if(linked)running.add(job.id);
    try{
      let result;
      try{result=await sync(q,{...plan,origin:'retry'})}
      catch(e){return {status:'error',message:safe(e)}}
      if(linked&&result.status==='success'){
        const receipt=enqueue(q);
        if(job.runDay===shift(q.end,1))jobs.finish(job.id,'success',receipt.message,clock());
        result.message+=' · '+receipt.message;
      }
      return result;
    }finally{if(linked)running.delete(job.id)}
  }
  async function accounts(v){
    if(['save','edit'].includes(v.op))return store.accounts.save(v);
    pick(v.op,['discover','sync','schedule','retry'],'操作');
    check(!batching,'正在处理其他账户，请稍后再试');
    batching=true;
    try{
      if(v.op==='retry')return await retry(v.id);
      if(v.op==='discover'){
        pick(v.platform,platforms,'平台');
        const token=await auth.token(v.platform);
        try{return await discoverAccounts(v.platform,token,request)}
        finally{await token?.close?.()}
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
      if(mode==='sync'){
        const previous=!manual&&task.attempt>1?journal.previous(query,id):null;
        if(!previous?.alreadyResolved){
          const result=await sync(query,previous?{...previous,origin:'retry'}:{origin:'schedule',jobId:id});
          check(result.status==='success','部分同步失败，请在账户管理核对 · '+result.warnings.join(' / '));
        }
      }
      const receipt=enqueue(query);
      jobs.finish(id,'success',receipt.message,clock());
      return receipt;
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
    jobs.recover();journal.recover(clock());
    const repeat=()=>{if(!stopped)tick()};
    timer=setInterval(repeat,60000);timer.unref();setImmediate(repeat);
  }
  return {sync,accounts,run,change,start,tick,close(){stopped=true;clearInterval(timer)},busy:()=>batching||active.size>0||ticking||running.size>0};
}
