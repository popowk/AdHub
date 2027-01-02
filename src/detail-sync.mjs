import {reportFieldGaps} from './report-field-gaps.mjs';
import {insightStore} from './placement-reports.mjs';
import {audienceStore,verifyAudience} from './audience.mjs';
import {randomUUID} from 'node:crypto';
import {check,dayNow,date,digest,num,shift,span} from './domain.mjs';

import {verifyPlacement,verifyVideos} from './channel-details.mjs';
import {visible} from './subjects.mjs';
import {meaningfulSettings} from './delivery.mjs';

const videoChannel='账户视频分析';
const labels={reportFields:'历史项目报表字段',chart:'八大人群',insights:'投放分析',audience:'人群分析',channelVideos:videoChannel,origin:'首投核对',ledger:'账户消耗',supplement:'流水缺日补采',channels:'移动端与全域投放',channelDetails:'移动端和全域明细',settings:'投放设置',recheck:'复核日报',days:'项目日报',hours:'分时',pairs:'素材关联'};
const reasons={chartMissing:'图表没有可核对的完整分组，待单日复查',audiencePart:'人群报表仅覆盖部分消耗，待复核',audienceEmpty:'人群报表为空，待复核',conversion:'转化列未加载',ambiguous:'转化列重复',values:'指标数值未加载',project:'报表中未匹配到该项目',
  range:'平台限制分日查询跨度',unavailable:'管理列表未显示该计划',incomplete:'项目可见，但未读取到可核对的设置',reviewed:'日报差异已处理，待重新核对明细',
  settingsDate:'管理页未开放历史日期',platform:'平台提示报表加载失败',
  rejected:'工作台未通过明细校验',settings:'未读到计划设置',identity:'账户未通过核对',calendar:'日期未通过核对',columns:'报表字段或口径异常',pages:'翻页不完整',
  totals:'合计与明细不符',loading:'报表未就绪',timeout:'读取超时',filter:'未确认唯一项目筛选',empty:'有投放但报表未返回对应明细',
  noMaterials:'平台基础素材报表当日为 0 行，已保留项目日报',noVideo:'平台当日有素材，但未返回该计划的视频关联',
  bothEmpty:'基础素材和素材组合报表均为空，等待独立复核',
  daily:'未找到对应日报',report:'平台报表未通过核对',network:'工作台未确认接收'};
const channels=['移动端门店投放','移动端直播投放','移动端内容加热','移动端线索获取','门店全域投放','直播全域投放'];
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
const emptyReasons=new Set(['empty','noMaterials','bothEmpty']);

// Daily coverage is independent of hourly and creative coverage. In particular
// upgrading a fully backfilled account still queues all missing detail days.
export function detailSyncStore(db,{write,ingest,delivery}){
  db.exec(`CREATE TABLE IF NOT EXISTS detail_state(
    owner TEXT,kind TEXT,day TEXT,plan TEXT,stamp TEXT,attempt INTEGER,due INTEGER,reason TEXT,
    PRIMARY KEY(owner,kind,day,plan)) STRICT;
    CREATE TABLE IF NOT EXISTS channel_details(
    owner TEXT,day TEXT,channel TEXT,basis TEXT,report TEXT,
    PRIMARY KEY(owner,day,channel)) STRICT;
    CREATE TABLE IF NOT EXISTS detail_ticket(
    owner TEXT PRIMARY KEY,token TEXT,spec TEXT,expires INTEGER) STRICT;
    CREATE TABLE IF NOT EXISTS detail_events(
    id INTEGER PRIMARY KEY,owner TEXT,at TEXT,message TEXT) STRICT;
    CREATE INDEX IF NOT EXISTS detail_event_owner ON detail_events(owner,id);
    CREATE INDEX IF NOT EXISTS hourly_review ON breakdowns(space,dimension,level,platform,account,objectId,day);`);
  const audiences=audienceStore(db),analysisReports=insightStore(db),fieldGaps=reportFieldGaps(db,delivery);
  const base=db.prepare(`SELECT f.day,f.objectId plan,f.cents,f.impressions,f.clicks,f.conversions,
    EXISTS(SELECT 1 FROM breakdowns b WHERE b.space='live' AND b.level='plan' AND b.dimension='hour' AND
      b.platform=f.platform AND b.account=f.account AND b.day=f.day AND b.objectId=f.objectId) hours,
    EXISTS(SELECT 1 FROM plan_media m WHERE m.platform=f.platform AND m.account=f.account AND m.planId=f.objectId AND m.day=f.day) pairs
    FROM facts f WHERE f.space='live' AND f.level='plan' AND f.platform=? AND f.account=? AND f.day<=?
    AND (f.cents>0 OR f.impressions>0 OR f.clicks>0 OR f.conversions>0) ORDER BY f.day DESC,f.objectId`);
  // A setting belongs to an account + project, never to every day of a
  // campaign. A date range is only a hint for locating archived projects.
  const plans=db.prepare(`SELECT f.objectId plan,max(f.day) day,s.at,s.config,s.source,
    max(r.day) reportDay,
    max(CASE WHEN f.platform='local' AND json_type(r.config,'$.投放类型')='text'
      THEN r.day||':'||json_extract(r.config,'$.投放类型') END) datedType
    FROM facts f LEFT JOIN plan_settings s ON s.platform=f.platform AND s.account=f.account AND s.planId=f.objectId
    LEFT JOIN plan_report_fields r ON r.platform=f.platform AND r.account=f.account AND r.planId=f.objectId AND r.day=f.day
    WHERE f.space='live' AND f.level='plan' AND f.platform=? AND f.account=? AND f.day<=?
    GROUP BY f.objectId ORDER BY day DESC,f.objectId`);
  const current=db.prepare('SELECT source,config FROM plan_settings WHERE platform=? AND account=? AND planId=?');
  const rows=db.prepare('SELECT * FROM detail_state WHERE owner=?');
  const priorPair=db.prepare("SELECT * FROM detail_state WHERE owner=? AND kind='pairs' AND day=? AND plan=?");
  const laterVideo=db.prepare("SELECT 1 FROM plan_media WHERE platform='ad' AND account=? AND day>? LIMIT 1");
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
    const map=new Map(rows.all(owner).map(r=>[[r.kind,r.day,r.plan].join('/'),r]));
    const receipt=map.get('origin//');
    const origin=receipt?.stamp?JSON.parse(receipt.stamp):null;
    const floor=shift(through,-748);
    const from=ad?[floor,origin?.funded,origin?.spent,facts.at(-1)?.day].filter(Boolean).sort()[0]:floor;
    const status={total:0,hours:0,pairs:0,waiting:0,paused:0,expired:0,unavailable:0,unavailableDays:[],from,through,events:events.all(owner)};
    const kept=new Set(db.prepare("SELECT day,objectId FROM desktop_differences WHERE owner=? AND kept=1 AND level='plan'")
      .all(owner).map(r=>r.day+'/'+r.objectId));
    const pending={chart:[],insights:[],audience:[],days:[],hours:[],pairs:[],settings:[],origin:[],ledger:[],supplement:[],channels:[],channelDetails:[],channelVideos:[]},reviews=new Map();
    status.ready=0;status.nextRetry=null;status.issues=[];
    const now=Date.now();
    function consider(kind,r){
      const prev=map.get([kind,kind==='settings'?'':r.day,r.plan].join('/'));
      if(kind==='days'?prev?.stamp==='ok':kind!=='settings'&&r[kind]&&(!prev||prev.stamp===signature(r))){
        status[kind]++;return;
      }
      if(ad&&kind==='pairs'&&prev?.reason==='archiveEmpty'&&prev.stamp===signature(r)){
        status.unavailable++;
        if(status.unavailableDays.at(-1)!==r.day)status.unavailableDays.push(r.day);
        return;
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
        if((kind==='hours'||kind==='pairs')&&!ad&&needsReview(prev.reason)){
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
      if(!p.config&&p.reportDay)status.reportOnly++;
      status.settingsDue++;
      // Older report dimensions are still valid for their own dates only. If
      // a later daily arrived without dimensions, ask for that exact day.
      consider('settings',{day:p.day,plan:p.plan,refresh:!!p.config,needsFields:p.reportDay!==p.day&&!p.config&&
        !fieldGaps.confirmedAbsent(owner,p.day,p.plan,map.get('reportFields/'+p.day+'/'+p.plan)),
        search:p.datedType?.slice(11)==='搜索'});
    }
    status.first=facts.findLast(r=>r.cents>0)?.day||'';
    if(origin)status.origin=origin;
    if(ad){
      status.days=0;status.dayCount=span(from,through);
      for(let day=through;day>=from;day=shift(day,-1))consider('days',{day,plan:''});
      // Only ask once after the standard history has been checked. Do not
      // assume that funding is spend, or move the local product's date cap.
      if(!origin&&status.days>=749)consider('origin',{day:'',plan:''});
      // A financial daily is an account-level observation, never a project.
      // Keep it out of facts, CPA calculations and hourly/creative queues.
      const first=[origin?.funded,origin?.spent].filter(Boolean).sort()[0];
      // An account can have wallet spend but no projects in the data
      // center. Freeze the end of this one-time search at the receipt date.
      const last=status.first?shift(status.first,-1):origin?.through;
      if(first&&first<=last){
        const ledger=status.ledger={from:first,through:last,checked:0,total:span(first,last),rows:[]};
        for(let day=first;day<=last;day=shift(day,365)){
          const end=[last,shift(day,364)].sort()[0],prior=map.get('ledger/'+day+'/');
          const saved=prior?.stamp&&JSON.parse(prior.stamp);
          if(saved&&saved.end>=end){
            ledger.rows.push(...saved.rows.filter(r=>r.day<=end));
            ledger.checked+=span(day,end);
          }else if(status.days===status.dayCount)consider('ledger',{day,end,plan:''});
        }
      }
    }else{
      const covered=db.prepare('SELECT count(*) n FROM desktop_coverage WHERE account=? AND day BETWEEN ? AND ?').get(account,from,through).n===749;
      if(!origin&&covered)consider('origin',{day:'',plan:''});
      if(origin){
        // The search has already proved all days preceding the first spend
        // empty. Continue from the first unverified day on inactive accounts.
        const first=origin.spent||shift(origin.through,1);
        if(first<=through){
          const ledger=status.ledger={from:first,through,checked:0,total:span(first,through),rows:[],matched:0,count:0,remaining:0,attributed:0,channelDue:0,detailCount:0,detailDone:0,videoCount:0,videoDone:0};
          const totals=new Map();
          for(const r of facts)if(r.cents)totals.set(r.day,(totals.get(r.day)||0)+r.cents);
          for(let day=first;day<=through;){
            const prior=map.get('ledger/'+day+'/'),saved=prior?.stamp&&JSON.parse(prior.stamp);
            const end=saved?saved.end:[through,shift(day,364)].sort()[0];
            if(!saved){
              if(covered)consider('ledger',{day,end,plan:''});
            }else{
              ledger.checked+=span(day,end);
              for(const r of saved.rows){
                ledger.first??=r.day;
                ledger.count++;
                const project=totals.get(r.day)||0;
                totals.delete(r.day);
                if(project===r.cents){ledger.matched++;continue}
                const gap={...r,project};
                ledger.rows.push(gap);
                // Reopen only dates with missing spend and an accessible
                // report. A verified empty project report is a valid result.
                if(project>=r.cents)continue;
                const stamp=String(r.cents)+'/'+project;
                if(map.get('supplement/'+r.day+'/')?.stamp===stamp){
                  gap.compared=true;
                  const result=map.get('channels/'+r.day+'/')?.stamp;
                  const report=result&&JSON.parse(result);
                  if(report?.basis===stamp){
                    gap.channels=report.channels;
                    gap.residual=r.cents-project-sum(report.channels,'cents');
                    if(!gap.residual){
                      ledger.attributed++;
                      const prior=map.get('channelVideos/'+r.day+'/')?.stamp;
                      const video=prior&&JSON.parse(prior);
                      if(video?.basis===stamp){
                        gap.videos=video.summary;
                        ledger.videoDone++;ledger.videoCount++;
                      }else if(r.day>=floor){
                        ledger.videoCount++;
                        if(covered)consider('channelVideos',{day:r.day,plan:'',stamp,gap:r.cents});
                      }
                      for(const part of gap.channels){
                        const plan=part.channel,basis=stamp+'/'+part.cents;
                        const prior=map.get('channelDetails/'+r.day+'/'+plan)?.stamp;
                        const view=prior&&JSON.parse(prior);
                        // Retain verified results as the platform's lookback rolls forward.
                        if(r.day<floor&&view?.basis!==basis)continue;
                        ledger.detailCount++;
                        if(view?.basis===basis){
                          part.detail=view.summary;
                          // Keep the verified daily and hourly view during a selective
                          // repair of legacy material tabs with the wrong author.
                          if(plan==='直播全域投放'&&!view.summary.liveMedia&&view.summary.mediaCents!==part.cents&&r.day>=floor){
                            if(covered)consider('channelDetails',{day:r.day,plan,stamp:basis,gap:part.cents,repairMedia:true,saved:prior});
                          }else ledger.detailDone++;
                        }else if(covered)consider('channelDetails',{day:r.day,plan,stamp:basis,gap:part.cents});
                      }
                    }
                  }else if(r.day>=floor){
                    ledger.channelDue++;
                    if(covered)consider('channels',{day:r.day,plan:'',stamp,gap:r.cents-project});
                  }
                  continue;
                }
                if(r.day<floor)continue;
                ledger.remaining++;
                if(covered)consider('supplement',{day:r.day,plan:'',stamp});
              }
            }
            day=shift(end,1);
          }
          if(ledger.checked===ledger.total)ledger.projectOnly=[...totals].filter(([d])=>d>=origin.checkedFrom).map(([day,project])=>({day,project}));
        }
      }
    }
    const audienceTargets=audiences.targets(facts,status.ledger,ad);
    audiences.progress(owner,audienceTargets,map,status,consider);
    if(!ad)analysisReports.progress(audienceTargets,map,status,consider,floor);
    if(status.nextRetry)status.nextRetry=new Date(status.nextRetry).toISOString();
    status.toReview=reviews.size;
    return {status,pending,ad,facts,reviews,audienceTargets};
  }
  function reserve(owner,task,items){
    const spec={...task,items};
    db.prepare('INSERT OR REPLACE INTO detail_ticket VALUES(?,?,?,?)').run(owner,task.token,JSON.stringify(spec),Date.now()+300000);
    return {ok:true,status:'待查'+labels[task.kind],task};
  }
  function requestAudience(owner,queue,filter,liveScopes=false,extended=false){
    let list=liveScopes?queue:queue.filter(v=>!v.scopes);
    if(!extended)list=list.filter(r=>r.gap>0);
    if(filter){
      check(Array.isArray(filter.days)&&filter.days.length&&filter.days.length<=4,'人群补采范围无效');
      list=list.filter(r=>r.plan===filter.channel&&filter.days.includes(r.day));
    }
    if(!list.length)return {ok:true,status:'当前没有可领取的人群日期'};
    const first=list[0],cap=first.scopes?(first.plan==='移动端直播投放'?1:3):owner.startsWith('ad:')?3:4;
    const items=list.filter(r=>r.plan===first.plan&&!!r.gap===!!first.gap&&Math.abs(Date.parse(first.day)-Date.parse(r.day))<=30*86400000&&
      (r===first||!r.attempt&&!first.attempt)).slice(0,cap).sort((a,b)=>a.day.localeCompare(b.day));
    return reserve(owner,{kind:'audience',compact:true,...!first.gap?{zero:true}:{},start:items[0].day,end:items.at(-1).day,channel:first.plan,
      ...first.scopes?{scopes:Object.fromEntries(items.map(r=>[r.day,r.scopes]))}:{},
      gaps:Object.fromEntries(items.map(r=>[r.day,r.gap])),token:randomUUID()},items);
  }
  function requestExtra(owner,pending,filter){
    const kind=filter?.kind||(pending.chart.length?'chart':'insights');
    check(kind==='chart'||kind==='insights','不支持的分析任务');
    let list=pending[kind];
    if(filter){
      check(Array.isArray(filter.days)&&filter.days.length>0&&filter.days.length<=30,'投放分析日期无效');
      list=list.filter(r=>r.plan===filter.channel&&filter.days.includes(r.day));
    }
    if(!list.length)return {ok:true,status:'当前没有可领取的分析任务'};
    const first=list.sort((a,b)=>Number(b.priority)-Number(a.priority)||a.attempt-b.attempt||b.day.localeCompare(a.day))[0];
    const items=list.filter(r=>r===first||!first.attempt&&!r.attempt&&r.plan===first.plan&&r.day<=first.day&&r.day>=shift(first.day,-29))
      .slice(0,kind==='chart'?(first.plan==='移动端直播投放'?1:10):30).reverse();
    const task={kind,start:items[0].day,end:first.day,channel:first.plan,token:randomUUID()};
    if(kind==='chart'){
      task.refs=analysisReports.refs(owner,items);
      task.gaps=Object.fromEntries(items.map(r=>[r.day,r.gap]));
    }
    return reserve(owner,task,items);
  }
  function next(owner,recheck,settings,retryRanges,historyOnly,retryDetail,projectColumn,combination,origin,earlyLedger,localFinance,placements,details,videos,audience,liveScopes,extended,more,zeroCharts,datedFields){
    const {status,pending,ad,reviews}=inspect(owner);
    const enabled=ad||localFinance;
    if(!historyOnly&&datedFields===true){
      const items=fieldGaps.next(owner);
      if(items.length)return reserve(owner,{kind:'reportFields',start:items[0].day,end:items.at(-1).day,
        fieldItems:items.map(({day,plan})=>({day,plan})),token:randomUUID()},items);
    }
    if(enabled&&origin){
      // Upgrade a receipt made by an earlier runner without losing its
      // confirmed dates if the longer search is interrupted.
      const extend=ad&&earlyLedger&&status.origin&&!status.origin.checkedFrom;
      const end=status.through,start=shift(end,-3650);
      if(extend){
        const prev=db.prepare("SELECT * FROM detail_state WHERE owner=? AND kind='origin' AND day='' AND plan=''").get(owner);
        if(prev.due<=Date.now())pending.origin.push({day:'',plan:'',attempt:prev.attempt,saved:prev.stamp});
      }
      if(pending.origin.length)return reserve(owner,{kind:'origin',start,end,planId:'',earlyLedger:earlyLedger||!ad,localFinance:!ad,token:randomUUID()},pending.origin);
    }
    if(enabled&&origin&&pending.ledger.length){
      const item=pending.ledger[0];
      return reserve(owner,{kind:'ledger',start:item.day,end:item.end,planId:'',localFinance:!ad,token:randomUUID()},[item]);
    }
    if(!ad&&localFinance&&(pending.supplement.length||placements===true&&pending.channels.length)){
      const kind=pending.supplement.length?'supplement':'channels';
      const [head,...rest]=pending[kind],items=[head];
      for(const item of rest){
        if(head.attempt||item.attempt||span(head.day,item.day)>30)break;
        items.push(item);
      }
      const gaps=kind==='channels'?Object.fromEntries(items.map(r=>[r.day,r.gap])):undefined;
      return reserve(owner,{kind,gaps,start:head.day,end:items.at(-1).day,planId:'',localFinance:true,token:randomUUID()},items);
    }
    // Issue only dated, independently reconciled receipts. Older assistants
    // do not understand these tasks. Isolate a failed range by day on retry.
    if(!liveScopes)pending.channelDetails=pending.channelDetails.filter(v=>!v.repairMedia);
    const dimension=details===true&&pending.channelDetails.length?'channelDetails':videos===true&&pending.channelVideos.length?'channelVideos':'';
    if(!ad&&localFinance&&placements===true&&dimension){
      const [head,...rest]=pending[dimension],items=[head];
      for(const item of rest){
        if(head.attempt||span(head.day,item.day)>7)break;
        if(item.plan===head.plan&&!item.attempt)items.push(item);
      }
      const gaps=Object.fromEntries(items.map(r=>[r.day,r.gap]));
      return reserve(owner,{kind:dimension,channel:head.plan||undefined,liveMedia:!!liveScopes&&head.plan==='直播全域投放',gaps,start:head.day,end:items.at(-1).day,
        planId:'',localFinance:true,token:randomUUID()},items);
    }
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
      if(dailyOnly)return {ok:true,status:status.days===status.dayCount?'项目日报已核对':'项目日报待重试',pending:status.dayCount-status.days};
      if(audience===true&&pending.audience.some(v=>(extended||v.gap>0)&&(liveScopes||!v.scopes)))return requestAudience(owner,pending.audience,null,liveScopes,extended);
      if(!zeroCharts)pending.chart=pending.chart.filter(r=>r.gap>0);
      if(more&&extended&&!ad&&(pending.chart.length||pending.insights.length))return requestExtra(owner,pending);
      const extraDue=extended&&!ad?Object.values(status.extra).reduce((n,x)=>n+x.total-x.done,0):0;
      const people=audience?status.audience.total-status.audience.done-status.audience.expired:0;
      const financial=enabled&&(pending.origin.length||status.ledger&&(status.ledger.checked<status.ledger.total||status.ledger.remaining||placements&&status.ledger.channelDue||details&&status.ledger.detailDone<status.ledger.detailCount||videos&&status.ledger.videoDone<status.ledger.videoCount)||status.issues.some(r=>r.kind==='origin'));
      const fieldTotals=datedFields===true||datedFields==='status'?fieldGaps.status(owner):null;
      const fieldDue=fieldTotals?fieldTotals.total-fieldTotals.present-fieldTotals.unavailable:0;
      const count=fieldDue+people+extraDue+2*status.total-status.hours-status.pairs-status.paused-status.unavailable+(ad?status.dayCount-status.days:0)+Number(!!financial);
      const due=settings===true||settings==='status'?status.settingsDue:0;
      const note=due?'设置待补或刷新 '+due+' 个计划':'';
      const paused=status.paused?'保留工作台日报，暂停核对 '+status.paused+' 组':'';
      const unavailable=status.unavailable?'两张素材报表复核均为空，停止自动重试 '+status.unavailable+' 组':'';
      const spent=status.origin?.spent||status.ledger?.first;
      const wallet=!ad&&localFinance&&spent&&spent!==status.first?'账户流水最早消耗 '+spent:'';
      const summary=[fieldDue?'历史项目报表字段待补 '+fieldDue+' 份':'',extraDue?'投放分析待补 '+extraDue+' 组':'',people?'人群待补 '+people+' 组':'',count>people+extraDue+fieldDue?'明细待重试 '+(count-people-extraDue-fieldDue)+' 组':'',note,paused,unavailable].filter(Boolean).join(' · ')||'可查明细已核对';
      return {ok:true,status:[summary,wallet].filter(Boolean).join(' · '),
        pending:count+due,settingsOnly:count===0&&due>0&&status.paused===0};
    }
    const kind=kinds[0],candidates=pending[kind],first=firstOf(kind);
    // Only an explicit retry may combine failed daily reads or empty
    // material dates. Automatic retries still isolate each failed day.
    const emptyRange=ad&&kind==='pairs'&&emptyReasons.has(first.reason);
    const repeat=combination&&emptyRange&&first.reason==='bothEmpty';
    const burst=(kind==='days'||emptyRange)&&retryRanges&&first.priority||repeat;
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
      if(burst&&(!item.priority&&!repeat||emptyRange&&!emptyReasons.has(item.reason))){
        // Daily ranges must remain continuous. Material retries instead bind
        // individual (day, plan) pairs; a new peer on the same day must not
        // hide the chosen retry or cause an empty ticket.
        if(kind==='days')break;
        continue;
      }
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
    if(ad&&combination&&kind==='pairs')task.fallbackDays=[...new Set(selected.map(r=>r.day))];
    return reserve(owner,task,selected.map(r=>({day:r.day,plan:r.plan,attempt:r.attempt,stamp:kind==='days'?'ok':signature(r)})));
  }
  function reset(owner,remove=false,retryOnly=false){
    if(retryOnly){
      db.prepare('UPDATE detail_state SET due=0 WHERE owner=? AND attempt>0').run(owner);
      return;
    }
    unlock.run(owner);
    const floor=shift(lastDay(),-748);
    db.prepare("DELETE FROM detail_state WHERE owner=? AND (attempt>0 OR kind='days' OR (kind IN ('supplement','channels','channelDetails','channelVideos') AND day>=?) OR reason='archiveEmpty')").run(owner,floor);
    db.prepare("DELETE FROM detail_state WHERE owner=? AND kind IN ('chart','insights') AND day>=?").run(owner,floor);
    db.prepare('DELETE FROM insight_reports WHERE owner=? AND (day>=? OR ?)').run(owner,floor,Number(remove));
    db.prepare('DELETE FROM channel_details WHERE owner=? AND (day>=? OR ?)').run(owner,floor,Number(remove));
    db.prepare("DELETE FROM detail_state WHERE owner=? AND kind IN ('audienceFloor','reportFields','reportFieldsTurn')").run(owner);
    db.prepare('DELETE FROM audience_reports WHERE owner=? AND (day>=? OR ?)').run(owner,floor,Number(remove));
    db.prepare("DELETE FROM detail_state WHERE owner=? AND kind='audience' AND day>=?").run(owner,floor);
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
  function supplement(owner,token,start,end,summary){
    const t=ticket.get(owner);
    check(db.isTransaction&&t&&token===t.token&&t.expires>Date.now(),'流水补采任务已失效，请重新领取');
    const spec=JSON.parse(t.spec);
    check(!owner.startsWith('ad:')&&spec.localFinance&&spec.kind==='supplement'&&spec.start===start&&spec.end===end&&
      start>=shift(lastDay(),-748)&&end<=lastDay()&&span(start,end)<=30,'流水补采账户或日期不符');
    const totals=db.prepare("SELECT coalesce(sum(cents),0) n FROM facts WHERE space='live' AND platform='local' AND account=? AND level='plan' AND day=?");
    for(const r of spec.items){
      const [amount,before]=r.stamp.split('/');
      const n=totals.get(owner,r.day).n;
      if(summary===undefined)check(String(n)===before,'补采期间日报已变化，请重新领取');
      else save.run(owner,'supplement',r.day,'',amount+'/'+n,0,0,'');
    }
    if(summary===undefined)return new Set(spec.items.map(r=>r.day));
    unlock.run(owner);
    return record(owner,'流水缺日补采 · '+start+' 至 '+end+' · '+summary);
  }
  function call(owner,input){
    check(owner&&owner===input.account&&valid(accountOf(owner).account),'桌面授权与账户不一致');
    if(input.op==='extra')return requestExtra(owner,inspect(owner).pending,input);
    if(input.op==='audience')return requestAudience(owner,inspect(owner).pending.audience,input,input.liveScopes===true,input.extended===true);
    if(input.op==='next')return next(owner,input.recheck===true,input.settings,input.retryRanges===true,input.historyOnly===true,input.retryDetail===true,input.projectColumn===true,input.combination===true,input.origin===true,input.earlyLedger===true,input.localFinance===true,input.channels===true||input.channels==='status'&&'status',input.channelDetails===true||input.channelDetails==='status'&&'status',input.channelVideos===true||input.channelVideos==='status'&&'status',input.audience===true||input.audience==='status'&&'status',input.liveScopes===true,input.extended===true,input.extra===true,input.zeroCharts===true,input.datedFields);
    const t=ticket.get(owner);
    check(t&&t.token===input.token&&t.expires>Date.now(),'明细任务已失效，请重新领取');
    const spec=JSON.parse(t.spec),{kind,start,end,planId,items}=spec;
    const {account,platform}=accountOf(owner),ad=platform==='ad',ids=[platform,account];
    const title=labels[kind]+(spec.channel?' · '+spec.channel:'')+' · '+start+(start===end?'':' 至 '+end)+(planId?' · 计划 '+planId:'')+(input.reread===true?' · 已重读':'');
    return write(()=>{
      unlock.run(owner);
      const done=(r,reason,receipt)=>{
        const attempt=reason?r.attempt+1:0;
        save.run(owner,kind,kind==='settings'?'':r.day,r.plan,reason?(r.saved||''):kind==='settings'?String(Date.now()):r.stamp,attempt,
          reason?Date.now()+retryDelay(attempt):0,reason||receipt||'');
      };
      if(kind==='reportFields'){
        if(input.op==='failed'){
          const reason=typeof input.reason==='string'&&Object.hasOwn(reasons,input.reason)?input.reason:'report';
          fieldGaps.fail(owner,spec,reason);
          return record(owner,title+' · '+reasons[reason]+'，保留缺口按退避重试');
        }
        check(input.op==='commit','历史项目字段任务操作无效');
        return record(owner,title+fieldGaps.commit(owner,spec,input.report));
      }
      if(input.op==='failed'){
        const reason=typeof input.reason==='string'&&input.reason!=='bothEmpty'&&Object.hasOwn(reasons,input.reason)?input.reason:'report';
        for(const item of items)done(item,reason);
        const minutes=retryDelay(Math.min(...items.map(r=>r.attempt))+1)/60000;
        return record(owner,title+' · '+reasons[reason]+'，'+minutes+' 分钟后可重试');
      }
      if(kind==='chart'||kind==='insights'){
        check(!ad&&input.op==='commit','分析任务操作无效');
        const fresh=inspect(owner).pending[kind];
        check(items.every(r=>fresh.some(f=>f.day===r.day&&f.plan===r.plan&&f.stamp===r.stamp)),'分析期间数据已变化');
        return record(owner,title+analysisReports.commit(owner,spec,input.report,done));
      }
      if(kind==='audience'){
        check(input.op==='commit','人群任务操作无效');
        const fresh=inspect(owner).pending.audience;
        check(items.every(r=>fresh.some(v=>v.plan===r.plan&&v.day===r.day&&v.stamp===r.stamp)),'人群日报有变化，请重新领取');
        // This is only an observation of the active audience calendar.
        // Already saved days and other report types retain their own history.
        if(input.report?.boundary!==undefined){
          const v=input.report,b=v.boundary;
          check(ad&&spec.compact&&v.verified===true&&v.account===account&&v.platform==='ad'&&v.kind==='audience'&&
            v.channel===spec.channel&&v.channel==='巨量广告'&&v.days===undefined&&b&&items.some(r=>r.day===b.day)&&
            date(b.first)>b.day&&b.first<=shift(lastDay(),-360)&&date(b.previous)===shift(b.first,-1),'人群日历边界未通过核对');
          save.run(owner,'audienceFloor','','',b.first,0,0,'');
          db.prepare("DELETE FROM detail_state WHERE owner=? AND kind='audience' AND day<? AND attempt>0").run(owner,b.first);
          return record(owner,title+' · 平台人群日历最早开放 '+b.first+'，更早的未采日期停止重试');
        }
        const reports=verifyAudience(input.report,spec,owner,audiences.confirmedCost);
        let n=0,empty=0,partial=0,confirm=0;
        for(const {target:r,axes,count,cents,partial:part} of reports){
          if(!count||part){
            // An empty report needs a second independent ticket for that
            // exact channel and day. A failed read cannot confirm an empty.
            const before=db.prepare("SELECT reason,stamp FROM detail_state WHERE owner=? AND kind='audience' AND day=? AND plan=?").get(owner,r.day,r.plan);
            const why=part?'audiencePart':'audienceEmpty';
            const proof=part?r.stamp+'/'+digest(axes.map(a=>[a.key,a.rows.map(v=>[v.bucket,v.cents]).sort()]).sort()):r.stamp;
            if(before?.reason!==why||before.stamp!==proof){
              done({...r,saved:proof},why);confirm++;continue;
            }
            if(part)partial++;else empty++;
          }
          audiences.persist(owner,r,axes||[],count||0,cents||0);
          if(!ad&&(r.plan==='标准投放'||r.plan.startsWith('移动端'))){
            if(axes?.some(a=>a.key==='八大人群'&&(r.plan!=='标准投放'||['展示次数','点击次数','转化数'].every(k=>a.rows.every(v=>v.values[k]!=null))))||!count)save.run(owner,'chart',r.day,r.plan,r.stamp,0,0,count?'':'empty');
            else db.prepare("DELETE FROM detail_state WHERE owner=? AND day=? AND kind='chart' AND plan=?").run(owner,r.day,r.plan);
          }
          done(r,'');n+=count||0;
        }
        return record(owner,title+' · 读取 '+n+' 条'+(empty?'，复核查空 '+empty+' 天':'')+(partial?'，复核部分覆盖 '+partial+' 天':'')+(confirm?'，待复核 '+confirm+' 天':''));
      }
      if(kind==='channelVideos'){
        const v=input.report;
        check(!ad&&spec.localFinance&&input.op==='commit'&&v?.verified===true&&v.kind===kind&&v.account===account&&
          v.platform===platform&&v.start===start&&v.end===end&&!v.channel&&end<=lastDay()&&span(start,end)<=7&&
          Array.isArray(v.days)&&v.days.length===items.length,'账户视频报表任务不符');
        const fresh=inspect(owner).pending.channelVideos;
        const put=db.prepare('INSERT OR REPLACE INTO channel_details VALUES(?,?,?,?,?)');
        let count=0;
        for(const [i,item] of items.entries()){
          const line=v.days[i];
          check(line?.day===item.day&&fresh.some(r=>r.day===item.day&&r.stamp===item.stamp),'视频核对期间流水或项目变化');
          const {summary,report}=verifyVideos(line,item.gap);
          put.run(owner,item.day,videoChannel,item.stamp,JSON.stringify(report));
          done({...item,stamp:JSON.stringify({basis:item.stamp,summary})});
          count+=summary.count;
        }
        return record(owner,title+' · 已查 '+items.length+' 天，账户视频 '+count+' 条');
      }
      if(kind==='channelDetails'){
        const v=input.report,channel=spec.channel;
        check(!ad&&spec.localFinance&&input.op==='commit'&&v?.verified===true&&v.kind===kind&&v.account===account&&
          v.platform===platform&&v.start===start&&v.end===end&&end<=lastDay()&&span(start,end)<=7&&
          channels.includes(channel)&&v.channel===channel&&Array.isArray(v.days)&&v.days.length===items.length,'渠道明细任务不符');
        const fresh=inspect(owner).pending.channelDetails;
        const put=db.prepare('INSERT OR REPLACE INTO channel_details VALUES(?,?,?,?,?)');
        let daily=0,hours=0,media=0;
        for(const [i,item] of items.entries()){
          const line=v.days[i];
          check(line?.day===item.day&&fresh.some(r=>r.day===item.day&&r.plan===channel&&r.stamp===item.stamp),'核对期间渠道消耗或日期变化');
          const {summary,report}=verifyPlacement(line,channel,item.gap,spec.liveMedia);
          if(item.repairMedia){
            const old=JSON.parse(db.prepare('SELECT report FROM channel_details WHERE owner=? AND day=? AND channel=? AND basis=?')
              .get(owner,item.day,channel,item.stamp).report);
            const signature=rows=>rows.map(r=>JSON.stringify({...r,values:Object.entries(r.values).sort()})).sort();
            check(spec.liveMedia&&['daily','hours'].every(k=>digest(signature(old[k]))===digest(signature(report[k])))&&
              summary.mediaCents>=old.media.reduce((n,v)=>n+(v.cents||0),0),'直播间明细有变化，保留原记录');
            report.daily=old.daily;report.hours=old.hours;
          }
          put.run(owner,item.day,channel,item.stamp,JSON.stringify(report));
          done({...item,stamp:JSON.stringify({basis:item.stamp,summary})});
          daily+=summary.daily;hours+=summary.hours;media+=summary.media;
        }
        return record(owner,title+' · 已核对 '+items.length+' 天，分日 '+daily+' 条，分时 '+hours+' 条，素材 '+media+' 条');
      }
      if(kind==='channels'){
        const v=input.report;
        check(!ad&&spec.localFinance&&input.op==='commit'&&v?.verified===true&&v.kind===kind&&v.account===account&&
          v.platform===platform&&v.start===start&&v.end===end&&end<=lastDay()&&span(start,end)<=30&&
          Array.isArray(v.parts)&&v.parts.length===channels.length,'移动端或全域投放任务不符');
        const targets=new Map(items.map(r=>[r.day,[]])),seen=new Set();
        for(const p of v.parts){
          check(channels.includes(p?.channel)&&!seen.has(p.channel)&&Array.isArray(p.rows)&&p.rows.length<=span(start,end),'渠道缺失或重复');
          seen.add(p.channel);
          let last='',total=0;
          for(const row of p.rows){
            const day=date(row?.day),cents=num(row.cents,'渠道消耗');
            check(day>last&&day>=start&&day<=end&&cents>0,'渠道日期或消耗不符');
            last=day;total+=cents;
            targets.get(day)?.push({channel:p.channel,cents});
          }
          check(total===num(p.total,'渠道合计'),'渠道合计与分日消耗不符');
        }
        // Bind every attribution to the exact previously checked project
        // and ledger amounts. Never use the residual to create a fake row.
        const fresh=inspect(owner).pending.channels;
        let matched=0;
        for(const item of items){
          check(fresh.some(r=>r.day===item.day&&r.stamp===item.stamp),'核对期间日报有变化，请重新领取');
          const parts=targets.get(item.day);
          if(sum(parts,'cents')===item.gap)matched++;
          done({...item,stamp:JSON.stringify({basis:item.stamp,channels:parts})});
        }
        return record(owner,title+' · 完成 '+items.length+' 天，含标准投放合计与流水一致 '+matched+' 天');
      }
      const localProof=v=>spec.localFinance===true&&v?.platform==='local'&&v.scope==='account';
      function credits(v,proof){
        if(ad)return;
        for(const k of ['transferred','deposited'])if(v[k]!==undefined){
          check(date(v[k])>=start&&v[k]<=end,'流水入账日期不符');
          if(!proof[k]||v[k]<proof[k])proof[k]=v[k];
        }
      }
      if(kind==='ledger'){
        const v=input.report;
        check((ad||localProof(v))&&input.op==='commit'&&v?.verified===true&&v.account===account&&v.kind===kind&&v.start===start&&v.end===end&&
          v.source==='财务流水'&&end<=lastDay()&&span(start,end)<=365&&Array.isArray(v.rows)&&v.rows.length<=span(start,end)&&
          (v.rows.length?v.empty!==true:v.empty===true),'账户消耗与任务不符');
        let prior='';
        const entries=v.rows.map(r=>{
          check(date(r?.day)>=start&&r.day<=end&&r.day>prior&&num(r.cents,'消耗')>0,'账户消耗日期或数值不符');
          prior=r.day;
          return {day:r.day,cents:Number(r.cents)};
        });
        const receipt=db.prepare("SELECT stamp FROM detail_state WHERE owner=? AND kind='origin' AND day='' AND plan=''").get(owner);
        const proof=receipt?.stamp&&JSON.parse(receipt.stamp);
        check(ad?proof?.funded||proof?.spent:proof?.checkedFrom&&start>=(proof.spent||shift(proof.through,1)),'首投依据缺失');
        if(proof.spent&&proof.spent>=start&&proof.spent<=end)
          check(entries.some(r=>r.day===proof.spent&&r.cents===proof.cents),'首笔实际消耗与流水不符');
        credits(v,proof);
        if(!ad&&receipt.stamp!==JSON.stringify(proof))save.run(owner,'origin','','',JSON.stringify(proof),0,0,'');
        save.run(owner,kind,start,'',JSON.stringify({end,rows:entries}),0,0,'');
        return record(owner,title+' · 核对 '+span(start,end)+' 天，记录 '+entries.length+' 个消耗日，独立于项目统计');
      }
      if(kind==='origin'){
        const v=input.report;
        check((ad||localProof(v))&&input.op==='commit'&&v?.verified===true&&v.account===account&&v.kind===kind&&v.start===start&&v.end===end&&
          v.source==='充值记录'&&end<=lastDay(),'首投核对账户或日期不符');
        const proof={from:start,through:end};
        credits(v,proof);
        if(spec.earlyLedger||v.checkedFrom!==undefined){
          check(v.checkedFrom===start,'财务流水起始日与任务不符');
          proof.checkedFrom=start;
        }
        if(v.funded){
          check(date(v.funded)>=start&&v.funded<=end&&v.success===true&&v.empty!==true,'首笔有效充值日期不符');
          proof.funded=v.funded;
        }else check(v.empty===true,'充值记录未核对');
        if(v.spent){
          check(v.ledger==='财务流水'&&date(v.spent)>=start&&v.spent<=end&&num(v.cents,'消耗')>0,'首笔实际消耗未核对');
          proof.spent=v.spent;proof.cents=Number(v.cents);
        }else check(v.cents===undefined&&v.ledger===undefined,'财务流水缺少消耗日期');
        if(items[0].saved){
          const prior=JSON.parse(items[0].saved);
          check((!prior.spent||proof.spent<=prior.spent)&&(!prior.funded||proof.funded<=prior.funded),'未能复核已有首投日期');
        }
        save.run(owner,kind,'','',JSON.stringify(proof),0,0,'');
        return record(owner,'首投核对 · '+(proof.funded?'首笔有效充值 '+proof.funded:'未查到有效充值')+
          (proof.spent?' · 流水最早已知消耗 '+proof.spent:'')+' · 项目按实际日报补采');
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
      // The basic report includes other material types. Its *raw* day list,
      // not a missing video row, decides which whole days may use a fallback.
      const doubleEmpty=new Set(),comboDays=new Set(),badDays=new Set();
      if(v.combination!==undefined){
        const c=v.combination;
        check(ad&&kind==='pairs'&&spec.fallbackDays&&reportedDays&&c?.verified===true&&c.account===account&&
          c.kind===kind&&c.start===start&&c.end===end&&c.planId===''&&c.source==='素材组合报表'&&c.dimension==='视频ID'&&
          c.metric===v.metric&&Array.isArray(c.rows)&&c.rows.length<=30000&&c.empty===(c.rows.length===0),'素材组合报表与任务不符');
        const actual=new Set(c.rows.map(r=>r?.day));
        check(Array.isArray(c.reportedDays)&&c.reportedDays.length===actual.size&&
          [...actual].every(d=>c.reportedDays.includes(d)),'素材组合报表日期不符');
        const fallback=new Set(spec.fallbackDays.filter(d=>!reportedDays.has(d)));
        const combos=new Map();
        for(const raw of c.rows){
          const r=clean(raw,'combination');
          if(fallback.has(r.day))add(combos,r.day+'/'+r.planId,r);
        }
        // Do not create a partial material daily. Every contributing plan
        // on a fallback day must match its independent daily facts.
        for(const d of fallback){
          if(!actual.has(d)){doubleEmpty.add(d);continue}
          const plans=db.prepare("SELECT * FROM facts WHERE space='live' AND platform='ad' AND account=? AND level='plan' AND day=?").all(account,d);
          for(const p of plans){
            const list=combos.get(d+'/'+p.objectId)||[];
            if(metrics.some(k=>Math.abs(sum(list,k)-p[k])>(k==='cents'?Math.ceil(list.length/2):0)))badDays.add(d);
          }
          for(const list of combos.values())if(list[0].day===d&&!plans.some(p=>p.objectId===list[0].planId))badDays.add(d);
          if(!badDays.has(d))comboDays.add(d);
        }
        for(const [key,list] of combos)if(comboDays.has(list[0].day)){
          byPlan.set(key,list);
          for(const r of list)add(byMaterial,r.day+'/'+r.materialId,r);
        }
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
      let unavailable=0;
      for(const item of items){
        const list=byPlan.get(item.day+'/'+item.plan),baseRow=fact.get(...ids,'plan',item.day,item.plan);
        let reason;
        if(!baseRow||signature(baseRow)!==item.stamp)reason='daily';
        else if(badDays.has(item.day))reason='totals';
        else if(doubleEmpty.has(item.day)){
          const prior=priorPair.get(owner,item.day,item.plan);
          // Only archive old gaps with positive controls. Two separately
          // ticketed reads must agree against the same daily signature.
          const confirmed=prior?.reason==='bothEmpty'&&prior.stamp===item.stamp&&item.day<shift(lastDay(),-30)&&
            laterVideo.get(account,item.day)&&db.prepare("SELECT 1 FROM breakdowns WHERE space='live' AND platform='ad' AND account=? AND level='plan' AND day=? AND objectId=? AND dimension='hour' LIMIT 1").get(account,item.day,item.plan);
          const attempt=confirmed?0:item.attempt+1;
          save.run(owner,kind,item.day,item.plan,item.stamp,attempt,confirmed?0:Date.now()+retryDelay(attempt),confirmed?'archiveEmpty':'bothEmpty');
          if(confirmed)unavailable++;
          else errors.push(item.day+' · '+reasons.bothEmpty);
          continue;
        }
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
          const diff=reason==='totals'&&list?mismatch(list,baseRow):'';
          errors.push(item.day+' · 计划 '+item.plan+' · '+reasons[reason]+(diff?'（日报 → 明细，'+diff+'）':''));
          done(item,reason);continue;
        }
        accepted.push(item);groups.push(...list);
      }
      const materialKeys=new Set(groups.map(r=>r.day+'/'+r.materialId));
      if(kind==='pairs')for(const [k,group] of byMaterial)if(materialKeys.has(k))ensure('material',group);
      if(inserts.length)ingest(inserts,(ad?'巨量营销':'本地推')+(comboDays.size?' · 含素材组合报表':'')+' · 视频日报补缺');
      const c=groups.length?delivery.inBatch({platform,account,[kind]:groups},owner):{kept:0,different:0};
      for(const item of accepted)done(item);
      return record(owner,title+' · 核对 '+accepted.length+' 组，写入 '+(c[kind]||0)+' 条'+(c.kept?'，保护原明细 '+c.kept+' 组':'')+
        (comboDays.size?' · 素材组合报表补采 '+comboDays.size+' 天':'')+(unavailable?' · 两表复核为空，停止自动重试 '+unavailable+' 组':'')+
        (c.different?'，同日有差额 '+c.different+' 组':'')+(errors.length?'，待重试 '+errors.length+' 组 · '+errors.slice(0,2).join('；'):''));
    });
  }
  function placement({account,day,channel}){
    check(valid(account)&&db.prepare('SELECT 1 FROM desktop_links WHERE account=?').get(account),'请先配对本地推账户');
    check(visible({platform:'local',account}),'账户不属于当前主体');
    date(day);
    const videos=channel===videoChannel;
    check(videos||channels.includes(channel),'渠道不符');
    const status=inspect(account).status;
    const target=status.ledger?.rows.find(r=>r.day===day);
    const part=target?.channels?.find(c=>c.channel===channel);
    check(videos?target?.videos:part?.detail,'当前没有已核对的渠道明细');
    const basis=[target.cents,target.project];
    if(!videos)basis.push(part.cents);
    const data=db.prepare('SELECT report FROM channel_details WHERE owner=? AND day=? AND channel=? AND basis=?')
      .get(account,day,channel,basis.join('/'));
    check(data,'请刷新核对进度');
    return {day,channel,cents:videos?target.cents:part.cents,...JSON.parse(data.report)};
  }
  return {call,placement,insights:q=>analysisReports.read(q,inspect),audience:q=>audiences.read(q,inspect),status:owner=>({...inspect(owner).status,reportFieldCoverage:fieldGaps.status(owner)}),reset,reviewed,checkRecheck,finishRecheck,supplement,reportFields:delivery.reportFields};
}
