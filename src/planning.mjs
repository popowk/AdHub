import { aggregate, check, date, dayNow, digest, ident, levels, money, num, pick, platforms,
  ratio, resolveQuery, shift, span, windowDays, word } from './domain.mjs';

const spaceOf=s=>pick(s??'live',['live','demo'],'空间');
const amount=v=>money(v)/100;
const units={projectCost:'qualified',cpa:'conversions'};
const asCents=rows=>rows.reduce((sum,r)=>sum+r.cents,0);
const round=v=>Math.round(v*100)/100;
const scope=s=>[s.platform,s.account,s.level,s.objectId||''].join('/');

// Today's imported spend counts against the cap. Only closed, covered days drive the trend.
export function measureGoal(spec,rows,today=dayNow(),detail=false,syncDays=[]){
  const {start,end,budget,metric,target,ceiling,tolerance}=spec;
  const totalDays=windowDays(start,end);
  const phase=today<start?'upcoming':today>end?'ended':'active';
  const elapsed=phase==='ended'?totalDays:phase==='active'?span(start,today)-1:0;
  const observed=rows.filter(r=>r.day>=start&&r.day<=end&&r.day<=today);
  const closed=observed.filter(r=>r.day<today),byDay=Map.groupBy(observed,r=>r.day);
  const m=aggregate(observed),prior=aggregate(closed),cap=Math.round(budget*100);
  const used=asCents(observed),settled=asCents(closed);
  // Failed and in-flight syncs can leave a full set of old daily rows in place.
  const blocked=syncDays.length>0,issuesByDate=new Set(syncDays);
  const complete=!blocked&&elapsed>0&&prior.days===elapsed;
  const missingDays=[],daily=[];
  let running=0,covered=0;
  for(let n=0;n<totalDays;n++){
    const day=shift(start,n),part=byDay.get(day);
    const sync=issuesByDate.has(day);
    if(n<elapsed){
      if(!part)missingDays.push(day);
      else if(!sync)covered++;
    }
    if(!detail)continue;
    const spend=part?asCents(part):null;
    running+=spend||0;
    daily.push({day,planned:Math.round(cap*(n+1)/totalDays)/100,spend:spend==null?null:spend/100,
      cumulative:part&&!missingDays.length&&(!blocked||day<syncDays[0])?running/100:null,sync,partial:day===today,future:day>today});
  }
  const forecast=complete&&elapsed>=3&&phase==='active'?Math.max(used,Math.round(settled*totalDays/elapsed))/100:null;
  const deviation=complete?round((settled/cap-elapsed/totalDays)*100):null;
  const remaining=cap-used,daysLeft=totalDays-elapsed;
  const pace=blocked?'sync':phase==='upcoming'?'upcoming':used>cap?'over':used===cap?'exhausted':
    missingDays.length?'missing':phase==='ended'?'ended':!elapsed?'waiting':
    deviation>=tolerance?'fast':deviation<=-tolerance?'slow':forecast!=null&&forecast>budget?'risk':'onTrack';
  const k=units[metric],needsFeedback=metric==='projectCost'&&m.provisional;
  const count=m.rowCount?m[k]:null;
  const actual=!blocked&&m.rowCount?m[metric]:null;
  const costReady=complete&&(metric==='cpa'||!prior.provisional)&&prior[k]>0;
  const costly=!!ceiling&&costReady&&settled>Math.round(ceiling*100)*prior[k];
  const achieved=phase!=='ended'||!complete||needsFeedback?null:
    count>=target&&used<=cap&&!costly;
  const issues=blocked?['sync']:[];
  if(['over','exhausted','fast','slow','risk'].includes(pace)&&!(pace==='exhausted'&&phase==='ended'))issues.push(pace);
  if(missingDays.length)issues.push('missing');
  if(m.rowCount&&needsFeedback)issues.push('feedback');
  if(costly)issues.push('cost');
  if(achieved===false&&count<target)issues.push('shortfall');
  return {phase,pace,issues,totalDays,elapsed,daysLeft,covered,missingDays,syncDays,lastDay:observed.reduce((d,r)=>!d||r.day>d?r.day:d,null),
    spent:used/100,spentPct:blocked?null:ratio(used,cap,100),todaySpend:byDay.has(today)?(used-settled)/100:null,
    closedSpend:settled/100,expectedSpend:Math.round(cap*elapsed/totalDays)/100,elapsedPct:ratio(elapsed,totalDays,100),
    deviation,remaining:blocked?null:remaining/100,dailyAllowance:daysLeft&&!blocked&&!missingDays.length?Math.floor(Math.max(0,remaining)/daysLeft)/100:null,
    forecast,actual,count,countMetric:k,targetPct:blocked||count==null?null:ratio(count,target,100),needed:blocked||count==null?null:Math.max(0,target-count),
    closedUnitCost:costReady?prior[metric]:null,needsFeedback,achieved,totals:m,...(detail?{daily}:{})};
}

export function planningStore(db,{write,records,catalog,journal}){
  db.exec(`CREATE TABLE IF NOT EXISTS budget_goals(
    id INTEGER PRIMARY KEY,space TEXT NOT NULL,scope TEXT NOT NULL,start TEXT NOT NULL,end TEXT NOT NULL,
    spec TEXT NOT NULL,archived INTEGER NOT NULL DEFAULT 0,revision INTEGER NOT NULL DEFAULT 1,updated TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS goals_scope ON budget_goals(space,scope,archived,start,end);`);
  const find=db.prepare('SELECT * FROM budget_goals WHERE space=? AND id=?');
  const overlaps=db.prepare('SELECT id FROM budget_goals WHERE space=? AND scope=? AND archived=0 AND start<=? AND end>=? AND id<>?');
  const read=(s,id)=>{
    const row=find.get(spaceOf(s),num(id,'目标编号'));
    check(row,'目标不存在');return row;
  };
  function settings(v){
    const start=date(v.start),end=date(v.end);windowDays(start,end);
    const metric=pick(v.metric,Object.keys(units),'考核指标');
    const target=num(v.target,'目标数量',100000000);
    const tolerance=num(v.tolerance??10,'进度偏差阈值',100);
    const budget=amount(v.budget);
    const ceiling=v.ceiling==null||v.ceiling===''?null:amount(v.ceiling);
    check(target&&tolerance&&budget>0&&(ceiling==null||ceiling>0),'预算、数量、成本上限和阈值均需大于零');
    return {title:word(v.title,100,'目标名称'),platform:pick(v.platform,platforms,'平台'),level:pick(v.level,levels,'层级'),
      account:ident(v.account),objectId:v.objectId?ident(v.objectId):null,start,end,metric,target,tolerance,budget,ceiling};
  }
  function save(v){
    const space=spaceOf(v.space),t=new Date().toISOString(),prev=v.id!=null?read(space,v.id):null;
    const op=pick(v.op,['save','archive','restore'],'操作');
    check(prev||op==='save','缺少目标编号');
    if(prev)check(v.revision===prev.revision,'目标已更新，请重新打开再修改');
    const spec=op==='save'?settings(v):JSON.parse(prev.spec);
    if(prev&&op==='save')check(prev.scope===scope(spec),'目标的投放范围已锁定，请另建目标');
    const archived=op==='save'?(prev?.archived||0):Number(op==='archive');
    if(!archived)check(!overlaps.get(space,scope(spec),spec.end,spec.start,prev?.id??0),'同一投放范围已有重叠周期，请编辑原目标或调整日期');
    if(prev){
      db.prepare('UPDATE budget_goals SET start=?,end=?,spec=?,archived=?,revision=revision+1,updated=? WHERE id=?')
        .run(spec.start,spec.end,JSON.stringify(spec),archived,t,prev.id);
      return {id:prev.id,revision:prev.revision+1};
    }
    const id=db.prepare('INSERT INTO budget_goals(space,scope,start,end,spec,updated) VALUES(?,?,?,?,?,?)')
      .run(space,scope(spec),spec.start,spec.end,JSON.stringify(spec),t).lastInsertRowid;
    return {id,revision:1};
  }
  function describe(row,today,detail){
    const spec=JSON.parse(row.spec);
    const query=resolveQuery({...spec,space:row.space,end:today<spec.start?spec.start:today<spec.end?today:spec.end});
    const rows=today<spec.start?[]:records(query,query.start,query.end);
    const syncDays=today<spec.start?[]:[...new Set(journal.problems(query).filter(r=>r.axis==='daily').map(r=>r.day))].sort();
    const progress=measureGoal(spec,rows,today,detail,syncDays);
    const snapshot=digest([row.space,row.id,row.revision,spec,today<=spec.end?today:'ended',rows,...syncDays]);
    return {id:row.id,revision:row.revision,archived:!!row.archived,spec,progress,query,snapshot};
  }
  function list(q={}){
    const space=spaceOf(q.space),today=dayNow();
    const status=pick(q.status??'all',['all','active','upcoming','ended','watch','archived'],'目标状态');
    const search=q.search?word(q.search,100,'搜索词').toLowerCase():'';
    if(q.platform)pick(q.platform,['all',...platforms],'平台');
    if(q.account)ident(q.account);
    const rows=q.id!=null?[read(space,q.id)]:db.prepare('SELECT * FROM budget_goals WHERE space=? AND archived=? ORDER BY updated DESC,id DESC')
      .all(space,Number(status==='archived'));
    const all=[];
    for(const row of rows){
      const s=JSON.parse(row.spec);
      if(q.id==null){
        if(q.platform&&q.platform!=='all'&&s.platform!==q.platform||q.account&&s.account!==q.account)continue;
        if(search&&![s.title,s.account,s.objectId||''].some(x=>x.toLowerCase().includes(search)))continue;
        if(status==='active'&&(today<s.start||today>s.end)||status==='upcoming'&&today>=s.start||status==='ended'&&today<=s.end)continue;
      }
      const item=describe(row,today,q.id!=null);
      if(status==='watch'&&q.id==null&&!item.progress.issues.length)continue;
      if(q.id!=null){
        item.suggestions=db.prepare(`SELECT id,status,json_extract(payload,'$.title') title FROM ideas
          WHERE space=? AND json_extract(payload,'$.goalId')=? ORDER BY id DESC`).all(space,row.id);
      }
      all.push(item);
    }
    const offset=num(q.offset??0,'偏移',1e7),limit=Math.max(1,num(q.limit??20,'条数',100));
    return {space,today,total:all.length,offset,watch:all.filter(t=>t.progress.issues.length).length,items:all.slice(offset,offset+limit)};
  }
  function validate(input,view){
    if(input.goalId==null){check(input.goalSnapshot==null,'缺少目标编号');return null}
    const item=describe(read(view.query.space,input.goalId),dayNow(),false);
    check(!item.archived&&item.progress.phase!=='upcoming','该目标已归档或尚未开始');
    check(!item.progress.syncDays.length,'目标周期的日报同步未完成，请先核对后再提交');
    check(item.snapshot===input.goalSnapshot,'目标进度已变化，请重新读取');
    check(digest(view.query)===digest(item.query),'报表与目标投放范围不一致');
    check(input.suggestions.every(s=>s&&(!s.goal||s.goal===item.spec.metric)),'建议复核指标须与投放目标一致');
    return {goalId:item.id,goalSnapshot:item.snapshot,goal:item.spec.metric};
  }
  function seed(){
    const plans=catalog('demo').filter(t=>t.level==='plan');
    for(const a of plans){
      const local=a.platform==='local';
      save({space:'demo',op:'save',title:local?'济南站房改造 · 项目线索':'华东工程商 · 线索转化',
        platform:a.platform,account:a.account,objectId:local?'100':'101',level:'plan',
        start:shift(a.end,-9),end:shift(a.end,4),metric:local?'projectCost':'cpa',
        target:local?35:100,budget:local?4200:7400,ceiling:local?120:65,tolerance:10});
    }
  }
  function activePlans({space,platform,account},today=dayNow()){
    return db.prepare(`SELECT * FROM budget_goals WHERE space=? AND archived=0 AND start<=? AND end>=?
      AND json_extract(spec,'$.level')='plan' AND json_extract(spec,'$.platform')=? AND json_extract(spec,'$.account')=?`)
      .all(space,today,today,platform,account).map(row=>describe(row,today,false));
  }
  return {list,validate,seed,activePlans,change:v=>write(()=>save(v))};
}
