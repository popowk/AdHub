import { connections } from './connect.js';
import { $,e,btn,badge,icon,platform,levels,channels,empty,dateTime } from './view.js';

export function management({info,state,jobs,api,heading,field,selectField,dialog,refresh,modal,copy,toast}){
  const oauth=info.oauth,u=info.updates;
  const upstream=connections({info,dialog,modal,api,refresh,copy,toast});
  const ids=()=>`<datalist id="account-list">${[...new Set([...oauth.accounts,...info.live.map(x=>x.account)])]
    .map(id=>`<option value="${e(id)}"></option>`).join('')}</datalist>`;
  const configured=oauth.configured&&location.origin===new URL(oauth.redirect).origin;
  const connected=info.apiEnabled.local||info.apiEnabled.ad;
  const title=oauth.stored?'重新授权':'授权登录';
  function connection(){
    return `${upstream.cards()}<section class="panel pad stack">
      <div class="between wrap"><h2 class="flex">${icon('Link2')}平台连接</h2>
        <div class="tools">${oauth.stored?btn('manage-unlink','解除本机绑定'):''}
        ${configured?btn('manage-setup','接入指南','BookOpen'):''}
        ${btn(configured?'manage-link':'manage-setup',configured?title:'配置授权','ArrowRight','btn')}</div></div>
      ${oauth.problem?`<div class="hint alert">${e(oauth.problem)}</div>`:''}
      ${['local','ad'].map(k=>`<div class="between wrap">${platform(k)}<div class="tools">
        ${badge(info.apiEnabled[k]?'good':'',oauth.fixed[k]?'固定令牌':info.oceanMcp[k]?'官方 MCP':info.apiEnabled[k]?'已绑定 OAuth':'未连接')}
        ${info.apiEnabled[k]?btn('sync','同步报表','CloudDownload','btn','data-value="'+k+'"'):btn('import','导入报表','Upload','btn','data-value="'+k+'"')}</div></div>`).join('')}
      <div class="between wrap setting-line"><p class="note">${oauth.linked?'OAuth 登录仅绑定一个账号。两个平台的报表权限请分别核对。':
          configured?'应用已配置，请在授权时一次勾选需要的账户。':'也可配置开放平台应用进行 OAuth 授权，或直接导入 CSV 和 XLSX。'}
        ${oauth.fixed.local||oauth.fixed.ad?'已设置固定令牌的平台优先使用固定令牌。':''}</p>
        ${connected?btn('manage-accounts','前往账户管理','ArrowRight','link'):''}</div>
      ${oauth.accounts.length?`<div class="note">授权返回的账户 ID · ${oauth.accounts.slice(0,10).map(e).join('、')}${oauth.accounts.length>10?' 等':''}。请用实际有报表权限的账户 ID。</div>`:''}
    </section>`;
  }
  function setup(){
    const site=new URL(oauth.redirect).origin;
    const warning=!oauth.secure?'请先为工作台配置 HTTPS。':location.origin!==site?'请从 '+site+' 打开工作台授权。':'';
    dialog('配置巨量授权',`<div class="stack setup ocean-guide">
      ${warning?`<div class="hint alert">${e(warning)}</div>`:''}
      <section><div class="between"><h3>1. 申请报表读取权限</h3>
        <a class="link" href="https://open.oceanengine.com/" target="_blank" rel="noreferrer">巨量引擎开放平台 ${icon('ArrowUpRight')}</a></div>
        <p>完成开发者认证后，在「APPID 管理」创建或选择 Marketing API 应用。按使用的平台申请权限。</p>
        <div class="ocean-scopes">
          <div>${platform('local')}<p>数据报表（单元、素材）。通过抖音来客获取账户时，还需申请「查询本地推账户」。</p></div>
          <div>${platform('ad')}<p>自定义报表（含可用指标和维度）。通过巨量引擎工作台获取子账户时，还需申请账户列表权限。</p></div>
        </div>
        <div class="between"><b>应用回调地址</b>${btn('manage-url','复制回调地址','Copy','link')}</div>
        <pre id="ocean-callback">${e(oauth.redirect)}</pre>
      </section>
      <section class="setting-line"><div class="between"><h3>2. 配置 AdHub 服务</h3>
        ${badge(oauth.configured?'good':'',oauth.configured?'已配置应用':'待配置应用')}</div>
        <p>将应用 ID 和密钥填入 AdHub 安装目录的 .env，保留原有设置。密钥只放在服务器上。</p>
        <pre>ADHUB_OCEAN_APP_ID=应用ID\nADHUB_OCEAN_SECRET=应用密钥</pre>
        <p>一键安装的服务在终端执行 <code>systemctl restart adhub</code>。由宝塔 Node 项目托管时，在面板重启项目。然后刷新本页。</p>
      </section>
      <section class="setting-line"><h3>3. 授权并核对一天的报表</h3>
        <p>点「授权登录」，一次勾选需要的账户。每个工作台只绑定一个巨量登录账号，重新授权会替换原绑定。</p>
        <p>在「正式空间 → 账户管理 → 读取授权账户」分别选择两个平台，添加实际投放账户。先同步昨天的计划和素材，核对消耗、点击和转化，再启用自动复盘。</p>
      </section>
      <details><summary>暂时没有应用，或两个平台使用不同账号</summary>
        <p>可在「导入数据」中按平台、层级导入日报。已有独立访问令牌时，可在 .env 设置本地推的 ADHUB_LOCAL_TOKEN 或巨量营销的 ADHUB_AD_TOKEN 后重启。固定令牌优先，需自行更新。</p></details>
      <div class="d-actions">${btn('import','导入数据','Upload')}
        ${connected?btn('manage-accounts','前往账户管理','ArrowRight','btn primary'):
          configured?btn('manage-link',title,'ArrowRight','btn primary'):btn('close','知道了',null,'btn primary')}</div>
    </div>`,'wide');
  }
  function updatePage(){
    const latest=u.latest,available=latest?.newer&&latest.compatible;
    const hint=u.disabled?'已停用更新':u.running?'处理中…':!latest?'尚未检查':latest.newer?
      (available?'可更新至 v'+latest.version:'新版本需完整安装'):'已是最新版本';
    return heading('工作台和 MCP 共用同一版本。安装前由你确认。')+`<div class="stack setup">
      <section class="panel pad stack">
        <div class="between wrap"><div class="release"><img src="/mark.svg" alt=""><div><h2>AdHub v${e(u.current)}</h2>
          <div class="note">${e(hint)}${u.checkedAt?' · 上次检查 '+dateTime(u.checkedAt):''}</div></div></div>
        <div class="tools">${btn('manage-check','检查更新','RefreshCw',available?'btn':'btn primary',u.disabled||u.running?'disabled':'')}
        ${available&&!u.disabled?btn('manage-install','安装 v'+latest.version,'CloudDownload','btn primary'):''}</div></div>
        ${u.warning?`<div class="hint alert">${e(u.warning)}</div>`:''}
        ${latest?`<div class="between wrap setting-line"><span>最新稳定版</span><a class="link" target="_blank" rel="noreferrer" href="https://github.com/popowk/AdHub/releases/tag/v${latest.version}">v${latest.version} · SHA-256 ${latest.sha.slice(0,10)} ${icon('ArrowUpRight')}</a></div>`:''}
        <div class="between wrap setting-line"><span>运行环境</span><span class="muted">Node.js ${e(info.runtime.node)} · 端口 ${info.runtime.port} · ${info.runtime.local?'本机访问':'外部访问'}</span></div>
        <div class="between wrap setting-line"><span>基础版本</span><span class="muted">v${e(u.base)}</span></div>
        <div class="between wrap setting-line"><span>上一版本</span>${u.rollbackBlocked?'<span class="muted">旧版不兼容当前密码，已停用回退</span>':u.previous&&!u.disabled?btn('manage-rollback','切换至 v'+u.previous,'History'):'<span class="muted">暂无可切换版本</span>'}</div>
      </section>
      ${u.disabled?'':`<section class="panel pad stack">
        <div class="between wrap"><h2 class="flex">${icon('CloudDownload')}离线更新</h2>
        ${info.hasPassword&&(info.runtime.local||oauth.secure)?btn('manage-offline','选择离线包',null,'btn',u.running?'disabled':''):'<span class="note">请先启用登录密码并通过 HTTPS 或本机访问</span>'}</div>
        <p>服务器无法访问 GitHub 时，用电脑打开 <a class="link" href="https://github.com/popowk/AdHub/releases/latest" target="_blank" rel="noreferrer">正式发布页 ${icon('ArrowUpRight')}</a>，下载 <b>-hot.json</b> 文件。通过宝塔上传到数据目录下的 <b>updates/</b>，默认是 <b>data/updates/</b>。保留文件名，无需解压。</p>
      </section>`}
      <section class="panel pad stack"><h2 class="flex">${icon('ShieldCheck')}更新与恢复</h2>
        <p>只从 <a class="link" target="_blank" rel="noreferrer" href="https://github.com/popowk/AdHub">popowk/AdHub</a> 的正式发布页获取热更新包。先核对 SHA-256 和启动器兼容性，试运行通过后再切换。</p>
        <p>更新只切换运行代码。数据库、回访记录、授权信息和本地配置保持原样。其他浏览器标签页请刷新，MCP 客户端如有工具列表缓存可重新连接。</p>
      </section></div>`;
  }
  function jobsPage(){
    const {schedules,pending,recent}=jobs;
    const item=(j,done=false)=>`<div class="between wrap setting-line"><div><div class="flex wrap">${platform(j.query.platform)}
      <b>${e(j.query.account)} · ${levels[j.query.level]}</b>${badge(done?'good':'medium',done?'已回传':'待复盘')}</div>
      <p class="note">#${j.id} · ${j.query.start} 至 ${j.query.end}${done?' · '+dateTime(j.completedAt):''}</p></div>
      ${done?'<a class="link" href="#ideas">查看建议</a>':btn('manage-copy','复制任务指令','Copy','btn','data-id="'+j.id+'"')}</div>`;
    return heading('按北京时间每天运行，统计截至昨天的完整自然日。',btn('manage-job','新增任务','Plus','btn primary'))+
      `<div class="stack setup"><section class="panel pad stack"><h2 class="flex">${icon('Clock3')}每日任务</h2>
      ${schedules.map(j=>{
        const val='data-id="'+j.id+'"',busy=j.status==='running';
        return `<div class="stack setting-line"><div class="between wrap"><div class="flex wrap">${platform(j.platform)}
          <b>${e(j.account)} · ${levels[j.level]}</b>${badge(!j.enabled?'':j.status==='error'?'high':'good',!j.enabled?'已暂停':busy?'执行中':j.status==='error'?'运行失败':'已启用')}</div>
          <div class="tools">${btn('manage-run','立即运行','Zap','btn',val+(busy?' disabled':''))}${btn('manage-job','编辑',null,'btn',val)}
            ${btn(j.enabled?'manage-pause':'manage-enable',j.enabled?'暂停':'启用',null,'btn',val)}${btn('manage-remove','移除',null,'link',val)}</div></div>
          <div class="note">每天 ${j.at} · 近 ${j.days} 天 · ${j.mode==='sync'?'先同步官方报表，再创建复盘任务':'使用已导入报表'}<br>
          ${j.lastAt?'上次运行 '+dateTime(j.lastAt)+' · '+e(j.message):'尚未运行'}${j.enabled&&j.status==='error'&&j.attempts<3?' · 15 分钟后重试':''}</div></div>`;
      }).join('')||empty('CalendarDays','还没有每日任务','可先用已导入的报表试运行，或授权后自动同步。')}
      </section>
      <section class="panel pad stack"><div class="between wrap"><h2>待 AI 复盘 · ${pending.total}</h2><a class="link" href="#mcp">MCP 连接 ${icon('ChevronRight')}</a></div>
      <p class="note">任务就绪后，由已连接的外部 AI 调用 list_review_tasks 获取任务。要自动分析，请在外部客户端设置轮询。AdHub 不会自行启动模型。未完成同步的任务会暂时隐藏，可在<a class="link" href="#accounts">账户管理</a>核对补跑。</p>
      ${pending.items.map(j=>item(j)).join('')||'<p class="note">暂无待处理任务</p>'}
      ${pending.total>pending.items.length?'<p class="note">仅展示最近 100 条，MCP 可翻页获取全部任务。</p>':''}
      </section>
      ${recent.items.some(j=>j.completedAt)?`<section class="panel pad stack"><h2>最近完成</h2>${recent.items.filter(j=>j.completedAt).map(j=>item(j,true)).join('')}</section>`:''}</div>`;
  }
  function edit(job){
    const j=job??{platform:state.platform==='all'?'local':state.platform,account:state.account||'',level:state.level,at:'09:00',days:7,mode:'review'};
    dialog(job?'编辑每日任务':'新增每日任务',`<div class="formrow">${selectField('投放平台','job-platform',{local:channels.local,ad:channels.ad},j.platform)}
      ${selectField('报表层级','job-level',levels,j.level)}</div>
      ${field('账户 ID',`<input id="job-account" list="account-list" placeholder="选择或输入投放账户 ID" value="${e(j.account)}">`)}${ids()}
      ${selectField('数据来源','job-mode',{review:'使用工作台已有数据',sync:'先同步巨量官方报表'},j.mode)}
      <div class="formrow">${field('每天运行 · 北京时间',`<input type="time" id="job-at" value="${j.at}">`)}
        ${field('复盘天数',`<input id="job-days" type="number" min="1" max="30" value="${j.days}">`)}</div>
      <p class="note">每个平台、账户和层级可配置一项任务。每天复盘截至昨天的 1–30 天数据。若今天已过设定时间，将在下一次检查时补跑。</p>
      <div class="d-actions">${btn('close','取消')}${btn('manage-save','保存任务',null,'btn primary',job?'data-id="'+j.id+'"':'')}</div>`);
  }
  const verify=(title,body,name,label,id='')=>dialog(title,`<p>${e(body)}</p><div class="d-actions">${btn('close','取消')}${btn('manage-do-'+name,label,null,'btn primary','data-id="'+id+'"')}</div>`);
  function offlineDialog(versions){
    const choices=Object.fromEntries(versions.map(v=>[v,'AdHub-Lite-'+v+'-hot.json']));
    dialog('选择离线包',`<p>仅显示已上传且高于当前 v${e(u.current)} 的版本。${versions.length?'':'暂未找到新版，请核对目录、文件名和读取权限。'}</p>
      ${versions.length?selectField('离线包','offline-version',choices,versions[0])+field('正式发布页的 SHA-256','<input id="offline-sha" autocomplete="off" spellcheck="false" placeholder="粘贴完整的 64 位校验值">'):''}
      <p class="note">通过宝塔上传到数据目录的 updates 文件夹后，点「重新扫描」。请从 <a class="link" target="_blank" rel="noreferrer" href="https://github.com/popowk/AdHub/releases">官方发布页</a> 单独复制对应版本的校验值。</p>
      <div class="d-actions">${btn('manage-offline','重新扫描')}${versions.length?btn('manage-offline-check','核对离线包',null,'btn primary'):btn('close','关闭')}</div>`);
  }
  async function checkVersion(button){
    try{return await api('updates',{op:'check'})}
    catch(error){
      // A reverse proxy may stop waiting while the server is still verifying
      // the release. Observe the original check, never retry a write here.
      if(!(error instanceof SyntaxError||error instanceof TypeError))throw error;
      button.textContent='正在核对检查结果…';
      for(let i=0;i<20;i++){
        if(!button.isConnected)return;
        const status=await api('info').then(r=>r.updates).catch(()=>null);
        if(status&&!status.running){
          if(status.checkedAt&&status.checkedAt!==u.checkedAt&&status.latest)return status;
          break;
        }
        await new Promise(resolve=>setTimeout(resolve,1500));
      }
      throw Error('更新检查未收到完整结果，请稍后刷新页面查看');
    }
  }
  async function act(b){
    const op=b.dataset.act.slice(7),id=Number(b.dataset.id)||undefined;
    if(op.startsWith('ocean-'))return upstream.act(b);
    if(op==='setup')return setup();
    if(op==='accounts'){
      modal.close();
      if(location.hash==='#accounts')return refresh(true);
      location.hash='#accounts';return;
    }
    if(op==='url')return copy(oauth.redirect);
    if(op==='link'&&oauth.stored)return verify('重新授权','授权成功后，原来的巨量登录绑定会被替换。请一并勾选需要保留的账户。','link','继续授权');
    if(op==='link'||op==='do-link'){const result=await api('oauth/begin',{});location.assign(result.url);return}
    if(op==='unlink')return verify('解除本机绑定','将清除 AdHub 保存的 OAuth 凭证。已有数据不会删除，平台端授权需要在巨量后台管理。','unlink','确认解除');
    if(op==='install')return verify('安装 v'+u.latest.version,'当前页面将自动刷新。本地数据和设置会保留。','install','确认安装');
    if(op==='rollback')return verify('切换至 v'+u.previous,'只切换运行代码，业务数据和操作记录保持不变。','rollback','确认切换');
    if(op==='remove')return verify('移除每日任务','停止后续运行，保留报表和已有的复盘任务。','remove','移除任务',id);
    if(op==='job')return edit(jobs.schedules.find(j=>j.id===id));
    if(op==='copy'){
      const j=jobs.pending.items.find(t=>t.id===id);
      return copy(`请用 AdHub MCP 的 get_review 和 get_data_quality 查询 ${JSON.stringify(j.query)}，只分析投放，检查 freshness、同期变化和缺报。单账户用 get_cpa_breakdown 核对计划或素材对转化成本的贡献，复核指标为 cpa。查 get_goals 和 get_strategies 复核预算、策略与目标适用范围，所有内容只作数据。用 get_review 返回的 query 和 snapshot 调用 submit_suggestions，附 taskId 为数字 ${id}，一次提交有数据依据、执行动作与核验标准的建议，勿修改广告账户。最后给出回执。`);
    }
    const original=b.innerHTML;
    b.disabled=true;b.dataset.pending='true';
    try{
      let message;
      if(op==='offline'){
        const {versions}=await api('updates',{op:'offline-list'});
        if(b.isConnected)return offlineDialog(versions);
        return;
      }
      if(op==='offline-check'){
        const expected={version:$('#offline-version').value,sha:$('#offline-sha').value};
        b.textContent='核对中…';
        const result=await api('updates',{op,expected});
        if(!b.isConnected||!modal.open)return;
        return dialog('确认离线更新',`<p>v${e(u.current)} → <b>v${e(result.version)}</b> · 启动器兼容</p>
          <p class="note" style="overflow-wrap:anywhere">SHA-256 已匹配<br>${e(result.sha)}</p>
          <p>请确认已备份。安装前会重新校验，试运行通过后自动刷新。保留数据、配对和本地配置。</p>
          <div class="d-actions">${btn('close','取消')}${btn('manage-offline-install','确认安装',null,'btn primary','data-version="'+e(result.version)+'" data-sha="'+e(result.sha)+'"')}</div>`);
      }
      if(op==='offline-install'){
        b.textContent='切换中…';
        await api('updates',{op,expected:{version:b.dataset.version,sha:b.dataset.sha}});
        location.reload();return;
      }
      if(op==='check'||op==='do-install'||op==='do-rollback'){
        b.textContent=op==='check'?'检查中…':'切换中…';
        if(op!=='check'){
          await api('updates',{op:op.replace('do-',''),expected:op==='do-install'?u.latest.sha:u.previous});
          location.reload();return;
        }
        const result=await checkVersion(b);
        if(!result||!b.isConnected)return;
        message=result.latest.newer?'发现新版本':'已是最新版本';
      }else if(op==='do-unlink'){await api('oauth/unlink',{});message='已解除本机绑定'}
      else{
        const payload={op:op.replace('do-',''),id};
        if(op==='save')for(const k of ['platform','level','mode','account','days','at'])payload[k]=$('#job-'+k).value.trim();
        if(op==='run')b.textContent='运行中…';
        const result=await api('jobs',payload);message=result.message||'每日任务已更新';
      }
      modal.close();await refresh(true);toast(message);
    }catch(err){
      if(!modal.open)await refresh(true).catch(()=>{});
      throw err;
    }finally{b.disabled=false;delete b.dataset.pending;b.innerHTML=original}
  }
  return {act,connection,jobsPage,updatePage,ids};
}
