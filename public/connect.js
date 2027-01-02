import {hookPanel} from './webhooks.js';
import {$,e,btn,badge,icon,channels,dateTime,fmt} from './view.js';

const raw=id=>id?.startsWith('ad:')?id.slice(3):id;
const product=id=>id?.startsWith('ad:')?'巨量广告':'本地推';
const subject=id=>id?.startsWith('ad:')?'巨量广告':id?'本地推 · '+id:'未标注主体';
const grant='https://open.oceanengine.com/mcp?app_id=1841425772187712';
const link=(url,text,css='link')=>`<a class="${css}" href="${url}" target="_blank" rel="noopener noreferrer">${text} ${icon('ArrowUpRight')}</a>`;

export function loginCards(info){
  const links=info.desktopLinks||[];
  if(!links.length)return '';
  const logins=new Map(),pending=links.filter(t=>!t.loginId);
  for(const t of links)if(t.loginId){
    if(!logins.has(t.loginId))logins.set(t.loginId,[]);
    logins.get(t.loginId).push(t);
  }
  return `<section class="panel pad stack login-cards">
    <div class="between wrap"><h2>巨量登录账号</h2>
      ${pending.length?btn('manage-ocean-login','添加登录账号备注','Plus'):''}</div>
    ${[...logins].map(([id,rows])=>`<div class="between wrap setting-line">
      <div><b>${e(rows[0].loginRemark)}</b> ${badge('',id.startsWith('runner:')?'助手同步':'网页设置')}
        <p class="note">${new Set(rows.map(t=>t.merchant).filter(Boolean)).size} 个主体 · ${rows.length} 个广告账户</p></div>
      ${info.otherLogins?.has(id)?'<span class="note">跨主体登录，请切到全部主体编辑</span>':
        btn('manage-ocean-login','修改登录账号备注',null,'btn','data-login="'+e(id)+'"')}</div>`).join('')}
    ${pending.length?`<p class="note">${pending.length} 个广告账户待关联。可手动关联，也可以在新版助手勾选「同步已勾选账户的登录账号备注到工作台」并保存。</p>`:''}
  </section>`;
}

export function connections({info,state,dialog,modal,api,refresh,copy,toast}){
  const download='https://github.com/popowk/AdHub/releases/download/v'+info.version+'/AdHub-Runner-'+info.version+'-';
  const hooks=hookPanel({info,dialog,modal,api,refresh,toast});
  const source=info.oceanMcp;
  const active=source.platforms.map(k=>channels[k]).join('、');
  function preview(p){
    if(!p)return '';
    const line=(title,v)=>v?`<p class="note">${title} · 消耗 ¥${(v.cents/100).toFixed(2)} · 展示 ${v.impressions} · 点击 ${v.clicks} · ${e(p.metric)} ${v.conversions}</p>`:'';
    return `<div class="hint">今日预览 · ${dateTime(p.at)} · 暂估，项目与视频请分开看${line('项目',p.project)}${line('视频',p.video)}</div>`;
  }
  function syncHistory(t){
    if(!t.logs?.length)return '';
    const failures=t.logs.filter(l=>l.status.startsWith('同步失败')).length;
    return `<details class="sync-log"><summary>同步日志 · 最近 ${t.logs.length} 次${failures?' · 失败 '+failures+' 次':''}</summary>
      <div class="sync-events">${t.logs.map(l=>`<div><time>${dateTime(l.at)}</time>
        <span class="${l.status.startsWith('同步失败')?'rp-warning':''}">${e(l.status)}</span>
        ${l.details.map(d=>`<p class="note">${e(d)}</p>`).join('')}</div>`).join('')}</div></details>`;
  }
  function localFinanceNote(d,earliest,owner){
    const {origin:o,ledger:l}=d;
    if(!o)return '';
    const deposits=[o.funded?'首笔有效充值 '+o.funded:'未查到直接充值',o.transferred&&'首次转入 '+o.transferred,o.deposited&&'首次净存入 '+o.deposited].filter(Boolean);
    const first=o.spent||l?.first;
    const money=c=>'¥'+(c/100).toFixed(2);
    const diffs=l?[...l.rows,...(l.projectOnly||[])].sort((a,b)=>a.day.localeCompare(b.day)):[];
    const totals=new Map();
    for(const r of diffs)for(const c of r.channels||[])totals.set(c.channel,(totals.get(c.channel)||0)+c.cents);
    const channels=items=>items.map(x=>e(x.channel)+' '+money(x.cents)).join(' · ');
    const videos=r=>{
      if(!r.videos)return '';
      if(!r.videos.count)return '<p>视频分析已核对 · 当天未返回视频记录</p>';
      return '<p>账户视频 '+r.videos.count+' 条 · '+money(r.videos.cents)+' '+
        btn('manage-ocean-placement','查看视频分析',null,'link',
          'data-account="'+e(owner)+'" data-day="'+e(r.day)+'" data-channel="账户视频分析"')+'</p>';
    };
    const line=(r,x)=>{
      const stats=x.detail;
      if(!stats)return '<p>'+channels([x])+(r.residual===0?' · 待查明细':'')+'</p>';
      const show=btn('manage-ocean-placement','查看明细',null,'link',
        'data-account="'+e(owner)+'" data-day="'+e(r.day)+'" data-channel="'+e(x.channel)+'"');
      const delivery=Object.entries(stats.totals).filter(([k])=>['私信留资数','表单提交数','电话接通数','团购线索数','私信咨询数','全域成交订单数','短视频图文成交订单数','新增粉丝次数'].includes(k));
      return '<p>'+channels([x])+' · 分时 '+stats.hours+' 条'+(x.channel.startsWith('移动端')?'':' · 素材 '+stats.media+' 条')+
        (delivery.length?' · '+delivery.map(([k,n])=>e(k)+' '+n).join(' · '):'')+' '+show+'</p>';
    };
    const remaining=diffs.filter(x=>x.residual!==0).length;
    return `<p>${earliest?'最早已知消耗 '+e(earliest):'已核对区间内未查到消耗'}${first&&first!==earliest?' · 流水最早消耗 '+e(first):''}</p>
      <details class="sync-log"><summary>账户财务核对 · ${l?l.count+' 个消耗日，'+l.matched+' 天与项目金额一致':'未查到流水消耗'}${l?.attributed?' · 另有 '+l.attributed+' 天经分渠道核对一致':''}${remaining?' · 待核对差额 '+remaining+' 天':''}</summary>
        <p>${e(deposits.join(' · '))}。代理商加款可能只显示在财务流水中。</p>
        <p>首次核对 ${e(o.checkedFrom)} 至 ${e(o.through)}${l?'。逐日流水 '+e(l.from)+' 至 '+e(l.through)+'，已查 '+l.checked+' / '+l.total+' 天':''}。</p>
        ${l?.remaining?'<p>待补查项目与视频日报 '+l.remaining+' 天。</p>':''}
        ${l?.channelDue?'<p>待查移动端及全域投放 '+l.channelDue+' 天。</p>':''}
        ${l?.detailCount?`<p>分渠道明细已核对 ${l.detailDone} / ${l.detailCount} 组，按日期和渠道计数。展开各日可查看订单、计划、素材、分时及转化。</p>`:''}
        ${l?.videoCount?`<p>账户视频分析已核对 ${l.videoDone} / ${l.videoCount} 天，含同日多个渠道，单独列示。</p>`:''}
        ${totals.size?'<p>标准投放以外的消耗<br>'+channels(Array.from(totals,([channel,cents])=>({channel,cents})))+'</p>':''}
        ${diffs.length?`<p>账户消耗与标准投放分开核对，流水金额不会重复计入项目统计。</p><div class="sync-events">${diffs.map(r=>
          `<div><time>${e(r.day)}</time>流水 ${r.cents?money(r.cents):'未查到'} · 项目 ${r.project?money(r.project):'未查到'}${r.channels?(r.residual?' · 剩余差额 '+money(r.residual):' · 合计一致')+r.channels.map(x=>line(r,x)).join('')+videos(r):r.compared?' · 已复查':r.day<d.from?' · 超出报表范围':''}</div>`).join('')}</div>`:''}
      </details>`;
  }
  function detailProgress(t){
    const d=t.detailProgress;
    if(!d)return '';
    const complete=d.total>0&&d.hours===d.total&&d.pairs===d.total&&!d.settingsDue;
    const earliest=[d.first,d.origin?.spent,d.ledger?.first,d.ledger?.rows?.[0]?.day].filter(Boolean).sort()[0];
    const {total=0,kept=0}=t.differences||{};
    const open=(tab,label)=>btn('manage-ocean-differences',label,null,'link','data-account="'+e(t.account)+'" data-tab="'+tab+'"');
    return `<div class="note detail-progress"><strong>明细补采</strong>
      ${d.days!=null?' · 巨量营销项目日报 '+d.days+' / '+(d.dayCount||749)+' 天':''}
      ${total?`<div class="daily-notice">${total>kept?open('pending','核对日报差异（'+(total-kept)+'）'):''}
        ${kept?open('kept','已保留工作台数值（'+kept+'）'):''}</div>`:''}
      ${d.paused?'<p>按已保留的日报，暂停重试 '+d.paused+' 组冲突明细。可在已保留列表恢复。</p>':''}
      ${d.days!=null&&earliest?`<p>最早已知消耗 ${e(earliest)}${d.origin?.funded?' · 首笔有效充值 '+e(d.origin.funded):''}${d.first&&d.first!==earliest?' · 项目日报最早消耗 '+e(d.first):''}</p>`:''}
      ${d.days==null?localFinanceNote(d,earliest,t.account):d.ledger?`<details class="sync-log"><summary>项目日报之前的账户消耗 · ${d.ledger.rows.length} 个消耗日</summary>
        <p>财务流水 ${e(d.ledger.from)} 至 ${e(d.ledger.through)}，已查 ${d.ledger.checked} / ${d.ledger.total} 天。单独列示，不计入项目、视频或转化统计。</p>
        <div class="sync-events">${d.ledger.rows.map(r=>`<div><time>${e(r.day)}</time>消耗 ¥${(r.cents/100).toFixed(2)}</div>`).join('')}</div></details>`:''}
      ${d.unavailable?`<details class="sync-log"><summary>平台未提供素材关联 · ${d.unavailableDays.length} 天，${d.unavailable} 组</summary>
        <p>基础素材和素材组合报表两次核对均为空，已停止自动重试。日报及分时保留。可点「重新核对历史」恢复查询。</p>
        <div class="sync-events">${d.unavailableDays.map(e).join('、')}</div></details>`:''}
      ${d.days?btn('manage-ocean-rescan','重新核对历史',null,'link','data-account="'+e(t.account)+'"'):''}
      <p>${d.total?'分时 '+d.hours+' / '+d.total+' · 素材关联 '+d.pairs+' / '+d.total+'　按计划和日期计数':'当前可查日期没有活动计划日报'}</p>
      ${d.extra?Object.entries(d.extra).filter(([,v])=>v.total).map(([k,v])=>'<p>'+e(k)+' · '+v.done+' / '+v.total+' 个账户日 · 未返回完整数据 '+v.empty+' 天</p>').join(''):''}
      ${d.audience?.total?`<p><a class="link" href="#people">人群分析</a> · ${d.audience.done} / ${d.audience.total} 组 · ${d.audience.rows} 条分组明细${d.audience.empty?' · 复核查空 '+d.audience.empty+' 组':''}${d.audience.expired?' · 超出日历 '+d.audience.expired+' 组（最早可查 '+e(d.audience.firstAvailable)+'）':''}${d.audience.partial?' · 部分覆盖 '+d.audience.partial+' 组':''}，按日期和渠道核对</p>`:''}
      ${d.reportFieldCoverage?.total?`<p>历史项目报表字段 ${d.reportFieldCoverage.present} / ${d.reportFieldCoverage.total} 份 · 待补 ${d.reportFieldCoverage.total-d.reportFieldCoverage.present-d.reportFieldCoverage.unavailable} 份 · 两次核对未披露 ${d.reportFieldCoverage.unavailable} 份（不等于零）</p>`:''}
      ${d.plans?`<p>投放设置 ${d.settings} / ${d.plans} 个计划${d.reportOnly?' · 另有 '+d.reportOnly+' 个仅有项目报表字段':''}${d.settingsDue?' · 待补或刷新 '+d.settingsDue+' 个，需助手 v0.6.21 或更高版本':''}</p>`:''}
      ${d.expired?`<p>另有 ${d.expired} 组早于本地推可查范围。</p>`:''}
      ${d.waiting?`<p class="rp-warning">待重试 ${d.waiting} 组${d.ready?' · 已到重试时间 '+d.ready+' 组':''}
        ${d.nextRetry?' · 最早 '+dateTime(d.nextRetry)+' 后可重试':''}</p>
        <p>${e(d.issue)}</p>
        ${d.toReview?`<p>有 ${d.toReview} 天需先复核日报，助手 v0.6.16 起自动处理。</p>`:''}
        <p>到期后由下一轮整理执行。${btn('manage-ocean-retry-details','下次整理提前重试',null,'link','data-account="'+e(t.account)+'"')}</p>
        <details class="sync-log"><summary>查看待重试记录${d.issues.length<d.waiting?' · 前 '+d.issues.length+' 组':''}</summary>
          <div class="sync-events">${d.issues.map(r=>`<div>${e(r.issue)}${r.plan?(['channelDetails','audience'].includes(r.kind)?' · ':' · 计划 ')+e(r.plan):''}
            <p>连续失败 ${r.attempt} 次 · ${r.due?dateTime(r.due)+' 后可重试':'等待下次整理'}</p></div>`).join('')}</div></details>`:''}
      ${d.events.length?`<details class="sync-log"><summary>明细日志 · ${dateTime(d.events[0].at)}</summary>
        <div class="sync-events">${d.events.map(r=>`<div><time>${dateTime(r.at)}</time>${e(r.message)}</div>`).join('')}</div></details>`:
        !complete&&(d.total||d.days!=null)?'<p>未收到明细回执。请使用 v0.6.16 或更高版本助手进行后台整理。</p>':''}</div>`;
  }
  async function placement({account,channel,day}){
    const subject=state.subject;
    if(!info.desktopLinks.some(t=>t.account===account))return;
    const data=await api('desktop/placement?'+new URLSearchParams({account,channel,day}));
    if(subject!==state.subject)return;
    const money=n=>n===undefined?'未提供':'¥'+(n/100).toFixed(2);
    if(channel==='账户视频分析'){
      const rows=data.rows,total=rows.reduce((s,r)=>s+r.cents,0);
      return dialog('账户视频分析','<div class="stack" id="account-videos"><h3>'+e(day)+' · '+rows.length+' 条视频</h3>'+
        '<p class="note">账户 '+e(account)+' · 当天流水消耗 '+money(data.cents)+'，视频报表消耗 '+money(total)+'。视频分析可包含标准投放等多个渠道，未提供订单或计划归属。转化数沿用视频报表口径，不与渠道数据相加。</p>'+
        '<div class="sync-events">'+rows.map(r=>'<div><b>视频 ID '+e(r.id)+'</b> · 消耗 '+money(r.cents)+
          '<p>展示 '+r.impressions+' · 点击 '+r.clicks+' · 播放 '+r.plays+' · 转化 '+r.conversions+'</p></div>').join('')+
        '</div><div class="d-actions">'+btn('close','完成')+'</div></div>','wide');
    }
    const mobile=channel.startsWith('移动端'),aggregate=channel==='移动端门店投放';
    const label=aggregate?'渠道':mobile?'订单':channel==='直播全域投放'?'直播间':'计划';
    const same=new Set(data.daily.map(r=>r.id)).size<data.daily.length;
    const view=(name,rows,open=false)=>{
      if(!rows.length)return '<p class="note">'+name+'未返回记录</p>';
      const display=rows.slice().sort((a,b)=>(a.hour??0)-(b.hour??0));
      return '<details class="sync-log"'+(open?' open':'')+'><summary>'+name+' · '+rows.length+' 条</summary><div class="sync-events">'+display.map(r=>{
        const id=r.id?' ID '+e(r.id):'';
        const head=(r.hour!==undefined?String(r.hour).padStart(2,'0')+':00 · ':'')+e(r.type||label)+id+(r.author?' · 抖音号 ID '+e(r.author):'');
        const values=Object.entries(r.values).map(([k,v])=>e(k.replace('(元)',''))+' '+(k.endsWith('(元)')?money(v):v)).join(' · ');
        return '<div><b>'+head+'</b> · 消耗 '+money(r.cents)+'<p>'+values+'</p></div>';
      }).join('')+'</div></details>';
    };
    const media=data.media.reduce((s,r)=>s+(r.cents||0),0);
    dialog('渠道投放明细','<div class="stack" id="placement-report"><h3>'+e(day)+' · '+e(channel)+' · '+money(data.cents)+'</h3>'+
      '<p class="note">账户 '+e(account)+'。分日和分时来自同一笔投放，转化按平台原指标展示，均与标准项目分开统计。</p>'+
      (aggregate?'<p class="note">本报表仅提供渠道汇总。</p>':'')+
      (same?'<p class="note">多笔订单显示相同 ID，按平台保留每行，分时按相同 ID 合并核对。</p>':'')+
      view(label+'分日',data.daily,true)+view('分时',data.hours)+
      (mobile?'<p class="note">移动端报表未提供独立素材维度。</p>':
        '<p class="note">素材报表可归属消耗 '+money(media)+'。'+(media!==data.cents?'与渠道相差 '+money(Math.abs(data.cents-media))+'，差额保留。':'')+
        '未提供的素材 ID 和计划关联保持为空。</p>'+view('素材分日',data.media))+
      '<div class="d-actions">'+btn('close','完成')+'</div></div>','wide');
  }
  async function differences(owner,tab,offset=0){
    const link=info.desktopLinks.find(t=>t.account===owner);
    if(!link)return;
    const subject=state.subject;
    const data=await api('desktop/differences?'+new URLSearchParams({account:owner,tab,offset}));
    if(subject!==state.subject)return;
    const kept=tab==='kept',pending=data.total-data.kept,count=kept?data.kept:pending;
    if(offset&&!data.rows.length)return differences(owner,tab,Math.max(0,offset-10));
    const title=e(link.accountName||product(owner))+' · '+e(raw(owner));
    function compare(r){
      const names={cents:'消耗',impressions:'展示',clicks:'点击',conversions:'转化'};
      const value=(k,n)=>k==='cents'?fmt('cost',n/100):fmt(k,n);
      return `<p class="note">${e(r.day)} · ${r.level==='plan'?'计划':'视频'} ${e(r.objectId)} · ${r.manual?'人工更正':'其他来源'}</p>
        <b>${e(r.name)}</b>
        <div class="daily-compare"><small>指标</small><small>工作台</small><small>平台日报</small>
        ${Object.keys(names).filter(k=>r.original[k]!==r.proposed[k]).map(k=>`<span>${names[k]}</span>
          <span>${value(k,r.original[k])}</span><strong>${value(k,r.proposed[k])}</strong>`).join('')}</div>
        <p class="note">${e(r.metric)} · ${dateTime(r.at)} 发现差异</p>`;
    }
    const controls=i=>kept?`<button class="btn" data-row="${i}" data-decision="resume">恢复核对</button>`:
      `<button class="btn" data-row="${i}" data-decision="keep">保留工作台</button>
       <button class="btn" data-row="${i}" data-decision="platform">采用平台值</button>`;
    dialog('核对日报差异',`<div class="stack" id="daily-differences"><b>${title}</b>
      <div class="seg"><button class="${kept?'':'on'}" data-tab="pending">待确认 ${pending}</button>
        <button class="${kept?'on':''}" data-tab="kept">已保留 ${data.kept}</button></div>
      <p class="note">${kept?'同一差异不会重复提醒。恢复核对后可再次选择。':'工作台保留了原记录。请核对日期和转化口径，计划和视频分别确认。'}</p>
      ${data.rows.map((r,i)=>`<section class="setting-line">${compare(r)}<div class="d-actions">${controls(i)}</div></section>`).join('')||'<p>当前没有'+(kept?'已保留':'待确认')+'的差异。</p>'}
      ${count>10?`<div class="between wrap"><button class="btn" data-offset="${offset-10}" ${!offset?'disabled':''}>上一页</button>
        <small>${offset+1}–${offset+data.rows.length} / ${count}</small>
        <button class="btn" data-offset="${offset+10}" ${offset+10>=count?'disabled':''}>下一页</button></div>`:''}
      <div class="d-actions">${btn('close','完成')}</div></div>`,'wide');
    const warn=err=>{const alert=modal.querySelector('.error');if(alert){alert.hidden=false;alert.textContent=err.message}};
    $('#daily-differences').onclick=ev=>{
      const el=ev.target.closest('button');
      if(!el||el.disabled)return;
      const {tab:target,offset:start,decision,row}=el.dataset;
      if(target||start!==undefined)return differences(owner,target||tab,Number(start||0)).catch(warn);
      if(!decision)return;
      const r=data.rows[row];
      const label={keep:'保留工作台',platform:'采用平台值',resume:'恢复核对'}[decision];
      const note=decision==='platform'?'只替换这条日报中列出的指标，保留名称、回访和其他日期的数据。此操作会改变工作台统计。':
        decision==='keep'?'保留原值，相同差异不再提醒。'+(r.level==='plan'?'该计划当天因合计不符而失败的明细将暂停重试。':''):
        '这条差异会回到待确认列表，下次整理可重新核对冲突的明细。';
      dialog('确认'+label,`<div class="stack" id="daily-confirm"><b>${title}</b>
        <section class="setting-line">${compare(r)}</section><p class="hint">${note}不会修改广告投放。</p>
        <div class="d-actions"><button class="btn" id="daily-back">返回</button>
        <button class="btn primary" id="daily-apply">确认${label}</button></div></div>`);
      const confirm=$('#daily-confirm'),back=$('#daily-back'),apply=$('#daily-apply');
      back.onclick=()=>differences(owner,tab,offset).catch(warn);
      apply.onclick=async()=>{
        back.disabled=apply.disabled=true;
        try{
          await api('desktop/differences',{account:owner,subject,revision:r.revision,decision});
          await refresh(true);
          if(confirm.isConnected&&modal.open)await differences(owner,tab,offset);
          toast('已'+label);
        }catch(err){back.disabled=false;warn(err)}
      };
    };
  }
  function historyNote(t){
    const h=t.history;
    if(!h)return '';
    const progress=h.checked===0?'等待补采':h.next?(t.status?.startsWith('同步失败')?'补采待续 · ':'补采中 · ')+h.checked+' / '+h.days+' 天':'已核对 '+h.from+' 至 '+h.through;
    const first=h.first?'最早已知消耗 '+h.first:h.next?'首投日待核对':'未查到消耗';
    return `<p class="note">标准投放 · ${e(first)} · ${e(progress)}
      ${h.checked?btn('manage-ocean-rescan','重新核对历史',null,'link','data-account="'+e(t.account)+'"'):''}</p>`;
  }
  function loginDialog(id){
    const links=info.desktopLinks.filter(t=>!t.loginId||t.loginId===id);
    const current=links.find(t=>t.loginId===id);
    const ref='data-login="'+e(id)+'"';
    const groups=new Map();
    for(const t of links){
      const k=t.merchant||'';
      if(!groups.has(k))groups.set(k,[]);
      groups.get(k).push(t);
    }
    dialog(id?'修改登录账号备注':'添加登录账号备注',`<div class="stack">
      <label class="field">巨量登录账号备注<input id="login-note" maxlength="40" autocomplete="off" placeholder="例如，运营主账号" value="${e(current?.loginRemark)}"></label>
      <p class="note">备注在此工作台可见。只关联由同一个登录账号管理的广告账户，保留广告账户别名、配对和报表。网页设置优先于助手同步。</p>
      <div class="between wrap"><b>关联广告账户</b><label class="ac-option"><input id="login-all" type="checkbox">全选</label></div>
      <div class="entity-groups">${[...groups].map(([key,rows])=>`<section>
        <b>${e(rows[0].merchantName||'未标注主体')} · ${e(subject(key))}</b>
        ${rows.map(t=>`<label><input type="checkbox" name="login-member" value="${e(t.account)}" ${t.loginId?'checked':''}>${e(t.accountName||product(t.account))} · ${e(raw(t.account))}</label>`).join('')}
      </section>`).join('')}</div>
      <div class="d-actions">${id?btn('manage-ocean-clear-login','移除备注',null,'btn',ref):''}
        ${btn('close','取消')}${btn('manage-ocean-save-login','保存登录账号备注',null,'btn primary',ref)}</div></div>`);
    const all=$('#login-all'),boxes=[...modal.querySelectorAll('[name=login-member]')];
    function update(){
      const n=boxes.filter(b=>b.checked).length;
      all.checked=n===boxes.length;all.indeterminate=n>0&&!all.checked;
    }
    all.onchange=()=>{for(const el of boxes)el.checked=all.checked;update()};
    for(const el of boxes)el.onchange=update;
    update();$('#login-note').focus();
  }
  async function saveLogin(b,remove){
    const id=b.dataset.login||'',old=info.desktopLinks.filter(t=>t.loginId===id);
    const accounts=remove?[]:Array.from(modal.querySelectorAll('[name=login-member]:checked'),x=>x.value);
    const remark=remove?'':$('#login-note').value.trim();
    if(!remove&&(!remark||!accounts.length))throw Error('请填写登录账号备注并勾选关联的广告账户');
    b.disabled=true;
    try{
      await api('desktop/login-note',{id,remark,accounts,previous:old.map(t=>t.account),priorRemark:old[0]?.loginRemark});
      modal.close();await refresh(true);toast(remove?'已移除登录账号备注':'已保存登录账号备注');
    }finally{b.disabled=false}
  }
  function cards(){
    const groups=new Map();
    for(const t of info.desktopLinks||[]){
      const key=t.merchant||'';
      if(!groups.has(key))groups.set(key,[]);
      groups.get(key).push(t);
    }
    return `<div class="source-choices">
      <section class="panel pad stack">
        <div class="between wrap"><h2 class="flex">${icon('Plug')}官方 MCP</h2>
          ${source.connected?badge(source.problem?'high':'good',source.problem?'需检查':'已连接'):badge('','浏览器授权')}</div>
        <p class="note">${source.connected?e(active)+' · 上次验证 '+dateTime(source.checked)+'。在账户管理中选择账户并核对首份日报。':
          '在巨量官网登录并勾选账户，复制配置后即可检查可用报表。适合定时同步巨量营销。'}</p>
        ${source.problem?`<div class="hint alert">${e(source.problem)}</div>`:''}
        ${source.local?`<p class="note">本地推已开放工具 · ${[source.supports.localPlan?'计划':'',source.supports.localMaterial?'素材':''].filter(Boolean).join('、')}</p>`:''}
        <div class="tools">${btn('manage-ocean-open',source.stored?'管理连接':'连接巨量','ArrowRight',source.stored?'btn':'btn primary')}
        ${source.connected?btn('manage-ocean-test','检查连接','RefreshCw','link'):''}</div>
      </section>
      <section class="panel pad stack">
        <div class="between wrap"><h2 class="flex">${icon('Monitor')}桌面助手</h2>${badge('','Mac · Windows')}</div>
        ${location.origin==='https://ad.tmd.pet'?`<p class="note">用本机 Chrome 在后台读取巨量广告和本地推。登录配对后，按主体勾选账户，点击「保存设置并开始整理」后助手窗口自动关闭。自动补采两个平台的项目分时、视频消耗和计划关联。可设每小时整理，勾选「今日预览」后在这里查看当日汇总。</p>
        <div class="tools wrap">${link(download+'darwin-arm64.zip','Mac 轻量版','btn')}${link(download+'win32-x64.exe','Windows EXE','btn')}</div>`:'<p class="note">助手仅连接 ad.tmd.pet。自建工作台可选择官方接口或文件导入。</p>'}
        <div class="tools wrap">${link('https://business.oceanengine.com/login?appKey=10168','打开本地推','btn')}${btn('manage-ocean-desktop','下载助手','Download')}</div>
      </section>
    </div>${hooks.card()}${loginCards(info)}${info.desktopLinks?.length?`<section class="panel pad stack"><div class="between wrap"><h2>投放自动整理</h2>${btn('manage-ocean-stats','按主体统计',null,'btn primary')}</div>
      ${[...groups].map(([id,items])=>`<h3>${id?e(items[0].merchantName)+' · '+e(subject(id)):'未标注主体'} · ${items.length} 个广告账户</h3>${items.map(t=>`<div class="between wrap setting-line"><div><b>${e(t.accountName||'账户')} · ${e(raw(t.account))}</b>
        ${t.loginRemark?`<p class="note">登录账号 · ${e(t.loginRemark)}</p>`:''}
        <p class="note">${e(t.status||'已配对，等待首次同步')}</p>
        <p class="note">${t.last?'上次整理 '+dateTime(t.last)+' · ':''}授权${t.expires<=Date.now()?'已过期':'至 '+dateTime(t.expires)}</p>
        ${t.lastDaily&&t.lastDaily!==t.last?`<p class="note">最近日报成功 ${dateTime(t.lastDaily)}</p>`:''}
        ${historyNote(t)}${detailProgress(t)}
        ${preview(t.preview)}
        ${syncHistory(t)}</div>
        ${btn('manage-ocean-revoke','撤销配对',null,'btn','data-account="'+e(t.account)+'"')}</div>`).join('')}`).join('')}
      </section>`:''}`;
  }
  function desktop(){
    dialog('下载投放助手',`<div class="stack setup ocean-guide">
      <section><h3>1. 打开助手</h3>
        <div class="tools wrap">${link(download+'darwin-arm64.zip','Mac · Apple 芯片','btn')}${link(download+'win32-x64.exe','Windows · x64','btn')}</div>
        <p>仅连接 ad.tmd.pet，需安装 Google Chrome。升级版工作台自动识别巨量广告和本地推。Mac 解压后移入应用程序，Windows 直接运行 EXE。应用未商业签名或公证。</p>
      </section>
      <section class="setting-line"><h3>2. 按主体选择账户</h3>
        <p>登录巨量后可按主体全选或逐个勾选广告账户。点击「添加登录账号」可在独立窗口继续登录，最后统一保存。新配对会替换该账户原来的助手授权。</p>
      </section>
      <section class="setting-line"><h3>3. 定时整理与统计</h3>
        <p>按北京时间设置频率，电脑需开机并登录。扫描时可最小化控制页。定时整理不会弹出登录窗口，登录过期时请在助手点「重新登录」。工作台「数据来源 → 按主体统计」可查看项目或视频汇总。本地推标准投放和巨量营销先核对最近 749 个已结束日。巨量营销再根据充值记录和实际消耗向前补查，基础素材缺失的日期会再查素材组合报表。中断后下次继续。空白日期不计入消耗。</p>
      </section>
      <div class="d-actions">${btn('close','完成')}</div></div>`,'wide');
  }
  function statistics(){
    const groups=new Map();
    for(const t of info.desktopLinks){
      const key=t.merchant||'account-'+t.account;
      if(!groups.has(key))groups.set(key,[]);
      groups.get(key).push(t);
    }
    dialog('按主体统计',`<div id="entity-stats" class="stack">
      <div class="between wrap"><label class="flex"><input type="checkbox" id="entity-all" checked> 全选</label>
        <span class="note" id="entity-count"></span></div>
      <div class="entity-groups">${[...groups.values()].map(list=>`<section>
        <label><input type="checkbox" checked data-parent><b>${e(list[0].merchantName||'未标注主体')}</b> ${e(subject(list[0].merchant))}</label>
        ${list.map(t=>`<label><input type="checkbox" name="entity-id" value="${e(t.account)}" checked>${e(t.accountName||'广告账户')} · ${e(raw(t.account))}</label>`).join('')}
      </section>`).join('')}</div>
      <div class="tools wrap">
        <select id="entity-days" aria-label="统计日期"><option value="0">今日预览</option><option value="1">昨日</option><option value="7" selected>近 7 天（不含今天）</option><option value="30">近 30 天（不含今天）</option><option value="90">近 90 天</option><option value="365">近 365 天</option><option value="749">近 749 天（历史补采范围）</option></select>
        <select id="entity-level" aria-label="统计层级"><option value="plan">项目</option><option value="material">视频</option></select>
        <button class="btn primary" id="entity-query">统计</button></div>
      <div id="entity-result" class="stack" aria-live="polite"></div>
      <p class="note">仅统计已入库数据，历史区间不含今天。补采期间总额可能不完整，缺失数据不记为零。巨量营销仅纳入视频类素材，标题和视频的消耗不重复相加。</p></div>`,'wide');
    const root=$('#entity-stats'),all=$('#entity-all'),run=$('#entity-query'),result=$('#entity-result');
    const boxes=[...root.querySelectorAll('[name=entity-id]')];
    let serial=0;
    function update(parent,children){
      const n=children.filter(b=>b.checked).length;
      parent.checked=n===children.length;
      parent.indeterminate=n>0&&n<children.length;
    }
    function change(target){
      serial++;result.replaceChildren();
      if(target===all)for(const b of boxes)b.checked=all.checked;
      for(const section of root.querySelectorAll('.entity-groups section')){
        const parent=section.querySelector('[data-parent]'),children=[...section.querySelectorAll('[name=entity-id]')];
        if(target===parent)for(const b of children)b.checked=parent.checked;
        update(parent,children);
      }
      update(all,boxes);
      const n=boxes.filter(b=>b.checked).length;
      $('#entity-count').textContent='已选 '+n+' / '+boxes.length+' 个广告账户';
      run.disabled=!n;
    }
    root.onchange=ev=>change(ev.target);change();
    const summary=v=>!v?'暂无数据':`消耗 ${fmt('cost',v.cents/100)} · 展示 ${fmt('impressions',v.impressions)} · 点击 ${fmt('clicks',v.clicks)} · ${v.conversions==null?'转化未合计':(v.metric?e(v.metric):'原报表计数（口径未记录）')+' '+fmt('conversions',v.conversions)}`;
    const breakdown=v=>v?.conversions===null&&v.byBasis?.length?v.byBasis.map(b=>`<p class="note">${e(channels[b.platform])} · ${e(b.metric||'口径未记录')} · ${b.count} 户 · 消耗 ${fmt('cost',b.cents/100)} · ${b.conversions===null?'不跨账户合计，见分户计数':fmt('conversions',b.conversions)+' 次'}</p>`).join(''):'';
    run.onclick=async()=>{
      const call=++serial,accounts=boxes.filter(b=>b.checked).map(b=>b.value);
      run.disabled=true;result.textContent='正在统计…';
      try{
        const data=await api('desktop/statistics',{accounts,level:$('#entity-level').value,days:Number($('#entity-days').value)});
        if(call!==serial||!root.isConnected)return;
        result.innerHTML=`<div class="hint"><b>${data.days?data.start+' 至 '+data.end:'今日暂估'} · ${data.level==='plan'?'项目':'视频'} · 有数据 ${data.total?.count||0} / ${accounts.length} 户</b>
          <p>${data.total&&data.total.count<accounts.length?'已入库小计 · ':''}${summary(data.total)}</p>${breakdown(data.total)}</div>
          ${data.groups.map(g=>`<section class="setting-line"><h3>${e(g.name||'未标注主体')} · ${e(subject(g.id))}</h3>
            <b>${g.total&&g.total.count<g.rows.length?'已入库小计 · ':''}${summary(g.total)}</b>${breakdown(g.total)}
            ${g.rows.map(r=>`<p class="note">${product(r.account)} · ${e(r.accountName||'广告账户')} · ${e(raw(r.account))}${r.stats?(data.days?' · 有记录 '+r.stats.covered+' 天':' · '+dateTime(r.stats.at)):''}<br>${summary(r.stats)}</p>`).join('')}</section>`).join('')}`;
      }catch(err){if(call===serial)result.textContent=err.message}
      finally{if(call===serial)run.disabled=false}
    };
  }
  function configure(){
    const permitted=info.hasPassword&&info.oauth.secure;
    const available=['ad','local'].filter(k=>!info.oauth.fixed[k]);
    const selected=source.platforms.length?source.platforms:[available[0]];
    dialog('连接巨量官方 MCP',`<div class="stack setup ocean-guide">
      <section><div class="between"><h3>1. 登录巨量，选择账户</h3>
        ${link(grant,'前往巨量授权','btn')}</div>
        <p>在「使用方式」中登录商业化账号，勾选获准读取的投放账户。其他公司的账户需要对方授权。仅在巨量官网完成登录和验证。</p>
      </section>
      <section class="setting-line"><h3>2. 粘贴官方客户端配置</h3>
        <p>从授权页复制单个服务的 JSON 配置，或包含凭证的 HTTPS 服务地址。不要填写登录密码、Cookie 或 AdHub 自己的 MCP 令牌。</p>
        ${!permitted?'<div class="hint alert">请先启用工作台登录，并通过 HTTPS 或本机地址访问。</div>':!available.length?
          '<div class="hint alert">两个平台都在使用固定令牌，请先核对服务器配置。</div>':`
        <label class="field">巨量 MCP 配置<input type="password" id="ocean-config" autocomplete="off" spellcheck="false" placeholder="粘贴后内容隐藏，验证通过后加密保存"></label>
        <div class="flex wrap">${available.map(k=>`<label class="flex"><input type="checkbox" name="ocean-platform" value="${k}" ${selected.includes(k)?'checked':''}>${channels[k]}</label>`).join('')}</div>
        <p>仅勾选要通过此连接同步的平台。本地推需检测到对应工具，也可使用桌面助手。验证会读取工具列表，实际数据权限以首次同步为准。</p>`}
      </section>
      ${source.stored?`<section class="setting-line"><h3>当前连接${active?' · '+e(active):''}</h3>
        <p>工作台保存一份巨量 MCP 配置。重新连接后将替换原配置，未勾选的平台恢复原有接入方式。</p>
        ${btn('manage-ocean-remove','断开此连接',null,'link')}</section>`:''}
      <div class="d-actions">${btn('close','取消')}${permitted&&available.length?btn('manage-ocean-save',source.stored?'验证并替换':'验证并连接','Link2','btn primary'):''}</div></div>`,'wide');
    const input=$('#ocean-config');
    if(input)modal.addEventListener('close',()=>{input.value='';input.remove()},{once:true});
  }
  async function act(b){
    const op=b.dataset.act.slice('manage-ocean-'.length);
    if(op.startsWith('hook-'))return hooks.act(b,op.slice(5));
    if(op==='login')return loginDialog(b.dataset.login||'');
    if(op==='save-login'||op==='remove-login')return saveLogin(b,op==='remove-login');
    if(op==='clear-login')return dialog('移除登录账号备注',`<p>移除此备注和它的登录关联。广告账户、授权、报表和定时整理均保留。助手若仍开启备注同步，下次可能再次显示。</p>
      <div class="d-actions">${btn('close','取消')}${btn('manage-ocean-remove-login','确认移除',null,'btn primary','data-login="'+e(b.dataset.login)+'"')}</div>`);
    if(op==='desktop')return desktop();
    if(op==='stats')return statistics();
    if(op==='placement')return placement(b.dataset);
    if(op==='differences')return differences(b.dataset.account,b.dataset.tab);
    if(op==='retry-details'){
      await api('desktop/link',{op:'retry-details',account:b.dataset.account});
      await refresh(true);return toast('已解除等待，下次整理会优先重试并核对相关日报');
    }
    if(op==='rescan')return dialog('重新核对历史',`<p>下次整理将重新核对${product(b.dataset.account)}账户 ${e(raw(b.dataset.account))} ${b.dataset.account.startsWith('ad:')?'已知历史范围的项目日报，重新检查此前两张报表均为空的日期':'最近 749 个已结束日的项目日报'}，并检查缺失的分时和素材关联。已有日报与人工更正会保留。</p>
      <div class="d-actions">${btn('close','取消')}${btn('manage-ocean-confirm-rescan','重新核对',null,'btn primary','data-account="'+e(b.dataset.account)+'"')}</div>`);
    if(op==='confirm-rescan'){
      await api('desktop/link',{op:b.dataset.account.startsWith('ad:')?'rescan-ad':'rescan',account:b.dataset.account});
      modal.close();await refresh(true);return toast('下次整理时重新核对历史');
    }
    if(op==='revoke')return dialog('撤销配对',`<p>停止账户 ${product(b.dataset.account)+' '+e(raw(b.dataset.account))} 的桌面日报上传，已有数据仍会保留。</p>
      <div class="d-actions">${btn('close','取消')}${btn('manage-ocean-confirm-revoke','撤销配对',null,'btn primary','data-account="'+e(b.dataset.account)+'"')}</div>`);
    if(op==='confirm-revoke'){
      await api('desktop/link',{op:'revoke',account:b.dataset.account});
      modal.close();await refresh(true);return toast('已撤销配对');
    }
    if(op==='open')return configure();
    if(op==='remove')return dialog('断开巨量 MCP',`<p>只移除工作台中的连接配置，已有报表保留。若另有 OAuth 授权，后续同步会使用该授权。撤销平台权限请到巨量官网操作。</p>
      <div class="d-actions">${btn('close','取消')}${btn('manage-ocean-disconnect','确认断开',null,'btn primary')}</div>`);
    const payload={op:op==='save'?'connect':op};
    if(op==='save'){
      payload.platforms=Array.from(modal.querySelectorAll('[name=ocean-platform]:checked'),el=>el.value);
      payload.config=$('#ocean-config').value.trim();
      if(!payload.platforms.length||!payload.config)throw Error('请填写官方配置并选择平台');
      $('#ocean-config').value='';
    }
    const label=b.innerHTML;
    b.disabled=true;b.dataset.pending='true';b.textContent='处理中…';
    try{
      const result=await api('ocean-mcp',payload);
      const showNext=b.isConnected&&modal.open;
      if(showNext)modal.close();
      await refresh(true);
      if(op!=='save'||!showNext||modal.open)return toast(op==='disconnect'?'已断开巨量 MCP':'已验证报表工具');
      dialog('巨量 MCP 已连接',`<div class="stack"><p>已识别 ${result.platforms.map(k=>channels[k]).join('、')} 的报表工具。请先同步一天，核对消耗和转化。</p>
        <p class="note">${result.supports.accounts?'在「账户管理」点击「读取授权账户」，选择投放账户。':'未开放账户列表工具，请在账户管理手动添加投放账户 ID。'}</p>
        <div class="d-actions">${btn('close','稍后')}${btn('manage-accounts','前往账户管理','ArrowRight','btn primary')}</div></div>`);
    }catch(err){
      if(!modal.open)await refresh(true).catch(()=>{});
      throw err;
    }finally{b.disabled=false;delete b.dataset.pending;b.innerHTML=label}
  }
  return {cards,act};
}
