import { aggregate, check, date, dayNow, digest, num, pick, resolveQuery,
  shift, targetKey, windowDays, word } from './domain.mjs';

const spaceOf=s=>pick(s??'live',['demo','live'],'空间');
const now=()=>new Date().toISOString();
const optional=(s,n,k)=>s==null||s===''?'':word(s,n,k);
const lower=s=>String(s||'').toLowerCase().trim();
const contains=(text,pattern)=>lower(text).includes(lower(pattern));
const searchTerm=s=>optional(s,100,'搜索词');
const limitOf=n=>Math.max(1,num(n??20,'条数',100));
const offsetOf=n=>num(n??0,'偏移',1e7);
const ref=o=>({id:o.id,title:o.title,product:o.product,variant:o.variant,revision:o.revision});
const toKeys=rows=>new Map(rows.map(v=>[targetKey(v),v]));
const metrics=(rows,goal)=>{const t=aggregate(rows);return {...t,value:t[goal]}};
const publicArm=r=>({key:r.key,name:r.name,tags:r.tags,creative:r.creative});
const goals=['projectCost','cpa'];
const decisions=['a','b','inconclusive'];

export function assess(spec,rows,today=dayNow()){
  const {start,end,goal,minimum,margin}=spec;
  const days=windowDays(start,end);
  const available=rows.filter(r=>r.day>=start&&r.day<=end&&r.day<today);
  const aRows=available.filter(r=>targetKey(r)===spec.a.key);
  const bRows=available.filter(r=>targetKey(r)===spec.b.key);
  const aDays=new Set(aRows.map(r=>r.day)),bDays=new Set(bRows.map(r=>r.day));
  const common=Array.from(aDays).filter(day=>bDays.has(day)).sort();
  const dates=new Set(common);
  const a=metrics(aRows.filter(r=>dates.has(r.day)),goal);
  const b=metrics(bRows.filter(r=>dates.has(r.day)),goal);
  const count=goal==='projectCost'?'qualified':'conversions';
  const outcome={days,common,a,b,count,coverage:{a:aDays.size,b:bDays.size},improvement:null,leader:null};
  const result=(status,reason)=>({...outcome,status,reason});
  if(today<=end)return result('observing','实验周期尚未结束，指标仅含已经结束的共同日期。');
  if(dates.size!==days)return result('missing','部分日期没有两组完整报表，请按日补齐后再比较。');
  if(goal==='projectCost'&&(a.provisional||b.provisional))return result('feedback','有回访空白或待核实线索，暂缓判断项目成本。');
  if(!a.cost||!b.cost||a[count]<minimum||b[count]<minimum)
    return result('sample','两组都要有消耗，且每组至少有 '+minimum+(count==='qualified'?' 个有效项目。':' 次平台转化。'));
  const pct=100*(1-(b.cost*a[count])/(a.cost*b[count]));
  outcome.improvement=Math.round(pct*100)/100;
  if(Math.abs(pct)+1e-9<margin)return result('close','成本差异小于预设幅度，暂不选出更优组。');
  outcome.leader=pct>0?'b':'a';
  return result('direction',outcome.leader.toUpperCase()+' 组单位成本较低。请同时核实结果数量、受众和同期其他调整。');
}

export function studioStore(db,{write,rules,journal}){
  db.exec(`CREATE TABLE IF NOT EXISTS creatives (
    id INTEGER PRIMARY KEY,space TEXT NOT NULL,title TEXT NOT NULL,product TEXT NOT NULL,variant TEXT NOT NULL,
    script TEXT NOT NULL,share INTEGER NOT NULL,archived INTEGER NOT NULL DEFAULT 0,
    revision INTEGER NOT NULL DEFAULT 1,created TEXT NOT NULL,updated TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS creative_links (
    space TEXT NOT NULL,platform TEXT NOT NULL,account TEXT NOT NULL,objectId TEXT NOT NULL,
    assetId INTEGER NOT NULL REFERENCES creatives(id),PRIMARY KEY(space,platform,account,objectId)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS links_asset ON creative_links(assetId);
  CREATE TABLE IF NOT EXISTS creative_media (
    id INTEGER PRIMARY KEY AUTOINCREMENT,assetId INTEGER NOT NULL REFERENCES creatives(id),file TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,mime TEXT NOT NULL,size INTEGER NOT NULL,ts TEXT NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS media_asset ON creative_media(assetId);
  CREATE TABLE IF NOT EXISTS experiments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,space TEXT NOT NULL,status TEXT NOT NULL,spec TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1,created TEXT NOT NULL,updated TEXT NOT NULL,results TEXT NOT NULL DEFAULT '[]'
  ) STRICT;
  CREATE INDEX IF NOT EXISTS experiments_space ON experiments(space,status,id);`);
  const lookup=db.prepare('SELECT * FROM creatives WHERE space=? AND id=?');
  const linked=db.prepare(`SELECT l.platform,l.account,l.objectId,c.id,c.title,c.product,c.variant,c.revision,c.archived
    FROM creative_links l JOIN creatives c ON c.id=l.assetId AND l.space=c.space WHERE l.space=?`);
  const mediaStmt=db.prepare(`SELECT m.* FROM creative_media m JOIN creatives c ON c.id=m.assetId WHERE c.space=? AND m.id=?`);
  const studyStmt=db.prepare('SELECT * FROM experiments WHERE space=? AND id=?');
  const readAsset=(s,id)=>{
    const row=lookup.get(spaceOf(s),num(id,'素材档案编号'));
    check(row,'素材档案不存在');return row;
  };
  const assertVersion=(row,revision)=>check(row.revision===revision,'记录已更新，请重新打开后再操作');
  function listTargets(s){
    const space=spaceOf(s);
    const rows=db.prepare(`SELECT t.*,l.assetId,g.scene,g.opening FROM (
        SELECT platform,account,objectId,name,MAX(day) AS lastDay FROM facts
        WHERE space=? AND level='material' GROUP BY platform,account,objectId
      ) t LEFT JOIN creative_links l ON l.space=? AND t.platform=l.platform AND t.account=l.account AND t.objectId=l.objectId
      LEFT JOIN material_labels g ON g.space=? AND t.platform=g.platform AND t.account=g.account AND t.objectId=g.objectId
      ORDER BY t.lastDay DESC,t.platform,t.account,t.objectId`).all(space,space,space);
    const refs=new Map(linked.all(space).map(o=>[o.id,{...ref(o),archived:!!o.archived}]));
    return rows.map(({scene,opening,...o})=>({...o,key:targetKey(o),tags:{scene:scene||'',opening:opening||''},creative:refs.get(o.assetId)??null}));
  }
  function assetRefs(s){return new Map(linked.all(spaceOf(s)).map(r=>[targetKey(r),ref(r)]))}
  function ideaLinks(space){
    return db.prepare(`SELECT id,status,json_extract(payload,'$.title') title,json_extract(payload,'$.target') target,
      json_extract(payload,'$.experimentId') experimentId FROM ideas
      WHERE space=? AND json_extract(payload,'$.query.level')='material' ORDER BY id DESC`).all(space);
  }
  function saveAsset(v){
    const space=spaceOf(v.space),prev=v.id?readAsset(space,v.id):null;
    if(prev)assertVersion(prev,v.revision);
    check(typeof v.share==='boolean','请确认文案共享设置');
    const fields=[word(v.title,100,'素材标题'),optional(v.product,64,'产品'),optional(v.variant,40,'版本'),
      optional(v.script,12000,'文案'),Number(v.share)];
    check(Array.isArray(v.targets)&&v.targets.length<=200&&new Set(v.targets).size===v.targets.length,'关联项重复或超过 200 条');
    const candidates=toKeys(listTargets(space));
    const selected=v.targets.map(key=>{
      const row=candidates.get(key);
      check(row,'素材记录不存在，请核对平台和账户');
      check(!row.assetId||row.assetId===prev?.id,'该投放素材已绑定其他档案，请先解除原关联');
      return row;
    });
    const t=now();
    let id=prev?.id;
    if(prev){
      db.prepare('UPDATE creatives SET title=?,product=?,variant=?,script=?,share=?,revision=revision+1,updated=? WHERE id=?').run(...fields,t,id);
      db.prepare('DELETE FROM creative_links WHERE assetId=?').run(id);
    }else id=db.prepare('INSERT INTO creatives(space,title,product,variant,script,share,created,updated) VALUES(?,?,?,?,?,?,?,?)')
      .run(space,...fields,t,t).lastInsertRowid;
    const add=db.prepare('INSERT INTO creative_links(space,platform,account,objectId,assetId) VALUES(?,?,?,?,?)');
    for(const r of selected)add.run(space,r.platform,r.account,r.objectId,id);
    return {id,revision:(prev?.revision||0)+1};
  }
  function assetAction(v){
    if(v.op==='save')return saveAsset(v);
    const row=readAsset(v.space,v.id);
    assertVersion(row,v.revision);
    pick(v.op,['archive','restore'],'操作');
    db.prepare('UPDATE creatives SET archived=?,revision=revision+1,updated=? WHERE id=?').run(Number(v.op==='archive'),now(),row.id);
    return {id:row.id,revision:row.revision+1};
  }
  const touchAsset=id=>db.prepare('UPDATE creatives SET revision=revision+1,updated=? WHERE id=?').run(now(),id);
  function media(space,id){
    const r=mediaStmt.get(spaceOf(space),num(id,'视频编号'));check(r,'视频不存在');return r;
  }
  function attach(v,uploaded){
    const r=readAsset(v.space,v.id);assertVersion(r,v.revision);
    const {file,name,mime,size}=uploaded;
    check(/^[a-f0-9-]{36}$/.test(file)&&size>0,'视频无效');
    const result=db.prepare('INSERT INTO creative_media(assetId,file,name,mime,size,ts) VALUES(?,?,?,?,?,?)')
      .run(r.id,file,word(name,200,'文件名'),mime,size,now());
    touchAsset(r.id);
    return {id:result.lastInsertRowid,revision:r.revision+1};
  }
  function detach(v){
    const r=readAsset(v.space,v.id);assertVersion(r,v.revision);
    const m=media(v.space,v.mediaId);check(m.assetId===r.id,'视频与档案不匹配');
    db.prepare('DELETE FROM creative_media WHERE id=?').run(m.id);touchAsset(r.id);
    return m.file;
  }
  // Restrict the daily facts scan to the requested page of creative bindings.
  const pageRows=db.prepare(`SELECT f.day,f.platform,f.account,f.objectId,f.cents,f.impressions,f.clicks,f.conversions,
      f.leads,f.qualified,f.pending,f.quoted,f.won
    FROM json_each(?) t CROSS JOIN facts f
    WHERE f.space=? AND f.level='material' AND f.platform=json_extract(t.value,'$[0]')
      AND f.account=json_extract(t.value,'$[1]') AND f.objectId=json_extract(t.value,'$[2]')
      AND f.day BETWEEN ? AND ?`);
  function library(q,web=false){
    const space=spaceOf(q.space);
    const all=listTargets(space);
    const query=resolveQuery({space,level:'material',start:q.start,end:q.end},all[0]?.lastDay);
    const ideas=Map.groupBy(ideaLinks(space),r=>r.target);
    const links=Map.groupBy(all,r=>r.assetId);
    const files=web?new Map(db.prepare(`SELECT m.assetId,count(*) n,max(m.id) cover FROM creative_media m JOIN creatives c ON c.id=m.assetId
      WHERE c.space=? GROUP BY m.assetId`).all(space).map(o=>[o.assetId,o])):null;
    const status=pick(q.status??'active',['active','archived','unfiled','all'],'素材状态');
    const filter=searchTerm(q.search);
    let list;
    if(q.id!=null)list=[readAsset(space,q.id)];
    else if(status==='unfiled')list=(links.get(null)||[]).map(t=>({title:t.name,target:t,id:null,product:'',variant:'',revision:0}));
    else list=db.prepare(`SELECT id,title,product,variant,revision,share,archived,updated,length(script)>0 hasCopy
      FROM creatives WHERE space=? AND (?='all' OR archived=?) ORDER BY updated DESC,id DESC`)
        .all(space,status,Number(status==='archived'));
    const bindings=r=>r.target?[r.target]:links.get(r.id)||[];
    if(filter)list=list.filter(r=>[r.title,r.product,r.variant,...bindings(r).flatMap(t=>[t.name,t.key,t.tags.scene,t.tags.opening])]
      .some(s=>contains(s,filter)));
    const limit=limitOf(q.limit),offset=offsetOf(q.offset);
    const page=list.slice(offset,offset+limit);
    const selected=page.flatMap(bindings).map(t=>[t.platform,t.account,t.objectId]);
    const rowsBy=Map.groupBy(pageRows.all(JSON.stringify(selected),space,query.start,query.end),targetKey);
    const items=page.map(r=>{
      const targets=bindings(r),facts=targets.flatMap(t=>rowsBy.get(t.key)||[]);
      const bound=targets.flatMap(t=>ideas.get(t.key)||[]);
      const detail=q.id!=null;
      const item={...ref(r),archived:!!r.archived,updated:r.updated,totals:aggregate(facts),
        targets:targets.map(t=>detail?{...t,totals:aggregate(rowsBy.get(t.key)||[])}:publicArm(t)),
        suggestions:detail?bound:bound.length};
      if(web){
        item.share=!!r.share;item.hasCopy=!!(r.hasCopy||r.script);
        item.videos=files.get(r.id)?.n||0;
        item.cover=files.get(r.id)?.cover;
        if(detail){
          const keys=new Set(targets.map(t=>t.key));
          item.experiments=db.prepare('SELECT id,status,spec FROM experiments WHERE space=? ORDER BY updated DESC').all(space)
            .flatMap(({id,status,spec})=>{
              const {a,b,title}=JSON.parse(spec);
              return [a,b].some(t=>t.creative?.id===r.id||(!t.creative&&keys.has(t.key)))?[{id,status,title}]:[];
            });
        }
        if(detail)item.media=db.prepare('SELECT id,name,size,mime,ts FROM creative_media WHERE assetId=? ORDER BY id DESC').all(r.id);
      }
      if(detail&&(web||r.share))item.script=r.script;
      return item;
    });
    return {query,total:list.length,offset,items};
  }

  function readStudy(s,id){
    const row=studyStmt.get(spaceOf(s),num(id,'实验编号'));check(row,'实验不存在');return row;
  }
  function studySpec(v,space){
    const set=toKeys(listTargets(space)),a=set.get(v.a),b=set.get(v.b);
    check(a&&b&&a.key!==b.key,'请选择两条不同的投放素材');
    check(a.platform===b.platform&&a.account===b.account,'A、B 两组须来自同一平台和账户');
    check(!a.assetId||a.assetId!==b.assetId,'两组关联了同一份素材档案，请为不同版本分别建档');
    const start=date(v.start),end=date(v.end);
    check(windowDays(start,end)<=90,'单次实验最多 90 天');
    const goal=pick(v.goal,goals,'实验指标'),p=rules(space);
    const margin=num(v.margin??10,'差异门槛',100);
    const minimum=num(v.minimum??(goal==='cpa'?p.minConversions:p.minProjects),'最低样本',100000);
    check(margin>0&&minimum>0,'门槛需为正整数');
    let origin=null;
    if(v.ideaId){
      const idea=ideaLinks(space).find(o=>o.id===num(v.ideaId,'建议编号'));
      check(idea&&[a.key,b.key].includes(idea.target),'来源建议须针对所选素材');
      origin={id:idea.id,title:idea.title};
    }
    return {title:word(v.title,100,'实验名称'),variable:word(v.variable,40,'测试变量'),hypothesis:word(v.hypothesis,600,'实验假设'),
      a:publicArm(a),b:publicArm(b),start,end,goal,minimum,margin,origin};
  }
  const rowsFor=db.prepare(`SELECT day,platform,account,objectId,cents,impressions,clicks,conversions,leads,qualified,pending,quoted,won
      FROM facts WHERE space=? AND level='material' AND platform=? AND account=? AND objectId IN (?,?)
      AND day BETWEEN ? AND ? ORDER BY day,objectId`);
  function studyResult(row){
    const spec=JSON.parse(row.spec);
    const [platform,account,a]=spec.a.key.split('/'),b=spec.b.key.split('/')[2];
    const query=resolveQuery({space:row.space,level:'material',platform,account,start:spec.start,end:spec.end});
    const rows=rowsFor.all(row.space,platform,account,a,b,spec.start,spec.end);
    const result=assess(spec,rows);
    const syncDays=[...new Set(journal.problems(query).filter(p=>p.axis==='daily').map(p=>p.day))].sort();
    if(syncDays.length){
      const dates=syncDays.slice(0,3).join('、')+(syncDays.length>3?' 等 '+syncDays.length+' 天':'');
      Object.assign(result,{status:'sync',leader:null,improvement:null,syncDays,
        reason:dates+' 的素材日报同步未完成，现有记录可能未更新。补齐后再比较两组成本。'});
    }
    // A new human decision invalidates pending analysis but leaves the evidence comparison unchanged.
    // Preserve existing healthy snapshots, including after a retry with identical data.
    const evidence=digest([spec,rows,result.status,result.common,...syncDays]);
    const snapshot=digest([evidence,row.id,row.space,row.status,row.revision]);
    return {id:row.id,revision:row.revision,status:row.status,updated:row.updated,spec,query,snapshot,result,evidence};
  }
  function writeStudy(v){
    const space=spaceOf(v.space),t=now();
    const row=v.id?readStudy(space,v.id):null;
    if(row)assertVersion(row,v.revision);
    const op=pick(v.op,['save','start','close','reopen','discard'],'实验操作');
    if(op==='save'){
      check(!row||row.status==='draft','开始观察后无法修改实验条件');
      const spec=JSON.stringify(studySpec(v,space));
      if(!row){
        const id=db.prepare("INSERT INTO experiments(space,status,spec,created,updated) VALUES(?,'draft',?,?,?)")
          .run(space,spec,t,t).lastInsertRowid;
        return {id,revision:1};
      }
      db.prepare('UPDATE experiments SET spec=?,updated=?,revision=revision+1 WHERE id=?').run(spec,t,row.id);
    }else{
      check(row,'实验不存在');
      if(op==='discard'){
        check(row.status==='draft','只能删除草稿');
        db.prepare("DELETE FROM experiments WHERE id=? AND status='draft'").run(row.id);
        return {discarded:true};
      }
      const results=JSON.parse(row.results);
      if(op==='start'){
        check(row.status==='draft','该实验已开始');
        const old=JSON.parse(row.spec);
        const fresh=studySpec({...old,a:old.a.key,b:old.b.key,ideaId:old.origin?.id},space);
        check(digest(old)===digest(fresh),'素材档案或标签已变化，请编辑并保存最新实验条件');
      }else if(op==='close'){
        check(row.status==='active','仅观察中的实验可以结案');
        const live=studyResult(row);
        check(live.result.status!=='sync','实验期间的素材日报同步未完成，请补齐后再结案');
        check(v.snapshot===live.snapshot,'实验数据已变化，请重新核对后再结案');
        const decision=pick(v.decision,decisions,'结论');
        check(decision==='inconclusive'||live.result.status==='direction','数据或差异不足，只可记录暂不选用');
        results.push({ts:t,decision,note:word(v.note,1000,'复盘结论'),snapshot:live.evidence,result:live.result});
      }else check(row.status==='closed','只有已结案的实验可以重新观察');
      db.prepare('UPDATE experiments SET status=?,results=?,updated=?,revision=revision+1 WHERE id=?')
        .run(op==='close'?'closed':'active',JSON.stringify(results),t,row.id);
    }
    return {id:row.id,revision:row.revision+1};
  }
  function studies(q,web=false){
    const space=spaceOf(q.space),status=pick(q.status??'all',['draft','active','closed','all'],'实验状态');
    const all=q.id!=null?[readStudy(space,q.id)]:db.prepare(`SELECT * FROM experiments WHERE space=? AND (?='all' OR status=?) ORDER BY updated DESC,id DESC`).all(space,status,status);
    const offset=offsetOf(q.offset),limit=limitOf(q.limit),filter=searchTerm(q.search);
    const matches=filter?all.filter(r=>{const s=JSON.parse(r.spec);return [s.title,s.variable,s.hypothesis,s.a.name,s.b.name].some(txt=>contains(txt,filter))}):all;
    const suggestions=Map.groupBy(ideaLinks(space),item=>item.experimentId);
    const items=matches.slice(offset,offset+limit).map(row=>{
      const {evidence,...current}=studyResult(row),results=JSON.parse(row.results);
      const last=results.at(-1);
      if(last){
        current.lastDecision={ts:last.ts,decision:last.decision,changed:evidence!==last.snapshot};
        if(q.id!=null)current.lastDecision.result=last.result;
        if(web&&q.id!=null)current.history=results;
      }
      current.suggestions=suggestions.get(row.id)||[];
      return current;
    });
    return {space,total:matches.length,offset,items};
  }
  function validateExperiment(input,view){
    if(input.experimentId==null){
      check(input.experimentSnapshot==null,'缺少实验编号');return;
    }
    const item=studyResult(readStudy(view.query.space,input.experimentId));
    check(item.status!=='draft','草稿实验暂不接收建议');
    check(item.snapshot===input.experimentSnapshot,'实验快照已变化，请重新读取实验');
    check(digest(item.query)===digest(view.query),'报表和实验范围不一致');
    check(input.suggestions.every(s=>s&&[item.spec.a.key,item.spec.b.key].includes(s.target)),'建议须明确指向实验 A 或 B 对应的素材');
    return item.spec.goal;
  }
  function seed(){
    const targets=listTargets('demo');
    const products=['站房监控','工程配套','车牌识别相机','车位检测','电梯四合一','渠道产品'];
    const hooks=[
      ['老站房升级，原来的监控还能用吗？先核对采样口位置。','实拍采样口，沿巡检路线找出监控盲区。'],
      ['做监控工程，报价之前先确认这三件事。','带你看一次现场勘查，按点位逐项核对设备。'],
      ['下雨天，出入口的车牌还能看清吗？','现场演示逆光入口，观察车辆进出时的识别画面。'],
      ['充电车位被燃油车占了，物业怎么知道？','从车位现场看一次占位检测流程。'],
      ['电动车进电梯，物业能及时收到提醒吗？','拍摄电梯入口，演示检测和提醒流程。'],
      ['给园区配监控，先从哪几个场景选型？','面对工程商，把常见的选型问题逐个讲清。']
    ];
    for(const r of targets){
      const i=Number(r.objectId[2]),j=Number(r.objectId[3]);
      if(!/^80[0-5][01]$/.test(r.objectId)||r.assetId||!r.name)continue;
      saveAsset({space:'demo',title:r.name,product:products[i],variant:j?'B · 实拍版':'A · 问题版',
        script:hooks[i][j],share:true,targets:[r.key]});
    }
    const localA=targets.find(t=>t.objectId==='8000'),localB=targets.find(t=>t.objectId==='8001');
    if(localA&&localB){
      const local=writeStudy({space:'demo',op:'save',title:'站房改造 · 问题与现场实拍',variable:'开场形式',
        hypothesis:'保持投放地域一致，观察采样口实拍能否带来更多明确的改造需求。',a:localA.key,b:localB.key,
        start:shift(localA.lastDay,-6),end:localA.lastDay,goal:'projectCost',margin:10});
      writeStudy({...local,space:'demo',op:'start'});
    }
    const a=targets.find(t=>t.objectId==='8010'),b=targets.find(t=>t.objectId==='8011');
    if(!a||!b)return;
    const end=shift(a.lastDay,-4);
    const v=writeStudy({space:'demo',op:'save',title:'工程商获客 · 开场对比',variable:'开场形式',
      hypothesis:'对比问题切入和安装现场实拍，观察哪一版带来的有效项目成本更低。',a:a.key,b:b.key,
      start:shift(end,-6),end,goal:'projectCost',margin:10});
    writeStudy({...v,space:'demo',op:'start'});
  }
  return {listTargets,library,assetRefs,studies,readAsset,media,validateExperiment,seed,
    assetAction:v=>write(()=>assetAction(v)),studyAction:v=>write(()=>writeStudy(v)),
    attach:(v,file)=>write(()=>attach(v,file)),detach:v=>write(()=>detach(v))};
}
