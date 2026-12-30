import {$,e,btn,badge,dateTime,shift} from './view.js';

const names={feishu:'飞书',dingtalk:'钉钉',wecom:'企业微信'};
const hosts={feishu:'open.feishu.cn',dingtalk:'oapi.dingtalk.com',wecom:'qyapi.weixin.qq.com'};
const button=(action,label,item,css='btn')=>btn('manage-ocean-hook-'+action,label,null,css,
  item?'data-kind="'+item.kind+'" data-rev="'+(item.rev||'')+'"':'');
const mode=item=>item.enabled?badge('good','报错已启用'):badge('',item.configured?'报错已暂停':'未配置');

export function hookPanel({info,dialog,modal,api,refresh,toast}){
  const items=info.webhooks||[],allowed=info.hasPassword&&info.oauth.secure;
  const on=items.filter(c=>c.enabled||c.daily?.enabled);
  function card(){
    if(!items.length)return '';
    const pending=on.filter(c=>c.next||c.daily?.enabled&&c.report?.problem);
    return `<section class="panel pad between wrap hook-panel"><div>
      <div class="flex wrap"><h2>报错通知与投放日报</h2>${pending.length?badge('high',pending.length+' 个渠道待重试'):on.length?badge('good',on.map(c=>names[c.kind]).join('、')):badge('','未启用')}</div>
      <p class="note">${allowed?'用飞书、钉钉或企业微信接收报错提醒和昨日报告，按渠道分别设置。':'请使用已登录的 HTTPS 工作台或本机地址管理 Webhook。'}</p>
    </div>${allowed?button('list','通知设置'):''}</section>`;
  }
  function list(rows=items){
    const receipt=(title,event)=>event?`<p class="note">${title} · ${dateTime(event.at)} · <span class="${event.problem?'rp-warning':''}">${e(event.problem||'发送成功')}</span></p>`:'';
    dialog('通知设置',`<div class="stack hook-form">
      <p class="note">报错提醒覆盖全部主体，日报只发勾选的账户。两项可独立开启。发送测试只向已保存的机器人发一条测试消息。</p>
      ${rows.map(item=>`<section class="setting-line">
        <div class="between wrap"><div class="flex wrap"><b>${names[item.kind]}</b>${mode(item)}${item.daily?.enabled?badge('good','日报 '+item.daily.time):''}</div>
          <div class="tools wrap">${item.configured?button('test','发送测试',item,'link'):''}${button('schedule',item.configured?'投放日报':'预览日报',item)}${button('edit',item.configured?'编辑':'配置',item)}</div></div>
        ${receipt('上次测试',item.test)}${receipt('上次报错提醒',item.last)}${dailyInfo(item)}
        ${item.next?`<p class="note">若问题仍存在，最早在 ${dateTime(item.next)} 重试。</p>`:''}
      </section>`).join('')}
      <p class="note">机器人如有关键词限制，请添加 AdHub。相同问题持续期间合并提醒，正常补采不会触发。</p>
      <div class="d-actions">${btn('close','完成')}</div></div>`);
  }
  function schedule(item){
    const c=item.daily,selected=new Set((c?.accounts||[]).map(a=>JSON.stringify([a.subject,a.platform,a.account])));
    dialog(names[item.kind]+'投放日报',`<div class="stack hook-form" id="hook-digest">
      ${item.configured?`<div class="between wrap">
        <label class="flex"><input type="checkbox" id="digest-on" ${c?.enabled?'checked':''}>每天发送前一天的投放报告</label>
        <label class="field">北京时间<input id="digest-time" type="time" required value="${e(c?.time||'09:00')}"></label>
      </div>`:'<p class="note">可直接预览。请先返回配置机器人并保存地址，再开启每日发送。</p>'}
      <div class="between wrap"><label class="flex"><input type="checkbox" id="digest-all">全选现有账户</label>
        <span class="note" id="digest-count"></span></div>
      <div class="entity-groups">${info.subjects.map(g=>`<section>
        <label><input type="checkbox" data-group><b>${e(g.name)}</b></label>
        ${g.accounts.map(a=>{
          const k=JSON.stringify([g.id,a.platform,a.account]);
          return `<label><input type="checkbox" name="digest-account" value="${e(k)}" ${selected.has(k)?'checked':''}>
            <span>${a.platform==='ad'?'巨量营销':'本地推'} · ${a.name?e(a.name)+' · ':''}${e(a.account)}</span></label>`;
        }).join('')}</section>`).join('')||'<p class="note">工作台暂无账户</p>'}</div>
      <p class="rp-warning" hidden id="digest-changed">部分原选账户已移除或变更主体，请核对后重新保存。</p>
      <label class="flex"><input type="checkbox" id="digest-names" ${c?.names?'checked':''}>附上主体名称和消耗最高的 3 条计划名称</label>
      <p class="note">群内可见所选账户的尾号、消耗和转化等指标。新增账户需另行勾选。按计划统计，预览只在此处显示。</p>
      ${item.configured?'<p class="note">从下一个发送时间开始。数据未齐最多等 30 分钟，最晚当日 23:59 发出已同步小计。每份日报确认送达后不再重复发送。</p>':''}
      <div class="d-actions">${button('list','返回')}<button type="button" class="btn" id="digest-preview">预览昨日报告</button>
        ${item.configured?button('daily','保存日报设置',item,'btn primary'):''}</div>
      <p id="digest-text" aria-live="polite" hidden></p></div>`);
    const root=$('#hook-digest'),all=$('#digest-all'),preview=$('#digest-preview'),out=$('#digest-text');
    const boxes=Array.from(root.querySelectorAll('[name=digest-account]')),slot=modal.querySelector('.error');
    $('#digest-changed').hidden=boxes.filter(b=>b.checked).length===selected.size;
    let serial=0;
    function update(box,children){
      const n=children.filter(b=>b.checked).length;
      box.checked=n>0&&n===children.length;
      box.indeterminate=n>0&&!box.checked;
      return n;
    }
    function changed(target){
      serial++;out.hidden=slot.hidden=true;
      if(target===all)for(const b of boxes)b.checked=all.checked;
      for(const s of root.querySelectorAll('section')){
        const group=s.querySelector('[data-group]'),children=Array.from(s.querySelectorAll('[name=digest-account]'));
        if(target===group)for(const b of children)b.checked=target.checked;
        update(group,children);
      }
      const n=update(all,boxes);
      $('#digest-count').textContent='已选 '+n+' / '+boxes.length+' 户';
      preview.disabled=!n;
    }
    root.onchange=event=>changed(event.target);
    changed(null);
    preview.onclick=async()=>{
      const id=++serial;
      preview.disabled=true;slot.hidden=out.hidden=true;
      try{
        const result=await api('webhooks',{kind:item.kind,rev:item.rev,op:'preview',daily:choices()});
        if(id!==serial||!root.isConnected||!modal.open)return;
        out.textContent=result.preview.text;
        out.hidden=false;out.scrollIntoView({block:'nearest'});
      }catch(err){
        if(id===serial&&root.isConnected){slot.textContent=err.message;slot.hidden=false}
      }finally{if(id===serial)preview.disabled=false}
    };
  }
  function choices(){
    const accounts=Array.from(modal.querySelectorAll('[name=digest-account]:checked'),b=>{
      const [subject,platform,account]=JSON.parse(b.value);
      return {subject,platform,account};
    });
    return {enabled:!!$('#digest-on')?.checked,time:$('#digest-time')?.value??'09:00',names:$('#digest-names').checked,accounts};
  }
  function dailyInfo(item){
    const {daily,report:r,nextReport}=item;
    if(!daily)return '';
    const lines=[daily.enabled?'投放日报 · 每天 '+daily.time+' · '+daily.accounts.length+' 户':'投放日报已暂停'];
    if(r?.waiting&&r.day===shift(info.today,-1))lines.push('正在等待 '+r.missing+' 户同步，最晚 '+dateTime(r.until)+' 发送');
    else{
      if(r?.at)lines.push(r.day+' 日报 · '+dateTime(r.at)+' · '+(r.problem||('已发送'+(r.missing?'，缺 '+r.missing+' 户':''))));
      if(nextReport)lines.push('下次发送 '+dateTime(nextReport)+'（北京时间）');
    }
    return lines.map(s=>'<p class="note">'+e(s)+'</p>').join('');
  }
  function edit(c){
    dialog(names[c.kind]+'机器人',`<div class="stack hook-form">
      <label class="field">群机器人 Webhook 地址
        <input id="hook-url" type="password" autocomplete="off" spellcheck="false" maxlength="1024" placeholder="${c.configured?'留空保留原地址':'粘贴 '+hosts[c.kind]+' 地址'}"></label>
      ${c.kind==='wecom'?'':`<label class="field">签名密钥（可选）
        <input id="hook-secret" type="password" autocomplete="off" spellcheck="false" maxlength="512" placeholder="${c.signed?'留空保留，换地址时须重新填写':'启用机器人加签时填写'}"></label>
        ${c.signed?'<label class="flex"><input type="checkbox" id="hook-clear">移除原签名密钥</label>':''}`}
      <div class="stack setting-line">
        <label class="flex"><input id="hook-on" type="checkbox" ${c.enabled?'checked':''}>启用报错提醒</label>
        <label class="flex"><input id="hook-recovery" type="checkbox" ${c.recovery!==false?'checked':''}>故障恢复时通知</label>
        <label class="field">助手多久没有上报时提醒
          <select id="hook-idle">${[0,2,4,8,12,26,48].map(n=>`<option value="${n}" ${n===c.idle?'selected':''}>${n?n+' 小时':'关闭'}</option>`).join('')}</select>
        </label>
      </div>
      <p class="note">报错提醒会检查全部主体当前的异常。消息只含平台、账户尾号、问题类型、日期和重试组数。地址与密钥加密保存。保存后可发送测试并单独设置投放日报。重新填写地址会清空原日报订阅。</p>
      <div class="between wrap">${c.configured?button('remove','移除配置',c,'link'):'<span></span>'}
        <div class="d-actions">${button('list','返回')}${button('save','保存设置',c,'btn primary')}</div></div></div>`);
    const fields=Array.from(modal.querySelectorAll('input[type=password]'));
    modal.addEventListener('close',()=>{for(const n of fields)n.value=''},{once:true});
  }
  async function act(b,op){
    if(!allowed)throw Error('请登录后在安全连接下配置通知');
    if(op==='list')return list();
    const item=items.find(r=>r.kind===b.dataset.kind);
    if(!item||(item.rev||'')!==b.dataset.rev)throw Error('通知设置已变化，请重新打开');
    if(op==='edit')return edit(item);
    if(op==='schedule')return schedule(item);
    if(op==='remove')return dialog('移除'+names[item.kind]+'通知',`<p>移除已保存的机器人地址、签名密钥、日报订阅和通知状态。投放数据和同步任务均保留。</p><div class="d-actions">${button('list','取消')}${button('delete','确认移除',item,'btn primary')}</div>`);
    const input={kind:item.kind,rev:item.rev,op:op==='delete'?'remove':op};
    if(op==='daily')input.daily=choices();
    if(op==='save'){
      input.url=$('#hook-url').value.trim();
      input.secret=$('#hook-secret')?.value.trim()||'';
      input.clearSecret=!!$('#hook-clear')?.checked;
      input.enabled=$('#hook-on').checked;
      input.recovery=$('#hook-recovery').checked;
      input.idle=Number($('#hook-idle').value);
      if(!input.url&&!item.configured)throw Error('请填写机器人地址');
    }
    const controls=[...modal.querySelectorAll('.hook-form button,.d-actions button')];
    const label=b.textContent;
    controls.forEach(n=>n.disabled=true);
    b.textContent=op==='test'?'发送中…':'保存中…';
    try{
      const result=await api('webhooks',input);
      await refresh(true);
      if(b.isConnected&&modal.open)list(result.channels);
      toast(result.problem||({test:'测试消息已发送',daily:'日报设置已保存',save:'通知设置已保存',delete:'已移除通知配置'}[op]));
    }finally{controls.forEach(n=>n.disabled=false);b.textContent=label}
  }
  return {card,act};
}
