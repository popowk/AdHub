import {e,btn,number,badge,empty,shift} from './view.js';
import {download} from './import.js';

export const peopleReset={peopleReport:'受众分布',peopleChannel:'',peopleTarget:'',peopleDimension:'性别',peopleGoal:'',peopleSort:'cost',peoplePage:0};
export function peopleRequest(s,api){
  const q={platform:s.platform,start:s.start,end:s.end,dimension:s.peopleDimension};
  if(s.account)q.account=s.account;
  if(s.subject)q.subject=s.subject;
  if(s.platform!=='ad'&&s.peopleReport&&s.peopleReport!=='受众分布'){
    delete q.dimension;q.channel=s.peopleReport;
    return api('insights?'+new URLSearchParams(q));
  }
  if(s.peopleChannel)q.channel=s.peopleChannel;
  if(s.peopleTarget)q.target=s.peopleTarget;
  if(s.peopleGoal)q.goal=s.peopleGoal;
  return api('audience?'+new URLSearchParams(q));
}
const currency=n=>n==null?'—':'¥'+number(n,2,2);
const pct=n=>n==null?'—':number(n,0,2)+'%';
const count=n=>n==null?'—':number(n);
const labels=xs=>Object.fromEntries(xs.map(v=>[v,v]));
const reasons={expired:'超出人群日历',pending:'待补采',unavailable:'缺少可核对数据',empty:'平台查空',present:'已核对'};
const action=(k,title,sym,extra='')=>btn('people-'+k,title,sym,'btn',extra);
const stat=(title,value,caption)=>`<div class="rp-stat"><small>${e(title)}</small><strong>${value}</strong><small>${e(caption)}</small></div>`;
export function peoplePage({state:s,data,heading,filters,selectField,refresh,render,copy,pager}){
  if(data.rows)return placementView({state:s,data,heading,filters,selectField,refresh,render,pager});
  const {query:q,coverage:c,days,items,metrics,totals:t,insights,options,dimensions,targets=[],mixed}=data;
  const size=15,goal=q.goal||'转化',records=()=>[...items].sort((a,b)=>{
    const k=s.peopleSort;
    if(a[k]==null||b[k]==null)return (a[k]==null)-(b[k]==null);
    return (k==='cpa'?1:-1)*(a[k]-b[k])||b.cost-a.cost;
  });
  const detail=()=>`<details class="panel pad pp-days"><summary>核对进度　${c.checked} / ${c.total} 个账户投放日 · 超出日历 ${c.expired} · 部分覆盖 ${c.partial} · 查空 ${c.empty} · 未提供完整分组 ${c.unavailable} · 待补 ${c.pending}</summary>
    <div class="pp-log">${days.map(d=>`<div><time>${d.day}</time><span>尾号 ${e(d.account.slice(-4))}</span><b>${currency(d.cents/100)}</b>
      ${badge(d.status==='present'?'good':d.status==='empty'?'':'medium',d.status==='expired'?'最早开放 '+d.firstAvailable:d.status==='partial'?'已覆盖 '+currency(d.covered/100):d.rows?d.rows+' 组':reasons[d.status])}</div>`).join('')}</div></details>`;
  function page(){
    const header=heading('按实际投放结果查看受众，每次只统计一种分组。',filters());
    const select=selectField('投放渠道','people-channel',Object.fromEntries(options.map(r=>[r.channel,r.channel+' · '+r.count+' 组'])),q.channel);
    const toolbar=`<div class="panel pad between wrap pp-controls"><div class="tools">${reportSelect(s,selectField)}${select}
      ${targets.length?selectField('提升目标','people-target',{'':'全部目标',...labels(targets)},q.target||''):''}
      ${selectField('受众维度','people-dimension',labels(dimensions),q.dimension)}
      ${metrics.length?selectField('转化口径','people-goal',labels(metrics),q.goal):''}</div>
      <div class="tools">${items.length?action('copy','复制复盘指令','Sparkles')+action('csv','导出','Download'):''}</div></div>`;
    const latest=options.find(v=>v.channel===q.channel)?.last;
    const blank=!c.total?empty('Users','当前区间没有可核对的活动','可切换投放渠道、账户或日期。',latest?action('latest','查看 '+latest+' 附近的投放','CalendarDays','data-value="'+latest+'"'):''):
      empty('Users',c.pending?'人群报表正在补采':c.expired===c.total?'超出平台人群报表可查范围':'该维度没有可核对的完整数据',c.pending?'助手按投放日分批核对，稍后可在数据来源查看进度。':c.expired?'可查起点见下方核对进度，历史日报继续保留。':'请切换维度查看其余数据。');
    if(!items.length)return header+'<div class="stack">'+toolbar+'<section class="panel">'+blank+'</section>'+(days.length?detail():'')+'</div>';
    const list=records(),i=Math.min(Math.floor((list.length-1)/size),s.peoplePage);
    const top=items.slice(0,q.dimension==='八大人群'?9:8),max=top[0].share||1;
    const chart=top.map(r=>`<div class="pp-bar"><span title="${e(r.bucket)}">${e(r.bucket)}</span><div><i style="width:${Math.min(100,100*r.share/max)}%"></i></div><b>${pct(r.share)}</b></div>`).join('');
    const notes=insights.slice(0,4).map(v=>`<p>${badge(v.kind==='low'?'good':'medium',v.kind==='low'?'成本较低':'优先核对')} <strong>${e(v.bucket)}</strong> · ${currency(v.cost)} 消耗，${v.conversions} 次${e(goal)}${v.cpa==null?'':'，单次 '+currency(v.cpa)}</p>`).join('');
    const hint=c.partial?'有 '+c.partial+' 个账户投放日只提供了部分消耗的人群分组。占比按有明细的金额计算，未覆盖部分不推算，暂停成本对比。':c.pending||c.empty||c.unavailable||c.expired?'当前分布仅涵盖有明细的投放日。查空和待补的数据不按零计算。':
      mixed?'两种提升目标的订单口径不同。请选择单个提升目标，查看对应的成交订单和转化成本。':
      !q.goal?'此渠道展示互动和播放等原始指标，未提供独立转化列。':
      t.conversions==null?'部分分组缺少当前指标。为避免低估，不展示整体转化和转化成本。':
      t.conversions<10?'当前样本不足 10 次转化，暂不筛选高低成本人群。':!notes?'当前没有达到对比条件的高低成本分组。':'仅比较消耗占比至少 10% 的已知分组。低成本组需有至少 5 次转化，成本差距超过均值的 30%。';
    const raw=[...new Set(items.flatMap(v=>Object.keys(v.values)))].filter(k=>!['展示次数','点击次数',q.goal].includes(k));
    return header+`<div class="stack">${toolbar}
      <section class="panel rp-kpis">${stat('分组消耗',currency(t.cost),(q.target?'目标消耗 ':'渠道日报 ')+currency(c.baseCents/100))}
       ${stat(q.goal||'分组数',q.goal?count(t.conversions):count(items.length),q.goal?'点击转化率 '+pct(t.cvr):q.dimension)}
       ${stat('单次转化成本',currency(t.cpa),q.goal||(mixed?'请分提升目标查看':'无独立转化列'))}
       ${stat('明细覆盖',c.present+' / '+c.total,c.partial?'其中 '+c.partial+' 个仅部分覆盖':'按账户投放日统计')}</section>
      <div class="pp-grid"><section class="panel pad"><h2>${e(q.dimension)}消耗占比${top.length<items.length?' · 前 8 组':''}</h2>${chart}</section>
      <section class="panel pad pp-insights"><h2>分组观察</h2>${notes}<p class="note">${hint}</p><p class="note">未知分组保留在总额中。${q.dimension==='八大人群'?'仅列出图表实际返回的分组，未返回的类别不按零计算。':''}零消耗日保留活动。受众转化数和按计费时间统计的留资数口径不同。</p></section></div>
      <section class="panel"><div class="between wrap list-h"><div><h2>人群明细</h2><small class="pp-swipe">左右滑动查看全部指标</small></div>${selectField('排序','people-sort',{cost:'消耗从高到低',conversions:'转化从高到低',cpa:'成本从低到高'},s.peopleSort)}</div>
      <div class="scroll"><table class="pp-table"><thead><tr>${[q.dimension,'消耗','占比','展示','点击',goal,'点击转化率','转化成本',...raw].map(k=>'<th>'+e(k)+'</th>').join('')}</tr></thead>
      <tbody>${list.slice(i*size,(i+1)*size).map(v=>`<tr><td>${e(v.bucket)}</td>${[currency(v.cost),pct(v.share),count(v.impressions),count(v.clicks),count(v.conversions),pct(v.cvr),currency(v.cpa),
        ...raw.map(k=>k.endsWith('(元)')&&v.values[k]!=null?currency(v.values[k]/100):count(v.values[k]))].map(x=>'<td>'+x+'</td>').join('')}</tr>`).join('')}</tbody></table></div>
      <div class="between listfoot"><span>共 ${items.length} 组</span>${pager(i,items.length,size,'people-page')}</div></section>${detail()}</div>`;
  }
  async function change(id,value){
    s.peoplePage=0;
    if(id==='people-report'){Object.assign(s,peopleReset,{peopleReport:value});await refresh();return}
    if(id==='people-sort'){s.peopleSort=value;render();return}
    if(id==='people-target'){s.peopleChannel=q.channel;s.peopleTarget=value;s.peopleGoal=''}
    if(id==='people-channel'){s.peopleChannel=value;s.peopleTarget='';s.peopleDimension='性别';s.peopleGoal=''}
    if(id==='people-goal'){s.peopleChannel=q.channel;s.peopleGoal=targets.length?'':value}
    if(id==='people-dimension'){s.peopleChannel=q.channel;s.peopleDimension=value}
    await refresh();
  }
  async function act(b){
    const {act,value}=b.dataset;
    if(act==='people-page'){s.peoplePage=Math.max(0,s.peoplePage+Number(value));render()}
    if(act==='people-latest'){s.peopleChannel=q.channel;s.start=shift(value,-6);s.end=value;s.peoplePage=0;await refresh()}
    if(act==='people-copy'){
      const query={...q,...s.subject?{subject:s.subject}:{}};
      if(!query.account)delete query.account;if(!query.goal)delete query.goal;
      await copy('请调用 get_audience '+JSON.stringify(query)+'。先核对覆盖和未知分组，再分析各组消耗占比、转化与单次成本。覆盖不完整时请列出缺口。核对同口径数据后，提出下一步可验证的实验，不要跨维度累加或直接调整投放。');
    }
    if(act==='people-csv'){
      const fields=[...new Set(items.flatMap(v=>Object.keys(v.values)))];
      download('AdHub-人群-'+q.channel+'-'+q.dimension+'-'+q.end+'.csv',[
        ['开始','结束','平台','账户','渠道','提升目标',q.dimension,'消耗(元)','占比(%)','转化口径','点击转化率(%)','转化成本(元)','有明细日','应核对日','部分覆盖日','有明细消耗(元)','渠道消耗(元)',...fields],
        ...records().map(v=>[q.start,q.end,q.platform,q.account||'全部',q.channel,q.target||(targets.length?'全部目标':''),v.bucket,v.cost,v.share,q.goal,v.cvr,v.cpa,c.present,c.total,c.partial,c.matchedCents/100,c.baseCents/100,
          ...fields.map(k=>k.endsWith('(元)')&&v.values[k]!=null?v.values[k]/100:v.values[k])])]);
    }
  }
  return {render:page,change,act};
}

const reports=['受众分布','关键词','搜索词','投放单元','门店分析'];
const reportSelect=(s,selectField)=>s.platform==='ad'?'':selectField('分析报表','people-report',labels(reports),s.peopleReport);
function placementView({state:s,data,heading,filters,selectField,refresh,render,pager}){
  const {channel,rows,days,metrics}=data;
  const size=20,i=Math.min(Math.max(0,Math.ceil(rows.length/size)-1),s.peoplePage);
  const hasId=channel==='投放单元'||channel==='门店分析',unit=channel==='投放单元',search=channel==='搜索词';
  const countDays=days.filter(r=>r.count!=null).length;
  const label=channel==='门店分析'?'门店':channel;
  const head=['日期','账户',label,...hasId?['对象 ID']:[],...unit?['营销场景','投放类型']:[],...search?['匹配关键词']:[],...metrics];
  const cells=r=>[r.day,'尾号 '+r.account.slice(-4),r.name,...hasId?[r.id]:[],...unit?[r.营销场景,r.投放类型]:[],...search?[r.keyword]:[],
    ...metrics.map(k=>k.endsWith('(元)')&&r.values[k]!=null?(r.values[k]/100).toFixed(2):r.values[k])];
  const page=()=>{
    const controls=`<div class="panel pad between wrap pp-controls"><div class="tools">${reportSelect(s,selectField)}</div>
      ${rows.length?action('csv','导出明细','Download'):''}</div>`;
    const message=days.length?countDays===days.length?'当前范围已核对，平台未返回该类明细':'该报表正在按投放日期补采':'当前日期没有需要核对的本地推投放';
    const cash=rows.length&&rows.every(r=>r.values['消耗(元)']!=null)?currency(rows.reduce((n,r)=>n+r.values['消耗(元)'],0)/100):'—';
    const table=rows.length?`<div class="scroll"><table class="pp-table"><thead><tr>${head.map(k=>'<th>'+e(k)+'</th>').join('')}</tr></thead>
      <tbody>${rows.slice(i*size,(i+1)*size).map(r=>'<tr>'+cells(r).map(v=>'<td>'+e(String(v??'—'))+'</td>').join('')+'</tr>').join('')}</tbody></table></div>
      <div class="between listfoot"><span>共 ${rows.length} 条</span>${pager(i,rows.length,size,'people-page')}</div>`:empty('ChartColumnBig',message,'请选择其他日期或报表，进度可在数据来源查看。');
    return heading('本地推分日报表，按当前主体、账户和日期查看。',filters())+`<div class="stack">${controls}
      <section class="panel rp-kpis">${stat('明细消耗',cash,'仅此报表')}${stat('明细行',number(rows.length),label)}
      ${stat('已核对',countDays+' / '+days.length,'账户投放日')}${stat('查空',days.filter(r=>r.count===0).length,'未返回明细的账户日')}</section>
      <section class="panel"><div class="list-h"><h2>${label}明细</h2><p class="note">各报表的消耗有重叠，请勿与日报相加。横线表示原表未提供该指标。零消耗记录可能含有转化。</p></div>${table}</section>
      <details class="panel pad pp-days"><summary>核对进度 · ${countDays} / ${days.length}</summary><div class="pp-log">${days.map(d=>`<div><time>${d.day}</time><span>尾号 ${e(d.account.slice(-4))}</span>${badge(d.count?'good':'',d.count==null?'待补采':d.count?d.count+' 条':'查空')}</div>`).join('')}</div></details></div>`;
  };
  return {render:page,async change(id,v){
    if(id==='people-report'){Object.assign(s,peopleReset,{peopleReport:v});await refresh()}
  },act(b){
    if(b.dataset.act==='people-page'){s.peoplePage=Math.max(0,s.peoplePage+Number(b.dataset.value));render()}
    if(b.dataset.act==='people-csv')download('AdHub-'+channel+'-'+data.end+'.csv',[head,...rows.map(cells)]);
  }};
}
