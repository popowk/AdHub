import {e,btn,badge,number} from './view.js'
import {prices} from './openai.js'

const kinds={login:'登录账号',subject:'主体',account:'广告账户'}
const cadences={day:'日报 · 昨天',week:'周报 · 上周一至周日',month:'月报 · 上一个自然月'}
const slot={day:'每天',week:'每周一',month:'每月 1 日'}
const modelChoices=Object.fromEntries(Object.entries(prices).map(([k,[i,o]])=>[k,k+' · $'+i+' / $'+o]))
const stateTone=s=>s==='已完成'||s?.includes('无投放')?'good':s?.includes('执行')||s?.includes('等待')?'warn':s?.includes('失败')||s?.includes('异常')||s?.includes('未知')?'bad':''
const method=r=>r.trigger==='manual'?'手动分析':r.trigger==='scheduled'?'定时分析':'历史分析'
const dollar=n=>'$'+(n===0?'0':Number(n).toFixed(5))
const priceRange=(a,b)=>a===b?dollar(a):dollar(a)+' – '+dollar(b)
const scheduleEstimate=model=>{
 const [i,o]=prices[model]
 return priceRange((500*i+200*o)/1e6,(2000*i+1600*o)/1e6)
}
export async function subscriptionDialog(ctx,chosen={}){
 const {dialog,modal,api,subject,field,selectField}=ctx
 const call=(op,values={})=>api('ai/subscriptions',{op,subject,...values})
 const pick=id=>modal.querySelector('#ais-'+id)
 const showError=err=>{const out=modal.querySelector('.error');if(out){out.hidden=false;out.textContent=err.message||String(err)}}
 dialog('OpenAI 分析订阅','<p id="ais-loading" role="status">正在读取分析配置…</p>','ais-dialog')
 const loading=pick('loading')
 let d
 try{d=await call('list')}catch(err){if(loading.isConnected&&modal.open){loading.textContent='读取失败，请关闭后重试。';showError(err)}return}
 if(!loading.isConnected||!modal.open)return
 let current={...chosen},notice='',busy=false,previewSeq=0,root,preview=null
 const byId=id=>d.subscriptions.find(s=>s.id===id)
 const ready=()=>d.serverKey&&d.serverProxy
 const serverChip=(ok,label)=>badge(ok?'good':'warn',label+'：'+(ok?'已配置':'待配置'))
 const card=s=>{
  const latest=s.history[0]
  return `<section class="ais-card"><div class="ais-card-head">
    <div class="ais-card-title"><strong>${e(s.label)}</strong><div>${e(kinds[s.kind])} · ${e(s.count)} 户 · ${e(cadences[s.cadence].split(' · ')[0])}</div></div>
    ${badge(s.enabled?'good':'',s.enabled?'定时已开启':'未开启定时')}
   </div><div class="ais-card-config"><span>${e(s.model)}</span>${s.enabled?'<span>北京时间 '+e(slot[s.cadence])+' '+e(s.time)+'</span>':'<span>可手动分析</span>'}</div>
   <p class="note">${e(s.status||'暂无执行记录')}</p>
   <div class="ais-card-actions"><button class="btn" data-ais-edit="${e(s.id)}">设置</button>${s.enabled?`<button class="btn" data-ais-stop="${e(s.id)}">停用</button>`:''}${latest?`<button class="btn" data-ais-report="${e(latest.id)}" data-ais-sub="${e(s.id)}">最新记录</button>`:''}</div>
   ${s.history.length?`<details class="ais-history"><summary>最近 ${s.history.length} 期 · ${e(latest?.end||'')}</summary>${s.history.map(r=>`<div class="ais-history-row"><button class="link" data-ais-report="${e(r.id)}" data-ais-sub="${e(s.id)}">${e(r.start)} 至 ${e(r.end)}</button><span class="muted">${e(method(r))}</span>${badge(stateTone(r.state),r.state)}</div>`).join('')}</details>`:''}
  </section>`
 }
 function render(ch={},restore=false){
  if((root&&!root.isConnected)||!modal.open)return
  preview=null;previewSeq++
  const kindsInUse=Object.fromEntries(Object.entries(kinds).filter(([k])=>d.scopes.some(s=>s.kind===k)))
  const kind=Object.hasOwn(kindsInUse,ch.kind)?ch.kind:Object.keys(kindsInUse)[0]
  const subset=d.scopes.filter(s=>s.kind===kind)
  const scope=subset.find(s=>s.target===ch.target)||subset[0]
  const cad=Object.hasOwn(cadences,ch.cadence)?ch.cadence:'day'
  const cfg=d.subscriptions.find(s=>scope&&s.kind===kind&&s.target===scope.target&&s.cadence===cad)
  current={kind,target:scope?.target,cadence:cad}
  const model=Object.hasOwn(prices,ch.model)&&restore?ch.model:cfg?.model||ch.model||'gpt-6-luna'
  const time=restore?ch.time??cfg?.time??'09:00':cfg?.time??ch.time??'09:00'
  dialog('OpenAI 分析订阅',`<div id="ais-root" class="ais-root stack">
   <section class="ais-intro"><div><h3>先分析，再决定是否订阅</h3><p class="note">按登录账号、主体或广告账户汇总已结束的投放周期。立即分析不改变定时订阅。</p></div>
   <div class="ais-config">${serverChip(d.serverKey,'密钥')}${serverChip(d.serverProxy,'代理')}${btn('ai-key','配置密钥',null,'link')}${btn('ai-route','配置代理',null,'link')}</div></section>
   ${notice?`<p class="ais-notice" role="status">${e(notice)}</p>`:''}
   ${scope?`<section class="ais-box stack"><div class="ais-heading"><span class="ais-step">1</span><h3>选择分析范围</h3></div>
     <div class="formrow">${selectField('分析范围','ais-kind',kindsInUse,kind)}${selectField('选择'+kinds[kind],'ais-target',Object.fromEntries(subset.map(s=>[s.target,s.label+' · '+(s.kind==='account'?s.target:s.count+' 个账户')])),scope.target)}</div>
     <div class="formrow">${selectField('分析周期','ais-period',cadences,cad)}${selectField('分析模型 · 输入 / 输出（$/百万 tokens）','ais-model',modelChoices,model)}</div>
     <div class="ais-summary"><div><small>包含账户</small><strong>${number(scope.count)} 户</strong></div><div><small>立即分析日期（北京时间）</small><strong id="ais-dates">正在核对…</strong></div><div><small>本期 API 费用参考</small><strong id="ais-estimate">待核算</strong></div></div>
     <div class="ais-readiness" id="ais-readiness" role="status">正在核对日报覆盖和已有报告…</div>
   </section>
   <section class="ais-box stack"><div class="ais-heading"><span class="ais-step">2</span><h3>选择执行方式</h3></div>
     <div class="ais-execute"><div><h4>立即分析</h4><p class="note">一次性分析当前所选自然周期，不自动开通订阅。</p></div><button class="btn primary" id="ais-run" disabled>立即分析</button></div>
     <div class="ais-execute ais-scheduled"><div><h4>定时订阅 ${cfg?.enabled?badge('good','已开启'):badge('','未开启')}</h4><p class="note">每周期运行一次。单次参考 <b id="ais-schedule-estimate">${scheduleEstimate(model)}</b>，已有报告不重复收费。</p></div><div class="ais-time">${field('北京时间 · '+slot[cad],`<input id="ais-time" type="time" value="${e(time)}">`)}<button id="ais-save" class="btn"${ready()?'':' disabled'}>${cfg?.enabled?'更新订阅':'开启订阅'}</button></div></div>
     ${ready()?'':`<p class="ais-wait">未完成服务端密钥与代理配置，暂无法调用 API。请先检查上方配置。</p>`}
     <details class="ais-cost-note"><summary>计费、数据范围与规则</summary><p>各订阅独立计费，重叠范围也会分别计费；仅发送匿名统计。输出上限 1,600 tokens。目前费用参考按输入 500–2,000、输出 200–1,600 tokens 估算，实际用量可能不同。日报缺失会待补；失败或结果未知不自动重发。停用不撤回已发请求。成员范围变化须重新确认。</p><p>仅分析计划日报，不重复加总视频或财务流水。未记录转化口径的历史数据不跨账户合计。</p></details>
   </section>`:`<section class="ais-box ais-empty"><strong>暂无可分析账户</strong><p class="note">先导入计划日报，或到「账户管理」关联投放账号与主体。</p></section>`}
   <section class="ais-library stack"><div class="ais-list-head"><div><h3>订阅与历史报告</h3><p class="note">${d.subscriptions.length} 个范围周期 · ${d.subscriptions.filter(s=>s.enabled).length} 个定时已开启</p></div><button class="btn" id="ais-refresh">刷新</button></div>
   ${d.subscriptions.length?`<div class="ais-cards">${d.subscriptions.map(card).join('')}</div>`:'<div class="ais-empty">尚无报告或订阅。选择上方的范围与周期开始分析。</div>'}</section>
   <div class="ais-bottom">${btn('openai','返回单账户分析',null,'link')}</div></div>`,'ais-dialog')
  root=pick('root')
  if(scope){
   const snapshot=()=>({...current,model:pick('model')?.value,time:pick('time')?.value})
   const data=()=>({kind,target:scope.target,version:scope.version,cadence:cad,model:pick('model').value})
   const change=patch=>{if(!busy){notice='';render({...snapshot(),...patch})}}
   pick('kind').onchange=()=>change({kind:pick('kind').value,target:null})
   pick('target').onchange=()=>change({target:pick('target').value})
   pick('period').onchange=()=>change({cadence:pick('period').value})
   pick('model').onchange=()=>{pick('schedule-estimate').textContent=scheduleEstimate(pick('model').value);checkPreview(data())}
   pick('save').onclick=()=>withBusy(async()=>{
    if(!ready())throw Error('请先配置专用密钥与服务端代理')
    const body=data(),time=pick('time').value,[i,o]=prices[body.model]
    if(!time)throw Error('请选择执行时间')
    const confirmed=confirm(`${kinds[kind]}：${scope.label}（${scope.count} 个广告账户）\n${cadences[cad]}，北京时间${slot[cad]} ${time}，每周期最多一次。\n${body.model} 输入 $${i}、输出 $${o} / 百万 tokens。\n单次参考 ${scheduleEstimate(body.model)}，非封顶价。重叠范围单独计费，持续至停用。确认${cfg?.enabled?'更新':'开启'}定时订阅？`)
    if(!confirmed)return
    await call('save',{...body,time,confirmed});notice='定时订阅已保存；不会补跑过往周期。';await refresh(snapshot())
   })
   pick('run').onclick=()=>withBusy(async()=>{
    const quote=preview
    if(!ready()||!quote?.canRun||!quote.quote)throw Error('请刷新核对分析就绪状态')
    const body=data(),[i,o]=prices[body.model],fee=quote.estimate
    if(!fee)throw Error('无法核算本期费用，请重新核对')
    const confirmed=confirm(`${kinds[kind]}：${scope.label}（${scope.count} 个广告账户）\n本期 ${quote.period.start} 至 ${quote.period.end}\n${body.model} · 输入 $${i}、输出 $${o} / 百万 tokens。\n本次费用参考 ${priceRange(fee.min,fee.max)}（以实际用量为准）。最多一次 API 调用，不改变现有定时订阅；若报告已存在则不会重复调用。确认立即分析？`)
    if(!confirmed)return
    let result
    try{result=await call('run',{...body,confirmed,quote:quote.quote})}
    catch(err){await checkPreview(body);throw err}
    notice=result.status||result.state||'已提交分析请求，刷新查看结果。'
    await refresh(snapshot())
   })
   checkPreview(data())
  }
  pick('refresh').onclick=()=>withBusy(()=>refresh({...current,model:pick('model')?.value,time:pick('time')?.value}))
  for(const b of root.querySelectorAll('[data-ais-edit]'))b.onclick=()=>{if(!busy)render(byId(b.dataset.aisEdit))}
  for(const b of root.querySelectorAll('[data-ais-stop]'))b.onclick=()=>withBusy(async()=>{
   if(!confirm('停用此定时订阅？已有报告会保留，已经发送的请求无法撤回。'))return
   await call('pause',{id:b.dataset.aisStop});notice='定时订阅已停用，仍可手动分析。';await refresh(current)
  })
  for(const b of root.querySelectorAll('[data-ais-report]'))b.onclick=()=>withBusy(()=>openReport(b.dataset.aisSub,b.dataset.aisReport))
 }
 async function checkPreview(body){
  const n=++previewSeq,container=root
  const live=()=>n===previewSeq&&container.isConnected&&modal.open
  preview=null;pick('run').disabled=true
  pick('dates').textContent='正在核对…';pick('estimate').textContent='待核算'
  const line=pick('readiness');line.className='ais-readiness';line.textContent='正在核对日报覆盖和已有报告…'
  try{
   const result=await call('preview',body)
   if(!live())return
   preview=result
   if(result.period)pick('dates').textContent=result.period.start===result.period.end?result.period.start:result.period.start+' 至 '+result.period.end
   pick('estimate').textContent=result.estimate?priceRange(result.estimate.min,result.estimate.max):result.run?'已有记录':'—'
   line.className='ais-readiness '+(result.canRun?'is-ready':'is-waiting')
   line.textContent=result.status||(result.canRun?'已核对，可进行分析':'当前无法分析，请核对数据')
   if(result.id&&result.run){
    const b=document.createElement('button');b.className='btn';b.textContent='查看本期记录'
    b.onclick=()=>withBusy(()=>openReport(result.id,result.run));line.append(b)
   }else if(!result.canRun){
    const b=document.createElement('button');b.className='link';b.textContent='重新核对'
    b.onclick=()=>{if(!busy)checkPreview(body)};line.append(b)
   }
   pick('run').disabled=!(ready()&&result.canRun&&result.quote)||busy
  }catch(err){
   if(!live())return
   line.className='ais-readiness is-waiting';line.textContent=err.message||'就绪状态读取失败，请刷新后重试'
   pick('dates').textContent='未确认';pick('estimate').textContent='—'
   const b=document.createElement('button');b.className='link';b.textContent='重新核对';b.onclick=()=>{if(!busy)checkPreview(body)};line.append(b)
  }
 }
 async function withBusy(fn){
  if(busy||!root?.isConnected)return
  const currentRoot=root,controls=[...root.querySelectorAll('select,input,button')]
  busy=true
  controls.forEach(el=>{if(!el.dataset.act){el.dataset.aisDisabled=String(el.disabled);el.disabled=true}})
  try{await fn()}catch(err){if(currentRoot.isConnected&&modal.open)showError(err)}
  finally{
   busy=false
   if(root?.isConnected){
    for(const el of root.querySelectorAll('[data-ais-disabled]')){el.disabled=el.dataset.aisDisabled==='true';delete el.dataset.aisDisabled}
    if(pick('run'))pick('run').disabled=!(ready()&&preview?.canRun&&preview?.quote)
   }
  }
 }
 async function refresh(ch){
  const old=root,next=await call('list')
  if(!old.isConnected||!modal.open)return
  d=next;render(ch,true)
 }
 async function openReport(id,run){
  const old=root,r=await call('report',{id,run})
  if(!old.isConnected||!modal.open)return
  const s=byId(id),label=s?.label||'分析报告'
  const money=v=>number(v/100,2,2)
  const usage=r.usage?`<div class="ais-usage"><strong>实际用量</strong><span>${number(r.usage.input)} 输入 / ${number(r.usage.output)} 输出 tokens</span><span>${e(r.model)}</span></div>`:''
  dialog('分析报告 · '+label,`<div class="ais-root stack">
   <section class="ais-box stack"><div class="ais-list-head"><div><h3>${e(r.start)} 至 ${e(r.end)}</h3><p class="note">${e(method(r))} · ${e(s?.cadence?cadences[s.cadence].split(' · ')[0]:'')} · ${e(r.model)}</p></div>${badge(stateTone(r.state),r.state)}</div>
   ${r.report?`<div class="ais-report-summary"><h4>分析摘要</h4><p>${e(r.report.summary)}</p></div>${r.report.actions?.length?`<div class="ais-recommend"><h4>建议与复核事项</h4><ol>${r.report.actions.map(v=>'<li>'+e(v)+'</li>').join('')}</ol></div>`:''}`:`<p class="ais-empty">${e(r.state==='等待执行'||r.state==='执行中'?'正在等待分析结果，请稍后刷新。':'本期暂无分析摘要，费用和执行情况以记录为准。')}</p>`}${usage}</section>
   <section class="ais-box stack"><h3>账户数据依据 · ${number(r.accounts.length)} 户</h3><p class="note">仅为已入库计划数据，手动导入无法证明上游完整性。转化不跨账户相加；模型最多参考 20 个匿名账户样本。</p>
   <div class="scroll ais-data"><table><thead><tr><th>广告账户</th><th>消耗（元）</th><th>展示</th><th>点击</th><th>转化 / 留资</th></tr></thead>
   <tbody>${r.accounts.map((a,i)=>`<tr><td><b>${i+1} · ${e(a.name)} · ${e(a.owner)}</b><small>${a.paired?'日报已核对':'仅手动导入'}</small></td><td data-label="消耗（元）">${money(a.values[0])}</td>${a.values.slice(1).map((n,k)=>'<td data-label="'+['展示','点击','转化 / 留资'][k]+'">'+e(number(n))+'</td>').join('')}</tr>`).join('')}</tbody></table></div></section>
   <div class="d-actions"><button class="btn" id="ais-back">返回我的订阅</button><button class="btn" id="ais-report-refresh">刷新报告</button></div></div>`,'ais-dialog')
  root=modal.querySelector('.ais-root')
  pick('back').onclick=()=>subscriptionDialog(ctx,s||current)
  pick('report-refresh').onclick=()=>withBusy(()=>openReport(id,run))
 }
 render(chosen)
}
