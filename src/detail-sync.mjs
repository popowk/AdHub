import {randomUUID} from 'node:crypto';
import {check,dayNow,date,digest,num,shift,span} from './domain.mjs';

import {meaningfulSettings} from './delivery.mjs';

const labels={settings:'投放设置',recheck:'复核日报',days:'项目日报',hours:'分时',pairs:'素材关联'};
const reasons={conversion:'转化列未加载',ambiguous:'转化列重复',values:'指标数值未加载',project:'报表中未匹配到该项目',
  range:'平台限制分日查询跨度',unavailable:'管理列表未显示该计划',incomplete:'项目可见，但未读取到可核对的设置',reviewed:'日报差异已处理，待重新核对明细',
  settingsDate:'管理页未开放历史日期',platform:'平台提示报表加载失败',
  rejected:'工作台未通过明细校验',settings:'未读到计划设置',identity:'账户未通过核对',calendar:'日期未通过核对',columns:'报表字段或口径异常',pages:'翻页不完整',
  totals:'合计与明细不符',loading:'报表未就绪',timeout:'读取超时',filter:'未确认唯一项目筛选',empty:'有投放但报表未返回对应明细',
  noMaterials:'平台基础素材报表当日为 0 行，已保留项目日报',noVideo:'平台当日有素材，但未返回该计划的视频关联',
  daily:'未找到对应日报',report:'平台报表未通过核对',network:'工作台未确认接收'};
const metrics=['cents','impressions','clicks','conversions'];
const valid=s=>typeof s==='string'&&/^[1-9]\d{4,24}$/.test(s);
const id=v=>{check(valid(v),'明细必须包含原始文本 ID');return v};
const sum=(rows,k)=>rows.reduce((s,r)=>s+r[k],0);
const signature=r=>digest(metrics.map(k=>r[k]));
const retryDelay=attempt=>Math.min(1440,5*3**Math.min(attempt-1,6))*60000;
const needsReview=reason=>reason==='totals'||reason==='daily';
const mismatch=(rows,base)=>{
  const names=['消耗(分)','展示','点击','转化'];
  return metrics.flatMap((k,i)=>{
    const n=sum(rows,k);
    return n===base[k]?[]:[names[i]+' '+base[k]+' → '+n];
  }).join('、');
};
const add=(map,key,v)=>{if(!map.has(key))map.set(key,[]);map.get(key).push(v)};
const accountOf=owner=>owner.startsWith('ad:')?{platform:'ad',account:owner.slice(3)}:{platform:'local',account:owner};
const lastDay=()=>shift(dayNow(),-1);

// Daily coverage is independent of hourly and creative coverage. In particular
// upgrading a fully backfilled account still queues all missing detail days.
export function detailSyncStore(db,{write,ingest,delivery}){
  db.exec(`CREATE TABLE IF NOT EXISTS detail_state(
    owner TEXT,kind TEXT,day TEXT,plan TEXT,stamp TEXT,attempt INTEGER,due INTEGER,reason TEXT,
    PRIMARY KEY(owner,kind,day,plan)) STRICT;
    CREATE TABLE IF NOT EXISTS detail_ticket(
    owner TEXT PRIMARY KEY,token TEXT,spec TEXT,expires INTEGER) STRICT;
    CREATE TABLE IF NOT EXISTS detail_events(
    id INTEGER PRIMARY KEY,owner TEXT,at TEXT,message TEXT) STRICT;
    CREATE INDEX IF NOT EXISTS detail_event_owner ON detail_events(owner,id);
    CREATE INDEX IF NOT EXISTS hourly_review ON breakdowns(space,dimension,level,platform,account,objectId,day);`);
  const base=db.prepare(`SELECT f.day,f.objectId plan,f.cents,f.impressions,f.clicks,f.conversions,
    EXISTS(SELECT 1 FROM breakdowns b WHERE b.space='live' AND b.level='plan' AND b.dimension='hour' AND
      b.platform=f.platform AND b.account=f.account AND b.day=f.day AND b.objectId=f.objectId) hours,
    EXISTS(SELECT 1 FROM plan_media m WHERE m.platform=f.platform AND m.account=f.account AND m.planId=f.objectId AND m.day=f.day) pairs
    FROM facts f WHERE f.space='live' AND f.level='plan' AND f.platform=? AND f.account=? AND f.day<=?
    AND (f.cents>0 OR f.impressions>0 OR f.clicks>0 OR f.conversions>0) ORDER BY f.day DESC,f.objectId`);
  // A setting belongs to an account + project, never to every day of a
  // campaign. A date range is only a hint for locating archived projects.
  const plans=db.prepare(`SELECT f.objectId plan,max(f.day) day,s.at,s.config,s.source,
    max(r.day IS NOT NULL) reported,
    max(CASE WHEN f.platform='local' AND json_extract(r.config,'$.投放类型')='搜索' THEN 1 ELSE 0 END) search
    FROM facts f LEFT JOIN plan_settings s ON s.platform=f.platform AND s.account=f.account AND s.planId=f.objectId
    LEFT JOIN plan_report_fields r ON r.platform=f.platform AND r.account=f.account AND r.planId=f.objectId AND r.day=f.day
    WHERE f.space='live' AND f.level='plan' AND f.platform=? AND f.account=? AND f.day<=?
    GROUP BY f.objectId ORDER BY day DESC,f.objectId`);
  const current=db.prepare('SELECT source,config FROM plan_settings WHERE platform=? AND account=? AND planId=?');
  const rows=db.prepare('SELECT * FROM detail_state WHERE owner=?');
  const save=db.prepare('INSERT OR REPLACE INTO detail_state VALUES(?,?,?,?,?,?,?,?)');
  const ticket=db.prepare('SELECT * FROM detail_ticket WHERE owner=?');
  const unlock=db.prepare('DELETE FROM detail_ticket WHERE owner=?');
  const fact=db.prepare("SELECT * FROM facts WHERE space='live' AND platform=? AND account=? AND level=? AND day=? AND objectId=?");
  const videoDays=db.prepare(`SELECT day,count(*) n FROM facts WHERE space='live' AND platform='local'
    AND level='material' AND account=? AND day BETWEEN ? AND ? GROUP BY day ORDER BY day DESC`);
  const events=db.prepare('SELECT at,message FROM detail_events WHERE owner=? ORDER BY id DESC LIMIT 24');
  function record(owner,message){
    db.prepare('INSERT INTO detail_events(owner,at,message) VALUES(?,?,?)').run(owner,new Date().toISOString(),message);
    db.prepare('DELETE FROM detail_events WHERE owner=? AND id NOT IN (SELECT id FROM detail_events WHERE owner=? ORDER BY id DESC LIMIT 24)').run(owner,owner);
    return {ok:true,status:message};
  }
  function inspect(owner){
    const {platform,account}=accountOf(owner),through=lastDay(),ad=platform==='ad';
    const facts=base.all(platform,account,through).filter(r=>valid(r.plan));
    const from=shift(through,-748),map=new Map(rows.all(owner).map(r=>[[r.kind,r.day,r.plan].join('/'),r]));
    const status={total:0,hours:0,pairs:0,waiting:0,paused:0,expired:0,from,through,events:events.all(owner)};
    const kept=new Set(db.prepare("SELECT day,objectId FROM desktop_differences WHERE owner=? AND kept=1 AND level='plan'")
      .all(owner).map(r=>r.day+'/'+r.objectId));
    const pending={days:[],hours:[],pairs:[],settings:[]},reviews=new Map();
    status.ready=0;status.nextRetry=null;status.issues=[];
    const now=Date.now();
    function consider(kind,r){
      const prev=map.get([kind,kind==='settings'?'':r.day,r.plan].join('/'));
      if(kind==='days'?prev?.stamp==='ok':kind!=='settings'&&r[kind]&&(!prev||prev.stamp===signature(r))){
        status[kind]++;return;
      }
      if(prev?.attempt){
        if((kind==='hours'||kind==='pairs')&&prev.reason==='totals'&&kept.has(r.day+'/'+r.plan)){
          status.paused++;return;
        }
        status.waiting++;
        const issue=labels[kind]+' · '+r.day+' · '+(reasons[prev.reason]||reasons.report);
        status.issue??=issue;
        if(status.issues.length<12)status.issues.push({day:r.day,kind,plan:r.plan,attempt:prev.attempt,issue,due:prev.due>now?new Date(prev.due).toISOString():null});
        if(prev.due>now)status.nextRetry=Math.min(status.nextRetry??Infinity,prev.due);
        else status.ready++;
        if(kind!=='settings'&&!ad&&needsReview(prev.reason)){
          const prior=map.get('recheck/'+r.day+'/');
          // Pre-review receipts contain only a log message. Request one
          // fresh report to populate the comparison, then resume cooldown.
          if(!prior||prior.due<=now||prior.stamp==='ok'){
            if(!reviews.has(r.day))reviews.set(r.day,{day:r.day,plan:'',attempt:prior?.attempt||0,targets:new Map()});
            reviews.get(r.day).targets.set(r.plan,signature(r));
          }
        }
      }
      if(!prev||prev.due<=now)pending[kind].push({...r,attempt:prev?.attempt||0,reason:prev?.reason,priority:!!prev?.attempt&&prev.due===0});
    }
    for(const r of facts){
      if(r.day<from&&!ad){status.expired++;continue}
      status.total++;
      for(const kind of ['hours','pairs'])consider(kind,r);
    }
    status.plans=0;status.settings=0;status.settingsDue=0;status.reportOnly=0;
    for(const p of plans.all(platform,account,through)){
      if(!valid(p.plan))continue;
      status.plans++;
      const last=map.get('settings//'+p.plan);
      if(p.source==='web'){status.settings++;continue}
      if(p.config&&meaningfulSettings(JSON.parse(p.config))){
        status.settings++;
        // Refresh active plans once per day, even when yesterday's numbers
        // came from the data center instead of the management list.
        if(p.day<shift(through,-6)||Math.max(Date.parse(p.at),Number(last?.stamp)||0)>now-86400000)continue;
      }
      if(!p.config&&p.reported)status.reportOnly++;
      status.settingsDue++;
      consider('settings',{day:p.day,plan:p.plan,refresh:!!p.config,needsFields:!p.reported&&!p.config,search:!!p.search});
    }
    if(ad){
      status.days=0;
      status.first=facts.findLast(r=>r.cents>0)?.day||'';
      for(let day=through;day>=from;day=shift(day,-1))consider('days',{day,plan:''});
    }
    if(status.nextRetry)status.nextRetry=new Date(status.nextRetry).toISOString();
    status.toReview=reviews.size;
    return {status,pending,ad,facts,reviews};
  }
  function reserve(owner,task,items){
    const spec={...task,items};
    db.prepare('INSERT OR REPLACE INTO detail_ticket VALUES(?,?,?,?)').run(owner,task.token,JSON.stringify(spec),Date.now()+300000);
    return {ok:true,status:'待查'+labels[task.kind],task};
  }
  function next(owner,recheck,settings,retryRanges,historyOnly,retryDetail,projectColumn){
    const {status,pending,ad,reviews}=inspect(owner);
    // A catch-up run can finish the daily ledger before requesting the
    // hourly and creative details generated by each newly covered day.
    const dailyOnly=ad&&historyOnly;
    if(!dailyOnly&&settings===true&&pending.settings.length){
      // Unseen plans first. A failed, deleted plan cannot starve other IDs.
      const list=pending.settings.sort((a,b)=>Number(b.priority)-Number(a.priority)||a.attempt-b.attempt||Number(a.refresh)-Number(b.refresh));
      const end=list[0].day,first=shift(end,-29);
      const search=list[0].search;
      const items=list.filter(r=>r.search===search&&r.day>=first&&r.day<=end).slice(0,8);
      const start=items.reduce((d,r)=>r.day<d?r.day:d,end);
      const reportDays=Object.fromEntries(items.filter(r=>r.needsFields).map(r=>[r.plan,r.day]));
      return reserve(owner,{kind:'settings',start,end,planIds:items.map(r=>r.plan),reportDays,...search?{search:true}:{},token:randomUUID()},items);
    }
    // Only an upgraded runner can collect a dated daily report independent
    // of the regular history cursor. The account and date remain ticket-bound.
    if(recheck&&!ad&&reviews.size){
      const {targets,...r}=reviews.values().next().value;
      return reserve(owner,{kind:'recheck',start:r.day,end:r.day,planId:'',token:randomUUID()},[{...r,targets:[...targets]}]);
    }
    // Retry a failed range one day at a time. Unread days and independent
    // dimensions keep moving while a particular date is in cooldown.
    const kinds=(dailyOnly?['days']:['hours','pairs','days']).filter(k=>pending[k].length);
    // Immediately revisit the affected date after a recheck or an explicit
    // retry. Keep the underlying lists in descending date order for batching.
    // Give one due single-day retry a turn, even on large accounts with
    // months of untouched detail. Explicit retries always have precedence.
    const retry=k=>retryDetail&&!ad&&pending[k].find(r=>r.attempt);
    const firstOf=k=>pending[k].find(r=>r.priority)??(retry(k)||pending[k].find(r=>!r.attempt))??pending[k][0];
    kinds.sort((a,b)=>{
      const x=firstOf(a),y=firstOf(b);
      return Number(y.priority)-Number(x.priority)||Number(!!retry(b))-Number(!!retry(a))||x.attempt-y.attempt||y.day.localeCompare(x.day);
    });
    if(!kinds.length){
      if(dailyOnly)return {ok:true,status:status.days===749?'项目日报已核对':'项目日报待重试',pending:749-status.days};
      const count=2*status.total-status.hours-status.pairs-status.paused+(ad?749-status.days:0);
      const due=settings===true||settings==='status'?status.settingsDue:0;
      const note=due?'设置待补或刷新 '+due+' 个计划':'';
      const paused=status.paused?'保留工作台日报，暂停核对 '+status.paused+' 组':'';
      return {ok:true,status:[count?'明细待重试 '+count+' 组':'',note,paused].filter(Boolean).join(' · ')||'可查明细已核对',
        pending:count+due,settingsOnly:count===0&&due>0&&status.paused===0};
    }
    const kind=kinds[0],candidates=pending[kind],first=firstOf(kind);
    // Only an explicit retry may combine failed daily reads or empty
    // material dates. Automatic retries still isolate each failed day.
    const emptyRange=ad&&kind==='pairs'&&['empty','noMaterials'].includes(first.reason);
    const burst=(kind==='days'||emptyRange)&&retryRanges&&first.priority;
    const size=first.attempt&&!burst?1:kind==='days'?30:7,end=first.day;
    let start=shift(end,1-size);
    const localVideos=projectColumn&&!ad&&kind==='pairs';
    if(localVideos&&size>1){
      // One page holds 100 rows. Leave room for videos shared by several
      // plans. Count the entire date range, even dates with no pending plan.
      // An oversized single day must still run with the normal page checks.
      let n=0;
      for(const v of videoDays.all(owner,start,end)){
        n+=v.n;
        if(n>80){start=v.day===end?end:shift(v.day,1);break}
      }
    }
    // The first failure of a paged report can still use project IDs over
    // a single day. Other failures go back to individual filters unless
    // the project is no longer in that filter.
    const split=r=>r.attempt===1&&(r.reason==='pages'||r.reason==='report');
    const group=localVideos&&(!first.attempt||first.reason==='project'||split(first));
    const selected=[],plansInBatch=new Set([first.plan]);
    for(const item of candidates){
      if(item.day>end)continue;
      if(item.day<start)break;
      // A plan can occupy 24 hourly rows. Keep large lists manageable
      // without splitting a single date across separate reads.
      if(!ad&&kind==='hours'&&selected.length>=20&&item.day!==selected.at(-1).day)break;
      if(burst&&!item.priority)break;
      if(burst&&emptyRange&&!['empty','noMaterials'].includes(item.reason))break;
      if(item.attempt&&!first.attempt)continue;
      if(kind==='pairs'&&!ad&&item.plan!==first.plan){
        if(!group||first.attempt&&!(split(first)&&split(item)))continue;
        if(!plansInBatch.has(item.plan)&&plansInBatch.size>=8)continue;
        plansInBatch.add(item.plan);
      }
      if(kind==='days'&&item.day!==shift(end,-selected.length))break;
      selected.push(item);
    }
    const dimensional=group&&(plansInBatch.size>1||first.reason==='project');
    const task={kind,start:selected.at(-1).day,end,planId:!ad&&kind==='pairs'&&!dimensional?first.plan:'',
      ...dimensional?{projectIds:[...plansInBatch]}:{},token:randomUUID()};
    return reserve(owner,task,selected.map(r=>({day:r.day,plan:r.plan,attempt:r.attempt,stamp:kind==='days'?'ok':signature(r)})));
  }
  function reset(owner,remove=false,retryOnly=false){
    if(retryOnly){
      db.prepare('UPDATE detail_state SET due=0 WHERE owner=? AND attempt>0').run(owner);
      return;
    }
    unlock.run(owner);
    db.prepare('DELETE FROM detail_state WHERE owner=? AND (attempt>0 OR kind=?)').run(owner,'days');
    if(remove){
      db.prepare('DELETE FROM detail_events WHERE owner=?').run(owner);
      db.prepare('DELETE FROM detail_state WHERE owner=?').run(owner);
    }
  }
  function reviewed(owner,level,day,plan,decision,message){
    check(db.isTransaction,'差异确认和明细进度必须一起保存');
    if(level==='plan'){
      const t=ticket.get(owner);
      if(t){
        const spec=JSON.parse(t.spec);
        if(spec.kind==='recheck'&&spec.start===day||['hours','pairs'].includes(spec.kind)&&
          spec.items.some(i=>i.plan===plan&&i.day===day))unlock.run(owner);
      }
      if(decision==='resume'){
        db.prepare("UPDATE detail_state SET due=0 WHERE owner=? AND day=? AND plan=? AND kind IN ('hours','pairs') AND reason='totals'").run(owner,day,plan);
      }else if(decision==='platform'){
        // Wake only the affected plan. Let the new details reconcile before
        // requesting another daily recheck, which could repeat the old error.
        db.prepare(`UPDATE detail_state SET due=0,reason='reviewed' WHERE owner=? AND day=? AND plan=?
          AND kind IN ('hours','pairs') AND reason IN ('totals','daily')`).run(owner,day,plan);
      }
    }
    return record(owner,message);
  }
  function checkRecheck(owner,token,day,projects){
    const t=ticket.get(owner);
    check(t&&typeof token==='string'&&t.token===token&&t.expires>Date.now(),'复核任务已失效，请重新领取');
    const spec=JSON.parse(t.spec);
    check(!owner.startsWith('ad:')&&spec.kind==='recheck'&&spec.start===day&&spec.end===day,'复核日期或账户不符');
    if(projects){
      const ids=new Set(projects.map(p=>p?.objectId)),targets=spec.items[0].targets;
      check(targets?.length&&targets.every(([plan])=>ids.has(plan)),'复核缺少待核对的计划');
      for(const [plan,stamp] of targets){
        const prior=fact.get('local',owner,'plan',day,plan);
        check(prior&&signature(prior)===stamp,'复核期间日报已变化，请重新领取');
      }
    }
  }
  function finishRecheck(owner,token,day,summary){
    checkRecheck(owner,token,day);
    check(db.isTransaction,'复核进度必须和日报一起保存');
    unlock.run(owner);
    // One immediate detail retry. Persistent differences, including protected
    // corrections, cannot trigger a tight read/recheck loop.
    save.run(owner,'recheck',day,'','compared',0,Date.now()+6*3600000,'');
    db.prepare("UPDATE detail_state SET due=0 WHERE owner=? AND day=? AND kind IN ('hours','pairs') AND reason IN ('totals','daily')").run(owner,day);
    return record(owner,'复核日报 · '+day+' · '+summary);
  }
  function call(owner,input){
    check(owner&&owner===input.account&&valid(accountOf(owner).account),'桌面授权与账户不一致');
    if(input.op==='next')return next(owner,input.recheck===true,input.settings,input.retryRanges===true,input.historyOnly===true,input.retryDetail===true,input.projectColumn===true);
    const t=ticket.get(owner);
    check(t&&t.token===input.token&&t.expires>Date.now(),'明细任务已失效，请重新领取');
    const spec=JSON.parse(t.spec),{kind,start,end,planId,items}=spec;
    const {account,platform}=accountOf(owner),ad=platform==='ad',ids=[platform,account];
    const title=labels[kind]+' · '+start+(start===end?'':' 至 '+end)+(planId?' · 计划 '+planId:'')+(input.reread===true?' · 已重读':'');
    return write(()=>{
      unlock.run(owner);
      const done=(r,reason)=>{
        const attempt=reason?r.attempt+1:0;
        save.run(owner,kind,kind==='settings'?'':r.day,r.plan,reason?'':kind==='settings'?String(Date.now()):r.stamp,attempt,
          reason?Date.now()+retryDelay(attempt):0,reason||'');
      };
      if(input.op==='failed'){
        const reason=typeof input.reason==='string'&&Object.hasOwn(reasons,input.reason)?input.reason:'report';
        for(const item of items)done(item,reason);
        const minutes=retryDelay(Math.min(...items.map(r=>r.attempt))+1)/60000;
        return record(owner,title+' · '+reasons[reason]+'，'+minutes+' 分钟后可重试');
      }
      if(kind==='settings'){
        const v=input.report;
        check(input.op==='commit'&&v?.kind===kind&&v.account===account&&v.platform===platform&&v.verified===true&&
          v.start===start&&v.end===end&&Array.isArray(v.rows)&&v.rows.length<=items.length,'设置账户或任务不匹配');
        const allowed=new Set(items.map(r=>r.plan)),seen=new Set(),settings=[];
        for(const r of v.rows){
          const plan=id(r?.planId);
          check(allowed.has(plan)&&!seen.has(plan)&&fact.get(...ids,'plan',items.find(i=>i.plan===plan).day,plan),'设置计划重复、已变化或不属于本次任务');
          seen.add(plan);
          if(meaningfulSettings(r.fields))settings.push(r);
        }
        const reports=v.reportRows??[],reported=new Set();
        check(Array.isArray(reports)&&reports.length<=items.length,'项目报表字段数量无效');
        for(const r of reports){
          const plan=id(r?.objectId);
          check(allowed.has(plan)&&!reported.has(plan)&&r.reportFields&&r.day===items.find(i=>i.plan===plan).day,
            '项目报表设置与任务日期或计划不符');
          reported.add(plan);
        }
        const extra=delivery.reportFields(owner,reports);
        const counts=settings.length?delivery.inBatch({platform,account,settings},owner):{settings:0,kept:0};
        let missed=0;
        const issues=new Set();
        for(const r of items){
          const saved=current.get(...ids,r.plan),fresh=settings.find(v=>v.planId===r.plan);
          const ok=saved?.source==='web'||fresh&&saved&&Object.entries(fresh.fields).every(([k,v])=>JSON.parse(saved.config)[k]===v.trim());
          const problem=v.issues?.[r.plan];
          const reason=['settingsDate','incomplete','unavailable'].includes(problem)?problem:'settings';
          if(!ok){missed++;issues.add(reasons[reason])}
          done(r,ok?'':reason);
        }
        return record(owner,title+' · 核对 '+(items.length-missed)+' / '+items.length+' 个计划，写入 '+counts.settings+
          (extra?'，另补项目报表字段 '+extra+' 份':'')+(counts.kept?'，保护原设置 '+counts.kept:'')+(missed?'，未读全 '+missed+' 个，下次重试 · '+[...issues].join('、'):''));
      }
      check(kind!=='recheck','复核需提交完整日报');
      const v=input.report;
      check(input.op==='commit'&&v&&v.account===account&&v.start===start&&v.end===end&&v.kind===kind&&
        (v.planId||'')===planId&&end<=lastDay()&&span(start,end)<=(kind==='days'?30:7),'明细类型、账户、计划或日期与任务不符');
      check(v.metric==='转化数'||!ad&&v.metric==='线索留资数(计费时间)','明细转化口径无效');
      if(spec.projectIds)check(!ad&&kind==='pairs'&&v.dimension==='项目ID'&&Array.isArray(v.videos)&&v.videos.length,
        '按项目关联需要项目 ID 列和独立的视频日报');
      check(Array.isArray(v.rows)&&v.rows.length<=30000&&v.verified===true,'请提交通过汇总核对的完整报表');
      if(!v.rows.length&&kind==='days')check(ad&&v.empty===true,'空项目报表未确认');
      let reportedDays;
      if(ad&&kind==='pairs'&&v.reportedDays!==undefined){
        const days=v.reportedDays;
        check(Array.isArray(days)&&days.length<=7&&days.every(d=>date(d)>=start&&d<=end)&&
          new Set(days).size===days.length&&v.empty===(days.length===0)&&v.rows.every(r=>days.includes(r?.day)),
          '基础素材日期与明细不符');
        reportedDays=new Set(days);
      }
      const daily=new Map(),byPlan=new Map(),byMaterial=new Map(),seen=new Set();
      const clean=(r,level)=>{
        check(r&&date(r.day)>=start&&r.day<=end,'明细日期超出任务范围');
        const obj={day:r.day};
        for(const k of metrics)obj[k]=num(r[k],k);
        if(level==='video')obj.materialId=id(r.objectId);
        else{
          obj.planId=id(r.planId);
          check(spec.projectIds?spec.projectIds.includes(obj.planId):!planId||planId===obj.planId,'素材不属于指定计划');
          if(kind==='hours')obj.bucket=String(num(r.bucket,'小时',23)).padStart(2,'0');
          if(kind==='pairs')obj.materialId=id(r.materialId);
        }
        const key=[level,r.day,obj.planId,obj.materialId,obj.bucket].join('/');
        check(!seen.has(key),'明细包含重复 ID 或小时');seen.add(key);
        if(typeof r.name==='string'&&r.name.trim()&&r.name.trim()!=='-')obj.name=r.name.trim().slice(0,140);
        return obj;
      };
      for(const raw of v.rows){
        const r=clean(raw,'row');
        if(kind==='days')daily.set(r.day+'/'+r.planId,[r]);
        else add(byPlan,r.day+'/'+r.planId,r);
        if(kind==='pairs'&&ad)add(byMaterial,r.day+'/'+r.materialId,r);
      }
      // On local reports only the account-wide, unfiltered video table is
      // authoritative for a missing material daily. Never promote one edge.
      if(!ad&&kind==='pairs'&&v.videos!==undefined){
        check(Array.isArray(v.videos)&&v.videos.length<=30000,'视频日报格式不符');
        for(const raw of v.videos){
          const r=clean(raw,'video');
          byMaterial.set(r.day+'/'+r.materialId,[r]);
        }
      }
      if(spec.projectIds){
        const edges=new Map();
        for(const group of byPlan.values())for(const r of group)add(edges,r.day+'/'+r.materialId,r);
        for(const [key,list] of edges){
          const basis=byMaterial.get(key)?.[0];
          check(basis&&metrics.every(k=>sum(list,k)<=basis[k]+(k==='cents'?Math.ceil(list.length/2):0)),
            '关联素材超出独立视频日报');
        }
      }
      const inserts=[];
      function ensure(level,group){
        const r=group[0],objectId=level==='plan'?r.planId:r.materialId;
        if(fact.get(...ids,level,r.day,objectId))return;
        const name=(level==='plan'?'[项目] ':'')+(r.name||(level==='material'?'视频 ':'')+objectId);
        inserts.push({platform,account,level,day:r.day,objectId,name:name.slice(0,140),cost:sum(group,'cents')/100,
          impressions:sum(group,'impressions'),clicks:sum(group,'clicks'),conversions:sum(group,'conversions')});
      }
      if(kind==='days'){
        for(const group of daily.values())ensure('plan',group);
        if(inserts.length)ingest(inserts,'巨量营销 · 项目报表历史补采');
        for(const item of items)done(item);
        return record(owner,title+' · 新增 '+inserts.length+' 条，核对 '+items.length+' 天');
      }
      const groups=[],accepted=[],errors=[];
      for(const item of items){
        const list=byPlan.get(item.day+'/'+item.plan),baseRow=fact.get(...ids,'plan',item.day,item.plan);
        let reason;
        if(!baseRow||signature(baseRow)!==item.stamp)reason='daily';
        else if(!list?.length)reason=reportedDays?(reportedDays.has(item.day)?'noVideo':'noMaterials'):'empty';
        else{
          const delta=sum(list,'cents')-baseRow.cents;
          if(kind==='hours'?(Math.abs(delta)>Math.ceil(list.length/2)||metrics.slice(1).some(k=>sum(list,k)!==baseRow[k])):
            delta>Math.ceil(list.length/2)||metrics.slice(1).some(k=>sum(list,k)>baseRow[k]))reason='totals';
          if(kind==='pairs'&&!reason)for(const r of list){
            const key=r.day+'/'+r.materialId;
            if(byMaterial.has(key)){
              // The filtered spend is an edge, never the full account total.
              const basis=byMaterial.get(key);
              if(!ad&&metrics.some(k=>r[k]>basis[0][k]+(k==='cents'?1:0))){reason='totals';break}
              continue;
            }
            if(!fact.get(...ids,'material',r.day,r.materialId)){reason='daily';break}
          }
        }
        if(reason){
          const diff=reason==='totals'?mismatch(list,baseRow):'';
          errors.push(item.day+' · 计划 '+item.plan+' · '+reasons[reason]+(diff?'（日报 → 明细，'+diff+'）':''));
          done(item,reason);continue;
        }
        accepted.push(item);groups.push(...list);
      }
      const materialKeys=new Set(groups.map(r=>r.day+'/'+r.materialId));
      if(kind==='pairs')for(const [k,group] of byMaterial)if(materialKeys.has(k))ensure('material',group);
      if(inserts.length)ingest(inserts,(ad?'巨量营销':'本地推')+' · 视频日报补缺');
      const c=groups.length?delivery.inBatch({platform,account,[kind]:groups},owner):{kept:0,different:0};
      for(const item of accepted)done(item);
      return record(owner,title+' · 核对 '+accepted.length+' 组，写入 '+(c[kind]||0)+' 条'+(c.kept?'，保护原明细 '+c.kept+' 组':'')+
        (c.different?'，同日有差额 '+c.different+' 组':'')+(errors.length?'，待重试 '+errors.length+' 组 · '+errors.slice(0,2).join('；'):''));
    });
  }
  return {call,status:owner=>inspect(owner).status,reset,reviewed,checkRecheck,finishRecheck,reportFields:delivery.reportFields};
}
