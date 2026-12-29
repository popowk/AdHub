import {visible} from './subjects.mjs';
import {check,digest,num,rowKey,shift,span} from './domain.mjs';

const names={daily:'日报',hour:'小时',province:'省份',city:'城市'};
const scope=q=>[q.platform,q.account,q.level];
const window=q=>[...scope(q),q.start,q.end];
const dates=q=>Array.from({length:span(q.start,q.end)},(_,n)=>shift(q.start,n));
const key='platform=? AND account=? AND level=?';
const range=key+' AND day BETWEEN ? AND ?';
const parse=r=>({...r,parts:JSON.parse(r.parts),axes:JSON.parse(r.axes)});
const fingerprint=rows=>digest(rows.map(r=>[rowKey(r),r.name,r.cents,r.impressions,r.clicks,r.conversions]));
const live=q=>({space:'live',platform:q.platform,account:q.account,level:q.level,start:q.start,end:q.end});

export function syncJournal(db,{write,records,ingest,accounts}){
  db.exec(`CREATE TABLE IF NOT EXISTS sync_runs(
    id INTEGER PRIMARY KEY AUTOINCREMENT,platform TEXT NOT NULL,account TEXT NOT NULL,level TEXT NOT NULL,
    start TEXT NOT NULL,end TEXT NOT NULL,origin TEXT NOT NULL,jobId INTEGER,parentId INTEGER,
    createdAt INTEGER NOT NULL,finished INTEGER,status TEXT NOT NULL,message TEXT NOT NULL,
    records INTEGER NOT NULL DEFAULT 0,axes TEXT NOT NULL,parts TEXT NOT NULL DEFAULT '[]',stamp TEXT NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS sync_range ON sync_runs(platform,account,level,start,end);
  CREATE TABLE IF NOT EXISTS sync_issues(
    platform TEXT NOT NULL,account TEXT NOT NULL,level TEXT NOT NULL,day TEXT NOT NULL,
    axis TEXT NOT NULL,runId INTEGER NOT NULL,message TEXT NOT NULL,
    PRIMARY KEY(platform,account,level,day,axis)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS sync_problems ON sync_issues(level,day,axis);
  CREATE TABLE IF NOT EXISTS sync_evidence(
    platform TEXT NOT NULL,account TEXT NOT NULL,level TEXT NOT NULL,day TEXT NOT NULL,
    axis TEXT NOT NULL,stamp TEXT NOT NULL,PRIMARY KEY(platform,account,level,day,axis)
  ) STRICT;`);
  const current=q=>records(live(q),q.start,q.end);
  const get=id=>db.prepare('SELECT * FROM sync_runs WHERE id=?').get(num(id,'同步编号'));
  const flag=db.prepare('INSERT OR REPLACE INTO sync_issues VALUES(?,?,?,?,?,?,?)');
  const clear=db.prepare('DELETE FROM sync_issues WHERE '+range+' AND axis=?');
  const evidence=db.prepare('INSERT OR REPLACE INTO sync_evidence VALUES(?,?,?,?,?,?)');
  const work=(q,axis)=>db.prepare('SELECT count(*) n FROM sync_issues WHERE '+range+' AND axis=? AND runId=?').get(...window(q),axis,q.id).n;
  const failed=r=>r.parts.filter(p=>p.status==='error').map(p=>p.axis);
  const applicable=q=>accounts.find(q.platform,q.account).dimensions.filter(a=>q.platform!=='local'||q.level!=='material'||a==='hour');
  function eligible(r){
    if(!['partial','error','interrupted'].includes(r.status))return false;
    const axes=failed(r);
    if(!axes.length||!axes.every(a=>work(r,a)===span(r.start,r.end)))return false;
    return !db.prepare("SELECT 1 FROM sync_runs WHERE "+key+" AND status='running'").get(...scope(r));
  }
  function retry(id){
    const row=get(id);check(row,'找不到同步记录');
    const r=parse(row);
    check(eligible(r),'这次失败已处理或部分日期已更新，请按当前缺口重新选择范围');
    check(r.stamp===fingerprint(current(r)),'日报已有人工修订或新记录，请重新核对日期并主动同步');
    const requested=failed(r);
    const dims=applicable(r);
    check(requested.includes('daily')||requested.every(a=>dims.includes(a)),'同步维度已调整，请按新配置重新同步');
    return {query:live(r),axes:requested.includes('daily')?['daily',...dims]:requested,parentId:r.id,jobId:r.jobId};
  }
  function previous(q,jobId){
    const r=db.prepare('SELECT * FROM sync_runs WHERE '+key+' AND start=? AND end=? AND jobId=? ORDER BY id DESC LIMIT 1')
      .get(...window(q),jobId);
    if(!r||r.status==='success')return null;
    const prior=parse(r);
    // Manual corrections must not be overwritten by the next unattended attempt.
    if(!eligible(prior)){
      const stillOpen=db.prepare('SELECT 1 FROM sync_issues WHERE '+range+' AND runId=?').get(...window(q),prior.id);
      check(!stillOpen,'部分日期已人工更新，请按缺口单独补跑');
      return {alreadyResolved:true};
    }
    return retry(r.id);
  }
  function start(q,{origin,jobId=null,parentId=null,axes=['daily',...applicable(q)]},time){
    return write(()=>{
      check(!db.prepare("SELECT 1 FROM sync_runs WHERE "+key+" AND status='running'").get(...scope(q)),'该账户当前层级正在同步');
      const stamp=fingerprint(current(q));
      const id=db.prepare(`INSERT INTO sync_runs(platform,account,level,start,end,origin,jobId,parentId,createdAt,status,message,axes,stamp)
        VALUES(?,?,?,?,?,?,?,?,?,'running','正在同步',?,?)`).run(...window(q),origin,jobId,parentId,time,JSON.stringify(axes),stamp).lastInsertRowid;
      return {...live(q),id,axes,parts:[],stamp,jobId,parentId};
    });
  }
  // Re-read inside the write transaction. An in-flight fetch must not undo a manual correction.
  function saveDaily(r,rows){
    return write(()=>{
      const before=current(r);
      check(fingerprint(before)===r.stamp,'等待平台返回期间日报已变化，已保留人工修订，请核对后重新同步');
      const keys=new Set(rows.map(rowKey)),missing=before.filter(v=>!keys.has(rowKey(v)));
      check(!missing.length,`平台漏返 ${missing.length} 条已有记录（含 ${missing[0]?.day}），整批日报未覆盖，请核对后补跑`);
      const result=ingest(rows,r.platform==='ad'?'巨量营销 API':'本地推 API');
      r.stamp=fingerprint(current(r));
      db.prepare('UPDATE sync_runs SET stamp=? WHERE id=?').run(r.stamp,r.id);
      return result;
    });
  }
  function rowsForRetry(r){
    const rows=current(r);
    check(rows.length&&fingerprint(rows)===r.stamp,'日报已变化，请重新同步');
    // Deliberately exclude CRM fields. A platform report cannot supply sales outcomes.
    return rows.map(({platform,level,account,objectId,name,day,cents,impressions,clicks,conversions})=>
      ({platform,level,account,objectId,name,day,cost:cents/100,impressions,clicks,conversions}));
  }
  function splitStamp(r,axis){
    return digest(db.prepare("SELECT * FROM breakdowns WHERE space='live' AND "+range+
      ' AND dimension=? ORDER BY day,objectId,bucket').all(...window(r),axis));
  }
  function guard(r,axis){
    const stamp=splitStamp(r,axis);
    return ()=>{
      check(fingerprint(current(r))===r.stamp,'同步期间日报发生变化，请重新同步');
      check(splitStamp(r,axis)===stamp,'同步期间已有人工导入，已保留原明细');
    };
  }
  function remember(r,axis){
    for(const day of dates(r)){
      evidence.run(...scope(r),day,axis,splitStamp({...r,start:day,end:day},axis));
    }
  }
  function finish(r,status,message,time){
    return write(()=>{
      for(const part of r.parts){
        if(part.status==='success'){
          clear.run(...window(r),part.axis);
          if(part.axis!=='daily')remember(r,part.axis);
        }else for(const day of dates(r))flag.run(...scope(r),day,part.axis,r.id,part.message);
      }
      const count=r.parts.find(p=>p.axis==='daily')?.rows??0;
      db.prepare('UPDATE sync_runs SET finished=?,status=?,message=?,records=?,parts=? WHERE id=?')
        .run(time,status,message.slice(0,800),count,JSON.stringify(r.parts),r.id);
      accounts.finish(r,status,message,time);
      db.exec(`DELETE FROM sync_runs WHERE id < (SELECT max(id)-1000 FROM sync_runs) AND status<>'running'
        AND id NOT IN (SELECT runId FROM sync_issues)`);
    });
  }
  function recover(time){
    for(const row of db.prepare("SELECT * FROM sync_runs WHERE status='running'").all()){
      const r=parse(row),message='上次同步中断，请补跑';
      r.parts=(r.axes.includes('daily')?['daily']:r.axes).map(axis=>({axis,status:'error',rows:0,message}));
      finish(r,'interrupted',message,time);
    }
  }
  function list(){
    const issues=db.prepare(`SELECT platform,account,level,axis,count(*) days,min(day) start,max(day) end,runId,message
      FROM sync_issues GROUP BY platform,account,level,axis,runId,message ORDER BY runId DESC`).all().filter(visible);
    const runs=db.prepare(`SELECT * FROM sync_runs WHERE id IN (SELECT id FROM sync_runs ORDER BY id DESC LIMIT 50)
      OR id IN (SELECT runId FROM sync_issues) ORDER BY id DESC`).all().filter(visible).map(row=>{
      const r=parse(row),{stamp,axes,...item}=r;
      return {...item,retryable:eligible(r)&&failed(r).every(a=>a==='daily'||applicable(r).includes(a))&&stamp===fingerprint(current(r))};
    });
    return {runs,issues};
  }
  function problems(q){
    if(q.space!=='live')return [];
    const where=['level=?','day BETWEEN ? AND ?'],args=[q.level,q.start,q.end];
    if(q.platform!=='all'){where.push('platform=?');args.push(q.platform)}
    if(q.account){where.push('account=?');args.push(q.account)}
    const items=db.prepare('SELECT * FROM sync_issues WHERE '+where.join(' AND ')+' ORDER BY day,platform,account,axis')
      .all(...args).filter(visible).map(({message,...r})=>({...r,reason:names[r.axis]+'同步未完成，当前记录可能为旧数据'}));
    // A reader can be a separate MCP process while a multi-request sync is between stages.
    const running=db.prepare("SELECT * FROM sync_runs WHERE status='running' AND level=? AND start<=? AND end>=?")
      .all(q.level,q.end,q.start).filter(visible);
    for(const row of running){
      if((q.platform!=='all'&&q.platform!==row.platform)||(q.account&&q.account!==row.account))continue;
      for(const day of dates(row))if(day>=q.start&&day<=q.end){
        for(const axis of JSON.parse(row.axes))items.push({level:row.level,platform:row.platform,account:row.account,
          day,axis,runId:row.id,reason:names[axis]+'同步中，请稍后刷新'});
      }
    }
    return items;
  }
  function freshness(q,prevStart){
    const all=problems({...q,start:prevStart});
    const daily=all.filter(x=>x.axis==='daily');
    const blocked=daily.some(x=>x.day>=q.start),previousBlocked=daily.some(x=>x.day<q.start);
    const stale=[...new Set(all.filter(x=>x.day>=q.start&&x.axis!=='daily').map(x=>x.axis))];
    return {blocked,previousBlocked,stale,issueCount:all.length,issues:all.slice(0,10)};
  }
  function signature(q){
    if(q.space!=='live'||!q.account||q.objectId)return [];
    const axes=applicable(q);
    if(!axes.length)return [];
    return db.prepare('SELECT day,axis,stamp FROM sync_evidence WHERE '+range+' ORDER BY day,axis')
      .all(...window(q)).filter(r=>axes.includes(r.axis));
  }
  // A full file can also resolve a failed day. Partial object imports cannot clear an account-wide flag.
  function confirmed(rows,axis='daily'){
    if(axis==='daily'&&!db.prepare("SELECT 1 FROM sync_issues WHERE axis='daily' LIMIT 1").get())return;
    const groups=Map.groupBy(rows,r=>[r.platform,r.account,r.level,r.day].join('/'));
    const pending=db.prepare('SELECT 1 FROM sync_issues WHERE '+key+' AND day=? AND axis=?');
    for(const list of groups.values()){
      const r=list[0],q={...r,start:r.day,end:r.day};
      if(!pending.get(...scope(r),r.day,axis)&&axis==='daily')continue;
      const ids=new Set(list.map(v=>v.objectId));
      if(current(q).every(v=>ids.has(v.objectId)))clear.run(...window(q),axis);
      if(axis!=='daily')remember(q,axis);
    }
  }
  return {start,finish,recover,retry,previous,saveDaily,rowsForRetry,guard,list,problems,freshness,signature,confirmed};
}
