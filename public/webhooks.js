import {$,e,btn,badge,dateTime} from './view.js';

const names={feishu:'飞书',dingtalk:'钉钉',wecom:'企业微信'};
const hosts={feishu:'open.feishu.cn',dingtalk:'oapi.dingtalk.com',wecom:'qyapi.weixin.qq.com'};
const button=(action,label,item,css='btn')=>btn('manage-ocean-hook-'+action,label,null,css,
  item?'data-kind="'+item.kind+'" data-rev="'+(item.rev||'')+'"':'');
const mode=item=>item.enabled?badge('good','已启用'):badge('',item.configured?'已暂停':'未配置');

export function hookPanel({info,dialog,modal,api,refresh,toast}){
  const items=info.webhooks||[],allowed=info.hasPassword&&info.oauth.secure;
  const on=items.filter(c=>c.enabled);
  function card(){
    if(!items.length)return '';
    const pending=on.filter(c=>c.next);
    return `<section class="panel pad between wrap hook-panel"><div>
      <div class="flex wrap"><h2>报错通知</h2>${pending.length?badge('high',pending.length+' 个渠道待重试'):on.length?badge('good',on.map(c=>names[c.kind]).join('、')):badge('','未启用')}</div>
      <p class="note">${allowed?'同步失败、补采异常和恢复时，通过飞书、钉钉或企业微信提醒。':'请使用已登录的 HTTPS 工作台或本机地址管理 Webhook。'}</p>
    </div>${allowed?button('list','通知设置'):''}</section>`;
  }
  function list(rows=items){
    const receipt=(title,event)=>event?`<p class="note">${title} · ${dateTime(event.at)} · <span class="${event.problem?'rp-warning':''}">${e(event.problem||'发送成功')}</span></p>`:'';
    dialog('报错通知',`<div class="stack hook-form">
      <p class="note">适用于全部主体。各渠道可独立启用。发送测试只会向已保存的机器人发一条测试消息。</p>
      ${rows.map(item=>`<section class="setting-line">
        <div class="between wrap"><div class="flex wrap"><b>${names[item.kind]}</b>${mode(item)}</div>
          <div class="tools wrap">${item.configured?button('test','发送测试',item,'link'):''}${button('edit',item.configured?'编辑':'配置',item)}</div></div>
        ${receipt('上次测试',item.test)}${receipt('上次通知',item.last)}
        ${item.next?`<p class="note">若问题仍存在，最早在 ${dateTime(item.next)} 重试。</p>`:''}
      </section>`).join('')}
      <p class="note">机器人如有关键词限制，请添加 AdHub。相同问题持续期间合并提醒，正常补采不会触发。</p>
      <div class="d-actions">${btn('close','完成')}</div></div>`);
  }
  function edit(c){
    dialog(names[c.kind]+'报错通知',`<div class="stack hook-form">
      <label class="field">群机器人 Webhook 地址
        <input id="hook-url" type="password" autocomplete="off" spellcheck="false" maxlength="1024" placeholder="${c.configured?'留空保留原地址':'粘贴 '+hosts[c.kind]+' 地址'}"></label>
      ${c.kind==='wecom'?'':`<label class="field">签名密钥（可选）
        <input id="hook-secret" type="password" autocomplete="off" spellcheck="false" maxlength="512" placeholder="${c.signed?'留空保留，换地址时须重新填写':'启用机器人加签时填写'}"></label>
        ${c.signed?'<label class="flex"><input type="checkbox" id="hook-clear">移除原签名密钥</label>':''}`}
      <div class="stack setting-line">
        <label class="flex"><input id="hook-on" type="checkbox" ${c.enabled?'checked':''}>启用自动通知</label>
        <label class="flex"><input id="hook-recovery" type="checkbox" ${c.recovery!==false?'checked':''}>故障恢复时通知</label>
        <label class="field">助手多久没有上报时提醒
          <select id="hook-idle">${[0,2,4,8,12,26,48].map(n=>`<option value="${n}" ${n===c.idle?'selected':''}>${n?n+' 小时':'关闭'}</option>`).join('')}</select>
        </label>
      </div>
      <p class="note">启用后会检查全部主体当前的异常。消息只含平台、账户尾号、问题类型、日期和重试组数。地址与密钥加密保存。可先关闭自动通知，保存后发送测试。</p>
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
    if(op==='remove')return dialog('移除'+names[item.kind]+'通知',`<p>移除已保存的机器人地址、签名密钥和通知状态。投放数据和同步任务均保留。</p><div class="d-actions">${button('list','取消')}${button('delete','确认移除',item,'btn primary')}</div>`);
    const input={kind:item.kind,rev:item.rev,op:op==='delete'?'remove':op};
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
      toast(result.problem||({test:'测试消息已发送',save:'通知设置已保存',delete:'已移除通知配置'}[op]));
    }finally{controls.forEach(n=>n.disabled=false);b.textContent=label}
  }
  return {card,act};
}
