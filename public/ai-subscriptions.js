import {e,btn} from './view.js'
import {prices} from './openai.js'

const kinds={login:'登录账号',subject:'主体',account:'广告账户'}
const cadences={day:'日报 · 昨天',week:'周报 · 上周一至周日',month:'月报 · 上一个自然月'}
const slot={day:'每天',week:'每周一',month:'每月 1 日'}
export async function subscriptionDialog(ctx,chosen={}){
 const {dialog,modal,api,subject,field,selectField}=ctx
 const call=(op,values={})=>api('ai/subscriptions',{op,subject,...values})
 const d=await call('list')
 const redraw=(args={})=>subscriptionDialog(ctx,args)
 const showError=err=>{const out=modal.querySelector('.error');if(out){out.hidden=false;out.textContent=err.message}}
 const pick=(id)=>modal.querySelector('#ais-'+id)
 const byId=id=>d.subscriptions.find(x=>x.id===id)
 const modelChoices=Object.fromEntries(Object.entries(prices).map(([k,[i,o]])=>[k,k+' · $'+i+' / $'+o]))
 const kindsInUse=Object.fromEntries(Object.entries(kinds).filter(([k])=>d.scopes.some(s=>s.kind===k)))
 const kind=chosen.kind||Object.keys(kindsInUse)[0]
 const subset=d.scopes.filter(s=>s.kind===kind)
 const scope=subset.find(s=>s.target===chosen.target)||subset[0]
 const cad=chosen.cadence||'day'
 const cfg=d.subscriptions.find(s=>scope&&s.kind===kind&&s.target===scope.target&&s.cadence===cad)
 const rows=d.subscriptions.map(s=>`<section class="panel"><div class="between wrap"><strong>${e(kinds[s.kind])} · ${e(s.label)}</strong>
 <button class="btn" data-ais-edit="${e(s.id)}">设置</button>${s.enabled?`<button class="btn" data-ais-stop="${e(s.id)}">停用</button>`:''}</div>
 <p>${e(cadences[s.cadence])} · 北京时间 ${e(slot[s.cadence])} ${e(s.time)} · ${e(s.count)} 个账户 · ${e(s.model)} · ${s.enabled?'已开启':'已停用'}</p>
 <p class="note">${e(s.status)}</p>${s.history.length?`<details><summary>最近 ${s.history.length} 期</summary>${s.history.map(r=>`<p><button class="link" data-ais-report="${e(r.id)}" data-ais-sub="${e(s.id)}">${e(r.start)} 至 ${e(r.end)}</button> · ${e(r.state)}</p>`).join('')}</details>`:''}</section>`).join('')
 dialog('OpenAI 分析订阅',`<div class="stack"><div class="flex wrap">${btn('openai','返回单账户分析',null,'btn')}${btn('ai-key','服务端密钥',null,'btn')}${btn('ai-route','管理 VLESS 代理',null,'btn')}</div>
 <p class="note">订阅默认关闭，由服务器在北京时间执行。登录账号按已关联账户，主体按已核实归属；未标注的不会拼成一个主体。仅用计划日报，不重算视频或财务流水。</p>
 ${scope?`<div class="formrow">${selectField('订阅范围','ais-kind',kindsInUse,kind)}${selectField('选择'+kinds[kind],'ais-target',Object.fromEntries(subset.map(s=>[s.target,s.label+' · '+(s.kind==='account'?s.target:s.count+' 个账户')])),scope.target)}</div>
 <div class="formrow">${selectField('分析周期','ais-period',cadences,cad)}${field('北京时间 · '+slot[cad],`<input id="ais-time" type="time" value="${e(cfg?.time||'09:00')}">`)}</div>
 ${selectField('模型 · 每百万输入 / 输出 tokens（美元）','ais-model',modelChoices,cfg?.model||'gpt-6-luna')}
 <small>保存后从下一个到点的周期开始，不追跑过往账单。每个周期最多调用一次，失败或结果未知不重发，缺日报先等补采。开启的不同范围和周期单独计费，即便部分账户重叠。停用不撤回已发出的请求。成员变更须重新确认。服务端密钥${d.serverKey?'已配置':'未配置'}，代理${d.serverProxy?'已配置':'未配置'}。</small>
 <button id="ais-save" class="btn primary">${cfg?.enabled?'更新订阅':'开启订阅'}</button>`:'<p>没有可订阅的账户。先导入投放计划日报，或在账户管理中关联账号和主体。</p>'}
 <h3>我的订阅</h3>${rows||'<p class="note">暂未开启任何分析订阅。</p>'}</div>`)
 if(scope){
  pick('kind').onchange=()=>redraw({kind:pick('kind').value,cadence:cad}).catch(showError)
  pick('target').onchange=()=>redraw({kind,target:pick('target').value,cadence:cad}).catch(showError)
  pick('period').onchange=()=>redraw({kind,target:scope.target,cadence:pick('period').value}).catch(showError)
  pick('save').onclick=async ev=>{
   const b=ev.currentTarget;b.disabled=true
   try{
    if(!d.serverKey||!d.serverProxy)throw Error('请先配置已有的专用密钥和服务端代理，再回来开启订阅')
    const time=pick('time').value,model=pick('model').value,[i,o]=prices[model]
    const estimate=(input,output)=>'$'+((input*i+output*o)/1e6).toFixed(5)
    if(!time)throw Error('请选择执行时间')
    const confirmed=confirm(`${kinds[kind]}：${scope.label}（${scope.count} 个广告账户）\n${cadences[cad]}，北京时间${slot[cad]} ${time}，每周期最多一次。\n${model} 输入 $${i}、输出 $${o} / 百万 tokens，输出上限 1,600。若每期输入约 500–2,000、输出约 200–1,600 tokens，单次参考 ${estimate(500,200)}–${estimate(2000,1600)}；非封顶价，以实际用量为准。多个范围或周期重叠会分别计费。仅发送匿名统计，将持续使用服务端 API 计费，直至停用。确认开启？`)
    if(!confirmed)return
    await call('save',{kind,target:scope.target,version:scope.version,cadence:cad,time,model,confirmed});await redraw({kind,target:scope.target,cadence:cad})
   }catch(err){showError(err)}finally{b.disabled=false}
  }
 }
 for(const b of modal.querySelectorAll('[data-ais-edit]'))b.onclick=()=>{const s=byId(b.dataset.aisEdit);redraw(s).catch(showError)}
 for(const b of modal.querySelectorAll('[data-ais-stop]'))b.onclick=async()=>{b.disabled=true;try{await call('pause',{id:b.dataset.aisStop});await redraw(chosen)}catch(err){showError(err);b.disabled=false}}
 for(const b of modal.querySelectorAll('[data-ais-report]'))b.onclick=async()=>{
  try{
   const s=byId(b.dataset.aisSub),r=await call('report',{id:s.id,run:b.dataset.aisReport})
   const money=v=>(v/100).toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2})
   dialog('订阅报告 · '+s.label,`<div class="stack"><p>${e(cadences[s.cadence])} · ${e(r.start)} 至 ${e(r.end)} · ${e(r.state)}</p>
   ${r.report?`<p>${e(r.report.summary)}</p><ul>${r.report.actions.map(v=>'<li>'+e(v)+'</li>').join('')}</ul>`:''}
   <small>本期已入库计划汇总。已配对账户须有日报回执；纯手动导入的账户只能确认已入库数据，不能证明上游完整性。转化按各平台原口径，不能跨账户合并。模型只收到各平台完整的消耗、展示、点击和最多 20 个匿名账户样本。</small>
   <div class="scroll"><table><thead><tr><th>编号 / 广告账户</th><th>消耗（元）</th><th>展示</th><th>点击</th><th>转化 / 留资</th></tr></thead>
   <tbody>${r.accounts.map((a,i)=>`<tr><td>${i+1} · ${e(a.name)} · ${e(a.owner)} · ${a.paired?'日报已核对':'仅手动导入'}</td><td>${money(a.values[0])}</td>${a.values.slice(1).map(n=>'<td>'+e(n)+'</td>').join('')}</tr>`).join('')}</tbody></table></div>
   ${r.usage?`<small>${e(r.model)}：输入 ${e(r.usage.input)} / 输出 ${e(r.usage.output)} tokens</small>`:''}
   <button class="btn" id="ais-back">返回我的订阅</button></div>`)
   pick('back').onclick=()=>redraw(s).catch(showError)
  }catch(err){showError(err)}
 }
}
