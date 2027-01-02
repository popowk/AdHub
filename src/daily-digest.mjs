import {aggregate,check,shift} from './domain.mjs';

const bj=ms=>new Date(ms+28800000).toISOString();
const midnight=day=>Date.parse(day+'T00:00:00+08:00');
export const yesterday=now=>shift(bj(now).slice(0,10),-1);
const key=a=>a.platform+'/'+a.account;
const platform={ad:'巨量营销',local:'本地推'};

// The schedule belongs to the robot. Never depend on a browser's active
// subject, or subscribe accounts added after the user reviewed the selection.
export function dailyTiming(config,receipt,now){
  if(!config?.enabled)return null;
  const day=yesterday(now),today=shift(day,1);
  const scheduled=Date.parse(today+'T'+config.time+':00+08:00');
  const last=receipt?.day===day?receipt:null;
  const done=last?.at!=null&&!last.problem;
  const tomorrow=midnight(shift(today,1));
  const next=done||today<config.from||last?.next>=tomorrow?scheduled+86400000:
    Math.max(scheduled,last?.next||0);
  return {day,next,due:now>=next,until:Math.min(scheduled+30*60000,tomorrow-60000),last};
}

const money=x=>x==null?'—':'¥'+x.toFixed(2);
const metrics=r=>'消耗 '+money(r.cost)+' · 转化 '+r.conversions+' 次 · 单次转化成本 '+money(r.cpa);
const delta=n=>(n>0?'+':'')+n;
const moneyDelta=(a,b)=>{
  const cents=Math.round(a*100)-Math.round(b*100);
  return (cents>0?'+':'')+(cents/100).toFixed(2)+' 元';
};
const tail=id=>/^\d{5,}$/.test(id)?'尾号 '+id.slice(-4):'账户';
const label=r=>platform[r.platform]+' '+tail(r.account);
function short(value){
  // Plain text only. Never expand an @mention, a link or a complete numeric ID.
  const text=value.replace(/^\[项目\]\s*/,'').replace(/(?:https?:\/\/|www\.)\S+/gi,'')
    .replace(/[\p{Cc}\p{Cf}<>@&.]/gu,' ').replace(/\d{5,}/g,'***').replace(/\s+/g,' ').trim();
  return [...text].slice(0,18).join('');
}
function render(day,rows,waiting,prior,top,names,accounts){
  const n=rows.length,missing=waiting.length,lines=['【AdHub】投放日报 · '+day,
    '已汇总 '+n+'/'+(n+missing)+' 户'+(missing?' · 待核对 '+missing+' 户':'')];
  if(missing){
    lines.push('未计入 '+waiting.slice(0,4).join('、')+(missing>4?' 等':''));
  }
  if(!n)lines.push('昨日暂无可汇总的计划日报，未同步账户不按零消耗统计。');
  else{
    const t=aggregate(rows),scope=Map.groupBy(accounts,r=>r.platform),mixed=scope.size>1;
    // Platform conversions can represent different events. Only spend and traffic add across platforms.
    lines.push((missing?'已同步小计 · ':'')+(mixed?'消耗 '+money(t.cost):metrics(t)),
      '展示 '+t.impressions+' · 点击 '+t.clicks+' · 点击率 '+(t.ctr==null?'—':t.ctr.toFixed(2)+'%'));
    if(!missing&&prior.length===n){
      const p=aggregate(prior);
      lines.push('较前日 · 消耗 '+moneyDelta(t.cost,p.cost)+(mixed?'':' · 转化 '+delta(t.conversions-p.conversions)+' 次'));
    }else lines.push(mixed?'两日汇总未齐，暂不比较总消耗':'两日数据未齐，暂不比较');
    if(!t.cost)lines.push(missing?'已汇总账户无消耗':'昨日无消耗');
    if(mixed){
      lines.push('转化及其成本按平台口径分列，不合计。');
      const previous=Map.groupBy(prior,r=>r.platform);
      for(const [p,group] of Map.groupBy(rows,r=>r.platform)){
        const current=aggregate(group),prev=previous.get(p)||[],complete=group.length===scope.get(p).length;
        lines.push(platform[p]+(complete?'':'（已同步小计）')+' · '+metrics(current));
        if(complete&&prev.length===group.length){
          const before=aggregate(prev);
          lines.push(platform[p]+'较前日 · 转化 '+delta(current.conversions-before.conversions)+' 次'
            +(current.cpa!=null&&before.cpa!=null?' · 单次转化成本 '+moneyDelta(current.cpa,before.cpa):''));
        }
      }
    }
    const ranked=rows.filter(r=>r.cents||r.conversions).sort((a,b)=>b.cents-a.cents);
    if(ranked.length){
      lines.push('账户明细');
      for(const r of ranked.slice(0,6)){
        const name=names&&r.subject!=='unassigned'?short(r.subjectName):'';
        lines.push((name?name+' · ':'')+label(r)+' · '+money(r.cents/100)+' · 转化 '+r.conversions+' 次');
      }
      if(ranked.length>6)lines.push('另有 '+(ranked.length-6)+' 户已计入汇总');
    }
    if(top.length){
      lines.push('消耗最高的计划');
      for(const r of top)lines.push((short(r.name)||'计划')+' · '+label(r)+' · '+money(r.cents/100)+' · 转化 '+r.conversions+' 次');
    }
  }
  // Keep a single, bounded text message even with many long advertiser names.
  const footer='按计划统计，查看详情请打开 AdHub「日报与周报」。';
  let text='';
  for(const line of lines){
    if(Buffer.byteLength(text+line+'\n'+footer)>1900){text+='其余明细见工作台\n';break}
    text+=line+'\n';
  }
  return {day,missing,count:n,text:text+footer};
}

export function dailyReports(db,subjects){
  const facts=db.prepare(`SELECT count(*) n,sum(cents) cents,sum(impressions) impressions,
      sum(clicks) clicks,sum(conversions) conversions FROM facts
      WHERE space='live' AND level='plan' AND day=? AND platform=? AND account=?`);
  const active=db.prepare(`SELECT l.status,s.at FROM desktop_links l
    LEFT JOIN desktop_success s USING(account) WHERE l.account=?`);
  const covered=db.prepare('SELECT 1 FROM desktop_coverage WHERE account=? AND day=?');
  const issue=db.prepare("SELECT 1 FROM sync_issues WHERE level='plan' AND axis='daily' AND day=? AND platform=? AND account=?");
  const syncing=db.prepare(`SELECT 1 FROM sync_runs WHERE level='plan' AND status='running'
    AND platform=? AND account=? AND start<=? AND end>=? AND 'daily' IN (SELECT value FROM json_each(axes))`);
  const top=db.prepare(`SELECT platform,account,name,cents,conversions FROM facts
    WHERE space='live' AND level='plan' AND day=? AND cents>0
    AND (platform,account) IN (SELECT value->>0,value->>1 FROM json_each(?))
    ORDER BY cents DESC,platform,account,objectId LIMIT 3`);
  function directory(){
    const map=new Map();
    for(const g of subjects())for(const a of g.accounts)
      map.set(key(a),{subject:g.id,subjectName:g.name});
    return map;
  }
  function config(input,now){
    const {time,accounts,names,enabled}=input||{};
    check(typeof enabled==='boolean'&&typeof names==='boolean','请确认日报选项');
    check(typeof time==='string'&&/^([01]\d|2[0-3]):[0-5]\d$/.test(time),'请选择北京时间');
    check(Array.isArray(accounts)&&accounts.length<=1000,'请核对日报账户范围');
    const groups=directory(),seen=new Set();
    const scope=accounts.map(a=>{
      check(a&&typeof a.account==='string'&&typeof a.subject==='string'&&['ad','local'].includes(a.platform)
        &&groups.get(key(a))?.subject===a.subject&&!seen.has(key(a)),'账户重复或归属已变化，请刷新后重选');
      seen.add(key(a));
      return {subject:a.subject,platform:a.platform,account:a.account};
    });
    check(scope.length||!enabled,'请至少选择一个日报账户');
    const stamp=bj(now),today=stamp.slice(0,10);
    return {time,accounts:scope,names,enabled,from:time>stamp.slice(11,16)?today:shift(today,1)};
  }
  function build({accounts,names},day){
    const rows=[],waiting=[],prior=[],groups=directory();
    const previous=shift(day,-1);
    for(const a of accounts){
      const {platform:p,account:id}=a,group=groups.get(key(a));
      if(group?.subject!==a.subject){waiting.push('账户归属已变');continue}
      const owner=p==='ad'?'ad:'+id:id,link=active.get(owner);
      function summary(d){
        if(issue.get(d,p,id)||syncing.get(p,id,d,d))return null;
        const r=facts.get(d,p,id);
        // Only a closed-day receipt or coverage can prove an empty day.
        // A previous preview, a history task or an unrelated log is not a receipt.
        const at=Date.parse(link?.at);
        const confirmed=!!covered.get(owner,d)||(Number.isFinite(at)&&yesterday(at)===d);
        if(d===day&&link&&(!confirmed||link.status?.startsWith('同步失败')))return null;
        if(!r.n&&!confirmed)return null;
        return {...a,subjectName:group.subjectName,day:d,cents:r.cents||0,impressions:r.impressions||0,
          clicks:r.clicks||0,conversions:r.conversions||0};
      }
      const r=summary(day);
      if(!r){waiting.push(label(a));continue}
      rows.push(r);
      const prev=summary(previous);
      if(prev)prior.push(prev);
    }
    const plans=names&&rows.length?top.all(day,JSON.stringify(rows.map(r=>[r.platform,r.account]))):[];
    return render(day,rows,waiting,prior,plans,names,accounts);
  }
  return {config,build};
}
