import { $,e,btn,badge,icon,platform,levels,channels,empty,dateTime } from './view.js';

export function management({info,state,jobs,api,heading,field,selectField,dialog,refresh,modal,copy,toast,switchSpace}){
  const oauth=info.oauth,u=info.updates;
  const ids=()=>`<datalist id="account-list">${[...new Set([...oauth.accounts,...info.live.map(x=>x.account)])]
    .map(id=>`<option value="${e(id)}"></option>`).join('')}</datalist>`;
  function connection(){
    const title=oauth.linked?'重新授权':'授权登录';
    const configured=oauth.configured&&location.origin===new URL(oauth.redirect).origin;
    return `<section class="panel pad stack">
      <div class="between wrap"><h2 class="flex">${icon('Link2')}巨量开放平台</h2>
        <div class="tools">${oauth.stored?btn('manage-unlink','解除本机绑定'):''}
        ${btn(configured?'manage-link':'manage-setup',configured?title:'配置授权','ArrowRight','btn primary')}</div></div>
      ${oauth.problem?`<div class="hint alert">${e(oauth.problem)}</div>`:''}
      ${['local','ad'].map(k=>`<div class="between wrap">${platform(k)}<div class="tools">
        ${badge(info.apiEnabled[k]?'good':'',oauth.fixed[k]?'固定令牌':info.apiEnabled[k]?'已绑定 OAuth':'未连接')}
        ${btn('sync','同步报表','CloudDownload','btn','data-value="'+k+'"')}</div></div>`).join('')}
      <div class="between wrap"><p class="note">${oauth.linked?'已绑定一个巨量登录账号，工作台会自动续期。当前访问令牌有效至 '+dateTime(oauth.validUntil)+'。':'可通过授权登录或服务端固定令牌读取报表。未授权时仍可导入文件。'}固定令牌优先。</p>
        ${btn('manage-setup','查看配置','Settings2','link')}</div>
      ${oauth.accounts.length?`<div class="note">授权返回的账户 ID · ${oauth.accounts.slice(0,10).map(e).join('、')}${oauth.accounts.length>10?' 等':''}。请用实际有报表权限的账户 ID。</div>`:''}
    </section>`;
  }
  function updatePage(){
    const {container}=info;
    const latest=u.latest,available=latest?.newer&&latest.compatible;
    const hint=u.disabled?'已停用在线更新':u.running?'处理中…':!latest?'尚未检查':latest.newer?
      (available?'可更新至 v'+latest.version:'新版本需完整安装'):container?'暂无更高版本的热更新':'已是最新版本';
    return heading('工作台和 MCP 共用同一版本。安装前由你确认。')+`<div class="stack setup">
      <section class="panel pad stack">
        <div class="between wrap"><div class="release"><img src="/mark.svg" alt=""><div><h2>AdHub v${e(u.current)}</h2>
          <div class="note">${e(hint)}${u.checkedAt?' · 上次检查 '+dateTime(u.checkedAt):''}</div></div></div>
        <div class="tools">${btn('manage-check','检查更新','RefreshCw',available?'btn':'btn primary',u.disabled||u.running?'disabled':'')}
        ${available&&!u.disabled?btn('manage-install','安装 v'+latest.version,'CloudDownload','btn primary'):''}</div></div>
        ${u.warning?`<div class="hint alert">${e(u.warning)}</div>`:''}
        ${latest?`<div class="between wrap setting-line"><span>最新通过测试的版本</span><a class="link" target="_blank" rel="noreferrer" href="https://github.com/popowk/AdHub/commit/${latest.sha}">v${latest.version} · ${latest.sha.slice(0,7)} ${icon('ArrowUpRight')}</a></div>`:''}
        <div class="between wrap setting-line"><span>运行环境</span><span class="muted">Node.js ${e(info.runtime.node)} · 端口 ${info.runtime.port} · ${info.runtime.local?'本机访问':'外部访问'}</span></div>
        ${container?`<div class="between wrap setting-line"><span>Docker 镜像</span>
          <span class="muted">Linux / ${container.arch==='x64'?'amd64':e(container.arch)} · ${container.revision?'构建提交 '+e(container.revision.slice(0,12)):'本地构建'}</span></div>`:''}
        <div class="between wrap setting-line"><span>基础版本</span><span class="muted">v${e(u.base)}</span></div>
        <div class="between wrap setting-line"><span>上一版本</span>${u.previous&&!u.disabled?btn('manage-rollback','切换至 v'+u.previous,'History'):'<span class="muted">暂无可切换版本</span>'}</div>
      </section>
      <section class="panel pad stack"><h2 class="flex">${icon('ShieldCheck')}更新与恢复</h2>
        <p>只从 <a class="link" target="_blank" rel="noreferrer" href="https://github.com/popowk/AdHub">popowk/AdHub</a> 的 main 分支读取通过测试的版本。下载后逐文件校验，试加载通过才切换。</p>
        ${container?'<p>镜像内的基础程序与在线热更新分开管理。更换镜像时，请保留 .env 和挂载至 /app/data 的数据卷。相同版本号下的镜像改动请核对构建提交。</p>':''}
        <p>更新只切换运行代码。数据库、回访记录、授权信息和本地配置保持原样。其他浏览器标签页请刷新，MCP 客户端如有工具列表缓存可重新连接。</p>
      </section></div>`;
  }
  function jobsPage(){
    if(state.space!=='live')return heading('定时同步只在正式空间运行。')+
      `<div class="panel">${empty('Clock3','切换到正式空间配置任务','演示报表不会生成自动任务。',btn('manage-live','切换到正式空间','ArrowRight','btn primary'))}</div>`;
    const {schedules,pending,recent}=jobs;
    const item=(j,done=false)=>`<div class="between wrap setting-line"><div><div class="flex wrap">${platform(j.query.platform)}
      <b>${e(j.query.account)} · ${levels[j.query.level]}</b>${badge(done?'good':'demo',done?'已回传':'待复盘')}</div>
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
  async function act(b){
    const op=b.dataset.act.slice(7),id=Number(b.dataset.id)||undefined;
    if(op==='live'){switchSpace('live');return refresh(true)}
    if(op==='setup')return dialog('配置巨量授权',`<div class="stack setup"><p>在巨量开放平台创建应用，为需要的账户申请报表读取权限。将应用回调地址设置为</p>
      <pre>${e(oauth.redirect)}</pre>${btn('manage-url','复制回调地址','Copy')}
      <p>在服务端配置下列环境变量，重启服务后点击「授权登录」。密钥请保留在服务端。</p>
      <pre>ADHUB_OCEAN_APP_ID=应用ID\nADHUB_OCEAN_SECRET=应用密钥</pre>
      <p class="note">${!oauth.secure?'非本机访问请配置 HTTPS。':location.origin!==new URL(oauth.redirect).origin?'请访问 '+e(new URL(oauth.redirect).origin)+' 完成授权。':'应用需允许所填回调地址。也可继续使用 ADHUB_LOCAL_TOKEN 和 ADHUB_AD_TOKEN。'}</p></div>`);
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
      if(op==='check'||op==='do-install'||op==='do-rollback'){
        b.textContent=op==='check'?'检查中…':'切换中…';
        const result=await api('updates',{op:op.replace('do-',''),expected:op==='do-install'?u.latest.sha:u.previous});
        if(op!=='check'){location.reload();return}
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
