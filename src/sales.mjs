import { dayNow,num,ratio,shift,span } from './domain.mjs';

const accountKey=o=>o.platform+'/'+o.account;

// A minimum age filters acquisition dates, not the dates when deals closed.
// Reuse the narrowed review verbatim so suggestions can pin that same evidence.
export function salesReview({review,rules,journal},args={}){
  const minAgeDays=num(args.minAgeDays??0,'最短跟进天数',90);
  const today=dayNow(),cutoff=shift(today,-minAgeDays);
  const full=review(args),scope=full.query;
  const {minSpend,minLeads,minProjects}=rules(scope.space);
  const policy={minSpend,minLeads,minProjects};
  const data=cutoff<scope.start?null:cutoff>=scope.end?full:review({...scope,end:cutoff});
  const excluded={rowCount:full.totals.rowCount-(data?.totals.rowCount??0),
    cost:Math.round((full.totals.cost-(data?.totals.cost??0))*100)/100};
  const base={scope,today,cutoff,minAgeDays,excluded,policy};
  if(!data)return {...base,query:null,snapshot:null,totals:null,items:[],total:0,byPlatform:{}};
  const {query,snapshot,freshness}=data,days=span(query.start,query.end);
  const gaps=new Set(freshness?.blocked?journal.problems(query).filter(x=>x.axis==='daily').map(accountKey):[]);
  function metrics(row,blocked,incomplete){
    const {rowCount,crmRows,days:covered,cost,leads,pending,qualified,quoted,won}=row;
    const reasons=[];
    if(blocked)reasons.push('日报同步缺口');
    if(!rowCount)reasons.push('没有日报');
    else{
      if(query.end>=today)reasons.push('周期未结束');
      if(covered<days||incomplete)reasons.push('日报未覆盖全期');
      if(crmRows<rowCount)reasons.push(crmRows?'回访未齐':'未回填');
      if(pending)reasons.push('待核实 '+pending+' 条');
    }
    const complete=!reasons.length;
    const smallSample=complete&&(cost<minSpend||leads<minLeads||qualified<minProjects);
    if(smallSample)reasons.push('样本不足');
    return {rowCount,crmRows,days:covered,cost,leads,pending,qualified,quoted,won,
      quoteRate:complete?ratio(quoted,qualified,100):null,winRate:complete?ratio(won,qualified,100):null,
      quoteCost:complete?ratio(cost,quoted):null,winCost:complete?ratio(cost,won):null,
      complete,smallSample,comparable:complete&&!smallSample,reasons};
  }
  const items=data.objects.map(o=>({
    key:o.key,platform:o.platform,account:o.account,objectId:o.objectId,name:o.name,
    ...metrics(o,gaps.has(accountKey(o)),false)
  }));
  const byPlatform={};
  for(const [p,group] of Object.entries(data.byPlatform)){
    if(!group.totals.rowCount)continue;
    byPlatform[p]=metrics(group.totals,[...gaps].some(k=>k.startsWith(p+'/')),items.some(o=>o.platform===p&&o.days<days));
  }
  const totals=metrics(data.totals,!!freshness?.blocked,items.some(o=>o.days<days));
  return {...base,query,snapshot,freshness,days,totals,byPlatform,items,total:items.length};
}
