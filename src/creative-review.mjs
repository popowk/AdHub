import {selected as currentSubject,visible} from './subjects.mjs';
import { aggregate,check,dayNow,digest,num,pick,resolveQuery,shift,span,targetKey } from './domain.mjs';

const byAccount=r=>r.platform+'/'+r.account;

// Only expose paid media metrics. Recalculate rates on the pooled counts and
// distinguish an absent report from an explicit zero-spend observation.
function metrics(rows){
  const {rowCount,days,cost,impressions,clicks,conversions,ctr,cvr,cpa,cpm,cpc}=aggregate(rows);
  return {rowCount,days,cost:rowCount?cost:null,impressions:rowCount?impressions:null,
    clicks:rowCount?clicks:null,conversions:rowCount?conversions:null,ctr,cvr,cpa,cpm,cpc};
}

export function creativeReviewService(db,{journal,rules,review}){
  const asset=db.prepare('SELECT id,title,archived,revision FROM creatives WHERE space=? AND id=?');
  const links=db.prepare('SELECT platform,account,objectId FROM creative_links WHERE space=? AND assetId=? ORDER BY platform,account,objectId');
  const source=`FROM creative_links l CROSS JOIN facts f
    WHERE l.space=? AND l.assetId=? AND f.space=l.space AND f.level='material'
      AND f.platform=l.platform AND f.account=l.account AND f.objectId=l.objectId
      AND (?='all' OR l.platform=?) AND visible_account(l.platform,l.account)`;
  const latest=db.prepare('SELECT MAX(f.day) last '+source);
  const facts=db.prepare(`SELECT f.platform,f.account,f.objectId,f.day,f.cents,f.impressions,f.clicks,f.conversions
    ${source} AND f.day BETWEEN ? AND ? ORDER BY f.platform,f.account,f.objectId,f.day`);

  function read(args,view){
    const space=pick(args.space??'live',['live'],'空间'),creativeId=num(args.id,'素材档案编号');
    const file=asset.get(space,creativeId);
    check(file,'素材档案不存在');
    const selected=pick(args.platform??'all',['all','local','ad'],'投放平台');
    const linked=links.all(space,creativeId).filter(visible),availablePlatforms=[...new Set(linked.map(r=>r.platform))];
    const bound=selected==='all'?linked:linked.filter(r=>r.platform===selected);
    check((selected==='all'&&!currentSubject())||bound.length,'档案未关联该平台，请重新核对投放来源');
    const scope=[space,creativeId,selected,selected];
    const platforms=new Set(bound.map(r=>r.platform)),groups=Map.groupBy(bound,byAccount);
    const query=resolveQuery({space,subject:args.subject??view?.query.subject,level:'material',start:args.start,end:args.end,
      platform:platforms.size===1?bound[0].platform:'all',account:groups.size===1?bound[0].account:undefined},
      args.end||latest.get(...scope).last);
    view??=review(query);
    check(digest(view.query)===digest(query),'报表与素材档案的投放范围不一致，请重新读取对照');
    const {minSpend,minImpressions,minConversions}=rules(space);
    const policy={minSpend,minImpressions,minConversions};
    const rows=facts.all(...scope,query.start,query.end);
    const grouped=Map.groupBy(rows,byAccount);
    const issues=journal.problems(query).filter(r=>r.axis==='daily'&&groups.has(byAccount(r)));
    const gaps=Map.groupBy(issues,byAccount);
    const days=span(query.start,query.end),today=dayNow();
    const dates=Array.from({length:days},(_,i)=>shift(query.start,i));
    const closed=dates.filter(d=>d<today),openDates=dates.filter(d=>d>=today);

    // Several placements in one account may run on different schedules.
    // Count their union once per calendar day, not once per placement.
    const accounts=Array.from(groups,([key,targets])=>{
      const all=grouped.get(key)||[];
      const observed=new Set(all.map(r=>r.day));
      const failed=new Set((gaps.get(key)||[]).map(r=>r.day));
      return {targets,all,observed,failed};
    });
    const active=accounts.filter(a=>a.all.length);
    const commonDates=active.length<2?[]:closed.filter(day=>active.every(a=>a.observed.has(day)&&!a.failed.has(day)));
    const common=new Set(commonDates);
    const isCommon=r=>common.has(r.day);
    const items=accounts.map(({targets,all,observed,failed})=>{
      const {platform,account}=targets[0];
      const full=metrics(all),matched=metrics(all.filter(isCommon));
      const reasons=[];
      if(!all.length)reasons.push('所选日期无投放记录');
      if(failed.size)reasons.push('日报同步未完成');
      if(openDates.length)reasons.push('周期未结束');
      if(all.length&&!common.size)reasons.push(active.length<2?'有记录的账户不足两个':'无完整共同日期');
      if(matched.rowCount&&(matched.cost<minSpend||matched.impressions<minImpressions||matched.conversions<minConversions))
        reasons.push('共同日期样本不足');
      return {platform,account,targets:targets.map(targetKey),eligibleTargets:[...new Set(all.map(targetKey))],
        missingDays:closed.filter(day=>!observed.has(day)),syncDays:[...failed].sort(),full,matched,reasons};
    });
    // Different platforms can be inspected side by side, never ranked together.
    const ready=Map.groupBy(items.filter(item=>!item.reasons.length),item=>item.platform);
    for(const item of items){
      if(!item.reasons.length&&ready.get(item.platform).length<2)item.reasons.push('同平台缺少可比账户');
      item.comparable=item.reasons.length===0;
    }
    const comparable=items.some(item=>item.comparable);
    const reasons=comparable?[]:!items.length?['档案尚未关联投放素材']:
      [...new Set(items.flatMap(item=>item.reasons))];
    const archived=!!file.archived;
    const submitReason=archived?'素材档案已归档':!rows.length?'没有可回传的素材记录':
      issues.length?'档案内账户日报同步未完成，请先补齐':
      view.freshness?.blocked?'同一复盘范围内的其他账户有日报同步缺口，请先在账户管理中核对':'';
    const creativeSnapshot=digest([file,query,bound,rows,openDates,policy,items.map(i=>i.syncDays)]);
    return {creativeId,title:file.title,archived,availablePlatforms,query,snapshot:view.snapshot,creativeSnapshot,policy,days,
      commonDates,openDates,activeAccounts:active.length,comparable,reasons,canSubmit:!submitReason,submitReason,
      full:metrics(rows),matched:metrics(rows.filter(isCommon)),items};
  }
  function validate(input,view){
    if(input.creativeId==null){
      check(input.creativeSnapshot==null,'缺少素材档案编号');
      return null;
    }
    const data=read({...view.query,id:input.creativeId},view);
    check(data.canSubmit,data.submitReason);
    check(input.creativeSnapshot===data.creativeSnapshot,'素材对照已变化，请重新读取');
    const targets=new Set(data.items.flatMap(r=>r.eligibleTargets));
    check(input.suggestions.every(s=>s&&targets.has(s.target)),'每条建议须指定该素材档案在所选日期有记录的投放对象');
    check(input.suggestions.every(s=>s.goal==null||s.goal==='cpa'),'素材对照复核指标须为平台转化成本');
    return {creativeId:data.creativeId,creativeSnapshot:data.creativeSnapshot,goal:'cpa'};
  }
  return {read,validate};
}
