import {aggregate,check,digest,ratio,span,targetKey} from './domain.mjs';

const cents=cost=>Math.round(cost*100);
function period(row){
  if(!row?.rowCount)return null;
  const {days,cost,impressions,clicks,conversions,ctr,cvr,cpm,cpa}=row;
  return {days,cost,impressions,clicks,conversions,ctr,cvr,cpm,cpa};
}

// Relative to last period's pooled CPA, an object's contribution is
// (change in spend - old CPA * change in conversions) / new total conversions.
// Keep exact signed fractions until the final cent allocation. Distribute
// rounding to reconcile to the difference of the two displayed account CPAs.
function split(items,previous,current){
  const prior=BigInt(previous.conversions),total=BigInt(current.conversions);
  const cost=BigInt(cents(previous.cost)),denom=prior*total;
  const difference=cents(current.cpa)-cents(previous.cpa);
  const parts=items.map(item=>{
    const spend=BigInt(cents(item.current?.cost??0))-BigInt(cents(item.previous?.cost??0));
    const conversions=BigInt(item.current?.conversions??0)-BigInt(item.previous?.conversions??0);
    const amount=spend*prior-cost*conversions;
    return {item,value:amount/denom,rest:amount%denom};
  });
  const residual=Number(BigInt(difference)-parts.reduce((n,p)=>n+p.value,0n));
  if(residual){
    const sign=Math.sign(residual);
    parts.sort((a,b)=>a.rest===b.rest?a.item.target.localeCompare(b.item.target):a.rest>b.rest?-sign:sign);
    for(let i=0;i<Math.abs(residual);i++)parts[i].value+=BigInt(sign);
  }
  let up=0,down=0;
  for(const {item,value} of parts){
    const n=Number(value);
    item.contribution=n/100;
    if(n>0)up+=n;else down+=n;
  }
  return {difference:difference/100,up:up/100,down:down/100};
}

export function cpaService({records,review,rules}){
  function read(args,view=review(args)){
    const {query,snapshot,prevStart,prevEnd,comparisonStatus}=view;
    check(query.account&&query.platform!=='all'&&!query.objectId,'请指定单一平台、账户和层级，按整个账户拆解转化成本');
    const {minSpend,minConversions}=rules(query.space);
    const current=period(view.totals),previous=period(view.previous);
    const days=span(query.start,query.end);
    const reason=comparisonStatus.reason||
      (Math.min(view.totals.conversions,view.previous.conversions)<minConversions?'两期各需至少 '+minConversions+' 次平台转化':
       Math.min(view.totals.cost,view.previous.cost)<minSpend?'两期各需消耗至少 '+minSpend+' 元':null);
    const objects=new Map(view.objects.map(o=>[o.key,{target:o.key,objectId:o.objectId,name:o.name,
      previous:period(o.previous),current:period(o)}]));
    // A disappeared object still contributed to the previous account CPA.
    if(view.previous.rowCount>view.objects.reduce((n,o)=>n+o.previous.rowCount,0)){
      const prior=records(query,prevStart,prevEnd).filter(r=>!objects.has(targetKey(r)));
      for(const [key,rows] of Map.groupBy(prior,targetKey)){
        const {name,objectId}=rows.at(-1);
        objects.set(key,{target:key,objectId,name,previous:period(aggregate(rows)),current:null});
      }
    }
    const items=Array.from(objects.values(),o=>{
      const a=o.current,b=o.previous;
      const coverage=!a?'previousOnly':!b?'currentOnly':a.days<days||b.days<days?'partial':'both';
      const sufficient=coverage==='both'&&Math.min(a.conversions,b.conversions)>=minConversions&&Math.min(a.cost,b.cost)>=minSpend;
      return {...o,coverage,canCompare:!reason&&sufficient,contribution:null,
        costChange:a&&b?(cents(a.cost)-cents(b.cost))/100:null,
        conversionChange:a&&b?a.conversions-b.conversions:null};
    });
    const change=reason?{difference:null,up:null,down:null}:split(items,previous,current);
    items.sort((a,b)=>Math.abs(b.contribution)-Math.abs(a.contribution)||
      (b.current||b.previous).cost-(a.current||a.previous).cost||a.target.localeCompare(b.target));
    const policy={minSpend,minConversions};
    const cpaSnapshot=digest([snapshot,policy,reason,change,items]);
    return {query,snapshot,cpaSnapshot,prevStart,prevEnd,days,policy,comparable:!reason,reason,previous,current,...change,
      changePct:!reason&&previous.cpa>0?ratio(change.difference,previous.cpa,100):null,
      incomplete:items.filter(o=>o.coverage!=='both').length,total:items.length,items};
  }
  function validate(input,view){
    if(input.cpaSnapshot==null)return null;
    const data=read(input,view);
    check(data.comparable,'账户暂不满足转化成本拆解条件，请核对两期数据');
    check(data.cpaSnapshot===input.cpaSnapshot,'转化成本拆解或门槛已变化，请重新读取');
    check(input.suggestions.every(s=>s&&(s.goal==null||s.goal==='cpa')),'成本拆解仅支持平台转化成本');
    return {cpaSnapshot:data.cpaSnapshot,goal:'cpa'};
  }
  return {read,validate};
}
