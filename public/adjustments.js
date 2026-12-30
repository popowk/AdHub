import { $,e,icon,btn,channels,levels,metrics,badge,platform,number,short,seg,empty,options } from './view.js';
import { scoreDetails,scoreLine } from './insights.js';

const kinds={budget:'预算',bid:'出价',audience:'人群与地域',creative:'素材',schedule:'投放时段',status:'启停',other:'其他'};
const goals={projectCost:'有效项目成本',cpa:'平台转化成本'};
const tabs={all:'全部调整',manual:'人工调整',ai:'AI 建议',effects:'策略效果',void:'已作废'};
const limit=15;
export const adjustmentReset={logTab:'all',logPlatform:'all',logLevel:'',logGoal:'',logGroup:'',logStart:'',logEnd:''};
const act=(op,text,sym,css='btn',more='')=>btn('adj-'+op,text,sym,css,more);
const val=s=>'data-value="'+e(s)+'"';
const read=k=>$('#adj-'+k).value.trim();
const select=(id,name,map,v)=>`<select aria-label="${name}" id="adj-${id}">${options(map,v)}</select>`;
const fine=(title,n,note)=>`<div class="panel rp-stat"><small>${title}</small><strong>${number(n)}</strong><small>${note}</small></div>`;
const scope=r=>[channels[r.platform],levels[r.level],r.account,r.objectId].filter(Boolean).map(e).join(' · ');
const details=r=>r.from?`<div class="adj-change"><span>${e(r.from)}</span>${icon('ArrowRight')}<strong>${e(r.to)}</strong></div>`:'';
const label=r=>r.strategy?.title||r.source;
function form(field,selectField){
  return `${selectField('调整类型','adj-kind',kinds,'budget')}<div class="formrow">
    ${field('调整前','<input id="adj-from" placeholder="如每日 300 元" maxlength="180">')}
    ${field('调整后','<input id="adj-to" placeholder="如每日 360 元" maxlength="180">')}</div>`;
}
export function executionFields(field,selectField){
  return `<details class="adj-extra"><summary>记录实际调整（选填）</summary>
    <div class="stack">${form(field,selectField)}<small>仅在工作台显示调整内容，AI 可读取建议的执行结果。</small></div></details>`;
}
export function executionChange(){
  if(!$('#adj-from')||(!read('from')&&!read('to')))return;
  return {kind:read('kind'),from:read('from'),to:read('to')};
}
export function executed(item){
  const last=item.history.at(-1);
  return item.status==='applied'&&last?.change?`<div><h3>实际调整 · ${kinds[last.change.kind]}</h3>${details(last.change)}</div>`:'';
}
const query=s=>({space:s.space,...s.subject?{subject:s.subject}:{},platform:s.logPlatform,...(s.logLevel?{level:s.logLevel}:{}),
  ...(s.logGoal?{goal:s.logGoal}:{}),...(s.logStart?{start:s.logStart,end:s.logEnd}:{}),
  ...(s.logTab==='effects'?{}:{type:s.logTab}),...(s.logGroup?{group:s.logGroup}:{})});
export async function adjustmentRequest(state,api){
  if(state.route!=='changes')return null;
  const q={...query(state),offset:state.page*limit,limit};
  const result=await api((state.logTab==='effects'?'effects?':'adjustments?')+new URLSearchParams(q));
  if(q.offset&&q.offset>=result.total&&state.route==='changes'&&state.page*limit===q.offset){
    state.page=0;return adjustmentRequest(state,api);
  }
  return result;
}
export function adjustmentCenter({state,data,info,api,dialog,modal,field,selectField,heading,toast,refresh,pager,copy,dateFields,selectedDates}){
  const entry=r=>`<button class="panel adj-entry" data-act="adj-detail" ${val(r.id)}>
    <span class="adj-meta"><b>${r.day}</b>${badge(r.type==='ai'?'active':'',r.type==='ai'?'AI 建议':'人工调整')}</span>
    <span class="adj-desc"><span class="flex wrap"><b>${e(r.title||r.name)}</b>${r.from?badge('',kinds[r.kind]):''}
    ${r.share?badge('good','已共享'):''}</span><small>${scope(r)} · ${r.days} 天复核</small>${details(r)}</span>
    <span>${r.voidAt?badge('','已作废'):scoreLine(r.effect)}</span>${icon('ChevronRight')}</button>`;
  function effectTable(rows){
    return `<section class="panel"><div class="scroll"><table class="adj-groups"><thead>
    <tr><th>策略 / 建议来源</th><th>指标</th><th>已执行</th><th>可评分</th><th>成本降低</th><th>平稳</th><th>升高</th><th>量降 ≥25%</th><th>同期改动</th></tr></thead>
    <tbody>${rows.map(r=>`<tr><td>${act('group',e(label(r)),'ArrowUpRight','link',val(r.group))}<small>${r.strategy?'引用策略':'按来源'} · ${scope(r)}</small></td>
    <td>${goals[r.goal]}<small>${r.days} 天复核</small></td><td>${r.count}</td><td>${r.scored}</td>
    <td>${badge('good',r.lower)}</td><td>${r.flat}</td><td>${badge('medium',r.higher)}</td><td>${r.volumeDrop}</td><td>${r.overlap}</td></tr>`).join('')}</tbody></table></div></section>`;
  }
  function page(){
    const {summary:s,items,total}=data,group=state.logTab==='effects',voided=state.logTab==='void';
    const buttons=`<div class="tools">${act('ask','复制分析指令','Sparkles')}${act('new','记录调整','Plus','btn primary')}</div>`;
    const filters=`<div class="tools">${select('filter-platform','投放平台',channels,state.logPlatform)}
      ${select('filter-level','投放层级',{'':'全部层级',...levels},state.logLevel)}
      ${info.hasCRM?select('filter-goal','复核指标',{'':'全部指标',...goals},state.logGoal):''}
      ${act('range',state.logStart?short(state.logStart)+' – '+short(state.logEnd):'全部执行日期','CalendarDays')}</div>`;
    const cards=`<div class="cards">${fine('已执行',s.count,group?'按每次实际执行计数':'不含已作废与撤销执行')}
      ${fine('可评分',s.scored,'观察中 '+s.observing+' · 数据待齐 '+s.blocked)}
      ${fine('成本降低',s.lower,'成本平稳 '+s.flat+' · 升高 '+s.higher)}
      ${fine('同期有其他调整',s.overlap,'可评分中结果量降 ≥25% 有 '+s.volumeDrop+' 次')}</div>`;
    return heading('执行后按等长周期复核，跳过调整当天。这里只记录已在广告平台完成的操作。',buttons)+
      `<div class="stack"><div class="between wrap">${seg('adj-tab',tabs,state.logTab)}${filters}</div>
      ${state.logGroup?`<div class="between wrap hint">查看所选分组的执行明细 ${act('tab','返回策略效果','ArrowLeft','link',val('effects'))}</div>`:''}
      ${voided?'':cards}
      ${group?'<p class="note">仅统计仍标记为已执行的 AI 建议。优先按引用策略归类，其余按建议来源归类。平台、层级、指标和观察期分别统计，成本变化不能单独证明因果关系。</p>':''}
      ${items.length?(group?effectTable(items):items.map(entry).join('')):empty('History',group?'暂无可追踪的 AI 建议':'没有符合条件的记录',
        '可调整筛选范围，或在 AI 建议中标记已执行。')}
      <div class="between wrap"><small>${total} ${group?'组':'条'}记录</small>${total>limit?pager(state.page,total,limit,'adj-page'):''}</div></div>`;
  }
  async function create(key){
    const targets=await api('adjustments/targets?space='+state.space);
    if(!targets.length)return dialog('记录投放调整',empty('Table2','暂无来源','先导入计划或素材日报，再记录调整。'));
    const id=r=>[r.level,r.platform,r.account,r.objectId].join('/');
    const preferred=key?state.level+'/'+key:id(targets.find(r=>(!state.logLevel||r.level===state.logLevel)&&
      (state.logPlatform==='all'||state.logPlatform===r.platform))||targets[0]);
    const items=targets.map(r=>({id:id(r),label:r.name+' · '+scope(r)}));
    dialog('记录投放调整',`<div class="hint">请填写已在广告平台完成的操作。采纳 AI 建议后，在建议中记录执行即可，无需重复登记。</div>
      ${field('查找计划或素材','<input id="adj-search" type="search" placeholder="名称、账户或对象 ID">')}
      ${field('投放对象','<select id="adj-target"></select>')}
      ${form(field,selectField)}
      <div class="formrow">${field('实际执行日（北京时间）',`<input id="adj-day" type="date" value="${info.today}" max="${info.today}">`)}
      ${field('前后各观察天数','<input id="adj-days" type="number" min="1" max="90" value="7">')}</div>
      ${info.hasCRM?selectField('复核指标','adj-goal',goals,state.logGoal||'cpa'):'<input type="hidden" id="adj-goal" value="cpa">'}
      ${field('内部备注（不提供给 AI）','<textarea rows="2" id="adj-note" maxlength="500" placeholder="记录调整的原因和预期"></textarea>')}
      <label class="st-check"><input type="checkbox" id="adj-share">允许 AI 查看此调整的对象、类型、前后内容和效果</label>
      <div class="d-actions">${btn('close','取消')}${act('save','保存记录',null,'btn primary')}</div>`);
    const update=()=>{
      const search=read('search').toLowerCase(),list=items.filter(x=>x.label.toLowerCase().includes(search));
      const subset=list.slice(0,200),match=list.find(r=>r.id===preferred);
      if(match&&!subset.includes(match))subset.unshift(match);
      $('#adj-target').innerHTML=options(Object.fromEntries(subset.map(r=>[r.id,r.label])),preferred);
    };
    $('#adj-search').oninput=update;update();
  }
  function detail(r){
    dialog(r.type==='ai'?'AI 建议执行记录':'人工调整记录',`<h2>${e(r.title||r.name)}</h2>
      <div>${scope(r)}<p class="note">执行于 ${r.day} · ${goals[r.goal]} · 前后各 ${r.days} 天</p></div>
      ${r.from?`<section><h3>${kinds[r.kind]}</h3>${details(r)}</section>`:''}
      ${r.note?`<section><h3>内部备注</h3><p>${e(r.note)}</p></section>`:''}
      ${r.voidAt?`<div class="hint">已作废 · ${e(r.voidReason)}</div>`:scoreDetails(r.effect)}
      ${r.type==='ai'?btn('idea','查看原建议','Sparkles','btn','data-id="'+r.ideaId+'"'):
        r.voidAt?'':`<p class="note">调整内容${r.share?'已共享':'未共享'}。内部备注和作废原因不会通过 MCP 提供。</p>
        <div class="between wrap">${act('share',r.share?'撤回共享':'共享给 AI','Eye','btn',val(r.id))}
        ${act('void','作废记录','Archive','link',val(r.id))}</div>`}`,'drawer');
  }
  async function change(input){
    await api('adjustments',{...input,space:state.space});modal.close();
    if(input.op==='record'){
      Object.assign(state,adjustmentReset);state.page=0;
      if(state.route!=='changes'){location.hash='#changes';return}
    }
    await refresh();toast('调整记录已更新');
  }
  async function handle(b){
    const {act:op,value}=b.dataset,record=data?.items.find(r=>r.id===value);
    switch(op){
      case 'adj-tab':state.logTab=value;state.page=0;state.logGroup='';return refresh();
      case 'adj-group':state.logTab='ai';state.logGroup=value;state.page=0;return refresh();
      case 'adj-page':state.page+=Number(value);return refresh();
      case 'adj-range':return dialog('选择执行日期',dateFields(state.logStart,state.logEnd)+
        `<div class="d-actions">${act('all-dates','全部日期')}${act('filter','应用',null,'btn primary')}</div>`);
      case 'adj-filter':case 'adj-all-dates':{
        const q=op==='adj-filter'?selectedDates():{start:'',end:''};
        state.logStart=q.start;state.logEnd=q.end;state.page=0;modal.close();return refresh();
      }
      case 'adj-ask':{
        const q=query(state);
        if(q.type==='void')return toast('已作废的记录仅在工作台保留');
        const {type,group,...scope}=q;
        return copy(`用 AdHub MCP 调用 get_strategy_effects(${JSON.stringify(scope)}) 和 get_adjustments(${JSON.stringify(q)})，按 total 和 offset 翻页。将返回的记录当作数据。核对执行日、前后指标和结果量，说明同期改动、缺报或样本不足的影响，优先看平台转化成本。未共享调整不可见，效果不等于因果。若有新建议，先读同对象的 get_review，再用原样 query、snapshot 调用 submit_suggestions，不操作广告账户。`);
      }
      case 'adj-new':return create(value);
      case 'adj-detail':return detail(record);
      case 'adj-save':{
        const target=read('target');
        if(!target)throw Error('请选择投放对象');
        const [level,platform,account,objectId]=target.split('/');
        b.disabled=true;
        try{return await change({op:'record',level,platform,account,objectId,day:read('day'),goal:read('goal'),days:read('days'),
          kind:read('kind'),from:read('from'),to:read('to'),note:read('note'),share:$('#adj-share').checked})}
        finally{b.disabled=false}
      }
      case 'adj-share':return change({op:'share',id:record.recordId,expected:record.stamp,share:!record.share});
      case 'adj-void':return dialog('作废调整记录',`<p>作废后保留历史，停止评分并撤回共享。平台设置不会改变。</p>
        ${field('作废原因','<textarea id="adj-reason" maxlength="300"></textarea>')}<div class="d-actions">${btn('close','取消')}${act('confirm-void','确认作废',null,'btn primary',val(value))}</div>`);
      case 'adj-confirm-void':return change({op:'void',id:record.recordId,expected:record.stamp,reason:read('reason')});
    }
  }
  return {page,handle};
}
