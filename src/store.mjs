import { jobStore } from './automation.mjs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
import { check, pick, word, num, normalize, rowKey, digest, resolveQuery, span, shift,
  summarize, priorities, statuses, BadInput } from './domain.mjs';
import { seedDemo } from './demo.mjs';

export const defaultDB = process.env.ADHUB_DB===":memory:" ? ":memory:" : process.env.ADHUB_DB ? resolve(process.env.ADHUB_DB) : fileURLToPath(new URL('../data/adhub.sqlite', import.meta.url));
const now=()=>new Date().toISOString();
export const spaceOf=v=>pick(v??'live',['live','demo'],'空间');
const fields='day,platform,level,account,objectId,name,cents,impressions,clicks,conversions,leads,qualified,pending,quoted,won';
function within(db,fn) {
  db.exec('BEGIN IMMEDIATE');
  try {const v=fn();db.exec('COMMIT');return v}
  catch(e){db.exec('ROLLBACK');throw e}
}

// Share the observation window between the UI and MCP. Start on the Beijing
// calendar day following the operator's confirmation.
function readIdea({payload,history,...meta}){
  const idea={...meta,...JSON.parse(payload),history:JSON.parse(history)};
  if(idea.status==='applied'){
    idea.appliedAt=idea.history.at(-1).ts;
    const day=new Date(Date.parse(idea.appliedAt)+8*3600000).toISOString().slice(0,10);
    const q={...idea.query,start:shift(day,1),end:shift(day,idea.days)};
    if(idea.target)[q.platform,q.account,q.objectId]=idea.target.split('/');
    idea.observationQuery=q;
  }
  return idea;
}

export function openStore(filename=defaultDB, demo=true) {
  if(filename!==':memory:')mkdirSync(dirname(filename),{recursive:true,mode:0o700});
  const db=new DatabaseSync(filename);
  db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS facts (
      space TEXT NOT NULL,day TEXT NOT NULL,platform TEXT NOT NULL,level TEXT NOT NULL,account TEXT NOT NULL,objectId TEXT NOT NULL,
      name TEXT NOT NULL,cents INTEGER NOT NULL,impressions INTEGER NOT NULL,clicks INTEGER NOT NULL,conversions INTEGER NOT NULL,
      leads INTEGER,qualified INTEGER,pending INTEGER,quoted INTEGER,won INTEGER,
      PRIMARY KEY(space,level,day,platform,account,objectId)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS batches (
      id INTEGER PRIMARY KEY,space TEXT NOT NULL,ts TEXT NOT NULL,source TEXT NOT NULL,records INTEGER NOT NULL,
      updated INTEGER NOT NULL,start TEXT NOT NULL,end TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS ideas (
      id INTEGER PRIMARY KEY,space TEXT NOT NULL,ts TEXT NOT NULL,hash TEXT UNIQUE NOT NULL,
      payload TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'new',history TEXT NOT NULL DEFAULT '[]'
    ) STRICT;
    CREATE INDEX IF NOT EXISTS ideas_space ON ideas(space,id DESC);
    CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL) STRICT;`);
  const jobs=jobStore(db);
  const save=db.prepare(`INSERT INTO facts(space,${fields}) VALUES(${Array(16).fill('?').join(',')})
    ON CONFLICT DO UPDATE SET name=excluded.name,cents=excluded.cents,impressions=excluded.impressions,
    clicks=excluded.clicks,conversions=excluded.conversions,leads=COALESCE(excluded.leads,facts.leads),
    qualified=COALESCE(excluded.qualified,facts.qualified),pending=COALESCE(excluded.pending,facts.pending),
    quoted=COALESCE(excluded.quoted,facts.quoted),won=COALESCE(excluded.won,facts.won)`);
  const find=db.prepare('SELECT 1 FROM facts WHERE space=? AND day=? AND platform=? AND level=? AND account=? AND objectId=?');
  const crm=db.prepare('UPDATE facts SET leads=?,qualified=?,pending=?,quoted=?,won=? WHERE space=? AND day=? AND platform=? AND level=? AND account=? AND objectId=?');
  const catalogStmt=db.prepare(`SELECT level,platform,account,MIN(day) start,MAX(day) end,COUNT(*) records,
    COUNT(leads) crmRows FROM facts WHERE space=? GROUP BY level,platform,account ORDER BY end DESC,level DESC,platform`);
  function catalog(space='live'){return catalogStmt.all(spaceOf(space))}
  function ingest(rows,source='CSV',space='live',crmOnly=false) {
    spaceOf(space);
    check(Array.isArray(rows)&&rows.length>0&&rows.length<=30000,'单次导入 1 到 30000 行');
    const seen=new Set();
    let start='9999',end='',updated=0;
    for(const [i,r] of rows.entries()){
      try {
        check(r && typeof r==='object','需要逐行提供数据');
        const n=normalize(r,crmOnly),k=rowKey(n);
        check(!seen.has(k),'同一天、平台、账户、层级和对象 ID 重复，请先合并明细');
        seen.add(k);
        start=n.day<start?n.day:start;end=n.day>end?n.day:end;
        const ids=[space,n.day,n.platform,n.level,n.account,n.objectId];
        const existing=find.get(...ids);
        if(existing)updated++;
        if(crmOnly) {
          check(existing,'找不到匹配的投放记录，请核实日期、平台、账户、层级和对象 ID');
          crm.run(n.leads,n.qualified,n.pending,n.quoted,n.won,...ids);
        } else save.run(space,...fields.split(',').map(f=>n[f]??null));
      } catch(e) {
        if(e instanceof BadInput)throw new BadInput('第 '+(i+1)+' 条数据，'+e.message);
        throw e;
      }
    }
    db.prepare('INSERT INTO batches(space,ts,source,records,updated,start,end) VALUES(?,?,?,?,?,?,?)')
      .run(space,now(),source,rows.length,updated,start,end);
    return {records:rows.length,updated,created:rows.length-updated,start,end};
  }
  function review(q={}) {
    const space=spaceOf(q.space);
    const last=catalog(space).find(c=>c.level===(q.level??'plan') && (!q.platform||q.platform==='all'||q.platform===c.platform) && (!q.account||q.account===c.account));
    const query=resolveQuery(q,last?.end),{level,start,end,platform,account,objectId}=query;
    const where=['space=?','level=?','day BETWEEN ? AND ?'],args=[space,level,shift(start,-span(start,end)),end];
    for(const [f,v] of Object.entries({platform,account,objectId})) if(v && (f!=='platform'||v!=='all')){
      where.push(f+'=?');args.push(v);
    }
    const data=db.prepare('SELECT '+fields+' FROM facts WHERE '+where.join(' AND ')+' ORDER BY day,platform,account,objectId').all(...args);
    return summarize(query,data);
  }
  function propose(input) {
    const {query,snapshot,suggestions}=input;
    check(query && typeof query==='object' && query.space && query.start && query.end,'需原样传回复盘查询条件');
    const source=word(input.source,48,'来源');
    check(Array.isArray(suggestions)&&suggestions.length>0&&suggestions.length<=10,'每次可提交 1 到 10 条建议');
    const view=review(query);
    check(view.totals.rowCount,'所选范围没有数据');
    check(snapshot===view.snapshot,'报表已更新或查询不一致，请重新读取后提交');
    const add=db.prepare('INSERT OR IGNORE INTO ideas(space,ts,hash,payload) VALUES(?,?,?,?)');
    return suggestions.map(s=>{
      check(s && typeof s==='object','建议格式有误');
      const t=s.target?view.objects.find(o=>o.key===s.target):null;
      check(!s.target||t,'建议对象不在本次复盘范围');
      const payload={source,snapshot,query:view.query,target:t?.key??null,targetName:t?.name??null,
        priority:pick(s.priority,priorities,'优先级'),title:word(s.title,80,'标题'),
        evidence:word(s.evidence,1200,'数据依据'),action:word(s.action,1000,'调整动作'),
        verify:word(s.verify,800,'验证方法'),days:num(s.days??7,'复盘天数',90),
        baseline:t??view.totals};
      check(payload.days>0,'复盘天数不能为 0');
      const h=digest(payload);
      const res=add.run(view.query.space,now(),h,JSON.stringify(payload));
      const {id,status}=db.prepare('SELECT id,status FROM ideas WHERE hash=?').get(h);
      return {id,status,duplicate:res.changes===0};
    });
  }
  function list(space='live',status,limit=100,offset=0) {
    const args=[spaceOf(space)];
    if(status)args.push(pick(status,statuses,'状态'));
    const filter=' FROM ideas WHERE space=?'+(status?' AND status=?':'');
    const data=db.prepare('SELECT id,ts,status,payload,history'+filter+' ORDER BY id DESC LIMIT ? OFFSET ?')
      .all(...args,num(limit,'数量',200),num(offset,'偏移',1e7));
    return {total:db.prepare('SELECT count(*) n'+filter).get(...args).n,items:data.map(readIdea)};
  }
  function decide({id,space,status,note,expected}) {
    const row=db.prepare('SELECT status,history FROM ideas WHERE space=? AND id=?').get(spaceOf(space),num(id,'编号'));
    check(row,'找不到该建议');check(row.status===expected,'建议状态已变化，请刷新');
    pick(status,statuses,'状态');
    check({new:['accepted','dismissed'],accepted:['applied','new','dismissed'],dismissed:['new'],applied:['accepted']}[row.status].includes(status),'不支持此状态切换');
    const history=JSON.parse(row.history);
    history.push({ts:now(),status,note:note?word(note,500,'操作记录'):''});
    db.prepare('UPDATE ideas SET status=?,history=? WHERE id=?').run(status,JSON.stringify(history),id);
    return {id,status};
  }
  if(demo&&!db.prepare("SELECT 1 FROM meta WHERE k='demo'").get()){
    within(db,()=>{
      if(!db.prepare("SELECT 1 FROM meta WHERE k='demo'").get()){
        seedDemo({ingest,review,propose});
        db.exec("INSERT INTO meta VALUES ('demo','1')");
      }
    });
  }
  return {
    catalog,review,list,jobs,
    readGrant:()=>db.prepare("SELECT v FROM meta WHERE k='oauth'").get()?.v,
    saveGrant:value=>value?db.prepare("INSERT OR REPLACE INTO meta(k,v) VALUES('oauth',?)").run(value):db.prepare("DELETE FROM meta WHERE k='oauth'").run(),
    importRows:(rows,source,crmOnly=false)=>within(db,()=>ingest(rows,source,'live',crmOnly)),
    submit:input=>within(db,()=>{
      const receipts=propose(input);
      jobs.complete(input,receipts);
      return receipts;
    }),
    decide:args=>within(db,()=>decide(args)),
    batches:space=>db.prepare('SELECT * FROM batches WHERE space=? ORDER BY id DESC LIMIT 30').all(spaceOf(space)),
    touch:(space,transport)=>db.prepare('INSERT OR REPLACE INTO meta(k,v) VALUES(?,?)').run('mcp:'+spaceOf(space),JSON.stringify({at:now(),transport})),
    last:space=>JSON.parse(db.prepare('SELECT v FROM meta WHERE k=?').get('mcp:'+spaceOf(space))?.v??'null'),
    close:()=>db.close()
  };
}
