import {BadInput,digest} from './domain.mjs';

// A cache belongs to one read. A decision always inspects fresh evidence inside
// its own transaction, even if the same suggestion was just opened in the UI.
function cached(cache,key,read){
  const k=JSON.stringify(key);
  if(!cache.has(k)){
    try{cache.set(k,read())}
    catch(e){
      if(!(e instanceof BadInput))throw e;
      // A referenced item may no longer be available or eligible for a trial.
      // Never send its contents or the exception text back through MCP.
      cache.set(k,null);
    }
  }
  return cache.get(k);
}

export function evidenceService({cpa,creativeReview,review,planning,knowledge,allocation,analysis,reports,studio}){
  function inspect(item,cache=new Map()){
    const {query:q}=item,{space}=q;
    const staleReasons=[],current={};
    // Keep only the comparison fields across items, not a page's worth of
    // full daily series, object lists and creative metadata.
    let view;
    const health=cached(cache,['review',q],()=>{
      view=review(q);
      return {snapshot:view.snapshot,delivery:view.deliverySnapshot,blocked:view.freshness?.blocked,previousBlocked:view.freshness?.previousBlocked};
    });
    current.review=health?.snapshot;
    if(health?.blocked)staleReasons.push('本期日报同步未完成，请先补齐日报。');
    if(current.review!==item.snapshot){
      if(health?.previousBlocked)staleReasons.push('对比期日报同步未完成，暂缓判断环比变化。');
      if(!health?.blocked&&!health?.previousBlocked)
        staleReasons.push('复盘数据、回访结果或素材信息已变化，请重新核对。');
    }
    function changed(kind,key,read,reason){
      const state=cached(cache,[kind,...key],read);
      current[kind]=state;
      const different=!state||!!state.unavailable||state.snapshot!==item[kind+'Snapshot'];
      if(different)staleReasons.push(reason);
      return different;
    }
    if(item.deliverySnapshot)changed('delivery',[q],()=>({snapshot:health?.delivery}),
      '投放设置、分时或关联消耗已变化，请重新读取对象明细。');
    if(item.creativeId)changed('creative',[q,item.creativeId],()=>{
      const data=creativeReview.read({space,subject:q.subject,id:item.creativeId,platform:q.platform,start:q.start,end:q.end},view);
      return {snapshot:data.creativeSnapshot,unavailable:!data.canSubmit};
    },'视频关联账户、素材档案或投放对照已变化，请重新核对同一视频。');
    if(item.cpaSnapshot)changed('cpa',[q],()=>{
      const data=cpa.read(q,view);
      return {snapshot:data.cpaSnapshot,unavailable:!data.comparable};
    },'账户转化成本拆解或比较门槛已变化，请重新读取。');
    if(item.experimentId)changed('experiment',[space,item.experimentId],()=>{
      const s=studio.studies({space,id:item.experimentId}).items[0];
      return {snapshot:s.snapshot,unavailable:s.status==='draft'};
    },'关联实验的状态或结果已变化，请重新读取实验。');
    const goalChanged=!!item.goalId&&changed('goal',[space,item.goalId],()=>{
      const g=planning.list({space,id:item.goalId}).items[0];
      return {snapshot:g.snapshot,unavailable:g.archived||g.progress.phase==='upcoming'||!!g.progress.syncDays?.length};
    },'投放目标或进度已变化，请重新核对目标。');
    const strategyChanged=!!item.strategyId&&changed('strategy',[space,item.strategyId],()=>{
      const s=knowledge.list({space,id:item.strategyId},true).items[0];
      return {snapshot:s.snapshot,unavailable:s.archived||!s.share||s.stale,latest:s.latest?.snapshot};
    },'引用策略已更新、停止共享或依据失效，请重新核对策略。');
    if(item.analysisDimension)changed('analysis',[q,item.analysisDimension,item.analysisFocus],()=>{
      const a=analysis.read({...q,dimension:item.analysisDimension,focus:item.analysisFocus||'all',limit:1});
      return {snapshot:a.analysisSnapshot,unavailable:!!a.coverage?.syncIssues};
    },'维度明细、素材历史或分析规则已变化，请重新分析。');
    if(item.reportPeriod)changed('report',[q,item.reportPeriod],()=>
      ({snapshot:reports.snapshot(q,item.reportPeriod)}),'关联报告或数据质量已变化，请重新读取报告。');
    const allocationChanged=!!item.allocation&&changed('allocation',[q,item.allocation],()=>
      ({snapshot:allocation.read({...q,...item.allocation},view).allocationSnapshot}),
      '预算试算的消耗、日期、目标或规则已变化，请重新试算。');
    const staleSnapshot=digest([item.id,item.snapshot,current]);
    return {...item,stale:staleReasons.length>0,staleReasons,staleSnapshot,goalChanged,allocationChanged,strategyChanged};
  }
  return {inspect};
}
