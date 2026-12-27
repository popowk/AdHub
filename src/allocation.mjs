import {check,date,dayNow,digest,num,pick,shift,span} from './domain.mjs';
const cents=n=>Math.round(n*100);

// Apportion the total by spend, rounding the largest fractional remainders up first.
function shares(items,total){
  const weights=items.map(r=>BigInt(cents(r.cost))),sum=weights.reduce((s,n)=>s+n,0n);
  check(sum>0n,'所选区间没有消耗，无法按历史占比试算');
  const parts=weights.map((n,i)=>({i,base:Number(n*BigInt(total)/sum),rest:n*BigInt(total)%sum}));
  const left=total-parts.reduce((s,p)=>s+p.base,0);
  const order=[...parts].sort((a,b)=>a.rest===b.rest?a.i-b.i:a.rest>b.rest?-1:1);
  for(let i=0;i<left;i++)order[i].base++;
  return parts;
}

export function allocate(view,params,policy,goals,today=dayNow(),todayView){
  const {query,snapshot,objects,totals}=view,days=span(query.start,query.end);
  check(query.level==='plan'&&query.account&&!query.objectId,'请指定单一平台和账户，按账户下所有计划试算');
  check(query.end<today&&days<=30,'请选择 1 至 30 个已结束的自然日');
  check(!view.freshness?.blocked,'历史日报同步异常，请先补齐后再试算');
  check(!todayView?.freshness?.blocked,'今日消耗同步异常，请先补齐后再试算');
  // An active goal may have started before this trial's history. Check its
  // whole period before using any account or plan allowance as a cap.
  const syncDays=[...new Set(goals.flatMap(g=>g.progress.syncDays??[]))].sort();
  check(!syncDays.length,`目标周期的日报同步未完成（${syncDays.slice(0,3).join('、')}），请到「账户管理」核对后再试算`);
  check(totals.days===days,'账户日报缺失，请补齐所选日期后再试算');
  const limitPct=num(params.limitPct??10,'调整上限',30);
  const goal=pick(params.goal??'cpa',['projectCost','cpa'],'分配指标');
  const unit=goal==='projectCost'?'qualified':'conversions';
  const min=unit==='qualified'?policy.minProjects:policy.minConversions;
  const average=Math.round(cents(totals.cost)/days);
  const budgetCents=num(params.budgetCents??average,'日预算（分）',99999999999);
  check(budgetCents>0&&limitPct>0,'日预算和调整上限须大于零');
  const allocation={goal,budgetCents,limitPct},byId=new Map(goals.map(g=>[g.spec.objectId,g]));
  const accountGoal=byId.get(null);
  // Goal allowances already exclude today's spend. Only split unspent funds, then
  // add each plan's observed spend back to its suggested full-day total.
  const current=new Map((todayView?.objects??[]).map(r=>[r.key,r]));
  const spent=[...current.values()].reduce((s,r)=>s+cents(r.cost),0);
  const remaining=Math.max(0,budgetCents-spent);
  const allowance=g=>g?cents(g.progress.dailyAllowance??0):remaining;
  const available=Math.min(remaining,allowance(accountGoal));
  const warnings=[];
  if(!current.size)warnings.push('尚未上报今日消耗，暂按全额试算，追加前请核对平台实时消耗。');
  else if(objects.some(r=>!current.has(r.key)))warnings.push('部分计划未上报今日消耗，试算仅扣除已上报金额，追加前请核对。');
  if(spent>budgetCents)warnings.push('今日已上报消耗超过日预算，保留实际花费，不再追加。');
  else if(!remaining)warnings.push('今日日预算已用完，不再追加。');
  if(accountGoal?.progress.missingDays.length)warnings.push('账户目标周期有缺报，剩余预算全部暂留待核对。');
  else if(available<remaining)warnings.push('已按账户目标的剩余日均额度限制可用预算。');
  const basis=shares(objects,available);
  let reserved=remaining-available,moved=0;
  const items=objects.map((r,i)=>{
    const cap=byId.get(r.objectId),base=basis[i].base;
    const todaySpend=current.get(r.key)?.cost??null;
    current.delete(r.key);
    const initial=Math.min(base,allowance(cap)),count=r[unit];
    reserved+=base-initial;
    const max=Math.floor(initial*limitPct/100);
    const price=count?r.cost/count:Infinity;
    const reason=!r.cost?'无消耗':cap?.progress.missingDays.length?'目标周期缺报':initial<base?'受计划目标日均额度限制':
      r.days!==days?'计划日期不全':r.cost<policy.minSpend?'消耗低于门槛':
      goal==='projectCost'&&r.provisional?'回访未齐或仍有待核实线索':count<min?'样本不足':!max?'调整空间不足':'';
    let increase=Math.min(max,allowance(cap)-initial);
    if([accountGoal,cap].some(g=>g&&g.spec.metric===goal&&g.spec.ceiling&&price>g.spec.ceiling))increase=0;
    return {target:r.key,name:r.name,objectId:r.objectId,cost:r.cost,count,unitCost:goal==='projectCost'&&r.provisional?null:r[goal],
      todaySpend,todayOnly:false,goalId:cap?.id,baseline:base/100,initial,price,increase,decrease:max,delta:0,eligible:!reason,reason};
  });
  // Disjoint groups around the pooled unit cost prevent circular transfers.
  const ready=items.filter(r=>r.eligible).sort((a,b)=>a.price-b.price||a.target.localeCompare(b.target));
  const reference=ready.length?ready.reduce((s,r)=>s+r.cost,0)/ready.reduce((s,r)=>s+r.count,0):null;
  const low=ready.filter(r=>r.price<reference&&r.increase>0);
  const high=ready.filter(r=>r.price>reference).reverse();
  for(let i=0,j=0;i<low.length&&j<high.length;){
    const to=low[i],from=high[j];
    if(from.price*100+1e-9<to.price*(100+policy.changePct))break;
    const amount=Math.min(to.increase,from.decrease);
    to.increase-=amount;to.delta+=amount;
    from.decrease-=amount;from.delta-=amount;moved+=amount;
    if(!to.increase)i++;
    if(!from.decrease)j++;
  }
  if(reserved>remaining-available)warnings.push('部分计划触及目标额度，超出部分暂留，不向其他计划摊派。');
  if(!moved&&remaining>reserved)warnings.push(ready.length<2?'至少需要两个计划达到样本门槛。':'没有同时满足成本差距和调整空间要求的计划。');
  const result=items.map(({initial,price,increase,decrease,delta,reason,...r})=>({
    ...r,initial:initial/100,delta:delta/100,additional:(initial+delta)/100,suggested:(cents(r.todaySpend??0)+initial+delta)/100,
    reason:reason||(delta>0?'单位成本较低，建议小幅增加':delta<0?'单位成本较高，建议小幅减少':'维持原占比')
  }));
  for(const r of current.values()){
    result.push({target:r.key,name:r.name,objectId:r.objectId,cost:null,count:null,unitCost:null,
      todaySpend:r.cost,todayOnly:true,goalId:byId.get(r.objectId)?.id,baseline:0,initial:0,delta:0,additional:0,
      suggested:r.cost,eligible:false,reason:'历史区间无记录，仅保留今日消耗'});
  }
  const allocationSnapshot=digest([snapshot,allocation,policy,today,goals.map(g=>g.snapshot).sort(),result]);
  const additional=remaining-reserved;
  return {query,snapshot,allocation,allocationSnapshot,policy,days,today,average:average/100,budget:budgetCents/100,
    todaySpend:todayView?.objects?.length?spent/100:null,overBudget:Math.max(0,spent-budgetCents)/100,additional:additional/100,
    accountGoalId:accountGoal?.id,unit,minimum:min,eligible:ready.length,reference:reference==null?null:cents(reference)/100,
    moved:moved/100,reserved:reserved/100,assigned:(spent+additional)/100,warnings,total:result.length,items:result};
}
export function allocationService({review,rules,planning,catalog}){
  function read(args,view){
    const today=dayNow();
    if(!view){
      const scope={...args,level:args.level??'plan'};
      if(!scope.end||!scope.start){
        const entry=catalog(scope.space).find(r=>r.platform===scope.platform&&r.level===scope.level&&r.account===scope.account);
        if(!scope.end)scope.end=entry&&entry.end<today?entry.end:shift(today,-1);
        if(!scope.start&&entry&&entry.start<=scope.end&&entry.start>shift(date(scope.end),-6))scope.start=entry.start;
      }
      view=review(scope);
    }
    const {query}=view;
    check(query.account&&!query.objectId&&query.level==='plan','预算试算需要单一账户的全部计划');
    const todayView=review({...query,start:today,end:today});
    return allocate(view,args,rules(query.space),planning.activePlans(query,today),today,todayView);
  }
  function validate(input,view){
    if(input.allocation==null&&input.allocationSnapshot==null)return null;
    check(input.allocation&&input.allocationSnapshot,'请同时提供试算参数和快照');
    const {allocation,allocationSnapshot}=read(input.allocation,view);
    check(input.allocationSnapshot===allocationSnapshot,'预算试算条件、目标或规则已变化，请重新读取');
    check(input.suggestions.every(s=>s&&(!s.goal||s.goal===allocation.goal)),'建议复核指标须与预算试算一致');
    return {allocation,allocationSnapshot,goal:allocation.goal};
  }
  return {read,validate};
}
