import {e,fmt,icon,levels,number,options,dateTime} from './view.js';

const money=v=>fmt('cost',v);
const note=(total,days)=>`<div class="note dl-coverage">已关联 ${total.days} / ${days} 个有日报的日期 · 明细 ${money(total.cost)} · 同日差额 ${total.gap>0?'+':''}${money(total.gap)}</div>`;
const missing=(title,how)=>`<div class="dl-empty"><strong>${title}</strong><div class="note">${how}</div></div>`;
function settings(view){
  const s=view.delivery.settings,report=view.delivery.reportSettings;
  const history=view.delivery.previousSettings||[];
  const fieldList=entry=>Object.entries(entry.fields).map(([key,v])=>'<div><dt>'+e(key)+'</dt><dd>'+e(v)+'</dd></div>').join('');
  const observed=report?`<div class="note">项目报表 · ${e(report.day)} · 所选时段内最近可核对的字段${s?'':'。管理页未返回设置，预算、出价等信息仍待补充。'}</div><div class="dl-settings"><section><dl>${fieldList(report)}</dl></section></div>`:'';
  if(!s)return observed||missing('还没有投放设置快照','助手会按计划 ID 分批读取历史计划的可见设置，进度见「数据来源」。平台已隐藏的设置可以在下方补录。');
  const past=history.map(r=>`<details class="dl-import"><summary>${e(r.at.slice(0,4))}/${dateTime(r.at)} · ${r.source==='runner'?'助手采集':'网页补录'}</summary><div class="dl-settings"><section><dl>${fieldList(r)}</dl></section></div></details>`).join('');
  const fields=new Map(Object.entries(s.fields));
  const groups=[
    ['预算与出价','项目状态','状态','投放状态','预算类型','项目预算','预算','出价','项目出价','竞价策略','出价方式','付费方式','预算与出价','续投'],
    ['投放目标','投放目的','优化目标','深度优化目标','营销场景','项目类型','投放类型','投放模式','投放内容','投放门店','跳转页面','智能生成营销页'],
    ['人群定向','地域','年龄','性别','定向方式','智能定向拓展','过滤已转化用户','过滤时间','过滤高活跃用户','过滤高关注数用户'],
    ['投放排期','投放日期','投放时间','投放时段']
  ];
  const section=([title,...keys])=>{
    const present=keys.filter(k=>fields.has(k));
    if(!present.length)return '';
    return `<section><h3>${title}</h3><dl>${present.map(k=>{
      const v=fields.get(k);fields.delete(k);
      return `<div class="${v.includes('\n')||v.length>24?'dl-full':''}"><dt>${e(k)}</dt><dd>${e(v)}</dd></div>`;
    }).join('')}</dl></section>`;
  };
  return `<div class="note">${s.source==='runner'?'助手采集':'网页补录'} · 最近保存于 ${e(s.at.slice(0,4))}/${dateTime(s.at)} · 仅代表保存时的可见设置，历史投放可能不同。</div>
    <div class="dl-settings">${groups.map(section).join('')}${section(['其他设置',...fields.keys()])}</div>${observed}${past?'<h3>历史设置快照</h3>'+past:''}`;
}
function linked(view){
  const {related,linked}=view.delivery,plan=view.query.level==='plan',label=plan?'视频素材':'广告计划';
  if(!related.length)return missing('当前日期没有已确认的关联'+label,'新版助手会按计划 ID 和素材 ID 自动补采。请在「数据来源」查看该账户的明细进度和失败原因。');
  return `${note(linked,view.totals.days)}
    <div class="scroll"><table class="dl-links"><thead><tr><th>${label} · ${related.length}</th><th>关联消耗</th><th>占总消耗</th><th>展示</th><th>点击</th><th>转化</th><th>转化成本</th></tr></thead>
    <tbody>${related.map((r,i)=>`<tr><td><button type="button" class="dl-link" data-related="${i}" aria-label="查看${label} ${e(r.name)}"><span title="查看完整复盘">${e(r.name)}</span>${icon('ChevronRight')}</button>
    <small>ID ${e(r.objectId)}</small><details><summary>${r.days} 天消耗</summary>${r.daily.map(d=>`<div class="note">${d.day}　${money(d.cost)}</div>`).join('')}</details></td>
    <td><strong>${money(r.cost)}</strong></td><td>${view.totals.cost?fmt('ctr',r.cost*100/view.totals.cost):'—'}</td>
    <td>${number(r.impressions)}</td><td>${number(r.clicks)}</td><td>${number(r.conversions)}</td><td>${fmt('cpa',r.cpa)}</td></tr>`).join('')}</tbody></table></div>
    <div class="note">点击名称查看${label}的完整复盘。关联消耗仅统计两者共同投放的记录。</div>`;
}
function hourly(view,day){
  const {hours,hourly}=view.delivery;
  if(!hours.length)return missing('当前日期没有分时记录','未上报的时段不会记为零。'+(view.query.level==='plan'?'助手会分批补采历史分时，进度见「数据来源」。':'可以从「地域与时段」导入素材分时明细。'));
  const list=Array.from({length:24},(_,i)=>({bucket:String(i).padStart(2,'0'),cents:0,days:0,impressions:0,clicks:0,conversions:0}));
  for(const r of hours){
    if(day&&r.day!==day)continue;
    const item=list[Number(r.bucket)];
    item.days++;item.cents+=Math.round(r.cost*100);
    for(const k of ['impressions','clicks','conversions'])item[k]+=r[k];
  }
  const max=Math.max(...list.map(r=>r.cents)),peak=list.find(r=>r.cents===max),total=list.reduce((s,r)=>s+r.cents,0);
  const dates=Object.fromEntries([...new Set(hours.map(r=>r.day))].sort().reverse().map(d=>[d,d]));
  const detail=r=>r.bucket+':00 · '+(r.days?money(r.cents/100)+' · 点击 '+r.clicks+' · 转化 '+r.conversions:'未上报');
  const base=day?view.daily.find(r=>r.day===day)?.cost:null;
  return `<div class="between wrap"><strong>北京时间 · ${money(total/100)}</strong>
    <select class="select" aria-label="分时日期" data-hour-date>${options({'':'整个周期',...dates},day)}</select></div>
    <div class="dl-chart" aria-label="24 小时消耗">${list.map(r=>`<button type="button" data-hour="${r.bucket}" title="${detail(r)}" aria-label="${detail(r)}">
      <i class="${r.days?'':'missing'}" style="height:${max?r.cents*100/max:0}%"></i><small>${r.bucket}</small></button>`).join('')}</div>
    <div class="note" data-hour-label>${max?'消耗最高　'+detail(peak):'已上报小时的消耗为零'} · 横线表示未上报</div>
    ${day?`<div class="note">当日消耗 ${money(base)} · 差额 ${money(total/100-base)}</div>`:note(hourly,view.totals.days)}
    <div class="scroll dl-by-hour"><table><thead><tr><th>小时</th><th>消耗</th><th>展示</th><th>点击</th><th>转化</th><th>转化成本</th><th>记录天数</th></tr></thead><tbody>
    ${list.map(r=>`<tr data-slot="${r.bucket}"><td>${r.bucket}:00</td>${r.days?`<td>${money(r.cents/100)}</td><td>${number(r.impressions)}</td><td>${number(r.clicks)}</td><td>${number(r.conversions)}</td><td>${money(r.conversions?r.cents/100/r.conversions:null)}</td><td>${r.days}</td>`:'<td colspan="6">未上报</td>'}</tr>`).join('')}</tbody></table></div>`;
}
function importer(){
  return `<details class="dl-import"><summary>补录计划明细</summary>
    <div class="note">只补充当前账户的这一个计划，不改变投放。粘贴制表符分隔的完整明细，首行为下列任一表头，消耗单位为元。也可粘贴助手格式的 JSON，cents 单位为分。</div>
    <pre>日期	小时	消耗	展示	点击	转化
日期	素材ID	消耗	展示	点击	转化
设置项	设置值</pre>
    <textarea aria-label="计划明细" rows="5" placeholder="粘贴设置、分时或素材明细"></textarea>
    <div class="note" role="status" data-result></div><button class="btn" type="button" data-check>预览明细</button>
    <button class="btn primary" type="button" data-save hidden>确认保存明细</button></details>`;
}
function parse(text,query){
  const {platform,account,objectId:planId,subject}=query;
  let data;
  if(text.startsWith('{')){
    data=JSON.parse(text);
    if(data.platform&&data.platform!==platform||data.account&&data.account!==account)throw Error('请核对平台和账户');
  }else{
    const [head,...lines]=text.split(/\r?\n/).map(s=>s.split('\t').map(v=>v.trim()));
    const type=['日期小时消耗展示点击转化','日期素材ID消耗展示点击转化','设置项设置值'].indexOf(head.join(''));
    if(type<0||!lines.length||lines.some(v=>v.length!==(type===2?2:6)))throw Error('请使用示例表头和对应列数，包含至少一行明细');
    if(type===2){
      if(new Set(lines.map(r=>r[0])).size!==lines.length)throw Error('请合并重复的设置项');
      data={settings:[{planId,fields:Object.fromEntries(lines)}]};
    }else data={[type?'pairs':'hours']:lines.map(([day,bucket,cost,impressions,clicks,conversions])=>{
      if(!/^\d+(\.\d{1,2})?$/.test(cost))throw Error('消耗需为人民币金额，最多两位小数');
      return {day,planId,[type?'materialId':'bucket']:type?bucket:bucket.replace(/:00$/,''),cents:Math.round(+cost*100),impressions,clicks,conversions};
    })};
  }
  const input={platform,account,subject};
  for(const k of ['hours','settings','pairs']){
    if(data[k]===undefined)continue;
    if(!Array.isArray(data[k])||data[k].some(r=>r.planId!==planId))throw Error('请核对当前计划 ID');
    input[k]=data[k];
  }
  return input;
}
export function bindDelivery(root,view,{api,open,reload,back,state}){
  const plan=view.query.level==='plan',d=view.delivery;
  const tabs=plan?{settings:'投放设置',hours:'分时消耗',related:'素材消耗'}:{related:'关联广告计划',hours:'分时消耗'};
  state.tab??=plan?(d.settings||d.reportSettings?'settings':d.related.length?'related':d.hours.length?'hours':'settings'):'related';
  state.day??='';
  root.innerHTML=`<div class="between wrap"><div class="seg">${Object.entries(tabs).map(([k,title])=>`<button type="button" data-dl-tab="${k}">${title}${k==='related'&&d.related.length?' '+d.related.length:''}</button>`).join('')}</div>
    ${back?'<button type="button" class="btn" data-up>返回'+levels[plan?'material':'plan']+'</button>':''}</div>
    <div class="dl-pane"></div>${plan?importer():''}<div class="note" data-dl-error role="alert"></div>`;
  const pane=root.querySelector('.dl-pane'),err=root.querySelector('[data-dl-error]');
  const render=()=>{
    for(const b of root.querySelectorAll('[data-dl-tab]')){
      const on=b.dataset.dlTab===state.tab;
      b.classList.toggle('on',on);b.setAttribute('aria-pressed',String(on));
    }
    pane.innerHTML=state.tab==='related'?linked(view):state.tab==='hours'?hourly(view,state.day):settings(view);
  };
  render();
  const showHour=b=>{
    pane.querySelector('[data-hour-label]').textContent=b.title;
    for(const row of pane.querySelectorAll('[data-slot]'))row.classList.toggle('on',row.dataset.slot===b.dataset.hour);
  };
  root.onmouseover=ev=>{const b=ev.target.closest('[data-hour]');if(b)showHour(b)};
  root.onfocusin=root.onmouseover;
  root.onchange=ev=>{if(ev.target.matches('[data-hour-date]')){state.day=ev.target.value;render()}};
  let staged;
  const save=root.querySelector('[data-save]'),result=root.querySelector('[data-result]');
  root.oninput=ev=>{if(ev.target.matches('textarea')){staged=null;save.hidden=true;result.textContent='';err.textContent=''}};
  root.onclick=async ev=>{
    const b=ev.target.closest('button');
    if(!b)return;
    const x=b.dataset;
    err.textContent='';
    try{
      if(x.dlTab){state.tab=x.dlTab;render()}
      else if(x.hour){showHour(b);pane.querySelector('[data-slot="'+x.hour+'"]').scrollIntoView({block:'nearest'})}
      else if(x.related!==undefined)await open(d.related[Number(x.related)]);
      else if(b.hasAttribute('data-up'))await back();
      else if(b.hasAttribute('data-check')){
        b.disabled=true;save.hidden=true;staged=null;result.textContent='';
        const input=root.querySelector('textarea'),raw=input.value;
        const data=parse(raw.trim(),view.query),preview=await api('delivery/preview',data);
        if(raw!==input.value)return;
        const c=preview.counts;
        result.textContent=`设置 ${c.settings} 份 · 分时 ${c.hours} 条 · 素材 ${c.pairs} 条。${c.settings?'将保存完整设置快照。':''}${c.replace?'替换 '+c.replace+' 组同日同类明细。':''}${c.different?'有 '+c.different+' 组差额，请核对后再保存。'+preview.warnings.join(' / '):''}`;
        staged={...data,snapshot:preview.snapshot,confirm:true};
        save.hidden=!(c.settings+c.hours+c.pairs);
      }else if(b===save&&staged){
        b.disabled=true;
        await api('delivery/apply',staged);
        if(root.isConnected)await reload();
      }
    }catch(error){err.textContent=error.message}
    finally{b.disabled=false}
  };
}
