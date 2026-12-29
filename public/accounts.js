import {$,e,btn,badge,channels,platform,levels,shift,dateTime,empty,icon} from './view.js';
import {loginCards} from './connect.js';
const axes={hour:'小时',province:'省份',city:'城市'};
const choices={local:channels.local,ad:channels.ad};
const status={success:['good','同步成功'],partial:['medium','部分更新'],error:['high','同步失败'],
  running:['active','同步中'],interrupted:['medium','同步中断']};
const origin={manual:'手动同步',schedule:'自动复盘',retry:'补跑'};
const dimension={daily:'日报',...axes};
const statusChip=k=>badge(...(status[k]||['','状态未知']));
const range=r=>e(r.start)+(r.start===r.end?'':' 至 '+e(r.end));
const checked=selector=>Array.from(document.querySelectorAll(selector+':checked'),el=>el.value);
const box=(name,k,label,on=false)=>`<label class="ac-option"><input type="checkbox" name="${name}" value="${e(k)}" ${on?'checked':''}>${e(label)}</label>`;
const ref=i=>'data-id="'+e(i)+'"';
const signature=r=>r.platform+'/'+r.account;
export function accountCenter({data,info,state,api,dialog,modal,heading,field,selectField,dateFields,selectedDates,refresh,toast}){
  const list=data?.items||[],runs=data?.runs||[],issues=data?.issues||[];
  const desktop=new Map((info.desktopLinks||[]).map(t=>[t.account,t]));
  const paired=r=>desktop.get(r.platform==='ad'?'ad:'+r.account:r.account);
  const profiles=new Map(list.map(r=>[signature(r),r]));
  const openIssues=new Map();
  for(const item of issues){
    const key=signature(item);
    openIssues.set(key,(openIssues.get(key)||0)+1);
  }
  const input=(key,title,val,max)=>field(title,`<input id="ac-${key}" maxlength="${max}" value="${e(val)}">`);
  const identity=r=>{
    const name=paired(r)?.accountName,display=r.alias||name||r.account;
    return `<div class="flex wrap">${platform(r.platform)}<strong>${e(display)}</strong>${display!==r.account?`<small>${e([name&&name!==display?name:'',r.account].filter(Boolean).join(' · '))}</small>`:''}</div>`;
  };
  const who=r=>identity(profiles.get(signature(r))||r);
  const runById=id=>runs.find(r=>String(r.id)===String(id));
  const logAttrs=(scope,tab,offset)=>`data-scope="${e(scope)}" data-tab="${e(tab)}" data-offset="${e(offset)}"`;
  function history({scope='',tab='recent',offset=0}={}){
    const matches=r=>!scope||signature(r)===scope;
    const recent=runs.slice(0,50).filter(matches),pending=issues.filter(matches);
    const failures=tab==='issues',rows=failures?pending:recent;
    const limit=10,last=Math.max(0,Math.ceil(rows.length/limit)-1);
    const page=Math.min(last,Math.floor(Number(offset)/limit)),start=page*limit;
    const attrs=logAttrs(scope,tab,start);
    const control=(k,label)=>btn('ac-log',label,null,k===tab?'on':'',logAttrs(scope,k,0)+' aria-pressed="'+(k===tab)+'"');
    const entries=rows.slice(start,start+limit).map(r=>{
      const run=failures?runById(r.runId):r;
      const title=failures?badge('medium',dimension[r.axis]+'待补齐'):statusChip(r.status);
      const sub=failures?e(r.days)+' 天':`#${e(r.id)} · ${origin[r.origin]} · ${dateTime(r.createdAt)}`;
      return `<article class="ac-log-entry">
        <div class="ac-meta">
          <div class="flex wrap">${title}<small>${sub}</small></div>
          ${scope?'':who(r)}
          <p>${levels[r.level]} · ${range(r)}</p>
          ${failures?`<p class="note">${e(r.message)}</p>`:''}
        </div>
        ${run?btn('ac-detail',run.retryable?'查看并补跑':'查看详情','ChevronRight','link',
          ref(run.id)+' '+attrs+' aria-label="查看同步记录 #'+e(run.id)+' 的详情"'):'<small>请按日期手动同步</small>'}
      </article>`;
    }).join('');
    const nav=(n,label)=>btn('ac-log',label,null,'btn',logAttrs(scope,tab,n*limit)+(n<0||n>last?' disabled':''));
    dialog('同步记录',`${scope&&profiles.has(scope)?`<div class="between wrap">${identity(profiles.get(scope))}${btn('ac-log','全部账户',null,'link',logAttrs('',tab,0))}</div>`:''}
      <div class="between wrap"><div class="seg">${control('recent','最近记录')}${control('issues','待补齐 '+pending.length)}</div>
        <small>${failures?'按账户、层级与维度汇总':'显示最近 50 条 · 北京时间'}</small></div>
      <section class="panel">${entries||empty(failures?'CircleCheck':'History',failures?'当前没有待补齐的数据':'暂无同步记录')}</section>
      ${last?`<div class="between">${nav(page-1,'上一页')}<small>${page+1} / ${last+1}</small>${nav(page+1,'下一页')}</div>`:''}`,'wide ac-log');
  }
  function detail({id,scope,tab,offset}){
    const r=runById(id);
    if(!r)throw Error('记录已变化，请重新打开同步记录');
    const pending=issues.some(item=>String(item.runId)===id);
    const parts=(r.parts||[]).map(p=>`<div class="ac-log-part">
        <div class="flex wrap">${badge(p.status==='success'?'good':'high',dimension[p.axis]+' · '+(p.status==='success'?'成功':'失败'))}
          ${p.rows!=null?`<small>${e(p.rows)} 行</small>`:''}</div>
        ${p.message?`<p class="note">${e(p.message)}</p>`:''}</div>`).join('');
    const links=[origin[r.origin],r.jobId&&'任务 #'+r.jobId,r.parentId&&'原记录 #'+r.parentId].filter(Boolean).join(' · ');
    dialog('同步详情 #'+r.id,`<div class="ac-meta">${who(r)}<p>${levels[r.level]} · ${range(r)}</p>
        <div class="flex wrap">${statusChip(r.status)}<small>${e(links)}</small></div>
        <small>北京时间 ${dateTime(r.createdAt)}${r.finished?' 至 '+dateTime(r.finished):''}</small></div>
      ${r.message?`<p class="hint">${e(r.message)}</p>`:''}
      ${parts?`<section class="panel">${parts}</section>`:''}
      ${r.retryable?'<p class="note">按这条记录的账户、层级和日期补跑失败项。结果会生成新的同步记录。</p>':
        pending?'<p class="hint alert">这条记录还有未补齐的数据。请确认没有其他同步任务正在执行，再核对缺失日期和人工修改，按需手动同步。</p>':''}
      <div class="d-actions">${btn('ac-log','返回记录','ArrowLeft','btn',logAttrs(scope,tab,offset))}
        ${r.retryable?btn('ac-retry','补跑失败项','RefreshCw','btn primary',ref(id)):''}</div>`,'ac-log');
  }
  async function retry(b,id){
    const r=runById(id);
    if(!r?.retryable)throw Error('此记录已不可补跑，请刷新后核对');
    b.textContent='正在补跑…';
    const result=await api('accounts',{op:'retry',id:Number(id)});
    if(modal.open&&b.isConnected)dialog('补跑结果',`<div class="ac-meta">${who(r)}
        <p>${levels[r.level]} · ${range(r)}</p></div>
      <div class="ac-meta" role="status">${statusChip(result.status)}<p>${e(result.message)}</p></div>
      <div class="d-actions">${btn('ac-history','查看同步记录','History','btn','disabled')}${btn('close','完成',null,'btn primary')}</div>`,'ac-log');
    else toast('补跑完成，请查看同步记录');
    await refresh(true);
    const back=modal.querySelector('[data-act=ac-history]');
    if(back)back.disabled=false;
  }
  function card(r,i){
    const labels=r.dimensions.map(k=>axes[k]),t=paired(r);
    const tasks=r.tasks.filter(t=>t.enabled);
    const available=/^\d{1,25}$/.test(r.account);
    return `<article class="ac-row" data-match="${e([channels[r.platform],r.team,r.alias,r.account,t?.accountName,t?.merchantName,t?.loginRemark].join(' ').toLowerCase())}">
      ${available?`<input type="checkbox" aria-label="选择 ${e(r.account)}" name="ac-row" value="${i}">`:'<span></span>'}
      <div class="ac-meta">${identity(r)}
        ${t?`<p class="note">登录账号 · ${e(t.loginRemark||'待关联')}<br>主体 · ${e(t.merchantName||'未标注主体')}</p>`:''}
        <p class="note">${e(r.team||'未分组')} · ${t?(t.expires>Date.now()?'助手已配对':'助手授权已过期')+' · ':''}${available?(info.apiEnabled[r.platform]?'接口已授权':'接口待授权'):'文件导入'} · ${['日报',...labels].join(' / ')}</p>
        <div class="flex wrap">${r.data.map(s=>btn('ac-open',levels[s.level]+' 至 '+e(s.end),'ArrowUpRight','link',ref(i)+' data-value="'+s.level+'"')).join('')||'<small>暂无报表</small>'}</div>
      </div><div class="ac-history">
        ${t?.last?`<p class="note">助手 · ${dateTime(t.last)} · ${e(t.status)}</p>`:''}
        ${r.latest.map(t=>`<div>${statusChip(t.status)} <small>${levels[t.level]}${t.finished?' · '+dateTime(t.finished):''}</small>
          <p class="note">${e(t.start)} 至 ${e(t.end)} · ${e(t.message)}</p></div>`).join('')||(t?.last?'':'<small>暂无同步记录</small>')}
        ${openIssues.has(signature(r))?btn('ac-issues',openIssues.get(signature(r))+' 项待补齐','ChevronRight','link',logAttrs(signature(r),'issues',0)):''}
        ${r.tasks.length?`<a class="link" href="#jobs">已启用 ${tasks.length} / ${r.tasks.length} 项自动复盘</a>`:''}
      </div><div class="tools">${btn('ac-edit','编辑',null,'btn',ref(i))}${available?btn('ac-sync','同步','RefreshCw','btn',ref(i)):''}</div>
    </article>`;
  }
  function page(){
    const count=openIssues.size;
    return heading('登录账号可管理多个主体和广告账户。登录账号备注与广告账户别名分开设置。',
      `<div class="tools">${btn('ac-history','同步记录','History')}${btn('ac-discover','读取授权账户','CloudDownload')}${btn('ac-add','添加账户','Plus','btn primary')}</div>`)+
      `<div class="stack">${loginCards(info)}<div class="between wrap"><div class="flex wrap">
        <h2>广告账户</h2><label class="search">${icon('Search')}<input type="search" placeholder="登录备注、主体、名称或 ID" aria-label="筛选账户" id="ac-search"></label>
        <span class="note" id="ac-count">共 ${list.length} 个账户</span>${count?badge('medium',count+' 个需核对'):''}</div>
        <div class="tools">${btn('ac-bulk','批量同步','RefreshCw')}${btn('ac-jobs','设置自动复盘','Clock3')}</div></div>
        <section class="panel">${list.length?`<div class="list-h between wrap"><label class="ac-option"><input id="ac-all" type="checkbox">选择筛选结果中的数字账户</label><a href="#data" class="link">管理授权</a></div>${list.map(card).join('')}`:
          empty('Building2','添加第一个账户','可读取当前授权可访问的广告账户，或手动输入 ID。已有报表和任务会自动显示在这里。','<a class="link" href="#data">前往数据来源授权</a>')}</section>
        <p class="note">每次最多选择 30 个账户。报表权限由平台校验。自动复盘按已设置的维度读取，暂停或修改请前往<a class="link" href="#jobs">自动复盘</a>。</p></div>`;
  }
  async function done(message){
    modal.close();await refresh(true);toast(message);
  }
  function edit(r){
    dialog(r?'编辑账户':'添加账户',`${r?identity(r):`<div class="formrow">${selectField('投放平台','ac-platform',choices,'local')}${input('account','广告账户 ID','',25)}</div>`}
      <div class="formrow">${input('alias','广告账户别名（可选）',r?.alias,80)}${input('team','分组（可选）',r?.team,40)}</div>
      <h3>同步日报时一并获取</h3><div class="flex wrap">${Object.entries(axes).map(([k,n])=>box('ac-axis',k,n,r?.dimensions.includes(k))).join('')}</div>
      <p class="note">本地推素材仅同步小时，计划地域单次最多 60 个计划日。巨量营销先检查可用字段。明细与日报不符或可能覆盖回访时会保留原明细。</p>
      <div class="d-actions">${btn('close','取消')}${btn('ac-save','保存账户',null,'btn primary',ref(r?list.indexOf(r):''))}</div>`);
  }
  function discover(){
    dialog('读取授权账户',`${selectField('选择平台','ac-platform',choices,'local')}
      <p class="note">仅查询当前授权可识别的广告账户。选择后添加到本机，不会自动开启同步。也可手动添加账户 ID。</p>
      <div id="ac-found"></div><div class="d-actions">${btn('close','取消')}${btn('ac-fetch','读取账户','CloudDownload','btn primary')}</div>`);
    $('#ac-platform').onchange=()=>$('#ac-found').replaceChildren();
  }
  async function fetchList(){
    const platform=$('#ac-platform').value,out=$('#ac-found');
    out.textContent='正在查询可用账户…';
    const {items,warnings}=await api('accounts',{op:'discover',platform}).catch(err=>{out.textContent='';throw err});
    if(!out.isConnected||$('#ac-platform').value!==platform)return;
    const known=new Set(list.map(signature)),rows=items.filter(r=>!known.has(signature(r)));
    out.innerHTML=`<div class="stack">${warnings.map(w=>`<div class="hint alert">${e(w)}</div>`).join('')}
      <div class="note">可新增 ${rows.length} 个，已在列表 ${items.length-rows.length} 个。未找到时请核对登录权限或手动添加。</div>
      ${rows.length?`<div class="ac-found">${rows.map((r,i)=>box('ac-found',i,[r.alias,r.account].filter(Boolean).join(' · '))).join('')}</div>
        ${input('team','分组（可选）','',40)}<button class="btn primary" id="ac-enroll" type="button">添加选中账户</button>`:''}</div>`;
    if(rows.length)$('#ac-enroll').onclick=async ev=>{
      const button=ev.currentTarget;button.disabled=true;
      try{
        const accounts=checked('[name=ac-found]').map(i=>({...rows[i],team:$('#ac-team').value.trim()}));
        const result=await api('accounts',{op:'save',accounts});
        await done('已添加 '+result.saved+' 个账户');
      }catch(err){const slot=modal.querySelector('.error');slot.hidden=false;slot.textContent=err.message}
      finally{button.disabled=false}
    };
  }
  function batch(ids,schedule){
    if(!ids.length||ids.length>30)throw Error('请勾选 1 至 30 个数字账户');
    const summary=ids.map(i=>list[i].alias||list[i].account).join('、');
    dialog(schedule?'设置自动复盘':'同步账户报表',`<p class="hint">已选 ${ids.length} 个账户 · ${e(summary)}</p>
      <div class="flex wrap">${Object.entries(levels).map(([k,n])=>box('ac-level',k,n,k==='plan')).join('')}</div>
      ${schedule?`<div class="formrow">${field('每日执行时间（北京）','<input id="ac-at" type="time" value="08:00">')}${field('过去几天','<input type="number" id="ac-days" min="1" max="30" value="7">')}</div>`:dateFields(shift(info.today,-7),shift(info.today,-1))}
      <p class="note">${schedule?'每天同步截至昨天的报表，成功后加入 AI 待复盘列表。已有同层级任务时整批取消，请先到自动复盘中核对。':'仅写入选定账户的报表，保留销售回访。逐一读取已配置的明细，失败的账户会单独列出。'}</p>
      <div class="d-actions">${btn('close','取消')}${btn(schedule?'ac-schedule':'ac-run',schedule?'创建任务':'开始同步',null,'btn primary',ref(ids.join(',')))}</div>`);
  }
  async function act(b){
    const {act,id,value}=b.dataset,original=b.innerHTML;
    if(b.disabled)return;
    b.disabled=true;
    try{
      if(act==='ac-history'||act==='ac-issues'||act==='ac-log')return history(b.dataset);
      if(act==='ac-detail')return detail(b.dataset);
      if(act==='ac-retry')return await retry(b,id);
      if(act==='ac-add'||act==='ac-edit')return edit(list[id]);
      if(act==='ac-save'){
        const r=list[id],platform=r?.platform||$('#ac-platform').value,account=r?.account||$('#ac-account').value.trim();
        if(!r&&!/^\d{1,25}$/.test(account))throw Error('请输入原始数字广告账户 ID');
        await api('accounts',{op:r?'edit':'save',accounts:[{platform,account,alias:$('#ac-alias').value.trim(),team:$('#ac-team').value.trim(),dimensions:checked('[name=ac-axis]')}]});
        return await done('已保存账户');
      }
      if(act==='ac-discover')return discover();
      if(act==='ac-fetch')return await fetchList();
      if(act==='ac-open'){
        Object.assign(state,{level:value,account:list[id].account,platform:list[id].platform,columns:'base',end:list[id].data.find(x=>x.level===value).end});
        state.start=shift(state.end,-6);location.hash=value;return;
      }
      if(['ac-sync','ac-bulk','ac-jobs'].includes(act))return batch(act==='ac-sync'?[id]:checked('[name=ac-row]'),act==='ac-jobs');
      const accounts=id.split(',').map(i=>({platform:list[i].platform,account:list[i].account}));
      const selection={accounts,levels:checked('[name=ac-level]')};
      if(act==='ac-schedule'){
        const {created}=await api('accounts',{op:'schedule',...selection,days:$('#ac-days').value,at:$('#ac-at').value});
        return await done('已创建 '+created.length+' 个自动复盘任务');
      }
      const dates=selectedDates(30);
      b.textContent='正在同步…';
      const {items}=await api('accounts',{op:'sync',...selection,...dates});
      if(modal.open&&b.isConnected)dialog('账户同步结果',`<div class="stack">${items.map(r=>`<div>${statusChip(r.status)} ${channels[r.platform]} · ${e(r.account)} · ${levels[r.level]}<p class="note">${e(r.message)}</p></div>`).join('')}</div>
        ${items.some(r=>r.status!=='success')?'<p class="note">在「同步记录」中查看未更新的日期和维度，按需补跑失败项。</p>':''}
        <div class="d-actions">${btn('close','完成',null,'btn primary')}</div>`);
      await refresh(true);
    }finally{b.disabled=false;b.innerHTML=original}
  }
  return {act,page};
}
export function filterAccounts(target){
  const search=target.id==='ac-search',text=$('#ac-search').value.trim().toLowerCase();
  let n=0;
  for(const el of document.querySelectorAll('.ac-row')){
    el.hidden=!el.dataset.match.includes(text);
    const box=el.querySelector('input');
    if(!el.hidden)n++;
    if(box)box.checked=!el.hidden&&(search?box.checked:target.checked);
  }
  if(search&&$('#ac-all'))$('#ac-all').checked=false;
  $('#ac-count').textContent='共 '+n+' 个账户';
}
