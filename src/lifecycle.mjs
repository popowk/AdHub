import {filterAccounts} from './subjects.mjs';
import { dayNow,shift,span,targetKey } from './domain.mjs';

const delta=(n,b)=>b>0?(n/b-1)*100:null;
const rounded=n=>n==null?null:Math.round(n*10)/10;
const pct=n=>(n>0?'+':'')+n+'%';

// Only observed spend establishes a creative's age. Missing rows never imply a pause.
export function lifecycle(db,view,rows,p,today=dayNow(),adsOnly=false,gaps=new Set()){
  const {query:q,objects}=view,days=span(q.start,q.end);
  const where=["space=?","level='material'","day<=?"],args=[q.space,q.end];
  for(const k of ['platform','account','objectId'])if(q[k]&&(k!=='platform'||q[k]!=='all')){
    where.push(k+'=?');args.push(q[k]);
  }
  filterAccounts(where,args);
  const history=db.prepare(`SELECT platform,account,objectId,MIN(day) firstSeen,
    MIN(CASE WHEN cents>0 THEN day END) firstSpend,MAX(CASE WHEN cents>0 THEN day END) lastSpend,
    SUM(cents>0) spendDays,SUM(cents)/100.0 lifetimeCost
    FROM facts WHERE ${where.join(' AND ')} GROUP BY platform,account,objectId`).all(...args);
  const dates=new Map(history.map(r=>[targetKey(r),r]));
  const groups=Map.groupBy(rows,targetKey);
  const items=objects.map(o=>{
    const b=o.previous,trace=groups.get(o.key);
    const info=dates.get(o.key),{firstSeen,firstSpend,lastSpend,spendDays,lifetimeCost}=info;
    const age=firstSpend?span(firstSpend,q.end):null;
    let zeroDays=0;
    for(let i=trace.length-1;i>=0;i--){
      if(trace[i].day!==shift(q.end,-zeroDays)||trace[i].cents)break;
      zeroDays++;
    }
    const metric=!adsOnly&&(o.crmRows||b.crmRows)?'projectCost':'cpa';
    const count=metric==='cpa'?'conversions':'qualified';
    const unit=metric==='cpa'?'转化成本':'项目成本';
    const min=metric==='cpa'?p.minConversions:p.minProjects;
    const costDelta=o[count]&&b[count]?delta(o.cost/o[count],b.cost/b[count]):null;
    const clickDelta=o.impressions&&b.impressions?delta(o.clicks/o.impressions,b.clicks/b.impressions):null;
    const points=new Map(trace.map(r=>[r.day,r.cents/100]));
    const trend=Array.from({length:Math.min(days,14)},(_,i)=>points.get(shift(q.end,1-Math.min(days,14)+i))??null);
    const result={key:o.key,name:o.name,account:o.account,platform:o.platform,objectId:o.objectId,
      firstSeen,firstSpend,lastSpend,age,spendDays,lifetimeCost,zeroDays,days:o.days,previousDays:b.days,
      cost:o.cost,ctr:o.ctr,conversions:o.conversions,qualified:o.qualified,metric,unitCost:o[metric],
      previousUnitCost:b[metric],provisional:metric==='projectCost'&&o.provisional,trend,costDelta:null,clickDelta:null};
    const stage=(code,label,reason,action)=>({...result,stage:code,label,reason,action});
    if(gaps.has(o.platform+'/'+o.account))return stage('gap','日报未更新','本期或对比期的日报同步未完成。','请在账户管理中补跑后再判断素材趋势。');
    if(q.end>=today)return stage('open','周期未结束','所选日期含今天或未来日期。','选择已结束的日期后再判断变化。');
    if(o.days!==days&&(!firstSpend||firstSpend<q.start||trace.at(-1).day!==q.end))
      return stage('gap','当期缺报',`仅有 ${o.days}/${days} 天记录。`,'核对缺失日期，不能据此判定停投。');
    if(!firstSpend)return stage('idle','尚无消耗','历史报表内尚未记录消耗。','检查投放状态、起量时间和同步范围。');
    if(zeroDays>=Math.min(3,days)&&zeroDays>0)
      return stage('quiet','消耗中断',`连续 ${zeroDays} 个已结束日有报表且消耗为零。`,'对照暂停记录与投放排期，确认是否仍需投放。');
    if(firstSpend>=q.start)return stage('new','本期首见','最早可见消耗在 '+firstSpend+'，实际首投日可能更早。','保留原始版本，等待两个完整周期。');
    if(b.days!==days)return stage('gap','上期缺报',`上期仅有 ${b.days}/${days} 天记录。`,'补齐上期报表后再比较。');
    if(!b.cost&&o.cost)return stage('resumed','恢复消耗','上期每天有记录且消耗为零，本期重新产生消耗。','核对恢复时间与投放条件。');
    if(metric==='projectCost'&&(o.provisional||b.provisional))
      return stage('waiting','等待回访','两期存在未回填或待核实的留资。','先核实项目结果，再比较项目成本。');
    if(Math.min(o.cost,b.cost)<p.minSpend||Math.min(o[count],b[count])<min)
      return stage('sample','样本不足',`每期需消耗至少 ${p.minSpend} 元并取得 ${min} 个${count==='qualified'?'有效项目':'转化'}。`,'继续积累样本，避免用零星结果判定疲劳。');
    result.costDelta=rounded(costDelta);
    if(Math.min(o.impressions,b.impressions)>=p.minImpressions)result.clickDelta=rounded(clickDelta);
    const evidence=unit+' '+pct(result.costDelta)+(result.clickDelta!=null?'，点击率 '+pct(result.clickDelta):'，点击率暂无可比数据')+'。';
    if(costDelta>=p.changePct-1e-9&&result.clickDelta!=null&&clickDelta<=-p.changePct+1e-9)
      return stage('fatigue','疑似疲劳',evidence,'核对受众、版位与出价变动，再用替换开场的版本做对照。');
    if(costDelta>=p.changePct-1e-9)return stage('rising','成本走高',evidence,'核对流量成本、点击转化率与投放时段，尚不能确定素材疲劳。');
    if(costDelta<=-p.changePct+1e-9)return stage('improved','成本改善',evidence,'核对结果量是否同时下降，保留当前版本用于对照。');
    return stage('steady','成本平稳',evidence,'继续观察转化量和人群变化。');
  });
  const counts=Object.fromEntries([...Map.groupBy(items,r=>r.stage)].map(([k,v])=>[k,v.length]));
  return {items,counts,policy:p};
}
