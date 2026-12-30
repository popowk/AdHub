import { $,e,icon,btn,channels,levels,metrics,badge,platform,number,fmt,short,dateTime,empty,seg } from './view.js';
import { download } from './import.js';

const criteria={minSpend:'最低消耗（元）',minImpressions:'最低展示量',minConversions:'最低转化数',minLeads:'最低留资数',
  minProjects:'最低有效项目数',changePct:'变化幅度（%）',pendingPct:'待核实占比（%）'};
const label={scene:'应用场景',opening:'开场形式'};
const scoreLabels={lower:'成本降低',higher:'成本升高',flat:'成本平稳',observing:'观察中',sync:'日报同步缺口',incomplete:'报表不全',feedback:'回访未齐',sample:'样本不足',mix:'对象有变化',overlap:'同期有其他调整'};
const allCompareKeys=['cost','impressions','clicks','ctr','cpc','conversions','cpa','leads','pending','qualified','qualifiedRate','projectCost','quoted','won'];
const cls=kind=>['unconverted','quality','cpa','higher'].includes(kind)?'high':
  ['lower','reference'].includes(kind)?'good':['ctr','spend','overlap','missing','pending','above','noProjects'].includes(kind)?'medium':'';
const signed=n=>(n>0?'+':'')+number(n)+'%';
const keyValue=(key,v)=>'data-'+key+'="'+e(v)+'"';
const id=v=>keyValue('id',v);
const value=v=>keyValue('value',v);
const display=(key,t)=>{
  if(!t?.rowCount)return '—';
  const pending=t.provisional&&['projectCost','qualifiedRate'].includes(key)&&t[key]!=null;
  const incomplete=!t.crmComplete&&['leads','pending','qualified','quoted','won'].includes(key)&&t[key]!=null;
  return fmt(key,t[key])+(pending?' *':incomplete?' †':'');
};
export function scoreLine(f){
  if(!f)return '';
  const title=f.score==null?scoreLabels[f.status]:f.score+' 分 · '+scoreLabels[f.status];
  return `<div class="flex wrap effect-line">${badge(cls(f.status),title)}<span>${metrics[f.goal]}${f.score==null?
    ' · '+e(f.reason):' '+fmt(f.goal,f.before[f.goal])+' → '+fmt(f.goal,f.after[f.goal])+'（'+signed(f.changePct)+'） · '+metrics[f.count]+' '+signed(f.volumeChangePct)}</span></div>`;
}
export function scoreDetails(f){
  if(!f)return '';
  const days=q=>short(q.start)+' – '+short(q.end);
  return `<section class="effect-review stack"><h2>执行效果</h2>${scoreLine(f)}
    <div class="scroll"><table><thead><tr><th>指标</th><th>执行前 · ${days(f.beforeQuery)}</th><th>执行后 · ${days(f.afterQuery)}</th></tr></thead>
    <tbody><tr><td>有报表的天数</td><td>${f.before.days}</td><td>${f.after.days}</td></tr>
    ${['cost',f.count,f.goal].map(k=>`<tr><td>${metrics[k]}</td><td>${display(k,f.before)}</td><td>${display(k,f.after)}</td></tr>`).join('')}</tbody></table></div>
    ${f.score!=null?`<p class="note">${e(f.reason)}</p>`:''}
    <details><summary>查看评分口径</summary><p class="note">以实际标记执行日为界，略去当天。按当前报表重算前后等长周期，每期至少 ${f.minimum} ${f.goal==='projectCost'?'个有效项目':'次平台转化'}。成本持平为 50 分，每降低 1% 加 1 分，每上升 1% 减 1 分，四舍五入并限制在 0–100 分。变化不足 5% 标记平稳。星号表示暂计。评分描述成本变化，无法单独证明策略效果。</p></details></section>`;
}
export function insights({v,state,api,heading,filters,field,dialog,modal,render,refresh,toast,pager,pageSize,sorted,showObject}){
  const {alerts,policy,comparison,materials,groups,open}=v.insights;
  const crm=!!v.totals.crmRows;
  const compareKeys=crm?allCompareKeys:['cost','impressions','clicks','ctr','cpc','cpm','conversions','cvr','cpa'];
  const byKey=new Map(materials.map(m=>[m.target,m]));
  const detailBtn=(key,name)=>btn('detail',e(name),'ChevronRight','link ix-name',value(key));
  const count=(total,page,act)=>`<div class="listfoot between"><span>共 ${total} 条</span>${pager(page,total,pageSize,act)}</div>`;
  const tools=()=>`<div class="tools">${btn('ask','复制分析指令','Sparkles')}${btn('ix-rules','预警设置','SlidersHorizontal')}</div>`;
  const {current,previous}=v.insights.excluded;
  const coverage=[current&&`${current} 个账户本期暂停预警`,previous&&`${previous} 个账户暂停环比预警`].filter(Boolean).join('，');
  function brief(){
    const first=alerts.find(a=>!a.resolvedAt);
    return `<div class="ix-brief between wrap"><a href="#alerts" class="flex">${icon('Bell')}${badge(first?.priority||'good',open+' 条待处理预警')}
      ${coverage?badge('medium','日报同步缺口'):''}${first?`<span>${e(first.name)} · ${e(first.title)}</span>`:''}${icon('ChevronRight')}</a>
      <div class="tools">${btn('cpa','成本拆解','ChartColumnBig','link')}<a class="link" href="#compare">平台对比 ${icon('ArrowRight')}</a></div></div>`;
  }
  const driverMap=new Map(v.insights.drivers.map(d=>[d.alertId,d]));
  function contributions(r,expand=false){
    if(!r)return '';
    const amount=n=>(n>0?'+':n<0?'−':'')+fmt('cost',Math.abs(n));
    if(!r.parts.length)return `<p class="note">${metrics[r.metric]} · ${e(r.reason)}</p>`;
    const max=Math.max(.01,...r.parts.map(d=>Math.abs(d.contribution)));
    return `<details class="ix-driver" ${expand?'open':''}><summary>${metrics[r.metric]} ${amount(r.difference)} · ${r.parts[0].label}贡献 ${amount(r.parts[0].contribution)}</summary>
      ${r.parts.map(d=>`<div class="ix-part"><span>${d.label}<small>${number(d.previous,0,4)}${d.unit} → ${number(d.current,0,4)}${d.unit}</small></span>
        <div class="ix-track"><i class="${d.contribution>0?'plus':'minus'}" style="width:${100*Math.abs(d.contribution)/max}%"></i></div>
        <strong>${amount(d.contribution)}</strong></div>`).join('')}
      <p class="note">优先${r.parts[0].action}。按对数平均法拆解两期单位成本差额，正值推高成本，负值抵消涨幅。分项只说明数字关系，不能证明因果。</p></details>`;
  }
  function alertsPage(){
    const pending=state.alertTab!=='done';
    const rows=alerts.filter(a=>!!a.resolvedAt!==pending);
    const page=Math.min(state.page,Math.max(0,Math.ceil(rows.length/pageSize)-1));
    const visible=rows.slice(page*pageSize,(page+1)*pageSize);
    return heading(`${v.query.start} 至 ${v.query.end} · 比较 ${short(v.prevStart)} – ${short(v.prevEnd)}`,filters())+
      `<div class="stack"><div class="between wrap">${seg('ix-alerts',{open:'待处理 '+open,done:'已处理 '+(alerts.length-open)},state.alertTab)}${tools()}</div>
      ${coverage?`<div class="hint alert">${coverage}。请到<a class="link" href="#accounts">账户管理</a>补跑日报。</div>`:''}
      <div class="panel">${visible.map(a=>`<article class="ix-alert">
        <div class="flex wrap">${badge(a.resolvedAt?'good':a.priority,a.title)}${platform(a.platform)}${detailBtn(a.target,a.name)}<small>${e(a.account)} · ${e(a.objectId)}</small></div>
        <div class="between wrap"><div class="ix-copy"><b>${e(a.evidence)}</b><p>${e(a.action)}</p>${contributions(driverMap.get(a.id))}${a.resolvedAt?`<small>处理时间 ${dateTime(a.resolvedAt)}</small>`:''}</div>
          ${btn('ix-resolve',a.resolvedAt?'重新打开':'标为已处理',a.resolvedAt?'History':'Check','btn',id(a.id))}</div></article>`).join('')||
        empty('CircleCheck',pending?'当前范围没有待处理预警':'尚无已处理预警',v.totals.rowCount?'仅在满足样本和覆盖条件时提示。':'当前范围没有投放数据，请切换日期或导入报表。')}
        ${rows.length>pageSize?count(rows.length,page,'ix-page'):''}</div>
      <p class="note">比较类预警要求前后两期的自然日都已结束且每天有记录。标为已处理仅对当前时间段、预警条件和证据生效。此处不会修改投放。</p></div>`;
  }
  function ruleEditor(){
    dialog('预警设置',`<p class="note">作用于全部主体。样本门槛用于过滤小样本，建议按业务调整。</p>
      <div class="formrow">${Object.entries(criteria).filter(([k])=>crm||!['minLeads','minProjects','pendingPct'].includes(k)).map(([key,title])=>field(title,`<input id="ix-${key}" type="number" min="1" max="${key.endsWith('Pct')?100:100000000}" step="1" value="${policy[key]}">`)).join('')}</div>
      <details open><summary>什么情况会提示</summary><p class="note">消耗达到门槛后，检查零转化、转化成本上涨和增支未增量。点击率下滑按两期展示量判断。最低转化数也用于执行建议的评分。${crm?'回访未齐不比较项目成本，待核实占比同时要求留资数达标。':''}</p></details>
      <div class="between wrap">${btn('ix-default','填入默认值',null,'link')}<div class="tools">${btn('close','取消')}${btn('ix-save','保存设置',null,'btn primary')}</div></div>`);
  }
  function materialTable(){
    if(state.columns==='groups'){
      const dim=state.dimension;
      const list=groups.filter(r=>r.dimension===dim);
      const keys=['cost','impressions','clicks','ctr','conversions','cvr','cpa'];
      return `<div class="list-h ix-tags">${seg('ix-dim',label,dim)}<span class="note">按平台与账户分别汇总，点击标签筛选素材。</span></div>
        <div class="scroll"><table><thead><tr><th>${label[dim]}</th><th>平台</th><th>账户</th><th>素材数</th>${keys.map(k=>`<th>${metrics[k]}</th>`).join('')}</tr></thead>
        <tbody>${list.map((r,i)=>`<tr><td>${btn('ix-filter',e(r.tag||'未标注'),null,'link',value(i))}</td><td>${platform(r.platform)}</td><td>${e(r.account)}</td><td>${r.count}</td>${keys.map(k=>`<td>${display(k,r)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
    }
    const data=sorted(),page=state.page;
    const list=data.slice(page*pageSize,(page+1)*pageSize);
    return `<div class="ix-materials">${list.map(o=>{
      const m=byKey.get(o.key);
      return `<article class="ix-material"><div class="ix-identity"><div class="flex wrap">${platform(o.platform)}${detailBtn(o.key,o.name)}</div>
        <div class="flex wrap">${[m.tags.scene,m.tags.opening].filter(Boolean).map(t=>badge('',t)).join('')}${btn('ix-edit','编辑标签',null,'link',value(o.key))}</div></div>
        <div class="ix-copy">${badge(cls(m.kind),m.title)}<p>${e(m.evidence)}</p><p class="note">${e(m.action)}</p></div>
        <div class="ix-figures"><small>消耗 ${fmt('cost',o.cost)}</small><b>平台转化 ${o.conversions} · ${fmt('cpa',o.cpa)}</b></div></article>`;
    }).join('')||empty('Search','未找到匹配素材')}${count(data.length,page,'page')}</div>`;
  }
  function detail(o){
    const m=byKey.get(o.key);
    const drivers=v.insights.drivers.filter(d=>d.target===o.key).map(r=>contributions(r,true)).join('');
    if(!m)return drivers;
    return drivers+`<section class="ix-diagnosis stack"><div class="between wrap"><h2>素材诊断</h2>${badge(cls(m.kind),m.title)}</div>
      <div class="ix-copy"><b>${e(m.evidence)}</b><p>${e(m.action)}</p></div>
      <div class="between wrap"><span class="note">${e(m.tags.scene||'场景未标注')} · ${e(m.tags.opening||'开场未标注')}</span>${btn('ix-edit','编辑标签',null,'link',value(o.key))}</div></section>`;
  }
  function edit(key){
    const m=byKey.get(key);
    if(!m)throw Error('素材已变化，请刷新');
    dialog('编辑素材标签',`<div class="hint">${e(m.name)} · ${e(m.account)} / ${e(m.objectId)}</div>
      ${field('应用场景',`<input id="ix-scene" placeholder="例如 车牌识别" maxlength="32" value="${e(m.tags.scene)}">`)}
      ${field('开场形式',`<input id="ix-opening" placeholder="例如 实拍演示" maxlength="32" value="${e(m.tags.opening)}">`)}
      <div class="note">标签关联同平台、账户和素材 ID 的全部日期。留空保存可清除标签。</div>
      <div class="d-actions">${btn('close','取消')}${btn('ix-tag-save','保存标签',null,'btn primary',value(key))}</div>`);
  }

  const matched=state.align==='matched',basis=comparison[state.align];
  const pairs=['local','ad'];
  const dates=()=>v.daily.filter(d=>matched?d.local.rowCount&&d.ad.rowCount:d.local.rowCount||d.ad.rowCount);
  function comparisonPage(){
    const n=comparison.commonDates.length;
    const title=heading(`${v.query.start} 至 ${v.query.end} · ${levels[v.query.level]} · 全部账户`,filters());
    const controls=`<div class="between wrap">${seg('ix-align',{matched:'共同日期',full:'全部日期'},state.align)}
      <div class="tools">${btn('ix-dates','核对日期','CalendarDays')}${btn('ix-export','导出对比','Download')}
      ${btn('ask','复制分析指令','Sparkles','btn primary')}</div></div>`;
    if(matched&&!n)return title+`<div class="stack">${controls}<section class="panel">${empty('CalendarDays','两个平台没有共同报表日期','本地推有 '+comparison.full.local.days+' 天记录，巨量营销有 '+comparison.full.ad.days+' 天。可分别查看全部日期。',btn('ix-align','查看全部日期',null,'btn',value('full')))}</section></div>`;
    if(!basis.local.rowCount&&!basis.ad.rowCount)return title+`<div class="stack">${controls}${empty('Table2','当前周期暂无两平台报表')}</div>`;
    const sum=basis.local.cost+basis.ad.cost;
    const card=k=>{
      const t=basis[k],share=sum?Math.round(t.cost/sum*1000)/10:null;
      return `<article class="panel pad ix-platform ${k}"><div class="between wrap">${platform(k)}<small>${t.days} 天有记录</small></div>
        <div class="between wrap"><b>${display('cost',t)}</b>${share!=null&&t.rowCount?`<span>消耗占比 ${share}%</span>`:''}</div>
        <div class="ix-track"><i style="width:${share||0}%"></i></div>
        <div class="note">${!t.rowCount?'暂无数据':crm?`回访覆盖 ${t.crmRows}/${t.rowCount} 行 · ${!t.crmComplete?'回访不全':t.pending?'待核实 '+t.pending+' 条':'已全部核实'}`:
          `平台转化 ${display('conversions',t)} · 转化成本 ${display('cpa',t)}`}</div></article>`;
    };
    const row=k=>{
      const max=Math.max(...pairs.map(p=>basis[p][k]||0));
      const cell=p=>{
        const m=basis[p],ready=m.rowCount&&m[k]!=null;
        return `<div class="ix-cell ${p}"><span>${display(k,m)}</span>${ready?`<div class="ix-track"><i style="width:${max?100*m[k]/max:0}%"></i></div>`:''}</div>`;
      };
      return `<div class="ix-row">${cell('local')}<span>${metrics[k]}</span>${cell('ad')}</div>`;
    };
    return title+`<div class="stack">${controls}
      <div class="ix-pair">${pairs.map(card).join('')}</div>
      <section class="panel ix-compare"><div class="ix-row ix-header">${platform('local')}<b>${matched?n+' 个共同日':'各自有记录的日期'}</b>${platform('ad')}</div>
      ${compareKeys.map(row).join('')}</section>
      <p class="note">${matched?'仅统计两个平台均有报表的日期。':'两侧各自汇总，有记录的日期可能不同。'}横条表示该行数值大小。转化目标和归因周期不同会影响可比性。${crm?'* 为暂计，† 为部分回访结果。':''}</p></div>`;
  }
  function exportComparison(){
    const head=['口径','层级','平台','统计日期',...(crm?['回访覆盖行数','报表行数','项目成本暂计']:['报表行数']),...compareKeys.map(k=>metrics[k])];
    const lines=pairs.map(k=>{
      const t=basis[k];
      return [matched?'共同日期':'全部日期',levels[v.query.level],channels[k],dates().filter(d=>d[k].rowCount).map(d=>d.day).join(' '),
        ...(crm?[t.crmRows,t.rowCount,t.provisional?'是':'否']:[t.rowCount]),...compareKeys.map(m=>t.rowCount?t[m]:null)];
    });
    download('AdHub-平台对比-'+state.start+'-'+state.end+'.csv',[head,...lines]);
  }
  async function act(b){
    const {act,id,value}=b.dataset;
    switch(act){
      case 'ix-align':state.align=value;return render();
      case 'ix-dates':return dialog('报表日期覆盖',`<p class="note">只要当天有报表记录，零消耗也会计入覆盖天数。</p>
        <table><thead><tr><th>日期</th><th>巨量本地推</th><th>巨量营销</th></tr></thead>
        <tbody>${v.daily.map(d=>`<tr><td>${d.day}</td>${pairs.map(k=>`<td>${d[k].rowCount?d[k].rowCount+' 行':'—'}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
      case 'ix-export':return exportComparison();
      case 'ix-alerts':state.alertTab=value;state.page=0;return render();
      case 'ix-page':state.page=Math.max(0,Math.min(Math.ceil((state.alertTab==='done'?alerts.length-open:open)/pageSize)-1,state.page)+Number(value));return render();
      case 'ix-rules':return ruleEditor();
      case 'ix-default':for(const [k,val] of Object.entries(v.insights.defaults))if($('#ix-'+k))$('#ix-'+k).value=val;return;
      case 'ix-save':{
        const values=Object.fromEntries(Object.keys(criteria).map(k=>[k,$('#ix-'+k)?.value??policy[k]]));
        await api('alerts/rules',{space:state.space,values});
        modal.close();state.page=0;await refresh();toast('预警设置已更新');return;
      }
      case 'ix-resolve':{
        const a=alerts.find(f=>f.id===id);
        if(!a)return;
        await api('alerts/resolve',{query:v.query,id,resolved:!a.resolvedAt});
        state.page=0;await refresh();toast(a.resolvedAt?'预警已重新打开':'该预警已处理');return;
      }
      case 'ix-dim':state.dimension=value;return render();
      case 'ix-filter':{
        const row=groups.filter(r=>r.dimension===state.dimension)[Number(value)];
        state.tagFilter={dimension:state.dimension,platform:row.platform,account:row.account,tag:row.tag};
        state.columns='diagnosis';state.page=0;state.search='';return render();
      }
      case 'ix-reset':state.tagFilter=null;state.page=0;return render();
      case 'ix-edit':return edit(value);
      case 'ix-tag-save':{
        const {platform,account,objectId}=byKey.get(value);
        await api('material/tags',{space:state.space,platform,account,objectId,scene:$('#ix-scene').value.trim(),opening:$('#ix-opening').value.trim()});
        modal.close();state.tagFilter=null;state.page=0;await refresh();toast('已保存素材标签');
        return showObject(value);
      }
    }
  }
  return {brief,alertsPage,comparisonPage,materialTable,detail,act};
}
