import {$,e,btn,badge,channels,fmt,metrics,shift,empty} from './view.js';
import {download} from './import.js';

const cash=n=>fmt('cost',n);
export function budgetDialog({state,info,dialog,modal,field,selectField,dateFields,selectedDates,api,copy}){
  const all=info[state.space].filter(a=>a.level==='plan');
  if(!all.length)return dialog('预算分配试算',empty('Table2','请先导入计划日报','需要同一账户的计划消耗和转化数据。'));
  const index=Math.max(0,all.findIndex(a=>a.platform===state.platform&&a.account===state.account));
  const labels=Object.fromEntries(all.map((a,i)=>[i,channels[a.platform]+' · '+a.account]));
  function dates(i){
    const a=all[i],end=a.end>=info.today?shift(info.today,-1):a.end;
    return dateFields(a.start>shift(end,-6)&&a.start<=end?a.start:shift(end,-6),end);
  }
  dialog('预算分配试算',`<div class="formrow">${selectField('计划账户','al-account',labels,String(index))}
      ${info.hasCRM?selectField('优先降低','al-goal',{cpa:'平台转化成本',projectCost:'有效项目成本'},'cpa'):'<input type="hidden" id="al-goal" value="cpa">'}</div>
    <div id="al-dates">${dates(index)}</div>
    <div class="formrow">${field('今日总预算（元）','<input id="al-budget" type="number" step=".01" min=".01" placeholder="默认按历史日均消耗">')}
      ${field('剩余额度最多调整（%）','<input id="al-limit" type="number" min="1" max="30" step="1" value="10">')}</div>
    <div class="between wrap"><span class="note">先扣除今日已报消耗，仅调配剩余额度。目标周期内日报同步未完成时暂停试算。不会修改广告。</span><button class="btn primary" type="button" id="al-run">试算分配</button></div>
    <div class="stack" id="al-result" aria-live="polite"></div>`,'wide al-dialog');
  const slot=$('#al-result'),run=$('#al-run'),err=modal.querySelector('.error');
  let seq=0;
  const reset=()=>{seq++;slot.replaceChildren();err.hidden=true;run.disabled=false};
  for(const el of modal.querySelectorAll('input,select'))el.oninput=reset;
  $('#al-account').onchange=ev=>{
    reset();$('#al-dates').innerHTML=dates(Number(ev.target.value));
    for(const el of $('#al-dates').querySelectorAll('input'))el.oninput=reset;
  };
  run.onclick=async()=>{
    reset();const key=seq;
    try{
      const {account,platform}=all[Number($('#al-account').value)],n=$('#al-budget');
      if(!n.validity.valid)throw Error('日预算须大于零，最多保留两位小数');
      const params={space:state.space,platform,account,level:'plan',...selectedDates(30),goal:$('#al-goal').value,
        limitPct:$('#al-limit').value,...(n.value?{budgetCents:Math.round(Number(n.value)*100)}:{})};
      run.disabled=true;slot.textContent='正在核对样本和预算目标…';
      const r=await api('allocation?'+new URLSearchParams(params));
      if(key!==seq||!slot.isConnected)return;
      const metric=metrics[r.allocation.goal];
      const totals=[['今日总预算',r.budget],['今日已报消耗',r.todaySpend],['可追加合计',r.additional],['试算日总额',r.assigned]];
      const headers=['计划',metric,'今日已报','按占比','限额后','调配','可追加','试算日总额'];
      slot.innerHTML=`<div class="al-totals">${totals.map(([k,v])=>`<div><small>${k}</small><strong>${cash(v)}</strong></div>`).join('')}</div>
        <p class="note">北京时间 ${r.today} · 计划间调配 ${cash(r.moved)} · 暂留 ${cash(r.reserved)}${r.overBudget?' · 已超日预算 '+cash(r.overBudget):''}<br>
          历史 ${r.days} 天日均消耗 ${cash(r.average)} · ${r.eligible} / ${r.total} 个计划可比较 · 单位成本门槛差距 ${r.policy.changePct}%</p>
        ${r.warnings.map(w=>`<div class="hint">${e(w)}</div>`).join('')}
        <div class="scroll"><table><thead><tr>${headers.map(k=>`<th>${k}</th>`).join('')}</tr></thead><tbody>
        ${r.items.map(o=>`<tr><td><b>${e(o.name)}</b><div class="note">${e(o.objectId)} · ${e(o.reason)}</div></td><td>${cash(o.unitCost)}</td>
          <td>${cash(o.todaySpend)}</td><td>${cash(o.baseline)}</td><td>${cash(o.initial)}</td><td>${o.delta?badge(o.delta>0?'good':'medium',(o.delta>0?'+':'−')+cash(Math.abs(o.delta))):'—'}</td><td>${cash(o.additional)}</td><td><b>${cash(o.suggested)}</b></td></tr>`).join('')}
        </tbody></table></div><details><summary>查看分配口径</summary>
          <p class="note">仅比较每天有报表、消耗不少于 ${cash(r.policy.minSpend)} 且至少有 ${r.minimum} 个${metrics[r.unit]}的计划。${info.hasCRM?'按有效项目成本分配时，需全量回访并完成核实。':''}今日总预算先扣除已报消耗，剩余部分受账户目标的剩余日均额度限制。按历史消耗占比分给计划，并应用各计划的剩余日均额度。仅对限额后的余额调配，从高于整体单位成本的计划调给低于整体的计划。试算日总额等于今日已报消耗加可追加金额。缺少今日记录时显示横线，已报金额可能低于实时消耗。请核对各计划的实际预算、投放状态和转化目标。</p></details>
        <div class="d-actions wrap"><button class="btn" type="button" id="al-export">导出试算</button><button class="btn" type="button" id="al-copy">复制 AI 复核指令</button>${btn('close','完成',null,'btn primary')}</div>`;
      $('#al-copy').onclick=()=>copy(`用 AdHub MCP 的 get_allocation 查询 ${JSON.stringify({...r.query,...r.allocation})}，按 total 和 offset 读完计划。核对 get_goals、get_data_quality 和 get_insights 的 drivers。若 allocationSnapshot 不等于 ${r.allocationSnapshot} 请说明数据已变化并重算。若目标的 progress.syncDays 非空，先补齐日报，暂停调配建议。核对今日已报消耗、可追加金额、目标限额、暂留和试算日总额。未上报不代表零消耗，请提示核实实时消耗。若已超预算则不再追加。todayOnly 为真的计划不在历史范围，不对其提交单独建议。用返回的 query、snapshot、allocation、allocationSnapshot 调用 submit_suggestions，写明依据、调配金额、回退条件，仅提交建议，不执行。`);
      const exportBtn=$('#al-export');
      exportBtn.onclick=async()=>{
        exportBtn.disabled=true;
        try{
          // The panel can stay open while a scheduled sync or another operator
          // changes an allowance. Never export an unverified allocation.
          const latest=await api('allocation?'+new URLSearchParams(params));
          if(key!==seq||!slot.isConnected)return;
          if(latest.allocationSnapshot!==r.allocationSnapshot)throw Error('消耗、目标或规则已变化，请重新试算后再导出。');
          download('AdHub-'+r.query.space+'-预算试算-'+r.today+'.csv',[
            ['空间','平台','账户 ID','历史开始','历史结束','试算日期','计划 ID',...headers,'依据','账户日预算','账户暂留','账户超额','核对提示'],
            ...r.items.map((o,i)=>[r.query.space,channels[platform],account,r.query.start,r.query.end,r.today,o.objectId,o.name,
              o.unitCost,o.todaySpend,o.baseline,o.initial,o.delta,o.additional,o.suggested,o.reason,
              ...(i?['','','','']:[r.budget,r.reserved,r.overBudget,r.warnings.join(' ')])])
          ]);
        }catch(ex){
          if(key===seq&&slot.isConnected){reset();err.hidden=false;err.textContent=ex.message}
        }finally{exportBtn.disabled=false}
      };
    }catch(ex){if(key===seq){slot.replaceChildren();err.hidden=false;err.textContent=ex.message}}
    finally{if(key===seq)run.disabled=false}
  };
}
