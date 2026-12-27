import { aggregate, check, dayNow, digest, num, pick, platforms, ratio, shift, span, targetKey } from './domain.mjs';

// These are adjustable operating thresholds, not statistical confidence levels.
export const defaults=Object.freeze({minSpend:200,minImpressions:1000,minConversions:5,minLeads:5,
  minProjects:3,changePct:25,pendingPct:30});
export function policy(input){
  check(input&&typeof input==='object','缺少预警参数');
  const out={};
  for(const k of Object.keys(defaults)){
    out[k]=num(input[k],'规则参数',k.endsWith('Pct')?100:100000000);
    check(out[k]>0,'规则参数须为正整数');
  }
  return out;
}
const yuan=v=>'¥'+v.toFixed(2);
const delta=(a,b)=>a!=null&&b>0?Math.round((a/b-1)*1000)/10:null;
const signed=v=>(v>0?'+':'')+v+'%';
const present=r=>r.crmComplete&&!r.pending;
const rate=(x,y)=>x!=null&&y>0?(x/y-1)*100:null;
const threshold=(v,min)=>v!=null&&v>=min-1e-9;
const accountKey=o=>o.platform+'/'+o.account;

// Symmetric log-mean decomposition of the unit cost into positive factors.
function driversFor(r,metric,p){
  const b=r.previous,project=metric==='projectCost';
  const common={target:r.key,name:r.name,metric,previous:b[metric],current:r[metric],
    difference:Math.round((r[metric]-b[metric])*100)/100};
  const missing=reason=>({...common,reason,parts:[]});
  if(Math.min(b.impressions,r.impressions)<p.minImpressions||!b.clicks||!r.clicks)
    return missing('展示量不足或存在零点击，暂不拆分');
  if(project&&Math.min(b.leads,r.leads)<p.minLeads)return missing('两期去重留资未达到门槛，暂不拆分');
  const factors=[
    ['cpm','千次展示成本',s=>s.cost*1000/s.impressions,1,'元','检查出价、版位和人群变化'],
    ['ctr','点击率',s=>s.clicks*100/s.impressions,-1,'%','核对素材开场和触达人群'],
    ...(project?[
      ['leadRate','点击留资比',s=>s.leads*100/s.clicks,-1,'%','核实表单链路和去重规则'],
      ['qualifiedRate','有效项目率',s=>s.qualified*100/s.leads,-1,'%','对照回访时长和线索质量']
    ]:[['cvr','点击转化率',s=>s.conversions*100/s.clicks,-1,'%','检查落地页、表单和回传延迟']])
  ];
  const count=project?'qualified':'conversions',before=b.cost/b[count],after=r.cost/r[count];
  const mean=before===after?before:(after-before)/Math.log1p((after-before)/before);
  const parts=factors.map(([key,label,value,sign,unit,action])=>{
    const a=value(b),z=value(r);
    return {key,label,unit,previous:Math.round(a*1e4)/1e4,current:Math.round(z*1e4)/1e4,action,
      cents:Math.round(mean*sign*Math.log(z/a)*100)};
  }).sort((a,b)=>Math.abs(b.cents)-Math.abs(a.cents));
  parts[0].cents+=Math.round(common.difference*100)-parts.reduce((s,d)=>s+d.cents,0);
  parts.sort((a,b)=>b.cents-a.cents);
  return {...common,parts:parts.map(({cents,...d})=>({...d,contribution:cents/100}))};
}

function signals(q,r,p,hasCRM,until,previousBlocked){
  const results=[],b=r.previous;
  function add(code,priority,title,evidence,action,metric,now,before=null){
    const id=digest([q.space,q.level,q.start,q.end,r.key,code,p,now,before,evidence]);
    results.push({id,code,priority,title,evidence,action,metric,current:now,prior:before,
      target:r.key,name:r.name,platform:r.platform,account:r.account,objectId:r.objectId,cost:r.cost});
  }
  const days=span(q.start,q.end),closed=q.end<until,whole=!previousBlocked&&closed&&r.days===days&&b.days===days;
  if(r.cost>=p.minSpend&&closed&&!r.conversions){
    add('unconverted','high','有消耗，无转化',`已记录 ${r.days} 天，消耗 ${yuan(r.cost)}，平台转化为 0。`,
      '先核对转化回传、表单链路和归因延迟，确认数据后再判断是否调整。','conversions',0);
  }
  if(whole&&r.cost>=p.minSpend&&b.cost>0){
    const enough=Math.min(r.conversions,b.conversions)>=p.minConversions;
    if(enough&&threshold(rate(r.cpa,b.cpa),p.changePct)){
      add('cpa','high','转化成本上升',`${yuan(b.cpa)} → ${yuan(r.cpa)}，较上期 ${signed(delta(r.cpa,b.cpa))}。`,
        '拆开点击成本和点击后转化率，核对近期定向、素材和表单变化。','cpa',r.cpa,b.cpa);
    }else if(b.conversions>=p.minConversions&&r.conversions>0&&r.conversions<=b.conversions&&threshold(rate(r.cost,b.cost),p.changePct)){
      add('spend','medium','花费增加，转化未增',`消耗 ${signed(delta(r.cost,b.cost))}，平台转化 ${b.conversions} → ${r.conversions}。`,
        '核对新增花费的时段和人群，观察增量转化。','cost',r.cost,b.cost);
    }
    if(present(r)&&present(b)&&Math.min(r.qualified,b.qualified)>=p.minProjects&&threshold(rate(r.projectCost,b.projectCost),p.changePct)){
      add('quality','high','有效项目成本上升',`${yuan(b.projectCost)} → ${yuan(r.projectCost)}，有效项目 ${b.qualified} → ${r.qualified}。`,
        '在相同回访时长下，核对项目需求、地区和无效线索原因。','projectCost',r.projectCost,b.projectCost);
    }
  }
  if(whole&&Math.min(r.impressions,b.impressions)>=p.minImpressions&&b.clicks>0&&
     threshold((1-(r.clicks/r.impressions)/(b.clicks/b.impressions))*100,p.changePct)){
    add('ctr','medium','点击率下滑',`点击率 ${b.ctr}% → ${r.ctr}%，本期展示 ${r.impressions} 次。`,
      '核查人群和版位是否改变。若范围稳定，可只替换开场做对照。','ctr',r.ctr,b.ctr);
  }
  if(!r.crmComplete&&hasCRM&&r.cost>=p.minSpend){
    add('missing','medium','回访有缺口',`仅 ${r.crmRows}/${r.rowCount} 行已回填，暂不比较项目成本。`,
      '按获客日期、账户和对象 ID 核实遗漏行。','crmRows',r.crmRows);
  }else if(r.crmComplete&&r.leads>=p.minLeads&&r.pending*100>=p.pendingPct*r.leads){
    add('pending','medium','待核实占比较高',`${r.leads} 条留资中有 ${r.pending} 条待核实，占 ${ratio(r.pending,r.leads,100)}%。`,
      '先完成回访，再按同一批留资核算项目成本。','pending',r.pending);
  }
  return results;
}

// Compute a weighted leave-one-out reference without averaging per-ad rates.
function pool(items,days){
  const result={n:0,cents:0,conversions:0,qualified:0,completed:0,projectCents:0,impressions:0,clicks:0};
  for(const o of items){
    if(o.days!==days||!o.cost)continue;
    result.n++;result.cents+=Math.round(o.cost*100);result.conversions+=o.conversions;
    if(present(o)){result.qualified+=o.qualified;result.completed++;result.projectCents+=Math.round(o.cost*100)}
    result.impressions+=o.impressions;result.clicks+=o.clicks;
  }
  return result;
}
function benchmark(o,all,days){
  if(o.days!==days||!o.cost||all.n<2)return null;
  const spend=(all.cents-Math.round(o.cost*100))/100;
  const qualified=all.qualified-(present(o)?o.qualified:0),conversions=all.conversions-o.conversions;
  const projectCount=all.completed-Number(present(o));
  const projectSpend=(all.projectCents-(present(o)?Math.round(o.cost*100):0))/100;
  return {count:all.n-1,cost:spend,conversions,cpa:ratio(spend,conversions),
    projectCount,projectSpend,qualified:projectCount?qualified:null,projectCost:projectCount?ratio(projectSpend,qualified):null,
    ctr:ratio(all.clicks-o.clicks,all.impressions-o.impressions,100)};
}
function diagnose(r,alerts,peer,p,complete,adsOnly){
  const note=(kind,title,evidence,action)=>({kind,title,evidence,action,peer});
  const hit=alerts.find(x=>['unconverted','quality'].includes(x.code))||
    alerts.find(x=>['missing','pending'].includes(x.code))||alerts[0];
  if(hit)return note(hit.code,hit.title,hit.evidence,hit.action);
  if(!complete)return note('partial','周期未齐',`本期有 ${r.days} 天记录。`,'补齐完整自然日后再做同账户对比。');
  if(!adsOnly&&r.crmRows&&!present(r))return note('waiting','等待回访',`已回填 ${r.crmRows}/${r.rowCount} 行，待核实 ${r.pending} 条。`,'回访完成前，暂不按有效项目成本排序。');
  if(r.cost<p.minSpend||r.conversions<p.minConversions)return note('small','样本较少',`消耗 ${yuan(r.cost)}，平台转化 ${r.conversions} 次。`,'积累可比较的转化样本后再复核。');
  if(!peer)return note('single','缺少对照','同账户暂无其他覆盖完整周期且有消耗的素材。','可对比自身前期，或补齐同期其他素材。');
  const crm=!adsOnly&&present(r);
  const key=crm?'projectCost':'cpa',label=crm?'有效项目成本':'转化成本';
  if(crm&&r.qualified===0&&r.leads>=p.minLeads){
    return note('noProjects','留资未形成项目',`已核实 ${r.leads} 条留资，暂无有效项目。`,'核对线索质量和项目定义，检查视频承诺与实际需求是否一致。');
  }
  if((crm&&Math.min(r.qualified,peer.qualified??0)<p.minProjects)||(!crm&&peer.conversions<p.minConversions)||!(peer[key]>0)){
    return note('small','对照样本不足',`对照组含 ${peer.count} 条素材，${label}的样本不足或口径不齐。`,'等待对照组积累更多可比样本。');
  }
  const diff=delta(r[key],peer[key]);
  const evidence=`${label} ${yuan(r[key])}，同账户其他 ${crm?peer.projectCount:peer.count} 条素材为 ${yuan(peer[key])}，相差 ${signed(diff)}。`;
  if(diff<=-p.changePct)return note('reference','可作对照',evidence,crm?'保留原版，另做一条只更换开场的素材验证稳定性。':'保留当前版本，检查转化量与流量来源是否稳定。');
  if(diff>=p.changePct)return note('above','成本高于对照',evidence,'核对受众和转化目标是否一致，再测试单一创意变化。');
  return note('typical','接近对照',evidence,'保留现有版本，继续观察平台转化量和点击率。');
}

function blockedAccounts({freshness,query,prevStart,objects},journal){
  const current=new Set(),previous=new Set();
  if(freshness?.blocked||freshness?.previousBlocked){
    // The API includes only a preview of sync issues. Inspect the full range if truncated.
    const issues=freshness.issues?.length===freshness.issueCount?freshness.issues:
      journal?.problems({...query,start:prevStart});
    for(const issue of issues??[]){
      if(issue.axis==='daily')(issue.day<query.start?previous:current).add(accountKey(issue));
    }
    // Keep the conservative behavior if no account-level evidence is available.
    if(freshness.blocked&&!current.size)for(const o of objects)current.add(accountKey(o));
    if(freshness.previousBlocked&&!previous.size)for(const o of objects)previous.add(accountKey(o));
  }
  return {current,previous};
}

export function analyze(view,rows,p,resolved,today=dayNow(),journal,adsOnly=false){
  const {query,objects}=view,days=span(query.start,query.end);
  const alerts=[],materials=[],groups=[],drivers=[];
  const gaps=blockedAccounts(view,journal);
  const excluded={current:gaps.current.size,previous:gaps.previous.size};
  const current=rows.filter(r=>r.day>=query.start);
  const common=new Set(view.daily.filter(d=>d.local.rowCount&&d.ad.rowCount).map(d=>d.day));
  const comparison={days,commonDates:[...common],matched:{},full:{}};
  for(const k of platforms){
    const channel=current.filter(r=>r.platform===k);
    comparison.matched[k]=aggregate(channel.filter(r=>common.has(r.day)));
    comparison.full[k]=view.byPlatform[k]?.totals??aggregate([]);
  }
  for(const [key,items] of Map.groupBy(objects,accountKey)){
    const blocked=gaps.current.has(key),previousBlocked=gaps.previous.has(key);
    const hasCRM=items.some(r=>r.crmRows),all=pool(items,days);
    for(const o of items){
      const flags=blocked?[]:signals(query,o,p,hasCRM,today,previousBlocked)
        .filter(f=>!adsOnly||!['quality','pending','missing'].includes(f.code));
      for(const f of flags){
        f.resolvedAt=resolved.get(f.id)??null;
        alerts.push(f);
        if(['quality','cpa'].includes(f.code))drivers.push({...driversFor(o,f.metric,p),alertId:f.id});
      }
      if(query.level!=='material')continue;
      const diagnosis=blocked?{kind:'partial',title:'日报未更新',evidence:'当前报表有同步缺口',action:'请在账户管理中补跑。'}:diagnose(o,flags,benchmark(o,all,days),p,o.days===days&&query.end<today,adsOnly);
      materials.push({target:o.key,name:o.name,platform:o.platform,account:o.account,objectId:o.objectId,
        cost:o.cost,cpa:o.cpa,projectCost:o.projectCost,provisional:o.provisional,tags:o.tags??{},...diagnosis});
    }
  }
  if(query.level==='material'){
    const labels=new Map(objects.map(o=>[o.key,o.tags]));
    for(const dimension of ['scene','opening']){
      const records=Map.groupBy(current,r=>JSON.stringify([r.platform,r.account,labels.get(targetKey(r))?.[dimension]||'']));
      for(const [key,group] of records){
        const [platform,account,tag]=JSON.parse(key);
        groups.push({dimension,platform,account,tag,count:new Set(group.map(o=>o.objectId)).size,...aggregate(group)});
      }
    }
  }
  alerts.sort((a,b)=>Number(!!a.resolvedAt)-Number(!!b.resolvedAt)||a.priority.localeCompare(b.priority)||b.cost-a.cost||a.id.localeCompare(b.id));
  materials.sort((a,b)=>b.cost-a.cost||a.target.localeCompare(b.target));
  groups.sort((a,b)=>b.cost-a.cost||a.tag.localeCompare(b.tag));
  return {policy:p,defaults,comparison,alerts,drivers,materials,groups,excluded,open:alerts.filter(f=>!f.resolvedAt).length};
}


export function scoringGoal(value,baseline){
  return pick(value??(baseline.crmRows?'projectCost':'cpa'),['projectCost','cpa'],'复核指标');
}
export function evaluate(idea,rows,today=dayNow()){
  const afterQuery=idea.observationQuery;
  const end=shift(afterQuery.start,-2);
  const start=shift(end,1-idea.days);
  const event=idea.history.at(-1);
  const goal=scoringGoal(event.goal??idea.goal,idea.baseline);
  const count=goal==='projectCost'?'qualified':'conversions';
  const minimum=event.minimum??(count==='qualified'?defaults.minProjects:defaults.minConversions);
  const extract=(a,b)=>rows.filter(r=>r.day>=a&&r.day<=b&&r.day<today);
  const prior=extract(start,end),next=extract(afterQuery.start,afterQuery.end);
  const before=aggregate(prior),after=aggregate(next);
  const result={goal,count,minimum,beforeQuery:{...afterQuery,start,end},afterQuery,
    before,after,score:null,changePct:null,volumeChangePct:null};
  function wait(status,reason){return {...result,status,reason}}
  if(today<=afterQuery.end)return wait('observing','观察期尚未结束，等最后一个自然日结束再评分。');
  if(before.days!==idea.days||after.days!==idea.days)return wait('incomplete','执行前后有缺失日期，请补齐日报。');
  const keys=new Set(prior.map(targetKey)),later=new Set(next.map(targetKey));
  if(keys.size!==later.size||[...keys].some(k=>!later.has(k)))return wait('mix','前后投放对象发生变化，请拆分到同一对象核对。');
  if(prior.length!==keys.size*idea.days||next.length!==later.size*idea.days)
    return wait('incomplete','前后期有投放对象缺少单日记录，请补齐明细。');
  if(goal==='projectCost'&&(!present(before)||!present(after)))return wait('feedback','回访未齐或有待核实线索。');
  if(before[count]<minimum||after[count]<minimum||before.cost<=0||after.cost<=0)
    return wait('sample','两期均需有消耗，且各至少 '+minimum+(count==='qualified'?' 个有效项目。':' 次平台转化。'));
  // Use unrounded pooled costs when deriving the change. A lower cost is better.
  const change=100*((after.cost*before[count])/(before.cost*after[count])-1);
  const changePct=Math.round(change*10)/10,volumeChangePct=delta(after[count],before[count]);
  const score=Math.max(0,Math.min(100,Math.round(50-change)));
  const status=changePct<=-5?'lower':changePct>=5?'higher':'flat';
  return {...result,score,status,changePct,volumeChangePct,
    reason:volumeChangePct<=-25?'数量下降至少 25%，结合获客规模检查成本变化。':'同范围前后对比，不能单独证明策略的因果效果。'};
}
