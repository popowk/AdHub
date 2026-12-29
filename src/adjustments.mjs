import {visibleQuery,visible} from './subjects.mjs';
import { check,date,dayNow,digest,ident,levels,num,pick,platforms,shift,windowDays,word } from './domain.mjs';
import { evaluate,scoringGoal } from './insights.mjs';

export const kinds=['budget','bid','audience','creative','schedule','status','other'];
const spaceOf=s=>pick(s??'live',['live'],'空间');
export function adjustmentFields(v){
  check(v&&typeof v==='object','缺少调整内容');
  const kind=pick(v.kind,kinds,'调整类型'),from=word(v.from,180,'调整前'),to=word(v.to,180,'调整后');
  check(from!==to,'调整前后内容相同');
  return {kind,from,to,share:v.share===true};
}
const dayOf=ts=>new Date(Date.parse(ts)+8*3600000).toISOString().slice(0,10);
const summary=()=>({count:0,scored:0,lower:0,higher:0,flat:0,observing:0,overlap:0,blocked:0,volumeDrop:0});
function tally(counts,f){
  counts.count++;
  if(f.score!=null){counts.scored++;counts[f.status]++;if(f.volumeChangePct<=-25)counts.volumeDrop++}
  else if(f.status==='observing'||f.status==='overlap')counts[f.status]++;
  else counts.blocked++;
}
const sameScope=(a,b)=>a.level===b.level&&['platform','account','objectId'].every(k=>
  !a[k]||!b[k]||k==='platform'&&(a[k]==='all'||b[k]==='all')||a[k]===b[k]);

export function adjustmentStore(db,{write,records,rules,readIdea,knowledge,journal,historical}){
  db.exec(`CREATE TABLE IF NOT EXISTS adjustments(
    id INTEGER PRIMARY KEY,space TEXT NOT NULL,day TEXT NOT NULL,stamp TEXT NOT NULL,
    signature TEXT NOT NULL,body TEXT NOT NULL,voidAt TEXT,voidReason TEXT
  ) STRICT;
  CREATE UNIQUE INDEX IF NOT EXISTS adjustments_dedup ON adjustments(space,signature) WHERE voidAt IS NULL;
  CREATE INDEX IF NOT EXISTS adjustments_dates ON adjustments(space,day);`);
  const select=db.prepare('SELECT * FROM adjustments WHERE space=? AND id=?');
  function save(v){
    const space=spaceOf(v.space),stamp=new Date().toISOString();
    if(v.op==='void'||v.op==='share'){
      const id=num(v.id,'调整编号'),old=select.get(space,id);
      check(old&&!old.voidAt&&old.stamp===v.expected,'记录不存在或已变更，请刷新');
      if(v.op==='share'){
        check(typeof v.share==='boolean','请选择是否共享');
        db.prepare("UPDATE adjustments SET stamp=?,body=json_set(body,'$.change.share',json(?)) WHERE id=?")
          .run(stamp,JSON.stringify(v.share),id);
      }else db.prepare('UPDATE adjustments SET voidAt=?,voidReason=? WHERE id=?').run(stamp,word(v.reason,300,'作废原因'),id);
      return {id};
    }
    check(v.op==='record','不支持该记录操作');
    const day=date(v.day),level=pick(v.level,levels,'投放层级'),platform=pick(v.platform,platforms,'平台');
    check(day<=dayNow(),'执行日期不能晚于今天');
    const account=ident(v.account),objectId=ident(v.objectId);
    const target=db.prepare(`SELECT name FROM facts WHERE space=? AND level=? AND platform=? AND account=? AND objectId=?
      ORDER BY day DESC LIMIT 1`).get(space,level,platform,account,objectId);
    check(target,'请先导入此投放对象的同层级日报');
    const change=adjustmentFields(v),days=num(v.days??7,'观察天数',90);
    check(days>0,'观察天数应为 1 至 90');
    const goal=pick(v.goal,['projectCost','cpa'],'复核指标');
    const minimum=goal==='projectCost'?rules(space).minProjects:rules(space).minConversions;
    const query={space,level,platform,account,objectId};
    const body={query,days,goal,minimum,change,name:target.name,note:v.note?word(v.note,500,'内部备注'):''};
    const signature=digest([day,query,change.kind,change.from,change.to]);
    check(!db.prepare('SELECT 1 FROM adjustments WHERE space=? AND signature=? AND voidAt IS NULL').get(space,signature),'同日同一调整已记录');
    const id=db.prepare('INSERT INTO adjustments(space,day,stamp,signature,body) VALUES(?,?,?,?,?)')
      .run(space,day,stamp,signature,JSON.stringify(body)).lastInsertRowid;
    return {id};
  }
  // Applied recommendations already have a durable history. Do not duplicate
  // them in the manual ledger or keep scoring a retracted execution.
  function events(space){
    const result=db.prepare(`SELECT id,ts,status,payload,history FROM ideas WHERE space=? AND status='applied'`).all(space).map(row=>{
      const idea=readIdea(row),event=idea.history.at(-1);
      return {id:'ai-'+row.id,day:dayOf(event.ts),query:idea.observationQuery,idea,change:event.change,note:event.note};
    });
    for(const row of db.prepare('SELECT * FROM adjustments WHERE space=?').all(space)){
      const {query:q,days,goal,minimum,change,name,note}=JSON.parse(row.body);
      const query={...q,start:shift(row.day,1),end:shift(row.day,days)};
      const idea={observationQuery:query,days,goal,history:[{minimum,goal}],baseline:{}};
      result.push({id:'manual-'+row.id,day:row.day,query,idea,change,note,name,
        recordId:row.id,stamp:row.stamp,voidAt:row.voidAt,voidReason:row.voidReason});
    }
    return result.filter(r=>visibleQuery(r.query)).sort((a,b)=>b.day.localeCompare(a.day)||b.id.localeCompare(a.id,'en',{numeric:true}));
  }
  function assess(idea,all,id){
    return historical(idea.observationQuery,()=>evaluateWindow(idea,all,id));
  }
  function evaluateWindow(idea,all,id){
    const q=idea.observationQuery;
    const data=records(q,shift(q.start,-idea.days-1),q.end);
    const f=evaluate(idea,data);
    // The execution day belongs to neither window. Failed breakdowns do not
    // affect daily costs, but a failed daily refresh can leave old rows intact.
    const gaps=journal.problems({...q,start:f.beforeQuery.start})
      .filter(p=>p.axis==='daily'&&(p.day<=f.beforeQuery.end||p.day>=q.start));
    if(gaps.length){
      const before=gaps.some(p=>p.day<=f.beforeQuery.end),after=gaps.some(p=>p.day>=q.start);
      const period=before&&after?'执行前后期':before?'执行前期':'执行后期';
      return {...f,status:'sync',score:null,changePct:null,volumeChangePct:null,
        reason:period+'日报同步未完成，现有记录可能未更新，补齐后再复核。'};
    }
    if(f.score==null)return f;
    const overlap=(all||events(q.space)).some(o=>!o.voidAt&&o.id!==(id||'ai-'+idea.id)&&
      o.day>=f.beforeQuery.start&&o.day<=q.end&&sameScope(q,o.query));
    if(!overlap)return f;
    return {...f,score:null,status:'overlap',reason:'同一范围的前后期或执行日有其他调整，保留变化量，暂不单独评分。'};
  }
  function list(q={},web=false,grouped=false){
    const space=spaceOf(q.space),all=events(space);
    const type=pick(q.type??'all',web?['all','manual','ai','void']:['all','manual','ai'],'调整来源');
    if(q.level)pick(q.level,levels,'投放层级');
    if(q.platform)pick(q.platform,['all',...platforms],'平台');
    if(q.account){check(platforms.includes(q.platform),'指定账户还需指定平台');ident(q.account)}
    if(q.objectId){check(q.account,'指定对象还需指定账户');ident(q.objectId)}
    if(q.start||q.end)windowDays(q.start,q.end);
    if(q.goal)pick(q.goal,['projectCost','cpa'],'复核指标');
    if(q.kind)pick(q.kind,kinds,'调整类型');
    const limit=Math.max(1,num(q.limit??20,'条数',100)),offset=num(q.offset??0,'偏移',1e7);
    const results=[],groups=new Map(),cache=new Map(),counts=summary();
    for(const r of all){
      const {idea:i,query:s,change:c}=r,manual=!!r.recordId;
      if(manual&&(grouped||!web&&!c.share)||!!r.voidAt!==(type==='void')||
        type==='manual'&&!manual||type==='ai'&&manual)continue;
      if(q.start&&(r.day<q.start||r.day>q.end)||q.level&&q.level!==s.level||
        q.platform&&q.platform!=='all'&&s.platform!==q.platform||
        q.account&&s.account!==q.account||q.objectId&&s.objectId!==q.objectId)continue;
      const goal=scoringGoal(i.history.at(-1).goal??i.goal,i.baseline);
      const kind=(web||c?.share)?c?.kind||'other':'other';
      if(q.goal&&q.goal!==goal||q.kind&&q.kind!==kind)continue;
      let strategy=null;
      if(!manual&&i.strategyId){
        if(!cache.has(i.strategyId))cache.set(i.strategyId,knowledge.list({space,id:i.strategyId},true).items[0]);
        const item=cache.get(i.strategyId);
        if(item&&item.snapshot===i.strategySnapshot&&!item.stale&&!item.archived&&(web||item.share))strategy={id:item.id,title:item.title};
      }
      if(q.strategyId!=null&&strategy?.id!==num(q.strategyId,'策略编号'))continue;
      const group=manual?null:digest([strategy?['strategy',i.strategyId,i.strategySnapshot]:['source',i.source],s.platform,s.level,goal,i.days]);
      if(q.group&&q.group!==group)continue;
      const effect=r.voidAt?null:assess(i,all,r.id);
      if(effect)tally(counts,effect);
      if(grouped){
        if(!groups.has(group))groups.set(group,{group,strategy,source:strategy?null:i.source,
          platform:s.platform,level:s.level,goal,days:i.days,lastDay:r.day,...summary()});
        tally(groups.get(group),effect);continue;
      }
      const entry={id:r.id,type:manual?'manual':'ai',day:r.day,platform:s.platform,account:s.account||null,
        level:s.level,objectId:s.objectId||null,name:manual?r.name:i.targetName||null,days:i.days,goal,kind,effect,
        ...(manual?{}:{ideaId:i.id,title:i.title,source:i.source,strategy,group})};
      if(c&&(web||c.share)){entry.from=c.from;entry.to=c.to}
      if(web)Object.assign(entry,{recordId:r.recordId,stamp:r.stamp,voidAt:r.voidAt,voidReason:r.voidReason,share:c?.share===true,note:r.note});
      results.push(entry);
    }
    const items=grouped?[...groups.values()]:results;
    return {space,summary:counts,total:items.length,offset,items:items.slice(offset,offset+limit)};
  }
  const targets=space=>db.prepare(`SELECT level,platform,account,objectId,name FROM (
    SELECT level,platform,account,objectId,name,day,
      ROW_NUMBER() OVER (PARTITION BY level,platform,account,objectId ORDER BY day DESC) AS seq
    FROM facts WHERE space=?) WHERE seq=1 ORDER BY day DESC,level,platform,account,objectId`).all(spaceOf(space)).filter(visible);
  return {change:v=>write(()=>save(v)),targets,list,assess,effects:(q,web)=>list(q,web,true)};
}
