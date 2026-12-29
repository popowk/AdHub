import {$,e,btn,badge,icon,channels,dateTime} from './view.js';

const grant='https://open.oceanengine.com/mcp?app_id=1841425772187712';
const download='https://github.com/popowk/AdHub/releases/download/v0.6.4/AdHub-Desktop-0.6.4-';
const link=(url,text,css='link')=>`<a class="${css}" href="${url}" target="_blank" rel="noopener noreferrer">${text} ${icon('ArrowUpRight')}</a>`;

export function connections({info,dialog,modal,api,refresh,copy,toast}){
  const source=info.oceanMcp;
  const active=source.platforms.map(k=>channels[k]).join('、');
  function preview(p){
    if(!p)return '';
    const line=(title,v)=>v?`<p class="note">${title} · 消耗 ¥${(v.cents/100).toFixed(2)} · 展示 ${v.impressions} · 点击 ${v.clicks} · ${e(p.metric)} ${v.conversions}</p>`:'';
    return `<div class="hint">今日预览 · ${dateTime(p.at)} · 暂估，项目与视频请分开看${line('项目',p.project)}${line('视频',p.video)}</div>`;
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
        ${location.origin==='https://ad.tmd.pet'?`<p class="note">直接调用本机 Chrome，按商家选择多个广告账户，整理后自动关闭专用窗口。首次运行请登录并确认配对。可设每小时整理，勾选「今日预览」后在这里查看当日汇总。</p>
        <div class="tools wrap">${link(download.replace('Desktop','Runner')+'darwin-arm64.zip','Mac 轻量版','btn')}${link(download.replace('Desktop','Runner')+'win32-x64.exe','Windows EXE','btn')}</div>`:'<p class="note">在桌面助手开启本地推自动整理，每天读取标准投放的项目和视频日报。</p>'}
        ${location.origin==='https://ad.tmd.pet'?`<p class="note">${link('https://github.com/popowk/AdHub/releases/download/v0.6.4/AdHub-Chrome-0.6.4.zip','下载 Chrome 扩展')} · 解压后在 chrome://extensions 开启开发者模式，加载已解压的扩展。在本地推账户页点击配对，同一账户与桌面版二选一。</p>`:''}
        <div class="tools wrap">${link('https://business.oceanengine.com/login?appKey=10168','打开本地推','btn')}${btn('manage-ocean-desktop','下载助手','Download')}${btn('manage-ocean-origin','复制工作台地址','Copy','link')}</div>
      </section>
    </div>${info.desktopLinks?.length?`<section class="panel pad stack"><h2>本地推自动整理</h2>
      ${[...groups].map(([id,items])=>`<h3>${id?e(items[0].merchantName)+' · '+e(id):'未标注商家'} · ${items.length} 个广告账户</h3>${items.map(t=>`<div class="between wrap setting-line"><div><b>${e(t.accountName||'账户')} · ${e(t.account)}</b>
        <p class="note">${e(t.status||'已配对，等待首次同步')}</p>
        <p class="note">${t.last?'上次整理 '+dateTime(t.last)+' · ':''}授权${t.expires<=Date.now()?'已过期':'至 '+dateTime(t.expires)}</p>
        ${preview(t.preview)}
        ${t.logs?.length?`<details><summary>同步日志 · 最近 ${t.logs.length} 次</summary>${t.logs.map(l=>`<p class="note">${dateTime(l.at)} · ${e(l.status)}</p>${l.details.map(d=>`<p class="note">${e(d)}</p>`).join('')}`).join('')}</details>`:''}</div>
        ${btn('manage-ocean-revoke','撤销配对',null,'btn','data-account="'+e(t.account)+'"')}</div>`).join('')}`).join('')}
      </section>`:''}`;
  }
  function desktop(){
    dialog('下载桌面助手',`<div class="stack setup ocean-guide">
      <section><h3>1. 下载并解压</h3>
        <div class="tools wrap">${link(download+'darwin-arm64.zip','Mac · Apple 芯片','btn')}${link(download+'win32-x64.zip','Windows · x64','btn')}</div>
        <p>解压后打开 AdHub。当前版本未进行商业签名或苹果公证。若设备限制运行，可直接在网页版导入文件。</p>
      </section>
      <section class="setting-line"><div class="between"><h3>2. 填写工作台地址</h3>${btn('manage-ocean-origin','复制地址','Copy','link')}</div>
        <pre>${e(location.origin)}</pre>
        <p>先填地址和公司名称，再选择平台。可直接登录巨量本地推。使用系统浏览器导出后，点击「选择已有报表」。公司名称仅用于区分本机登录环境，导入的数据由同一工作台共享。</p>
      </section>
      <section class="setting-line"><h3>3. 开启本地推自动整理</h3>
        <p>点击「开启本地推自动整理」，登录投放账户，核对目标工作台并登录一次。默认每天北京时间 08:00 整理，可在助手中按账户调整时间或间隔。授权仅限该账户上传日报，90 天内有效。</p>
        <p>新版标准投放的项目进入计划复盘并标明「项目」，视频进入素材复盘。两个层级的消耗不能相加。助手沿用巨量登录状态，平台要求验证时再登录。AdHub 网页的 12 小时会话不影响已配对的助手。</p>
        <h3>其他平台或手动补录</h3>
        <p>在官网导出按日 CSV、TSV 或 XLSX。核对目标网址后选择「送到工作台」，在新窗口登录 AdHub，检查平台、账户和层级后确认。也可从助手选择已有报表。</p>
      </section>
      <div class="d-actions">${btn('close','完成')}</div></div>`,'wide');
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
    if(op==='desktop')return desktop();
    if(op==='revoke')return dialog('撤销配对',`<p>停止账户 ${e(b.dataset.account)} 的桌面日报上传，已有数据仍会保留。</p>
      <div class="d-actions">${btn('close','取消')}${btn('manage-ocean-confirm-revoke','撤销配对',null,'btn primary','data-account="'+e(b.dataset.account)+'"')}</div>`);
    if(op==='confirm-revoke'){
      await api('desktop/link',{op:'revoke',account:b.dataset.account});
      modal.close();await refresh(true);return toast('已撤销配对');
    }
    if(op==='origin')return copy(location.origin);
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
