import { check,digest,num,pick,platforms,word } from './domain.mjs';

const spaceOf=s=>pick(s??'live',['live','demo'],'空间');
const modes=['use','avoid','retest'];
const metrics=['projectCost','cpa'];
const metricRow=(v,metric)=>({cost:v.cost,volume:v[metric==='cpa'?'conversions':'qualified'],unit:v[metric]});
const keyOf=s=>s?s.kind+'/'+s.id:null;
const supported=(p,k)=>!p||p==='all'||k==='all'||p===k;

export function knowledgeStore(db,{write,studio,idea}){
  db.exec(`CREATE TABLE IF NOT EXISTS strategies(
    id INTEGER PRIMARY KEY, space TEXT NOT NULL, origin TEXT, body TEXT NOT NULL,
    share INTEGER NOT NULL, archived INTEGER NOT NULL DEFAULT 0,
    revision INTEGER NOT NULL DEFAULT 1, updated TEXT NOT NULL, UNIQUE(space,origin)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS strategies_space ON strategies(space,archived,share);`);
  const byId=db.prepare('SELECT * FROM strategies WHERE space=? AND id=?');
  const byOrigin=db.prepare('SELECT id FROM strategies WHERE space=? AND origin=?');
  const read=(space,id)=>{
    const row=byId.get(space,num(id,'策略编号'));
    check(row,'策略不存在');return row;
  };
  // Explicit projections keep decision notes, private copy and file metadata out of evidence.
  function source(space,kind,id){
    pick(kind,['experiment','suggestion'],'依据来源');
    id=num(id,'依据编号');
    if(kind==='experiment'){
      const t=studio.studies({space,id}).items[0],s=t.spec,r=t.result;
      if(t.status!=='closed'||t.lastDecision.changed||!['direction','close'].includes(r.status))return null;
      const evidence={kind,id,platform:t.query.platform,account:t.query.account,metric:s.goal,title:s.title,
        start:s.start,end:s.end,left:metricRow(r.a,s.goal),right:metricRow(r.b,s.goal),changePct:-r.improvement,
        decision:t.lastDecision.decision,leader:r.leader,snapshot:t.snapshot};
      return {evidence,context:s.variable,action:s.hypothesis,verify:'保持其余投放条件一致，每组至少 '+s.minimum+' 个结果后复核。'};
    }
    const t=idea(space,id),f=t.effect;
    if(t.status!=='applied'||!f||f.score==null)return null;
    const evidence={kind,id,platform:f.afterQuery.platform,account:f.afterQuery.account||null,metric:f.goal,title:t.title,
      start:f.beforeQuery.start,end:f.afterQuery.end,left:metricRow(f.before,f.goal),right:metricRow(f.after,f.goal),
      changePct:f.changePct,volumeChangePct:f.volumeChangePct,snapshot:digest([t.id,t.appliedAt,f])};
    return {evidence,context:t.targetName||'',action:t.action,verify:t.verify};
  }
  function candidate(q){
    const space=spaceOf(q.space),kind=pick(q.kind,['suggestion','experiment'],'来源'),id=num(q.id,'编号');
    const existing=byOrigin.get(space,keyOf({kind,id}));
    if(existing)return {existing:existing.id};
    const result=source(space,kind,id);
    check(result,'该来源暂未完成评分、未结案或数据已有变化，请先核对来源');
    return result;
  }
  function candidates(space){
    const choices=db.prepare(`SELECT 'suggestion' kind,id,ts stamp FROM ideas WHERE space=? AND status='applied'
      UNION ALL SELECT 'experiment',id,updated FROM experiments WHERE space=? AND status='closed' ORDER BY stamp DESC`).all(space,space);
    const result=[];
    for(const c of choices){
      if(byOrigin.get(space,keyOf(c)))continue;
      const item=source(space,c.kind,c.id);
      if(item)result.push({title:item.evidence.title,platform:item.evidence.platform,metric:item.evidence.metric,...item});
    }
    return result;
  }
  function describe(row,web,detail=false){
    const body=JSON.parse(row.body),ev=body.evidence;
    const current=ev?source(row.space,ev.kind,ev.id)?.evidence:null;
    const stale=!!ev&&ev.snapshot!==current?.snapshot;
    if(!web&&(stale||!row.share||row.archived))return null;
    const item={id:row.id,updated:row.updated,...body,snapshot:digest([row.space,row.id,row.revision,body])};
    if(web){
      Object.assign(item,{revision:row.revision,archived:!!row.archived,share:!!row.share,stale});
      if(detail){
        if(stale)item.latest=current||null;
        item.suggestions=db.prepare(`SELECT id,status,json_extract(payload,'$.title') title FROM ideas
          WHERE space=? AND json_extract(payload,'$.strategyId')=? ORDER BY id DESC`).all(row.space,row.id);
      }
    }
    return item;
  }
  function list(q={},web=false){
    const space=spaceOf(q.space);
    const status=web?pick(q.status??'active',['active','archived','review','candidates'],'策略状态'):'active';
    const filter=q.search?word(q.search,100,'关键词').toLowerCase():'';
    if(q.platform)pick(q.platform,['all',...platforms],'平台');
    if(q.metric)pick(q.metric,metrics,'指标');
    if(q.mode)pick(q.mode,modes,'策略方向');
    let items;
    if(q.id!=null){
      const row=byId.get(space,num(q.id,'策略编号'));
      const item=row&&describe(row,web,true);
      check(item,'找不到当前可见的策略');items=[item];
    }else if(status==='candidates')items=candidates(space);
    else{
      const rows=db.prepare('SELECT * FROM strategies WHERE space=? AND archived=? AND (?=1 OR share=1) ORDER BY updated DESC,id DESC')
        .all(space,Number(status==='archived'),Number(web));
      items=rows.map(row=>describe(row,web)).filter(item=>item&&(!web||status==='archived'||item.stale===(status==='review')));
    }
    items=items.filter(r=>supported(q.platform,r.platform)&&(!q.metric||q.metric===r.metric)&&(!q.mode||q.mode===r.mode)&&
      (!filter||[r.title,r.action,r.context,r.verify,r.evidence?.title].some(x=>x?.toLowerCase().includes(filter))));
    const offset=num(q.offset??0,'偏移',1e7),limit=Math.max(1,num(q.limit??20,'条数',100));
    return {space,total:items.length,offset,items:items.slice(offset,offset+limit)};
  }
  function save(v){
    const space=spaceOf(v.space),row=v.id==null?null:read(space,v.id),stamp=new Date().toISOString();
    const op=pick(v.op,['save','archive','restore'],'策略操作');
    if(row)check(row.revision===v.revision,'策略已更新，请重新打开');
    if(op!=='save'){
      check(row,'缺少策略编号');
      db.prepare('UPDATE strategies SET archived=?,share=0,revision=revision+1,updated=? WHERE id=?')
        .run(Number(op==='archive'),stamp,row.id);
      return {id:row.id,revision:row.revision+1};
    }
    check(!row?.archived,'请先恢复此策略');
    check(typeof v.share==='boolean','请确认是否允许 AI 读取');
    let evidence=null;
    if(v.origin){
      evidence=source(space,v.origin.kind,v.origin.id)?.evidence;
      check(evidence&&evidence.snapshot===v.origin.snapshot,'来源数据已变化或尚未完成复核，不能直接保存');
    }
    const origin=keyOf(evidence);
    if(row)check(origin===row.origin,'策略来源不可替换');
    else if(origin)check(!byOrigin.get(space,origin),'这条来源已经有对应的策略');
    const body={title:word(v.title,100,'策略名称'),mode:pick(v.mode,modes,'策略方向'),
      platform:evidence?.platform??pick(v.platform,['all',...platforms],'平台'),metric:evidence?.metric??pick(v.metric,metrics,'考核指标'),
      context:word(v.context,400,'适用条件'),action:word(v.action,1000,'操作方法'),verify:word(v.verify,800,'验证与停止条件'),evidence};
    if(row){
      db.prepare('UPDATE strategies SET body=?,share=?,revision=revision+1,updated=? WHERE id=?')
        .run(JSON.stringify(body),Number(v.share),stamp,row.id);
      return {id:row.id,revision:row.revision+1};
    }
    const id=db.prepare('INSERT INTO strategies(space,origin,body,share,updated) VALUES(?,?,?,?,?)')
      .run(space,origin,JSON.stringify(body),Number(v.share),stamp).lastInsertRowid;
    return {id,revision:1};
  }
  function validate(input,view){
    if(input.strategyId==null){check(input.strategySnapshot==null,'缺少策略编号');return null}
    const item=list({space:view.query.space,id:input.strategyId}).items[0];
    check(item.snapshot===input.strategySnapshot,'策略已变化，请重新读取');
    check(input.suggestions.every(s=>{
      const p=s?.target?.split?.('/')[0]||view.query.platform;
      return s&&(item.platform==='all'||item.platform===p)&&(!s.goal||s.goal===item.metric);
    }),'建议的平台或考核指标与策略不符');
    return {strategyId:item.id,strategySnapshot:item.snapshot,goal:item.metric};
  }
  function seed(){
    save({space:'demo',op:'save',title:'工程报价开场与安装实拍分组观察',mode:'retest',platform:'ad',metric:'projectCost',
      context:'工程商获客，同一地域、相同受众和回访周期。',action:'保留报价问题版作对照，只更换前三秒为安装现场，分别跟踪有效项目成本。',
      verify:'每组至少 3 个有效项目后复核。回访未齐时不判定优劣。',share:true});
    save({space:'demo',op:'save',title:'站房改造先核实需求，再评估预算',mode:'use',platform:'local',metric:'projectCost',
      context:'站房改造项目中，待核实线索占比较高。',action:'按原获客日期补齐建设时间、点位和改造需求的回访统计。',
      verify:'补齐回访后核对有效项目数和成本。若项目数过少，继续观察。',share:true});
  }
  return {list,candidate,validate,seed,change:v=>write(()=>save(v))};
}
