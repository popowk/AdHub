import { $,e,btn,icon,badge,levels,channels,options } from './view.js';
import { readFile,parseFeedback,feedbackTemplate,download } from './import.js';

const labels={ready:'新增回访',replace:'覆盖已有',unchanged:'无变化',missing:'未匹配',ambiguous:'待确认',duplicate:'重复',invalid:'格式异常'};
const tones={ready:'good',replace:'medium',ambiguous:'medium',missing:'high',duplicate:'high',invalid:'high'};
const blocked=new Set(['missing','ambiguous','duplicate','invalid']);
const numbers=v=>[v.leads,v.qualified,v.pending,v.quoted,v.won];
const describe=r=>[channels[r.platform]||'',r.account,levels[r.level]||'',r.objectId].filter(Boolean).join(' / ');
const batchSize=20;

export function openFeedback({state,dialog,modal,field,selectField,api,afterImport}){
  dialog('导入销售回访',`<div class="hint">${state.space==='demo'?'当前为演示空间。':''}仅匹配正式空间，按获客日期归因。逐条线索在本机汇总，仅回填五项统计。</div>
    <div class="formrow">${selectField('投放平台','input-platform',{'':'自动识别',local:channels.local,ad:channels.ad},'')}
    ${selectField('报表层级','input-level',{'':'自动识别',...levels},'')}</div>
    ${field('限定账户（选填）','<input id="input-account" placeholder="留空允许跨账户匹配，文件内的 ID 优先">')}
    <div class="between wrap"><b>下载模板</b><div class="tools">${btn('fb-summary','按日汇总','Download','link')}${btn('fb-detail','逐条线索','Download','link')}</div></div>
    <label class="pick" id="drop">${icon('FileUp')}<b id="file-name">选择或拖入销售回访表</b>
      <small>支持 CSV、TSV、XLSX 首个工作表 · 12 MB 以内</small><input id="file" type="file" accept=".csv,.tsv,.txt,.xlsx" hidden></label>
    <details class="pl-days"><summary>匹配与去重规则</summary><p class="note">先按获客日和 ID 匹配，缺 ID 才按准确名称匹配。重名或跨账户重号需手动选择。请使用文本格式保存 ID。平台视频 ID 请先核对相应的投放素材 ID。</p>
      <p class="note">逐条线索按本文件内的线索 ID 去重，填写待核实、无效、有效项目、已报价或已成交。报价与成交均计入有效项目，按当前阶段分别统计。线索 ID 和联系方式不会随汇总上传。请提供每个来源当日的完整结果，不能把增量当作完整数据覆盖。</p></details>
    <div id="preview" class="stack"></div><div class="d-actions">${btn('close','取消')}<button id="commit" type="button" class="btn primary" disabled>确认回填</button></div>`,'wide');
  const confirm=$('#commit'),area=$('#preview'),error=modal.querySelector('.error');
  let matrix,parsed,report,revision=0,tab='all',page=0,locked=false,timer;
  const fail=err=>{error.hidden=false;error.textContent=err.message};
  modal.addEventListener('close',()=>{
    ++revision;clearTimeout(timer);
    matrix=parsed=report=null;
    if(confirm.isConnected){$('#file').value='';area.textContent=''}
  },{once:true});
  const controls=()=>({platform:$('#input-platform').value,account:$('#input-account').value.trim(),level:$('#input-level').value});
  for(const k of ['detail','summary'])modal.querySelector('[data-act=fb-'+k+']').onclick=()=>download('AdHub-CRM-'+k+'.csv',feedbackTemplate(k));
  function enable(){
    if(!report||locked){confirm.disabled=true;return}
    const c=report.counts;
    confirm.disabled=!(c.ready+c.replace)||(c.blocked&&!$('#fb-skip')?.checked)||(c.replace&&!$('#fb-replace')?.checked);
    confirm.textContent='确认回填 '+(c.ready+c.replace)+' 行';
  }
  function render(){
    const {items,counts:c}=report;
    const group=items.filter(r=>tab==='all'||(tab==='blocked'?blocked.has(r.status):r.status===tab));
    const pages=Math.max(1,Math.ceil(group.length/batchSize));page=Math.max(0,Math.min(page,pages-1));
    const slice=group.slice(page*batchSize,(page+1)*batchSize);
    const line=r=>{
      const v=parsed.rows[r.index],t=r.target;
      const choices=r.options?`<select class="fb-choices" data-index="${r.index}" aria-label="选择第 ${parsed.lines[r.index]} 行投放来源">
        <option value="">${e(r.reason)}</option>${r.options.map(o=>`<option value="${e(o.key)}">${e(o.name)} · ${e(describe(o))}</option>`).join('')}</select>
        ${r.optionCount>20?'<small>仅显示前 20 项，请补充账户或 ID</small>':''}`:'';
      return `<tr><td>${parsed.lines[r.index]}<small>${e(v.day)}</small></td>
        <td>${e(t?.name||v.name||v.objectId||'—')}<small>${e(describe(t||v))}</small>${choices}
        ${r.reason&&!choices?`<small class="fb-reason">${e(r.reason)}</small>`:''}</td>
        <td>${r.before&&r.status==='replace'?`<small>原　${numbers(r.before).join(' / ')}</small>`:''}${e(numbers(v).join(' / '))}</td>
        <td>${badge(tones[r.status]||'',labels[r.status])}${r.method?`<small>${({id:'ID 匹配',name:'名称匹配',manual:'人工指定'})[r.method]}</small>`:''}
        ${v.resolution?`<button type="button" class="link" data-reset="${r.index}">重选来源</button>`:''}</td></tr>`;
    };
    area.innerHTML=`<div class="between wrap"><h3>匹配结果 · ${items.length} 组</h3>
       <small>${parsed.detail?'线索 '+parsed.sourceCount+' 行，去重 '+parsed.duplicates+' 行':'汇总表 · 跳过全空回访 '+parsed.empty+' 行'}</small></div>
      <div class="tools">${badge('good','新增 '+c.ready)}${badge('medium','覆盖 '+c.replace)}${badge('','无变化 '+c.unchanged)}${badge(c.blocked?'high':'','异常 '+c.blocked)}
      ${c.blocked?btn('fb-export','导出异常行','Download','link'):''}</div>
      <div class="between wrap"><select id="fb-tab" aria-label="筛选回访状态">${options({all:'全部记录',blocked:'全部异常',...labels},tab)}</select>
      <div class="flex">${btn('fb-prev',icon('ChevronLeft'),null,'ghost',page?'':'disabled')}${page+1} / ${pages}${btn('fb-next',icon('ChevronRight'),null,'ghost',page+1>=pages?'disabled':'')}</div></div>
      <div class="scroll fb-table"><table><thead><tr><th>来源行</th><th>投放来源</th><th>留资 / 有效 / 待核 / 报价 / 成交</th><th>处理</th></tr></thead>
      <tbody>${slice.map(line).join('')}</tbody></table></div>
      <div class="note">筛选只影响预览，确认时处理整份文件。无变化的行会自动略过。</div>
      ${c.blocked?`<label class="st-check"><input type="checkbox" id="fb-skip">跳过 ${c.blocked} 行异常，仅回填匹配通过的来源</label>`:''}
      ${c.replace?`<label class="st-check"><input type="checkbox" id="fb-replace">已核对完整日汇总，允许覆盖 ${c.replace} 行原回访</label>`:''}`;
    $('#fb-tab').onchange=ev=>{tab=ev.target.value;page=0;render()};
    for(const k of ['prev','next'])area.querySelector('[data-act=fb-'+k+']').onclick=()=>{page+=k==='prev'?-1:1;render()};
    area.querySelectorAll('input[type=checkbox]').forEach(el=>el.onchange=enable);
    area.querySelectorAll('[data-index]').forEach(el=>el.onchange=()=>{
      parsed.rows[el.dataset.index].resolution=el.value;preview(false);
    });
    area.querySelectorAll('[data-reset]').forEach(el=>el.onclick=()=>{delete parsed.rows[el.dataset.reset].resolution;preview(false)});
    const exportBtn=area.querySelector('[data-act=fb-export]');
    if(exportBtn)exportBtn.onclick=()=>download('AdHub-CRM-issues.csv',[[...feedbackTemplate()[0],'原表行','原因'],
      ...items.filter(r=>blocked.has(r.status)).map(r=>{
        const v=parsed.rows[r.index];
        return [v.day,channels[v.platform]||v.platform,v.account,levels[v.level]||v.level,v.objectId,v.name,...numbers(v),parsed.lines[r.index],r.reason];
      })]);
    enable();
  }
  async function preview(reparse=true){
    const current=++revision;
    report=null;confirm.disabled=true;error.hidden=true;
    area.textContent='正在核对正式投放记录…';
    try{
      if(reparse){tab='all';page=0;parsed=parseFeedback(matrix,controls())}
      const result=await api('feedback/preview',{space:'live',rows:parsed.rows});
      if(current!==revision||!confirm.isConnected)return;
      report=result;render();
    }catch(err){if(current===revision&&confirm.isConnected){area.textContent='';fail(err)}}
  }
  async function load(file){
    if(!file||locked)return;
    clearTimeout(timer);const current=++revision;
    matrix=report=null;confirm.disabled=true;error.hidden=true;area.textContent='';
    $('#file-name').textContent=file.name;
    try{
      const data=await readFile(file);
      if(current===revision&&confirm.isConnected){matrix=data;await preview()}
    }catch(err){if(current===revision)fail(err)}
  }
  $('#file').onchange=ev=>load(ev.target.files[0]);
  $('#drop').ondragover=ev=>{ev.preventDefault();$('#drop').classList.add('in')};
  $('#drop').ondragleave=()=>$('#drop').classList.remove('in');
  $('#drop').ondrop=ev=>{ev.preventDefault();$('#drop').classList.remove('in');load(ev.dataTransfer.files[0])};
  for(const id of ['input-level','input-platform','input-account'])$('#'+id).oninput=()=>{
    if(!matrix||locked)return;
    ++revision;clearTimeout(timer);confirm.disabled=true;report=null;area.textContent='正在更新…';
    timer=setTimeout(()=>{if(confirm.isConnected)preview()},200);
  };
  confirm.onclick=async()=>{
    if(!report||locked)return;
    locked=true;confirm.disabled=true;confirm.textContent='正在回填…';
    const v={space:'live',rows:parsed.rows,snapshot:report.snapshot,skipBlocked:!!$('#fb-skip')?.checked,allowReplace:!!$('#fb-replace')?.checked};
    const ui=modal.querySelectorAll('input,select,button:not([data-act=close])');ui.forEach(n=>n.disabled=true);
    try{
      const result=await api('feedback/apply',v);
      if(!confirm.isConnected||!modal.open)return;
      const platform=result.platforms.length===1?result.platforms[0]:'all';
      await afterImport({level:result.levels[0],platform,account:platform==='all'?'':controls().account},result,true);
    }catch(err){
      locked=false;ui.forEach(n=>n.disabled=false);
      if(confirm.isConnected&&modal.open){await preview(false);fail(err)}
    }
  };
}

// A one-row update uses the same preview and atomic apply as file imports.
export function quickFeedback(r,{api,modal,dialog,field,refresh,toast}){
  const {day,level,account,platform,objectId,name}=r;
  const fields={leads:'去重留资',qualified:'有效项目',pending:'待核实',quoted:'已报价',won:'已成交'};
  const inputs=Object.entries(fields).map(([id,label])=>field(label,
    `<input id="quick-${id}" type="number" min="0" step="1" required inputmode="numeric" value="${r.feedback?.[id]??''}">`)).join('');
  dialog('回填当日销售结果',`<div><h3>${e(name)}</h3><p class="note">${day} · ${e(describe(r))}</p></div>
    <p>填写这个来源在获客日的完整结果。只更新回访数字，消耗和平台转化保持不变。</p>
    <div class="formrow" id="quick-fields">${inputs}</div>
    <div class="between wrap"><small>没有留资时五项均为 0。</small><button type="button" id="quick-none" class="link">确认无留资</button></div>
    <div id="quick-summary" class="stack" hidden></div>
    <div class="d-actions">${btn('close','取消')}<button id="quick-save" class="btn primary" type="button">核对结果</button></div>`);
  const group=$('#quick-fields'),save=$('#quick-save'),empty=$('#quick-none'),summary=$('#quick-summary'),error=modal.querySelector('.error');
  const controls=[...group.querySelectorAll('input'),empty,save];
  const current=()=>save.isConnected&&modal.open;
  let approval;
  const reset=()=>{
    approval=null;save.textContent='核对结果';summary.hidden=true;error.hidden=true;
  };
  group.oninput=reset;
  empty.onclick=()=>{reset();group.querySelectorAll('input').forEach(el=>el.value='0')};
  save.onclick=async()=>{
    const row={day,level,account,platform,objectId,name};
    for(const id of Object.keys(fields)){
      const input=$('#quick-'+id);
      if(!input.reportValidity())return;
      row[id]=input.value;
    }
    controls.forEach(el=>el.disabled=true);
    error.hidden=true;
    try{
      if(approval){
        await api('feedback/apply',approval);
        if(current())modal.close();
        toast('已回填 '+day+' 的销售结果');
        await refresh(true);
        return;
      }
      const request={space:'live',rows:[row]};
      const result=await api('feedback/preview',request);
      if(!current())return;
      const item=result.items[0];
      if(item.status==='unchanged')throw Error('回访结果没有变化');
      if(!['ready','replace'].includes(item.status))throw Error(item.reason||'请刷新数据后核对来源');
      const replace=item.status==='replace';
      const line=(label,v)=>`<tr><td>${label}</td>${numbers(v).map(n=>'<td>'+n+'</td>').join('')}</tr>`;
      summary.innerHTML=`<div class="scroll"><table class="quick-table"><thead><tr><th></th><th>留资</th><th>有效</th><th>待核实</th><th>报价</th><th>成交</th></tr></thead>
        <tbody>${replace?line('原有',item.before):''}${line('本次',item.after)}</tbody></table></div>
        ${replace?'<p class="note">确认后会覆盖表中原有的五项回访结果。</p>':''}`;
      summary.hidden=false;
      approval={...request,snapshot:result.snapshot,allowReplace:replace};
      save.textContent=replace?'确认覆盖回访':'确认回填';
    }catch(err){
      if(current()){reset();error.hidden=false;error.textContent=err.message}
      else toast(err.message);
    }finally{controls.forEach(el=>el.disabled=false)}
  };
}
