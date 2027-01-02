import {openAIStore} from './openai.mjs';
import {subjectStore,selected,visible,visibleQuery,filterAccounts,ideaClause} from './subjects.mjs';
import { creativeReviewService } from './creative-review.mjs';
import { cpaService } from './cpa.mjs';
import { salesReview } from './sales.mjs';
import { desktopStore } from './desktop.mjs';
import {webhookStore} from './webhook-store.mjs';
import { dailyImportStore } from './daily-import.mjs';
import { comparisonStatus,pendingIdeas } from './overview.mjs';
import { evidenceService } from './evidence.mjs';
import { syncJournal } from './sync-log.mjs';
import { allocationService } from './allocation.mjs';
import { accountStore } from './accounts.mjs';
import {detailSyncStore} from './detail-sync.mjs';
import { deliveryStore } from './delivery.mjs';
import { analysisStore } from './analysis.mjs';
import { adjustmentStore,adjustmentFields } from './adjustments.mjs';
import { feedbackStore } from './feedback.mjs';
import { qualityStore } from './quality.mjs';
import { reportStore } from './reports.mjs';
import { planningStore } from './planning.mjs';
import { knowledgeStore } from './knowledge.mjs';
import { studioStore } from './studio.mjs';
import { analyze, defaults, policy, scoringGoal } from './insights.mjs';
import { jobStore } from './automation.mjs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
import { check, pick, word, num, normalize, rowKey, digest, targetKey, ident, platforms, resolveQuery, span, shift,
  summarize, priorities, statuses, BadInput } from './domain.mjs';

const projectDir=fileURLToPath(new URL('../',import.meta.url));
export const defaultDB=process.env.ADHUB_DB===':memory:'?':memory:':process.env.ADHUB_DB?
  resolve(projectDir,process.env.ADHUB_DB):resolve(projectDir,process.env.ADHUB_DATA_DIR||'data','adhub.sqlite');
const now=()=>new Date().toISOString();
export const spaceOf=v=>pick(v??'live',['live'],'空间');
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

export function openStore(filename=defaultDB) {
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
    CREATE INDEX IF NOT EXISTS facts_object ON facts(space,level,platform,account,objectId,day);
    CREATE TABLE IF NOT EXISTS material_labels(
      space TEXT NOT NULL,platform TEXT NOT NULL,account TEXT NOT NULL,objectId TEXT NOT NULL,
      scene TEXT NOT NULL,opening TEXT NOT NULL,PRIMARY KEY(space,platform,account,objectId)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS resolved_alerts(
      space TEXT NOT NULL,id TEXT NOT NULL,ts TEXT NOT NULL,PRIMARY KEY(space,id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL) STRICT;`);
  const jobs=jobStore(db);
  const feedback=feedbackStore(db,{write:fn=>within(db,fn),ingest});
  const revision=db.prepare("SELECT v FROM meta WHERE k='operations-revision'");
  const changed=fn=>within(db,()=>{
    const result=fn();
    db.exec("INSERT INTO meta VALUES('operations-revision','1') ON CONFLICT(k) DO UPDATE SET v=CAST(v AS INTEGER)+1");
    return result;
  });
  const accounts=accountStore(db,{write:changed,catalog,jobs});
  const journal=syncJournal(db,{write:changed,records,ingest,accounts});
  const studio=studioStore(db,{write:fn=>within(db,fn),rules,journal});
  const planning=planningStore(db,{write:fn=>within(db,fn),records,catalog,journal});
  const knowledge=knowledgeStore(db,{write:fn=>within(db,fn),studio,idea});
  const allocation=allocationService({review,rules,planning,catalog});
  const daily=dailyImportStore(db,{write:changed,ingest:(rows,source)=>{
    const result=ingest(rows,source,'live',false);
    journal.confirmed(rows);
    return result;
  }});
  const quality=qualityStore(db,{catalog,records,journal});
  const analysis=analysisStore(db,{write:changed,records,review,rules,catalog,journal});
  const delivery=deliveryStore(db,changed);
  const reports=reportStore(db,{write:fn=>within(db,fn),review,quality,records,delivery});
  const cpa=cpaService({records,review,rules});
  const detailSync=detailSyncStore(db,{write:changed,ingest,delivery});
  const desktop=desktopStore(db,{detailSync,write:changed,ingest:(rows,source)=>ingest(rows,source,'live',false)});
  const {scoped,subjects}=subjectStore(db);
  const historical=(query,fn)=>scoped(query.subject,fn,true);
  const adjustments=adjustmentStore(db,{write:changed,records,rules,readIdea,knowledge,journal,historical});
  const creativeReview=creativeReviewService(db,{journal,rules,review});
  const evidence=evidenceService({cpa,creativeReview,review,planning,knowledge,allocation,analysis,reports,studio});
  const inspect=(item,cache)=>historical(item.query,()=>evidence.inspect(item,cache));
  const save=db.prepare(`INSERT INTO facts(space,${fields}) VALUES(${Array(16).fill('?').join(',')})
    ON CONFLICT DO UPDATE SET name=excluded.name,cents=excluded.cents,impressions=excluded.impressions,
    clicks=excluded.clicks,conversions=excluded.conversions,leads=COALESCE(excluded.leads,facts.leads),
    qualified=COALESCE(excluded.qualified,facts.qualified),pending=COALESCE(excluded.pending,facts.pending),
    quoted=COALESCE(excluded.quoted,facts.quoted),won=COALESCE(excluded.won,facts.won)`);
  const find=db.prepare('SELECT 1 FROM facts WHERE space=? AND day=? AND platform=? AND level=? AND account=? AND objectId=?');
  const crm=db.prepare('UPDATE facts SET leads=?,qualified=?,pending=?,quoted=?,won=? WHERE space=? AND day=? AND platform=? AND level=? AND account=? AND objectId=?');
  const catalogStmt=db.prepare(`SELECT level,platform,account,MIN(day) start,MAX(day) end,COUNT(*) records,
    COUNT(leads) crmRows FROM facts WHERE space=? GROUP BY level,platform,account ORDER BY end DESC,level DESC,platform`);
  function catalog(space='live'){return catalogStmt.all(spaceOf(space)).filter(visible)}
  function rules(space){
    const row=db.prepare('SELECT v FROM meta WHERE k=?').get('policy:'+spaceOf(space));
    return row?policy(JSON.parse(row.v)):defaults;
  }
  function saveRules({space,values}){
    const params=policy(values);
    db.prepare('INSERT OR REPLACE INTO meta(k,v) VALUES(?,?)').run('policy:'+spaceOf(space),JSON.stringify(params));
    return params;
  }
  function setTags(q,imported=false){
    const args=[spaceOf(q.space),pick(q.platform,platforms,'平台'),ident(q.account),ident(q.objectId)];
    if(!imported)check(db.prepare("SELECT 1 FROM facts WHERE level='material' AND space=? AND platform=? AND account=? AND objectId=?").get(...args),'找不到素材');
    const previous=db.prepare('SELECT scene,opening FROM material_labels WHERE space=? AND platform=? AND account=? AND objectId=?').get(...args);
    const input=k=>imported&&!q[k]?previous?.[k]||'':q[k]?word(q[k],32,'素材标签'):'';
    const scene=input('scene'),opening=input('opening');
    if(!scene&&!opening)db.prepare('DELETE FROM material_labels WHERE space=? AND platform=? AND account=? AND objectId=?').run(...args);
    else db.prepare('INSERT OR REPLACE INTO material_labels(space,platform,account,objectId,scene,opening) VALUES(?,?,?,?,?,?)').run(...args,scene,opening);
    return {scene,opening};
  }
  function ingest(rows,source='CSV',space='live',crmOnly=false) {
    spaceOf(space);
    check(Array.isArray(rows)&&rows.length>0&&rows.length<=30000,'单次导入 1 到 30000 行');
    const seen=new Set(),tagged=new Map();
    let start='9999',end='',updated=0;
    for(const [i,r] of rows.entries()){
      try {
        check(r && typeof r==='object','需要逐行提供数据');
        const n=normalize(r,crmOnly),k=rowKey(n);
        check(!seen.has(k),'同一天、平台、账户、层级和对象 ID 重复，请先合并明细');
        seen.add(k);
        if(n.level==='material'&&!crmOnly&&(r.scene||r.opening)){
          const prev=tagged.get(targetKey(n))||{};
          for(const field of ['scene','opening'])if(r[field]){
            const label=word(r[field],32,'素材标签');
            check(!prev[field]||prev[field]===label,'同一素材的标签不一致，请核对应用场景和开场形式');
            prev[field]=label;
          }
          tagged.set(targetKey(n),prev);
        }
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
    for(const [key,labels] of tagged){
      const [platform,account,objectId]=key.split('/');
      setTags({space,platform,account,objectId,...labels},true);
    }
    db.prepare('INSERT INTO batches(space,ts,source,records,updated,start,end) VALUES(?,?,?,?,?,?,?)')
      .run(space,now(),source,rows.length,updated,start,end);
    reports.flush();
    return {records:rows.length,updated,created:rows.length-updated,start,end};
  }
  function records(query,start,end){
    const {space,level,platform,account,objectId}=query;
    const where=['space=?','level=?','day BETWEEN ? AND ?'],args=[space,level,start,end];
    for(const [f,v] of Object.entries({platform,account,objectId})) if(v && (f!=='platform'||v!=='all')){
      where.push(f+'=?');args.push(v);
    }
    filterAccounts(where,args);
    return db.prepare('SELECT '+fields+' FROM facts WHERE '+where.join(' AND ')+' ORDER BY day,platform,account,objectId').all(...args);
  }
  function review(q={},includeInsights=false,showPending=false) {
    if(q.subject&&selected()?.id!==q.subject)return scoped(q.subject,()=>review(q,includeInsights,showPending));
    const space=spaceOf(q.space);
    if(q.account)check(visible(q),'账户不属于当前主体');
    const last=catalog(space).find(c=>c.level===(q.level??'plan') && (!q.platform||q.platform==='all'||q.platform===c.platform) && (!q.account||q.account===c.account));
    const query=resolveQuery(q,last?.end),{level,start,end}=query;
    const rows=records(query,shift(start,-span(start,end)),end);
    const view=summarize(query,rows);
    if(space==='live'){
      view.freshness=journal.freshness(query,view.prevStart);
      const signature=journal.signature(query);
      if(signature.length||view.freshness.issueCount)view.snapshot=digest([view.snapshot,signature,view.freshness]);
    }
    if(level==='material'){
      const tags=new Map(db.prepare('SELECT * FROM material_labels WHERE space=? ORDER BY platform,account,objectId').all(space)
        .map(o=>[targetKey(o),{scene:o.scene,opening:o.opening}]));
      const linked=[];
      for(const item of view.objects)if(tags.has(item.key)){
        item.tags=tags.get(item.key);
        linked.push([item.key,item.tags]);
      }
      if(linked.length)view.snapshot=digest([view.snapshot,linked]);
      const refs=studio.assetRefs(space),creatives=[];
      for(const item of view.objects)if(refs.has(item.key)){
        item.creative=refs.get(item.key);
        creatives.push([item.key,item.creative]);
      }
      if(creatives.length)view.snapshot=digest([view.snapshot,creatives]);
    }
    if(query.objectId){
      view.delivery=delivery.read(query,view.daily);
      view.deliverySnapshot=digest([view.query,view.delivery]);
    }
    view.comparisonStatus=comparisonStatus(view,rows);
    if(includeInsights){
      if(showPending){
        const cache=new Map();
        view.pendingIdeas=pendingIdeas(db,query).map(it=>({...it,stale:inspect(idea(space,it.id),cache).stale}));
      }
      const cleared=new Map(db.prepare('SELECT id,ts FROM resolved_alerts WHERE space=?').all(space).map(v=>[v.id,v.ts]));
      view.insights=analyze(view,rows,rules(space),cleared,undefined,journal,q.focus==='ads');
    }
    return view;
  }
  function resolveAlert({query,id,resolved}){
    check(query?.space&&query.level&&query.start&&query.end&&typeof resolved==='boolean','缺少预警范围或状态');
    const {alerts}=review(query,true).insights;
    check(alerts.some(v=>v.id===id),'预警信息已变化，请刷新');
    if(resolved)db.prepare('INSERT OR REPLACE INTO resolved_alerts(space,id,ts) VALUES(?,?,?)').run(query.space,id,now());
    else db.prepare('DELETE FROM resolved_alerts WHERE space=? AND id=?').run(query.space,id);
    return {resolved};
  }
  function withEffect(r){
    const idea=readIdea(r);
    if(idea.observationQuery)idea.effect=adjustments.assess(idea);
    return idea;
  }
  function idea(space,id){
    const row=db.prepare('SELECT id,ts,status,payload,history FROM ideas WHERE space=? AND id=?').get(spaceOf(space),num(id,'编号'));
    check(row&&visibleQuery(JSON.parse(row.payload).query),'建议不存在');return withEffect(row);
  }
  function detailIdea(space,id){
    const item=inspect(idea(space,id));
    if(!item.stale&&item.source.startsWith('OpenAI ')&&item.query.level==='plan'&&item.query.account){
      const v=review(item.query);
      if(v.snapshot===item.snapshot)item.planRows=v.objects.slice(0,20).map(({name,objectId,cost,conversions})=>({name,tail:objectId.slice(-4),cost,conversions}));
    }
    return item;
  }
  function propose(input) {
    const {query,snapshot,suggestions}=input;
    check(query && typeof query==='object' && query.space && query.start && query.end,'需原样传回复盘查询条件');
    const source=word(input.source,48,'来源');
    check(Array.isArray(suggestions)&&suggestions.length>0&&suggestions.length<=10,'每次可提交 1 到 10 条建议');
    const view=review(query);
    check(view.totals.rowCount,'所选范围没有数据');
    check(!view.freshness?.blocked,'日报同步未完成，请先在账户管理补跑或核对原始日报');
    if(input.taskId!=null&&view.freshness?.stale.length){
      const enabled=accounts.find(view.query.platform,view.query.account).dimensions;
      check(!view.freshness.stale.some(a=>enabled.includes(a)),'复盘任务的明细同步未完成，请先补跑');
    }
    check(snapshot===view.snapshot,'报表已更新或查询不一致，请重新读取后提交');
    if(input.deliverySnapshot!==undefined)check(view.deliverySnapshot&&input.deliverySnapshot===view.deliverySnapshot,'设置或关联消耗已变化，请重新读取计划或素材明细');
    const experimentGoal=studio.validateExperiment(input,view);
    const creative=creativeReview.validate(input,view),costs=cpa.validate(input,view);
    const report=reports.validate(input,view),slice=analysis.validate(input,view);
    const goal=planning.validate(input,view),strategy=knowledge.validate(input,view);
    const budget=allocation.validate(input,view);
    if(creative||costs)check([goal?.goal,strategy?.goal,budget?.goal,experimentGoal].every(v=>!v||v==='cpa'),'素材对照或转化成本拆解与关联指标不一致');
    check(!budget||[goal,strategy].every(g=>!g||g.goal===budget.goal),'试算指标与目标或策略不一致');
    check(!goal||!strategy||goal.goal===strategy.goal,'投放目标与策略的考核指标不一致');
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
      if(input.deliverySnapshot)payload.deliverySnapshot=input.deliverySnapshot;
      if(input.experimentId!=null)Object.assign(payload,{experimentId:input.experimentId,experimentSnapshot:input.experimentSnapshot});
      Object.assign(payload,goal,strategy,report,slice,budget,creative,costs);
      if(s.goal!=null)payload.goal=scoringGoal(s.goal,payload.baseline);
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
    const filter=' FROM ideas WHERE space=?'+(status?' AND status=?':'')+ideaClause();
    const data=db.prepare('SELECT id,ts,status,payload,history'+filter+' ORDER BY id DESC LIMIT ? OFFSET ?')
      .all(...args,num(limit,'数量',200),num(offset,'偏移',1e7));
    const cache=new Map(),items=data.map(r=>inspect(withEffect(r),cache));
    return {total:db.prepare('SELECT count(*) n'+filter).get(...args).n,items};
  }
  function decide({id,space,status,note,expected,goal,change,staleSnapshot}) {
    const row=db.prepare('SELECT status,history,payload FROM ideas WHERE space=? AND id=?').get(spaceOf(space),num(id,'编号'));
    check(row,'找不到该建议');check(row.status===expected,'建议状态已变化，请刷新');
    pick(status,statuses,'状态');
    check({new:['accepted','dismissed'],accepted:['applied','new','dismissed'],dismissed:['new'],applied:['accepted']}[row.status].includes(status),'不支持此状态切换');
    const history=JSON.parse(row.history);
    const event={ts:now(),status,note:note?word(note,500,'操作记录'):''};
    const item=JSON.parse(row.payload);
    if((row.status==='new'&&status==='accepted')||status==='applied'){
      const result=inspect({...item,id:Number(id)});
      if(result.stale){
        check(status==='applied','建议依据已变化，请重新分析后再采纳');
        check(result.staleSnapshot===staleSnapshot&&event.note.trim(),'建议依据已变化，请刷新、核对并填写实际执行说明');
        event.staleReasons=result.staleReasons;
        event.staleSnapshot=result.staleSnapshot;
      }
    }
    if(status==='applied'){
      if(change)event.change={...adjustmentFields(change),share:false};
      event.goal=scoringGoal(goal??item.goal??'cpa',item.baseline);
      event.minimum=event.goal==='projectCost'?rules(space).minProjects:rules(space).minConversions;
    }
    history.push(event);
    db.prepare('UPDATE ideas SET status=?,history=? WHERE id=?').run(status,JSON.stringify(history),id);
    return {id,status};
  }
  // Preserve any manually uploaded originals and their metadata. They are never
  // linked to a real account by this migration.
  if(!db.prepare("SELECT 1 FROM meta WHERE k='live-only-v1' AND NOT EXISTS(SELECT 1 FROM meta WHERE k='demo')").get())within(db,()=>{
    for(const table of ['facts','batches','ideas','material_labels','resolved_alerts','creative_links',
      'experiments','budget_goals','strategies','adjustments','breakdowns','report_periods','report_queue'])
      db.exec(`DELETE FROM ${table} WHERE space='demo'`);
    db.exec(`DELETE FROM creatives WHERE space='demo' AND id NOT IN (SELECT assetId FROM creative_media);
      UPDATE creatives SET space='archived-upload' WHERE space='demo';
      DELETE FROM meta WHERE k IN ('demo','demo-observation','demo-studio','demo-planning','demo-breakdowns','mcp:demo','policy:demo');
      INSERT OR IGNORE INTO meta VALUES('live-only-v1','1');`);
  });
  reports.update();
  // Existing manual work remains accessible. Platform-synced media links and
  // ad budgets are separate from manually authored assets and targets.
  const savedPages=db.prepare(`SELECT
    EXISTS(SELECT 1 FROM creatives WHERE space='live') AS library,
    EXISTS(SELECT 1 FROM experiments WHERE space='live') AS experiments,
    EXISTS(SELECT 1 FROM budget_goals WHERE space='live') AS goals,
    EXISTS(SELECT 1 FROM strategies WHERE space='live') AS strategies`);
  return {
    savedPages:()=>Object.entries(savedPages.get()).filter(([,used])=>used).map(([key])=>key),
    cpa,creativeReview,
    sales:q=>salesReview({review,rules,journal},q),
    catalog,review,list,jobs,journal,daily,accounts:{...accounts,list:()=>({...accounts.list(),...journal.list()})},allocate:allocation.read,studio,planning,knowledge,feedback,quality,reports,analysis,adjustments,saveRules,idea:detailIdea,
    resolveAlert:arg=>within(db,()=>resolveAlert(arg)),
    setTags:arg=>within(db,()=>setTags(arg)),
    ai:openAIStore(db,review,propose,fn=>within(db,fn)),desktop,delivery,detailSync,scoped,subjects,webhooks:webhookStore(db,subjects),
    readWebPassword:()=>db.prepare("SELECT v FROM meta WHERE k='web-password'").get()?.v,
    replaceWebPassword:(expected,value)=>{
      if(expected===undefined)return db.prepare("INSERT OR IGNORE INTO meta(k,v) VALUES('web-password',?)").run(value).changes===1;
      if(value===undefined)return db.prepare("DELETE FROM meta WHERE k='web-password' AND v=?").run(expected).changes===1;
      return db.prepare("UPDATE meta SET v=? WHERE k='web-password' AND v=?").run(value,expected).changes===1;
    },
    readOceanMcp:()=>db.prepare("SELECT v FROM meta WHERE k='ocean-mcp'").get()?.v,
    saveOceanMcp:value=>value?db.prepare("INSERT OR REPLACE INTO meta(k,v) VALUES('ocean-mcp',?)").run(value):db.prepare("DELETE FROM meta WHERE k='ocean-mcp'").run(),
    readGrant:()=>db.prepare("SELECT v FROM meta WHERE k='oauth'").get()?.v,
    saveGrant:value=>value?db.prepare("INSERT OR REPLACE INTO meta(k,v) VALUES('oauth',?)").run(value):db.prepare("DELETE FROM meta WHERE k='oauth'").run(),
    importRows:(rows,source,crmOnly=false)=>within(db,()=>{
      const result=ingest(rows,source,'live',crmOnly);
      if(!crmOnly)journal.confirmed(rows);
      return result;
    }),
    submit:input=>scoped(input.query?.subject,()=>within(db,()=>{
      const receipts=propose(input);
      jobs.complete(input,receipts);
      return receipts;
    })),
    decide:args=>changed(()=>decide(args)),
    revision:()=>revision.get()?.v||'0',
    batches:space=>db.prepare('SELECT * FROM batches WHERE space=? ORDER BY id DESC LIMIT 30').all(spaceOf(space)),
    touch:(space,transport)=>db.prepare('INSERT OR REPLACE INTO meta(k,v) VALUES(?,?)').run('mcp:'+spaceOf(space),JSON.stringify({at:now(),transport})),
    last:space=>JSON.parse(db.prepare('SELECT v FROM meta WHERE k=?').get('mcp:'+spaceOf(space))?.v??'null'),
    close:()=>db.close()
  };
}
