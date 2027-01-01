export const $=sel=>document.querySelector(sel);
export const e=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export const icon=n=>`<svg aria-hidden="true" class="icon" viewBox="0 0 24 24"><use href="#adhub-icon-${n}"></use></svg>`;
export const btn=(act,text,symbol,css='btn',extra='')=>`<button type="button" class="${css}" data-act="${act}" ${extra}>${symbol?icon(symbol):''}${text}</button>`;
export const ghost=(action,label,symbol)=>btn(action,'',symbol,'ghost',`aria-label="${label}" title="${label}"`);
export const options=(map,value)=>Object.entries(map).map(([k,v])=>`<option value="${e(k)}" ${k===value?'selected':''}>${e(v)}</option>`).join('');
export const names={home:'投放总览',audience:'地域与时段',people:'人群分析',changes:'调整与效果',reports:'日报与周报',quality:'数据质量',goals:'目标与预算',strategies:'策略知识库',plan:'计划复盘',material:'素材复盘',library:'素材库',experiments:'投放实验',ideas:'AI 建议',compare:'平台对比',alerts:'异常预警',data:'数据来源',accounts:'账户管理',mcp:'MCP 连接',jobs:'自动复盘',updates:'系统更新'};
export const channels={all:'全部平台',local:'巨量本地推',ad:'巨量营销'};
export const states={new:'待处理',accepted:'已采纳',applied:'已执行',dismissed:'已忽略'};
export const levels={plan:'投放计划',material:'视频素材'};
export const tags={high:'高优先级',medium:'中优先级',low:'低优先级'};
export const metrics={cost:'广告消耗',impressions:'展示量',clicks:'点击量',ctr:'点击率',cpc:'平均点击成本',cpm:'千次展示成本',
  conversions:'平台转化',cvr:'转化率',cpa:'转化成本',leads:'去重留资',qualified:'有效项目',pending:'待核实',qualifiedRate:'有效率',
  leadCost:'留资成本',projectCost:'有效项目成本',quoted:'已报价',won:'已成交'};
export const badge=(k,label)=>`<span class="chip ${e(k)}">${e(label)}</span>`;
export const platform=k=>`<span class="platform"><i class="dot ${k}"></i>${channels[k]}</span>`;
export const number=(n,min=0,max=2)=>Number(n).toLocaleString('zh-CN',{minimumFractionDigits:min,maximumFractionDigits:max});
export const cash=new Set(['cost','cpa','leadCost','projectCost','cpc','cpm']);
const percents=['ctr','cvr','qualifiedRate'];
export const fmt=(k,n)=>n==null?'—':cash.has(k)?'¥'+number(n,2):percents.includes(k)?number(n,2)+'%':number(n);
export const shift=(s,n)=>new Date(Date.parse(s)+86400000*n).toISOString().slice(0,10);
export const dateTime=iso=>new Date(iso).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false});
export const short=d=>d.slice(5).replace('-','/');
export const empty=(ico,title,note='',cta='')=>`<div class="empty">${icon(ico)}<h3>${title}</h3><p>${e(note)}</p>${cta}</div>`;
export const seg=(key,map,val)=>`<div class="seg">${Object.entries(map).map(([k,label])=>btn(key,label,null,k===val?'on':'',`data-value="${k}" aria-pressed="${k===val}"`)).join('')}</div>`;
export function values(row,keys){
  return `<div class="values">${keys.map(k=>`<div><small>${metrics[k]}</small><strong>${fmt(k,row[k])}</strong></div>`).join('')}</div>`;
}
export function statusNote(view){
  const t=view.totals;
  return !t.rowCount?'暂无记录':!t.crmComplete?`回访覆盖 ${t.crmRows}/${t.rowCount} 行。未回填记录不计作无效，回访不全时隐藏项目成本。`:
    t.pending?`尚有 ${t.pending} 条线索待核实，有效项目成本按当前回访结果暂计。`:'回访数据已齐。项目成本按总消耗除以去重有效项目数计算。';
}
function change(m,{totals:a,previous:b,comparisonStatus:s}){
  if(!s?.comparable||m==='projectCost'&&!s.projectComparable)return '<span>暂停环比</span>';
  if(!a?.rowCount||!b?.rowCount||!Number.isFinite(a[m])||!Number.isFinite(b[m]))return '<span>暂无可比数据</span>';
  if(b[m]===0)return '<span>上期为零</span>';
  const value=100*(a[m]/b[m]-1);
  if(Math.abs(value)<0.05)return '<span>较上期持平</span>';
  const good=(value>0)!==cash.has(m);
  return `<span class="delta ${m==='cost'?'':good?'pos':'neg'}">${icon(value>0?'ArrowUpRight':'ArrowDownRight')}${number(Math.abs(value),1,1)}%</span><span class="prior">较上期</span>`;
}
const pointsToPath=pts=>pts.map(([x,y],i)=>!i?'M'+x+' '+y:'L'+x+' '+y).join(' ');
function spark(daily,key,color){
  const v=daily.map(r=>r.rowCount?r[key]:null);
  if(v.length<2 || v.some(n=>n==null))return '';
  const max=Math.max(...v),min=Math.min(...v),pts=v.map((n,i)=>[i*100/(v.length-1),28-24*(n-min)/(max-min||1)]);
  const d=pointsToPath(pts);
  return `<svg aria-hidden="true" viewBox="0 0 100 34" preserveAspectRatio="none" class="spark" style="color:${color}"><defs><linearGradient id="sp-${key}" x1="0" x2="0" y1="0" y2="1"><stop stop-color="currentColor" stop-opacity=".20"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs><path d="${d}L100 34H0Z" fill="url(#sp-${key})"/><path d="${d}" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="1.6" vector-effect="non-scaling-stroke"/></svg>`;
}
export function kpis(v,active,projects=false){
  const list=[['cost','Wallet','var(--violet)'],['conversions','MousePointerClick','var(--teal)'],['cpa','Crosshair','#e3a04c'],
    projects&&v.totals.crmRows?['projectCost','BadgeCheck','#648ee9']:['ctr','ChartNoAxesCombined','#648ee9']];
  const s=v.comparisonStatus;
  const note=!s?.comparable?(s?.reason||'两期数据完整性尚未确认')+'，暂不计算环比。':
    projects&&v.totals.crmRows&&!s.projectComparable?(s.projectReason||'项目样本不足')+'，暂不比较有效项目成本。':'';
  return `<div class="cards">${list.map(([k,i,c])=>`<button data-act="metric" data-value="${k}" aria-pressed="${active===k}" class="panel kpi ${active===k?'is-on':''}">
    <span class="krow">${icon(i)}${metrics[k]}${k==='projectCost'&&v.totals.provisional?' · 暂计':''}</span>
    <span class="amount">${fmt(k,v.totals.rowCount?v.totals[k]:null)}</span><span class="kbase">${change(k,v)}</span>${spark(v.daily,k,c)}</button>`).join('')}</div>${note?`<p class="note">${e(note)}</p>`:''}`;
}
const hue=k=>k==='local'?'var(--violet)':'var(--teal)';
const activeChannels=v=>['local','ad'].filter(k=>v.daily.some(d=>d[k].rowCount));
export function chart(v,key,id='trend',choices=metrics){
  return `<section class="panel chartwrap"><div class="between wrap"><h2>投放趋势</h2>
  ${id==='trend'?`<label class="select">${metrics[key]} ${icon('ChevronDown')}<select aria-label="趋势指标" id="chart-key">${options(choices,key)}</select></label>`:`<small>${metrics[key]}</small>`}</div>
  <div class="legend">${activeChannels(v).map(platform).join('')}</div><div id="${id}" class="plot"></div></section>`;
}
const get=(day,k,m)=>day[k].rowCount?day[k][m]:null;
export function draw(el,v,m){
  if(!el)return;
  const w=el.clientWidth,h=el.clientHeight,days=v.daily,series=activeChannels(v);
  if(!w||!h||!days.length)return;
  const numbers=series.flatMap(k=>days.map(d=>get(d,k,m)).filter(n=>n!=null));
  if(!numbers.length){el.innerHTML=empty('ChartSpline','该指标暂无可用数据');el.onpointermove=null;return}
  const top=Math.max(1,...numbers),factor=10**Math.floor(Math.log10(top/4));
  const step=Math.ceil(top/4/factor)*factor,max=step*4;
  const left=w<380?47:57,right=w-22,base=h-30,n=days.length;
  const x=i=>n===1?(left+right)/2:left+i*(right-left)/(n-1), y=t=>base-(base-14)*t/max;
  const axis=a=>(cash.has(m)?'¥':'')+(a>=10000?number(a/10000,0,1)+'万':number(a))+(percents.includes(m)?'%':'');
  const ticks=Math.max(2,Math.min(n,Math.floor((right-left)/62)+1));
  const labels=[...new Set(Array.from({length:ticks},(_,i)=>Math.round(i*(n-1)/(ticks-1))))];
  let s=Array.from({length:5},(_,i)=>`<text x="${left-11}" y="${y(step*i)+4}" text-anchor="end">${axis(step*i)}</text><path stroke="var(--line)" stroke-dasharray="${i?'3 4':'none'}" d="M${left} ${y(step*i)}H${right}"/>`).join('');
  s+=labels.map(i=>`<text x="${x(i)}" y="${base+21}" text-anchor="middle">${short(days[i].day)}</text>`).join('');
  for(const k of series){
    const gid=idOf(el)+'-'+k;
    s+=`<defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1"><stop stop-color="${hue(k)}" stop-opacity=".13"/><stop offset="1" stop-color="${hue(k)}" stop-opacity="0"/></linearGradient></defs>`;
    let pts=[];
    function line(){
      if(!pts.length)return;
      const d=pointsToPath(pts);
      s+=`<path d="${d} V${base} H${pts[0][0]}Z" fill="url(#${gid})"/><path d="${d}" stroke="${hue(k)}" stroke-width="2.25" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`;
      if(n<=14||pts.length===1)s+=pts.map(([cx,cy])=>`<circle cx="${cx}" cy="${cy}" r="3.1" fill="var(--surface)" stroke="${hue(k)}" stroke-width="1.9"/>`).join('');
      pts=[];
    }
    days.forEach((d,i)=>{const t=get(d,k,m);if(t==null)line();else pts.push([x(i),y(t)])});line();
  }
  el.innerHTML=`<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="${metrics[m]}每日趋势">${s}<g id="${idOf(el)}-hover"></g></svg>`;
  const tip=$('#tip'),hover=el.querySelector('g');
  el.onpointermove=ev=>{
    const pos=ev.clientX-el.getBoundingClientRect().left;
    const i=Math.min(n-1,Math.max(0,Math.round((pos-left)/(right-left)*(n-1))));
    hover.innerHTML=`<path stroke="var(--muted)" stroke-opacity=".6" stroke-dasharray="4 4" d="M${x(i)} 12V${base}"/>`;
    tip.innerHTML=`<strong>${days[i].day} · ${metrics[m]}</strong>`+series.map(k=>`<div class="between">${platform(k)}<b>${fmt(m,get(days[i],k,m))}</b></div>`).join('');
    tip.hidden=false;
    tip.style.left=Math.max(6,Math.min(innerWidth-tip.offsetWidth-10,ev.clientX+12))+'px';
    tip.style.top=Math.max(4,Math.min(innerHeight-tip.offsetHeight-6,ev.clientY+14))+'px';
  };
  el.onpointerleave=el.onpointercancel=()=>{tip.hidden=true;hover.innerHTML=''};
}
function idOf(el){return el.id}
