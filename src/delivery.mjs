import {aggregate,check,date,dayNow,digest,ident,num,pick,platforms,word} from './domain.mjs';
import {visible} from './subjects.mjs';

// A plan/video edge must come from a report filtered to that plan. Never join
// on names, upload dates, matching totals or the mere presence of two facts.
const allowed=new Set('项目状态 状态 投放状态 营销场景 投放目的 项目类型 单元类型 投放类型 投放模式 优化目标 深度优化目标 投放内容 投放门店 跳转页面 智能生成营销页 地域 年龄 性别 过滤高活跃用户 过滤高关注数用户 过滤已转化用户 过滤时间 智能定向拓展 竞价策略 投放时间 投放时段 项目预算 预算 预算类型 出价 项目出价 续投 预算与出价 出价方式 定向方式 付费方式 投放日期 转化目标'.split(' '));
// A state badge alone is not evidence of how the campaign was configured.
export function meaningfulSettings(fields){
  return !!fields&&Object.entries(fields).some(([k,v])=>allowed.has(k)&&
    !['状态','投放状态','项目状态'].includes(k)&&typeof v==='string'&&v.trim()&&!/^[-—–]+$/.test(v.trim()));
}
const fields=['cents','impressions','clicks','conversions'];
const values=r=>fields.map(k=>r[k]);
const sum=rows=>rows.reduce((v,r)=>v+r.cents,0);
const summarize=rows=>{
  const {cost,impressions,clicks,conversions,ctr,cpa,days}=aggregate(rows);
  return {cost,impressions,clicks,conversions,ctr,cpa,days};
};
const object=v=>v&&typeof v==='object'&&!Array.isArray(v);
export function deliveryStore(db,write){
  db.exec(`CREATE TABLE IF NOT EXISTS plan_settings(
    platform TEXT,account TEXT,planId TEXT,at TEXT,source TEXT,config TEXT,
    PRIMARY KEY(platform,account,planId)) STRICT;
    CREATE TABLE IF NOT EXISTS plan_setting_versions(
    id INTEGER PRIMARY KEY,platform TEXT,account TEXT,planId TEXT,at TEXT,source TEXT,config TEXT) STRICT;
    CREATE TABLE IF NOT EXISTS plan_report_fields(
    platform TEXT,account TEXT,planId TEXT,day TEXT,at TEXT,config TEXT,
    PRIMARY KEY(platform,account,planId,day)) STRICT;
    CREATE INDEX IF NOT EXISTS setting_versions ON plan_setting_versions(platform,account,planId,id);
    CREATE TABLE IF NOT EXISTS plan_media(
    platform TEXT,account TEXT,planId TEXT,day TEXT,materialId TEXT,cents INTEGER,impressions INTEGER,
    clicks INTEGER,conversions INTEGER,source TEXT,PRIMARY KEY(platform,account,planId,day,materialId)) STRICT;
    CREATE INDEX IF NOT EXISTS media_reverse ON plan_media(platform,account,materialId,day);
    CREATE TABLE IF NOT EXISTS delivery_hours(platform TEXT,account TEXT,planId TEXT,day TEXT,stamp TEXT,
    PRIMARY KEY(platform,account,planId,day)) STRICT;
    CREATE INDEX IF NOT EXISTS delivery_names ON facts(space,platform,account,level,objectId,day);`);
  const getConfig=db.prepare('SELECT at,source,config FROM plan_settings WHERE platform=? AND account=? AND planId=?');
  const saveConfig=db.prepare('INSERT OR REPLACE INTO plan_settings VALUES(?,?,?,?,?,?)');
  const archive=db.prepare('INSERT INTO plan_setting_versions(platform,account,planId,at,source,config) VALUES(?,?,?,?,?,?)');
  const prior=db.prepare('SELECT at,source,config FROM plan_setting_versions WHERE platform=? AND account=? AND planId=? ORDER BY id DESC LIMIT 20');
  const fact=db.prepare("SELECT name,cents,impressions,clicks,conversions FROM facts WHERE space='live' AND platform=? AND account=? AND level=? AND objectId=? AND day=?");
  // A dated report describes a particular day. Never write its dimensions
  // into the management snapshot or use them to infer a budget or a bid.
  const saveFields=db.prepare(`INSERT INTO plan_report_fields VALUES(?,?,?,?,?,?)
    ON CONFLICT(platform,account,planId,day) DO UPDATE SET at=excluded.at,config=excluded.config
    WHERE config<>excluded.config`);
  const getFields=db.prepare(`SELECT r.* FROM plan_report_fields r JOIN facts f
    ON f.space='live' AND f.level='plan' AND f.platform=r.platform AND f.account=r.account
    AND f.objectId=r.planId AND f.day=r.day
    WHERE r.platform=? AND r.account=? AND r.planId=? AND r.day BETWEEN ? AND ? ORDER BY r.day DESC LIMIT 1`);
  const dimensions=new Set(['营销场景','投放类型','投放目的','优化目标','出价方式','项目类型','营销目的','投放模式','计费类型','深度转化目标']);
  function reportFields(owner,rows){
    check(db.isTransaction&&owner&&Array.isArray(rows),'报表账户或事务不匹配');
    const ids=owner.startsWith('ad:')?['ad',owner.slice(3)]:['local',owner];
    let added=0;
    for(const {objectId,day,reportFields:fields} of rows){
      if(fields===undefined)continue;
      const entries=object(fields)?Object.entries(fields).sort():[];
      check(entries.length&&entries.every(([k,v])=>dimensions.has(k)&&typeof v==='string'&&v.trim()&&v.length<=80&&
        !/[\x00-\x1f]/.test(v)&&!/^([-—–]+|无|暂无|暂无数据|加载中|全部|未知)$/.test(v.trim())),'项目报表设置字段无效');
      check(fact.get(...ids,'plan',objectId,day),'报表字段缺少对应项目日报');
      added+=saveFields.run(...ids,objectId,day,new Date().toISOString(),JSON.stringify(Object.fromEntries(entries))).changes;
    }
    return added;
  }
  const last=db.prepare("SELECT name FROM facts WHERE space='live' AND platform=? AND account=? AND level=? AND objectId=? ORDER BY day DESC LIMIT 1");
  const nameAt=db.prepare("SELECT name FROM facts WHERE space='live' AND platform=? AND account=? AND level=? AND objectId=? AND day BETWEEN ? AND ? ORDER BY day DESC LIMIT 1");
  const hourly="space='live' AND dimension='hour' AND level='plan' AND platform=? AND account=? AND objectId=? AND day=?";
  const paired='platform=? AND account=? AND planId=? AND day=?';
  const getHours=db.prepare('SELECT * FROM breakdowns WHERE '+hourly+' ORDER BY bucket');
  const getPairs=db.prepare('SELECT * FROM plan_media WHERE '+paired+' ORDER BY materialId');
  const marker=db.prepare('SELECT stamp FROM delivery_hours WHERE '+paired);
  const own=db.prepare('INSERT OR REPLACE INTO delivery_hours VALUES(?,?,?,?,?)');
  const deleteHours=db.prepare('DELETE FROM breakdowns WHERE '+hourly);
  const deletePairs=db.prepare('DELETE FROM plan_media WHERE '+paired);
  const addHour=db.prepare("INSERT INTO breakdowns(space,dimension,level,platform,account,objectId,day,bucket,cents,impressions,clicks,conversions) VALUES('live','hour','plan',?,?,?,?,?,?,?,?,?)");
  const addPair=db.prepare('INSERT INTO plan_media VALUES(?,?,?,?,?,?,?,?,?,?)');
  function prepare(input,source){
    const {platform,account,settings=[],hours=[],pairs=[]}=input;
    const ids=[pick(platform,platforms,'平台'),ident(account)];
    check(visible(input),'账户不属于当前主体');
    const auto=source==='runner',today=dayNow();
    const checkId=v=>{
      if(auto)check(typeof v==='string'&&/^\d{1,25}$/.test(v),'请保留平台原始 ID');
      return ident(v);
    };
    check([settings,hours,pairs].every(Array.isArray)&&settings.length<=500&&hours.length+pairs.length<=30000&&
      settings.length+hours.length+pairs.length>0,'请提供计划设置、分时或关联明细，每次最多 30000 条明细');
    const groups=new Map(),seen=new Set(),changes=[],state=[],warnings=[];
    const counts={settings:0,hours:0,pairs:0,replace:0,kept:0,different:0};
    const unique=k=>{check(!seen.has(k),'同一计划下的设置、小时或素材重复');seen.add(k)};
    for(const item of settings){
      check(object(item)&&object(item.fields),'请提供计划设置');
      const planId=checkId(item.planId),key=[...ids,planId];
      unique(planId);
      check(last.get(...ids,'plan',planId),'找不到当前账户的计划 '+planId);
      const entries=Object.entries(item.fields).sort();
      check(entries.length>0&&entries.every(([k])=>allowed.has(k)),'设置包含未知字段或为空');
      const config=JSON.stringify(Object.fromEntries(entries.map(([k,v])=>[k,word(v,800,k)])));
      const old=getConfig.get(...key);
      state.push([key,old,config]);
      if(old?.config===config)continue;
      // An old client can still submit snapshots through /delivery. Protect
      // manual corrections and never downgrade a detail drawer to a list row.
      if(auto&&(old?.source==='web'||!meaningfulSettings(item.fields)||
        old&&Object.keys(JSON.parse(old.config)).some(k=>!Object.hasOwn(item.fields,k)))){
        counts.kept++;continue;
      }
      counts.settings++;
      changes.push(()=>{
        if(old)archive.run(...key,old.at,old.source,old.config);
        saveConfig.run(...key,new Date().toISOString(),source,config);
      });
    }
    for(const [type,list] of [['hours',hours],['pairs',pairs]]){
      for(const r of list){
        check(object(r),'明细格式无效');
        const planId=checkId(r.planId),day=date(r.day);
        check(day<today,'明细仅接收已结束日期');
        let bucket;
        if(type==='hours')bucket=String(num(r.bucket,'小时',23)).padStart(2,'0');
        else bucket=checkId(r.materialId);
        const key=[type,day,planId].join('/');
        unique(key+'/'+bucket);
        if(!groups.has(key))groups.set(key,{type,day,planId,rows:[]});
        groups.get(key).rows.push({bucket,...Object.fromEntries(fields.map(k=>[k,num(r[k],k)]))});
      }
    }
    for(const {type,day,planId,rows} of groups.values()){
      const hour=type==='hours',key=[...ids,planId,day],base=fact.get(...ids,'plan',planId,day);
      check(base,day+' 缺少计划日报 '+planId);
      rows.sort((a,b)=>a.bucket<b.bucket?-1:1);
      if(!hour)for(const r of rows)check(fact.get(...ids,'material',r.bucket,day),day+' 缺少素材日报 '+r.bucket);
      const old=(hour?getHours:getPairs).all(...key);
      const before=old.map(r=>[hour?r.bucket:r.materialId,...values(r)]),after=rows.map(r=>[r.bucket,...values(r)]);
      const delta=sum(rows)-base.cents;
      const mismatch=fields.slice(1).some(k=>rows.reduce((s,r)=>s+r[k],0)!==base[k]);
      if(delta||mismatch){
        counts.different++;
        if(warnings.length<6)warnings.push(day+' · '+planId+(hour?' 分时':' 素材')+'与计划日报差 '+(delta/100).toFixed(2)+' 元'+(mismatch?'，次数不一致':''));
      }
      state.push([type,key,base,old,after]);
      // An automatic report never displaces a manually imported series.
      if(auto&&((hour&&(mismatch||Math.abs(delta)>Math.ceil(rows.length/2)))||
        (!hour&&delta>Math.ceil(rows.length/2))||
        (old.length&&(hour?old.some(r=>r.leads!==null)||marker.get(...key)?.stamp!==digest(before):old.some(r=>r.source!=='runner'))))){
        counts.kept++;continue;
      }
      if(digest(before)===digest(after))continue;
      if(old.length)counts.replace++;
      counts[type]+=rows.length;
      changes.push(()=>{
        (hour?deleteHours:deletePairs).run(...key);
        for(const row of after){
          if(hour)addHour.run(...key,...row);
          else addPair.run(...key,...row,source);
        }
        if(hour)own.run(...key,auto?digest(after):'manual');
      });
    }
    return {changes,result:{counts,warnings,snapshot:digest(state)}};
  }
  function apply(input,owner){
    const auto=owner!==undefined;
    if(auto)check(owner&&owner===(input.platform==='ad'?'ad:':'')+input.account,'桌面授权与账户不一致');
    return write(()=>{
      const {changes,result}=prepare(input,auto?'runner':'web');
      const c=result.counts;
      if(!auto){
        check(input.snapshot===result.snapshot,'明细已变化，请重新预览');
        check(!(c.different||c.replace)||input.confirm===true,'请先确认差额和替换范围');
      }
      for(const run of changes)run();
      return {ok:true,counts:c,status:'投放设置 '+c.settings+' · 分时 '+c.hours+' · 关联 '+c.pairs+' · 保留 '+c.kept};
    });
  }
  // The report only asks about visible rows. Count recorded dates, including
  // zero-spend days, without loading hourly buckets or the full relationship graph.
  const hourCount=db.prepare(`SELECT COUNT(DISTINCT day) days FROM breakdowns
    WHERE space='live' AND dimension='hour' AND level=? AND platform=? AND account=?
      AND objectId=? AND day BETWEEN ? AND ?`);
  const linkCount=(by,other)=>db.prepare(`SELECT COUNT(DISTINCT day) linkedDays,
    COUNT(DISTINCT ${other}) linkedCount,MIN(${other}) firstId FROM plan_media
    WHERE platform=? AND account=? AND ${by}=? AND day BETWEEN ? AND ?`);
  const links={plan:linkCount('planId','materialId'),material:linkCount('materialId','planId')};
  function coverage({space,level,start,end},{platform,account,objectId}){
    if(space!=='live')return {};
    const args=[platform,account,objectId,start,end];
    const hourDays=hourCount.get(level,...args).days;
    const {linkedDays,linkedCount,firstId}=links[level].get(...args);
    const onlyPlan=level==='material'&&linkedCount===1?{
      objectId:firstId,name:nameAt.get(platform,account,'plan',firstId,start,end)?.name||firstId
    }:null;
    return {hourDays,linkedDays,linkedCount,onlyPlan};
  }
  function read(q,daily){
    const {platform,account,objectId,level,start,end}=q,plan=level==='plan';
    const ids=[platform,account],args=[...ids,objectId,start,end];
    const row=plan&&getConfig.get(...ids,objectId);
    const report=plan&&getFields.get(...args);
    const hours=db.prepare(`SELECT day,bucket,cents,impressions,clicks,conversions FROM breakdowns
      WHERE space='live' AND dimension='hour' AND level=? AND platform=? AND account=? AND objectId=? AND day BETWEEN ? AND ? ORDER BY day,bucket`).all(level,...args);
    const by=plan?'planId':'materialId',other=plan?'materialId':'planId',next=plan?'material':'plan';
    const pairs=db.prepare(`SELECT * FROM plan_media WHERE platform=? AND account=? AND ${by}=? AND day BETWEEN ? AND ? ORDER BY day,${other}`).all(...args);
    const related=Array.from(Map.groupBy(pairs,r=>r[other]),([id,rows])=>({
      level:next,objectId:id,name:nameAt.get(...ids,next,id,start,end)?.name||id,...summarize(rows),
      daily:rows.map(r=>({day:r.day,cost:r.cents/100}))
    })).sort((a,b)=>b.cost-a.cost||a.objectId.localeCompare(b.objectId));
    const compare=rows=>{
      const dates=new Set(rows.map(r=>r.day)),base=daily.filter(r=>dates.has(r.day)),total=sum(rows);
      return {days:dates.size,cost:total/100,gap:(total-base.reduce((s,r)=>s+Math.round(r.cost*100),0))/100};
    };
    const snapshot=r=>({at:r.at,source:r.source,fields:JSON.parse(r.config)});
    return {settings:row?snapshot(row):null,
      ...(report&&{reportSettings:{source:'report',day:report.day,at:report.at,fields:JSON.parse(report.config)}}),
      ...(row&&{previousSettings:prior.all(...ids,objectId).map(snapshot)}),
      hours:hours.map(({cents,...r})=>({...r,cost:cents/100})),related,
      hourly:compare(hours),linked:compare(pairs),basis:'北京时间，差额为明细减同日对象日报。设置为最近采集快照，分时和关联消耗均不计入日报合计。'};
  }
  // The scheduler owns a transaction covering new daily rows, validated
  // details and the checkpoint. Never open a nested SQLite transaction.
  function inBatch(input,owner){
    check(db.isTransaction&&owner&&owner===(input.platform==='ad'?'ad:':'')+input.account,'明细账户或事务不匹配');
    const {changes,result}=prepare(input,'runner');
    for(const run of changes)run();
    return result.counts;
  }
  return {preview:input=>prepare(input,'web').result,apply,read,coverage,inBatch,reportFields};
}
