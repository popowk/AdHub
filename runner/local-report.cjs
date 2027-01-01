'use strict';
const root='https://localads.chengzijianzhan.cn';
function accountFrom(value){
  try{
    const u=new URL(value),ids=u.searchParams.getAll('advid');
    if(u.origin===root&&!u.username&&!u.password&&u.pathname.startsWith('/lamp/pc/')&&
      ids.length===1&&/^[1-9]\d{4,24}$/.test(ids[0]))return ids[0];
  }catch{}
  return '';
}
function reportURL(account){
  if(!/^[1-9]\d{4,24}$/.test(account))throw Error('账户 ID 无效');
  return root+'/lamp/pc/data2/standard?advid='+account+'&from=%2Flamp%2Fpc%2Fhome';
}

// Both live material and audience tables default to one Douyin account.
// Verify the selected ID in the menu. A display name need not be unique.
function liveReportFilter(author,wanted,ui){
  const {all,label,text,checkAccount,ready,busy,wait,ensure,pause}=ui;
  const selector=()=>{
    const list=all('.ovui-select').filter(n=>(author?/^抖音号[:：]/:/^提升目标[:：]/).test(label(n))&&!n.closest('a,form,table,[role=dialog]'));
    if(list.length===1)return author?list[0].querySelector('.ovui-custom-input'):all('input',list[0])[0];
  };
  let expected='',previous='';
  const picked=()=>author?text(selector()?.querySelector('.oc-typography-value-int')):selector()?.value;
  const selectScope=async(value,restore=false)=>{
    checkAccount();ensure(ready()&&!all('.ovui-modal').length,'filter');
    // A newly mounted selector can display an empty label or a loading
    // placeholder before the account list and its selection have arrived.
    await wait(()=>!busy()&&picked(),'filter',6400);
    await pause(350);
    const field=await wait(()=>!busy()&&picked()&&selector(),'filter',5400);
    const origin=picked();
    checkAccount();field.click();
    const key=n=>author?text(n).match(/ID[:：]\s*([1-9]\d{4,24})\b/)?.[1]:label(n);
    const display=n=>author?text(n).split('\n')[0].trim():label(n);
    const options=await wait(()=>{
      const list=all('.ovui-select__options .ovui-option').filter(n=>!n.closest('table,form,a,[role=dialog]'));
      return list.some(n=>key(n)===value)&&list.some(n=>n.classList.contains('ovui-option--selected')&&display(n)===origin)&&list;
    },'filter',5400);
    const current=options.filter(n=>n.classList.contains('ovui-option--selected'));
    const next=options.filter(n=>key(n)===value&&!n.classList.contains('ovui-option--disabled'));
    const active=current.length===1&&key(current[0]);
    ensure(active&&origin===display(current[0])&&next.length===1&&(!restore||active===wanted),'filter');
    if(!author)ensure(options.length===2&&options.every(n=>['非直播全域商品购买','直播全域商品购买'].includes(key(n))),'filter');
    if(!restore)previous=active;
    const name=display(next[0]);
    checkAccount();ensure(next[0].isConnected&&ready(),'filter');
    next[0].click();await pause(900);
    await wait(()=>!busy()&&picked()===name&&!all('.ovui-option').length,'filter',5600);
    // Re-open to verify the numeric ID even when two display names match.
    if(author){
      checkAccount();selector().click();
      await wait(()=>{
        const selected=all('.ovui-select__options .ovui-option--selected');
        return selected.length===1&&key(selected[0])===value&&display(selected[0])===name;
      },'filter',4800);
      selector().click();await wait(()=>!all('.ovui-option').length,'filter',2500);
    }
    expected=name;
  };
  return {
    apply:()=>selectScope(wanted),
    matches:()=>!!expected&&picked()===expected,
    async restore(){if(previous&&previous!==wanted)await selectScope(previous,true)}
  };
}

// Use the visible calendar in the current report. Both dates are read back
// after every selection. Long jumps use overlapping ranges because the picker
// limits each endpoint relative to the other one.
async function selectReportDates(target,ui){
  const {all,click,wait,checkAccount,readDate,busy,pause,fieldName=k=>k,maxDays=30}=ui;
  const shift=(d,n)=>new Date(Date.parse(d)+n*86400000).toISOString().slice(0,10);
  const cells=()=>all('td.ovui-date__cell--inview[title]').filter(n=>/^\d{4}-\d\d-\d\d$/.test(n.title));
  const month=d=>Number(d.slice(0,4))*12+Number(d.slice(5,7));
  async function pick(value){
    for(let moves=0;moves<30;moves++){
      checkAccount();
      const list=await wait(()=>cells().length&&cells(),'报表日历未打开',3500);
      const hit=list.find(n=>n.title===value);
      if(hit){
        if(hit.classList.contains('ovui-date__cell--disabled')||hit.classList.contains('oc-picker-cell-disabled'))
          throw Error('平台未开放该日期 '+value);
        click(hit);
        return;
      }
      const a=month(list[0].title),b=month(list[list.length-1].title),m=month(value);
      const dir=m<a?'prev':'next';
      const unit=m<=a-12||m>=b+12?'year':'month';
      const buttons=all('.ovui-date__header-'+dir+'-'+unit+':not(.ovui-date__header-'+dir+'-icon--hidden)');
      if(buttons.length!==1)throw Error('日历翻页按钮不明确');
      click(buttons[0]);
      // The picker reuses cells when two months start on the same weekday.
      // Compare the rendered month with the number captured before the click.
      await wait(()=>{
        const first=cells()[0];
        return first&&(dir==='prev'?month(first.title)<a:month(first.title)>a);
      },'日历翻页失败',3000);
    }
    throw Error('日期不在可查询范围');
  }
  // Older ad accounts can predate the standard lookback by several years.
  // Keep the bounded calendar hops and all per-selection checks.
  for(let jump=0;jump<14;jump++){
    const start=readDate('开始时间'),end=readDate('结束时间');
    if(start===target.start&&end===target.end)return;
    if(![start,end].every(d=>/^\d{4}-\d\d-\d\d$/.test(d)))throw Error('报表日期未就绪');
    // Select the older side first when going backwards, and vice versa.
    const forward=target.end>end;
    let a=target.start,b=target.end;
    if(a<shift(end,-365)){b=shift(end,-315);a=shift(b,1-maxDays)}
    if(b>shift(start,365)){a=shift(start,315);b=shift(a,maxDays-1)}
    const field=forward?'结束时间':'开始时间';
    const inputs=all('input[placeholder="'+fieldName(field)+'"]');
    if(inputs.length!==1)throw Error('日期选择框不明确');
    checkAccount();
    inputs[0].focus();
    click(inputs[0]);
    await pick(forward?b:a);
    await wait(()=>readDate(field)===(forward?b:a)&&cells().length,'首个日期未选中',3500);
    await pause(120);
    await pick(forward?a:b);
    await wait(()=>!cells().length&&readDate('开始时间')===a&&readDate('结束时间')===b,'报表日期选择未生效',5000);
    await pause(400);
    await wait(()=>!busy(),'日期切换后未完成加载');
    checkAccount();
  }
  throw Error('历史区间未能定位');
}

// An empty placeholder also appears during loading. Require a complete
// known overview, all zeroes, and the settled empty state on each tab.
function confirmedEmpty(all,clean){
  const empty=all('.data-wrap-new .oc-empty');
  if(empty.length!==1||clean(empty[0])!=='暂无数据'||all('.data-wrap-new table.ovui-table').length)return false;
  if(all('.ovui-message,.ovui-notification,[role="alert"],.data-wrap-new').some(n=>/失败|超时|错误|无权限|重新登录|重试|频繁|异常/.test(clean(n))))return false;
  const cards=all('.oc-promotion-data-overview-content .oc-statistic').map(n=>n.innerText.trim().split(/\n+/).map(s=>s.trim().replace(/（/g,'(').replace(/）/g,')')));
  const zero=label=>{
    const hits=cards.filter(c=>c[0]===label);
    return hits.length===1&&/^0(?:\.0+)?$/.test(hits[0][1]);
  };
  return ['消耗(元)','展示次数','点击次数'].every(zero)||
    cards.length===3&&['消耗(元)','私信留资数','转化成本(元)'].every(zero);
}

// Split only a rejected read, never an unacknowledged write. Both smaller
// ranges must independently reconcile before returning one original window.
async function readCheckedRange(range,load,narrow=false,depth=0){
  const first=Date.parse(range.start)/86400000,last=Date.parse(range.end)/86400000;
  // After a rejected large read, skip the already failed large pages.
  // Five halvings cover any legal 30-day window down to a single date.
  if(!narrow||last-first<5){
    try{return await load(range)}
    catch(error){
      if(depth>=(narrow?5:2)||range.start===range.end||!['重复的日期和对象 ID','明细数量与汇总不符','翻页期间汇总有变化，等待重新核对'].includes(error.message))throw error;
    }
  }
  const mid=Math.floor((first+last)/2),iso=d=>new Date(d*86400000).toISOString().slice(0,10);
  const left=await readCheckedRange({start:range.start,end:iso(mid)},load,narrow,depth+1);
  const right=await readCheckedRange({start:iso(mid+1),end:range.end},load,narrow,depth+1);
  if(left.account!==right.account||left.today!==right.today||left.start!==range.start||left.end!==iso(mid)||
     right.start!==iso(mid+1)||right.end!==range.end||!left.backfill||!right.backfill||
     left.metric&&right.metric&&left.metric!==right.metric)throw Error('分段报表账户、日期或口径变化');
  return {...left,end:range.end,empty:left.empty&&right.empty,metric:left.metric||right.metric,
    project:left.project.concat(right.project),video:left.video.concat(right.video)};
}

// A busy video page may not remain stable across today's and six closed
// days' pages. Keep the full settled range and independently verify preview.
async function recentPreview(range,yesterday,load){
  try{return await load(range)}
  catch(err){
    if(!/重复的日期和对象 ID|报表翻页不完整/.test(err.message))throw err;
    const past=await load({start:range.start,end:yesterday});
    const live=await load({start:yesterday,end:range.end});
    if(past.account!==live.account||past.today!==range.end||live.today!==range.end||past.start!==range.start||
      past.end!==yesterday||live.start!==yesterday||live.end!==yesterday||past.empty||!live.preview||
      !live.metric||past.metric!==live.metric)throw err;
    return {...past,preview:live.preview};
  }
}

// Header cells and values can arrive after the IDs and dates. Do not infer a
// generic conversion column just because a lead header has not arrived yet.
function reportFields(labels,cells){
  const fields={};
  for(const key of ['营销场景','投放类型','投放目的','优化目标','出价方式','项目类型','营销目的','投放模式','计费类型','深度转化目标']){
    const i=labels.indexOf(key);
    if(i<0||i!==labels.lastIndexOf(key)||cells.length!==labels.length)continue;
    const value=cells[i]?.innerText?.trim()||'';
    if(value&&value.length<=80&&!/[\u0000-\u001f]/.test(value)&&!/^([-—–]+|无|暂无|暂无数据|加载中|全部|未知)$/.test(value))fields[key]=value;
  }
  return Object.keys(fields).length?{reportFields:fields}:{};
}

function localColumns(labels,dateLabel){
  const normalized=labels.map(s=>s.replace(/[\s\u200b-\u200d\ufeff]/g,'').replace(/（/g,'(').replace(/）/g,')'));
  const one=label=>normalized.indexOf(label)>=0&&normalized.indexOf(label)===normalized.lastIndexOf(label);
  const lead='线索留资数(计费时间)';
  const metric=normalized.includes(lead)?lead:'转化数';
  if(!one(metric))return {error:normalized.includes(metric)?'转化列重复':'转化列未加载'};
  const required=[dateLabel,'消耗(元)','展示次数','点击次数',metric];
  if(!required.every(one))return {error:'报表基础指标列未就绪'};
  const [dateCol,...cols]=required.map(k=>normalized.indexOf(k));
  return {dateCol,cols,metric};
}

// Add only absent base counters. Keep explicit metrics and attribution
// clocks intact. Duplicate columns and missing dates require a new read.
function missingLocalColumns(labels,dateLabel,preferred){
  const lead='线索留资数(计费时间)';
  // A transaction layout omits lead collection. Request the platform's
  // generic conversion count there, never the number of orders.
  preferred??=labels.includes('总成交订单数')?'转化数':lead;
  const metric=labels.includes(lead)?lead:labels.includes('转化数')?'转化数':preferred;
  const needed=['消耗(元)','展示次数','点击次数',metric];
  if(![lead,'转化数'].includes(metric)||!labels.includes(dateLabel)||
     [...needed,dateLabel].some(k=>labels.indexOf(k)!==labels.lastIndexOf(k)))return [];
  return needed.filter(k=>!labels.includes(k));
}

// Runs in a separate Chromium world on the visible standard report.
async function collect(account,today,preview=false,history=null,detail=null,narrow=false){
  const visible=n=>n&&n.getClientRects().length>0&&getComputedStyle(n).visibility!=='hidden';
  const all=s=>Array.from(document.querySelectorAll(s)).filter(visible);
  const text=n=>n?.innerText?.trim()||'';
  const clean=n=>text(n).replace(/\s/g,'').replace(/（/g,'(').replace(/）/g,')');
  const pause=ms=>new Promise(r=>setTimeout(r,ms));
  const requireValue=(ok,m)=>{if(!ok)throw Error(m)};
  const checkAccount=()=>{
    requireValue(location.origin==='https://localads.chengzijianzhan.cn'&&location.pathname==='/lamp/pc/data2/standard'&&
      accountFrom(location.href)===account,'请重新登录本地推');
    const labels=all('button.ovui-dropdown-button,[role="button"].ovui-dropdown-button').map(n=>text(n).match(/ID[:：]\s*(\d+)/)?.[1]).filter(Boolean);
    requireValue(labels.length===1&&labels[0]===account,'当前登录账户与任务不匹配');
  };
  async function wait(fn,msg,ms=18000){
    const end=Date.now()+ms;
    // A background timer may wake up after the deadline. Check the
    // current UI once more before failing a column restoration.
    for(;;){
      const result=fn();
      if(result)return result;
      const left=end-Date.now();
      if(left<=0)throw Error(msg);
      await pause(Math.min(250,left));
    }
  }
  const tab=name=>all('.ovui-tabs__tab').find(n=>clean(n)===name);
  const active=name=>tab(name)?.classList.contains('ovui-tabs__tab--active');
  const busy=()=>all('.ovui-spin__block').length>0;
  const readDate=placeholder=>all('input[placeholder="'+placeholder+'"]')[0]?.value;
  const day=offset=>new Date(Date.parse(today)+offset*86400000).toISOString().slice(0,10);
  const hourly=detail?.mode==='hours',filtered=detail?.mode==='pairs';
  const dateLabel=hourly?'时间-小时':'时间-天';
  let target=detail||history||{start:day(-6),end:preview?today:day(-1)};
  const dates=()=>{
    const start=readDate('开始时间'),end=readDate('结束时间');
    requireValue(all('input.ovui-input').some(n=>n.value===(hourly?'分时':'分日'))&&/^\d{4}-\d\d-\d\d$/.test(start)&&
      start===target.start&&end===target.end,'分日报表与指定日期不符');
    return {start,end};
  };
  const table=name=>{
    const matches=all('.data-wrap-new table.ovui-table').filter(t=>t.rows.length>=3&&t.rows[1].classList.contains('ovui-t-summary')&&
      (!name||clean(t.rows[0].cells[0])===name));
    return matches.length===1?matches[0]:null;
  };
  const numeric=(value,money)=>(money?/^\d+(\.\d{1,2})?$/:/^\d+$/).test(value.replace(/[,，￥¥\s]/g,''));
  const number=(value,money=false)=>{
    const v=value.replace(/[,，￥¥\s]/g,'');
    requireValue((money?/^\d+(\.\d{1,2})?$/:/^\d+$/).test(v),'报表金额或次数缺失');
    const n=money?Math.round(Number(v)*100):Number(v);
    requireValue(Number.isSafeInteger(n),'报表数字不完整');
    return n;
  };
  // Opening 素材 clears the report's project filter. Select and check the
  // full ID in the *report* picker, never a campaign-management control.
  const projectInput=()=>{
    const labels=all('.ovui-input__prefix').filter(n=>/^项目[:：]$/.test(clean(n)));
    return labels.length===1&&labels[0].closest('.ovui-input__wrapper')?.querySelector('input.ovui-input');
  };
  const single=()=>/^已选择1个$/.test(projectInput()?.value?.replace(/\s/g,'')||'');
  async function filterPlan(id){
    requireValue(/^[1-9]\d{4,24}$/.test(id),'项目 ID 无效');
    const input=await wait(()=>!busy()&&projectInput(),'未找到报表项目筛选');
    requireValue(!input.value&&input.placeholder==='请选择','请先清空其他项目筛选');
    checkAccount();input.click();
    const field='input[placeholder="请输入项目名称/ID回车搜索"]';
    const dialog=()=>all('.ovui-modal').find(n=>clean(n).includes('选择项目')&&n.querySelector(field));
    let picker=await wait(dialog,'项目选择未就绪');
    const inside=s=>Array.from(picker.querySelectorAll(s)).filter(visible);
    const choices=()=>inside('.oc-typography-value-int').filter(n=>/^ID[:：]/.test(clean(n))&&clean(n).slice(3)===id&&n.closest('.oc-item-group')?.querySelector('input[type="checkbox"]'));
    const editions=()=>inside('.ovui-radio-item').filter(n=>/^(新版|旧版)项目$/.test(clean(n)));
    const selected=n=>n.classList.contains('ovui-radio-item--checked');
    const switchList=async label=>{
      checkAccount();
      const tabs=editions().filter(n=>clean(n)===label);
      requireValue(tabs.length===1,'项目筛选版本不唯一');
      if(!selected(tabs[0]))tabs[0].click();
      await wait(()=>{
        const current=dialog();
        if(!current)return;
        picker=current;
        return editions().some(n=>selected(n)&&clean(n)===label)&&!busy();
      },'项目筛选切换未就绪',4500);
    };
    const matchID=async ms=>{
      let last=null;
      return wait(()=>{
        const list=choices(),hit=list.length===1&&!busy()?list[0]:null;
        if(hit&&hit===last)return hit;
        last=hit;
      },'未匹配项目',ms).catch(()=>null);
    };
    // New and old projects have separate lists. Check both before typing:
    // some versions retain the previous list's empty search on tab change.
    let match=await matchID(1250);
    const tabs=editions(),other=tabs.find(n=>!selected(n)),first=tabs.find(selected);
    const both=tabs.length===2&&first&&other&&clean(first)!==clean(other);
    const original=both?clean(first):'';
    if(!match&&both){
      await switchList(clean(other));
      match=await matchID(2000);
    }
    const find=async()=>{
      const search=inside(field)[0];
      if(!search)return;
      search.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(search,id);
      search.dispatchEvent(new Event('input',{bubbles:true}));
      await pause(150);
      for(const type of ['keydown','keyup'])search.dispatchEvent(new KeyboardEvent(type,{key:'Enter',code:'Enter',keyCode:13,which:13,bubbles:true}));
      return matchID(4500);
    };
    if(!match)match=await find();
    if(!match&&both){
      await switchList(original);
      match=await matchID(1250)||await find();
    }else if(!match&&!both){
      const legacy=inside('*').filter(n=>!n.childElementCount&&clean(n)==='旧版项目');
      if(legacy.length===1){legacy[0].click();await pause(500);picker=dialog()||picker;match=await matchID(1250)||await find()}
    }
    requireValue(match&&choices().length===1,'未匹配唯一项目');
    checkAccount();match.click();
    await wait(()=>clean(picker).includes('已选(1/100)')&&
      Array.from(text(picker).matchAll(/ID[:：]\s*(\d+)/g)).filter(m=>m[1]===id).length>=2&&
      choices().length===1&&choices()[0].closest('.oc-item-group')?.querySelector('input[type="checkbox"]')?.checked,'选中项目 ID 不一致',4000);
    const ok=inside('button').filter(n=>clean(n)==='确定');
    requireValue(ok.length===1&&active('素材'),'项目筛选未确认');
    checkAccount();ok[0].click();
    await wait(()=>single()&&!busy()&&!visible(picker),'筛选未生效');
    await pause(1000);
  }
  // "数据概览" has a second, almost identical selector. Only the
  // "数据明细" modal on the verified report tab may be used. Preserve
  // the original order and restore just our additions after this read.
  const columnsButton=()=>all('.oc-title .custom-column-btn').filter(n=>
    clean(n.closest('.oc-title')).startsWith('数据明细')&&!n.closest('form,table,.ovui-modal'));
  const headers=name=>Array.from(table(name)?.rows[0].cells||[],clean);
  async function changeColumns(name,labels,add,restore=false,state={}){
    const guard=()=>{
      checkAccount();dates();
      requireValue(active(name)&&!busy(),'报表切换未就绪');
    };
    const unchanged=()=>JSON.stringify(headers(name))===JSON.stringify(labels);
    guard();
    const buttons=columnsButton();
    requireValue(buttons.length===1&&!all('.ovui-modal').length&&(restore||unchanged()),'报表指标选择器不唯一');
    (buttons[0].querySelector('button')||buttons[0]).click();
    const dialog=await wait(()=>{
      const body=all('.ovui-modal .oc-custom-column-modal-body');
      if(body.length===1&&all('.ovui-modal').length===1)return body[0].closest('.ovui-modal');
    },restore?'恢复报表列时指标弹窗未就绪':'报表指标弹窗未就绪',restore?10000:3500);
    const boxes=()=>Array.from(dialog.querySelectorAll('.metric-item-checkbox label.ovui-checkbox'));
    const input=b=>b.querySelector('input[type=checkbox]');
    const selected=()=>boxes().filter(b=>input(b)?.checked).map(clean);
    const shown=labels.filter(k=>boxes().some(b=>clean(b)===k));
    // The hourly report omits a daily-only counter even while it remains
    // checked in the shared configuration. Preserve it on both transitions.
    if(!restore)state.hidden=hourly&&selected().includes('核销到店人数')&&!shown.includes('核销到店人数');
    const original=state.hidden?shown.concat('核销到店人数'):shown;
    const matches=expected=>{
      const current=selected();
      return expected.length===current.length&&new Set(current).size===current.length&&current.every(k=>expected.includes(k));
    };
    const expanded=original.concat(add);
    const before=restore?expanded:original,after=restore?original:expanded;
    guard();
    requireValue(clean(dialog).startsWith('数据明细')&&original.length&&expanded.length<=30&&matches(before),'报表指标选项与表头不符');
    for(const key of add){
      const hits=boxes().filter(b=>clean(b)===key);
      const field=hits.length===1&&input(hits[0]);
      requireValue(field&&!field.disabled&&field.checked===restore,'报表缺少唯一指标列');
      field.click();
      await wait(()=>field.checked!==restore,'指标勾选未就绪',1600);
    }
    const ok=Array.from(dialog.querySelectorAll('button')).filter(n=>visible(n)&&clean(n)==='确定'&&!n.disabled);
    guard();
    requireValue(ok.length===1&&all('.ovui-modal')[0]===dialog&&matches(after),'指标选择未确认');
    ok[0].click();
    state.applied=true;
    await wait(()=>!visible(dialog)&&!busy()&&active(name)&&(restore?unchanged():
      shown.concat(add).every(k=>headers(name).includes(k))),'报表指标切换未生效',8500);
    guard();
  }
  // Equal spend (especially zero) can change the order of rows at a page
  // boundary. Re-read the entire table in one different order. No row from
  // the rejected attempt may survive, and the same count and sum checks run.
  async function checkedPages(name,applyFilter,allowColumns,byPlan=false){
    const load=()=>readPages(name,applyFilter,allowColumns,byPlan);
    try{return await load()}
    catch(e){
      if(e.message!=='重复的日期和对象 ID')throw e;
      const activeSort='.ovui-th__sorter-up--active,.ovui-th__sorter-down--active';
      const column=()=>{
        const cells=Array.from(table(name)?.rows[0].cells||[]).filter(n=>clean(n)==='展示次数');
        const arrows=cells.length===1&&cells[0].querySelectorAll('.ovui-th__column-sorter .ovui-th__sorter-up');
        return arrows?.length===1&&visible(arrows[0])?arrows[0]:null;
      };
      const order=()=>{
        const arrow=column(),sorted=table(name)?.rows[0].querySelectorAll(activeSort);
        if(!arrow||!sorted)return null;
        if(!sorted.length)return '';
        if(sorted.length!==1||!arrow.closest('.ovui-th__column-sorter').contains(sorted[0]))return null;
        return sorted[0].classList.contains('ovui-th__sorter-up--active')?'up':'down';
      };
      const before=order();
      if(before===null)throw e;
      const turn=async()=>{
        checkAccount();dates();
        const prior=order();
        requireValue(prior!==null&&active(name)&&!busy()&&(!applyFilter||single()),'报表排序条件已变化');
        column().click();
        await pause(900);
        await wait(()=>!busy()&&active(name)&&order()!==null&&order()!==prior,'报表排序未就绪',4500);
      };
      try{await turn();return await load()}
      finally{
        for(let i=0;i<2&&order()!==before;i++)await turn();
        requireValue(order()===before,'报表排序未恢复');
      }
    }
  }
  const read=async (name,applyFilter=filtered,preferred)=>{
    checkAccount();
    const video=name==='素材';
    if(!active(name))tab(name).click();
    await wait(()=>active(name)&&!busy(),'报表切换超时');
    if(video){
      const option=await wait(()=>all('.ovui-radio-item').find(n=>clean(n)==='视频'),'未找到视频维度');
      if(!option.classList.contains('ovui-radio-item--checked'))option.click();
      if(applyFilter){
        await wait(()=>all('.ovui-radio-item--checked').some(n=>clean(n)==='视频')&&!busy(),'视频维度未就绪');
        await filterPlan(detail.planId);
      }
    }
    try{return await checkedPages(name,applyFilter,true)}
    catch(e){
      if(e.message!==name+'报表 · 转化列未加载'&&e.message!==name+'报表 · 报表基础指标列未就绪')throw e;
      const labels=headers(name),add=missingLocalColumns(labels,dateLabel,preferred);
      if(!add.length||columnsButton().length!==1||!labels.includes(dateLabel))throw e;
      const state={};
      try{
        await changeColumns(name,labels,add,false,state);
        return await checkedPages(name,applyFilter,false);
      }finally{
        if(state.applied)await changeColumns(name,labels,add,true,state);
      }
    }
  };
  // Only the data-detail section may export. A second copy of the header
  // and totals is checked against the file by the native runner.
  async function exportDetails(kind){
    requireValue(hourly?kind==='hours':filtered&&(kind==='video'||kind==='joined'),'明细类型不符');
    const name=hourly?'项目':'素材',joined=kind==='joined';
    checkAccount();dates();
    if(!active(name))tab(name).click();
    await wait(()=>active(name)&&!busy(),'报表切换超时');
    if(!hourly){
      const video=await wait(()=>all('.ovui-radio-item').find(n=>clean(n)==='视频'),'未找到视频维度');
      if(!video.classList.contains('ovui-radio-item--checked'))video.click();
      await wait(()=>!busy()&&all('.ovui-radio-item--checked').some(n=>clean(n)==='视频')&&projectInput()?.value==='','未确认未筛选的视频报表');
    }
    const ready=()=>wait(()=>{
      if(!active(name)||busy())return;
      const n=table(name),ix=headers(name).indexOf(dateLabel);
      return n&&ix>=0&&Array.from(n.rows).slice(2).every(r=>{
        const d=text(r.cells[ix]).slice(0,10);
        return /^\d{4}-\d\d-\d\d$/.test(d)&&d>=target.start&&d<=target.end;
      });
    },'明细日期未就绪',9000);
    await ready();await pause(650);
    const original=headers(name),add=missingLocalColumns(original,dateLabel),state={};
    requireValue(hourly||!original.includes('项目ID'),'未筛选报表已含项目维度');
    if(joined)add.unshift('项目ID');
    const snapshot=()=>{
      checkAccount();dates();
      requireValue(!busy()&&active(name)&&(hourly||projectInput()?.value===''&&
        all('.ovui-radio-item--checked').some(n=>clean(n)==='视频')),'报表筛选已变化');
      const n=table(name),labels=headers(name),schema=localColumns(labels,dateLabel);
      requireValue(n&&!schema.error&&labels[0]===name,'报表指标未就绪');
      requireValue(hourly||labels.filter(k=>k==='项目ID').length===(joined?1:0),'项目维度未确认');
      const sum=n.rows[1],count=Number(clean(sum.cells[0]).match(/^共([\d,]+)条数据$/)?.[1]?.replaceAll(',',''));
      requireValue(count>0&&count<=30000,'明细数量异常');
      return {account,start:target.start,end:target.end,kind,metric:schema.metric,count,
        totals:schema.cols.map((i,j)=>number(text(sum.cells[i]),j===0))};
    };
    try{
      if(add.length)await changeColumns(name,original,add,false,state);
      await ready();await pause(650);
      const report=snapshot();
      const unchanged=()=>requireValue(JSON.stringify(snapshot())===JSON.stringify(report),'下载期间汇总有变化');
      await pause(400);unchanged();
      const buttons=all('.download-btn-wrapper').filter(n=>clean(n.closest('.oc-title')).startsWith('数据明细')&&
        !n.closest('form,table,.ovui-modal'));
      const icon=buttons.length===1&&buttons[0].querySelector('iconpark-icon');
      requireValue(icon&&visible(icon)&&!all('.ovui-modal').length,'未找到唯一的明细下载入口');
      icon.click();
      await pause(1400);unchanged();
      return report;
    }finally{
      if(state.applied)await changeColumns(name,original,add,true,state);
    }
  }
  const readPages=async (name,applyFilter,allowColumns,byPlan=false)=>{
    const video=name==='素材';
    const rows=[],seen=new Set();
    let total,summary,metric,last='',range,resized=false;
    const pagination='.oc-pagination ';
    const activePage=()=>all(pagination+'.ovui-page-turner__item--active')[0];
    // The report keeps the current page on some tab and page-size changes.
    if(activePage()&&text(activePage())!=='1'){
      const first=all(pagination+'.ovui-page-turner__item').find(n=>text(n)==='1');
      requireValue(first,'无法回到报表第一页');
      first.click();
      await wait(()=>!busy()&&activePage()&&text(activePage())==='1','报表第一页未就绪');
    }
    for(let page=1;page<=1000;page++){
      if(page>1){
        const next=all('.oc-pagination .ovui-page-turner__item').find(n=>text(n)===String(page));
        requireValue(next&&!next.classList.contains('ovui-page-turner__item--disabled'),'报表翻页不完整');
        next.click();
      }
      let snapshot='',emptySince=0,issue='',invalidSince=0,settledAt=0;
      const t=await wait(()=>{
        if(!active(name)||busy()){emptySince=0;snapshot='';return}
        if(page===1&&confirmedEmpty(all,clean)){
          snapshot='';
          if(!emptySince)emptySince=Date.now();
          if(Date.now()-emptySince>=1500)return 'empty';
          return;
        }
        emptySince=0;
        const n=table(name),idx=activePage();
        if(!n||clean(n.rows[0].cells[0])!==name||(idx&&text(idx)!==String(page))){snapshot='';return}
        const schema=localColumns(Array.from(n.rows[0].cells,clean),dateLabel);
        const problem=schema.error||(Array.from(n.rows).slice(1).some(r=>
          schema.cols.some((i,k)=>!numeric(text(r.cells[i]),k===0)))?'报表指标值未加载':'');
        if(problem){
          if(issue!==problem){issue=problem;invalidSince=Date.now()}
          snapshot='';
          if(Date.now()-invalidSince>=(allowColumns&&page===1&&columnsButton().length===1&&
            (issue==='转化列未加载'||issue==='报表基础指标列未就绪')?2000:5500))throw Error(name+'报表 · '+issue);
          return;
        }
        issue='';invalidSince=0;
        const col=schema.dateCol;
        if(col>=0&&Array.from(n.rows).slice(2).some(r=>{const d=text(r.cells[col]).slice(0,10);return d<target.start||d>target.end})){snapshot='';return}
        // A new page number can be rendered while the old, asynchronously
        // enriched rows are still visible. Use IDs and dates to detect a turn.
        const ids=Array.from(n.rows).slice(2).map(r=>text(r.cells[0]).match(/ID[:：]\s*(\d+)\s*$/i)?.[1]);
        if(col<0||ids.some(id=>!id)){snapshot='';return}
        if(hourly&&Array.from(n.rows).slice(2).some(r=>!/^\d{4}-\d\d-\d\d\s+\d\d:00$/.test(text(r.cells[col])))){snapshot='';return}
        const pid=byPlan?Array.from(n.rows[0].cells,clean).indexOf('项目ID'):-1;
        const key=JSON.stringify(ids.map((id,i)=>[id,text(n.rows[i+2].cells[col]),pid<0?'':clean(n.rows[i+2].cells[pid])]));
        if(key===last)return;
        const current=key+JSON.stringify(schema)+n.innerText;
        if(current!==snapshot){snapshot=current;settledAt=Date.now();return}
        if(page===1&&Date.now()-settledAt<650)return;
        last=key;
        return n;
      },name+'报表未就绪、空表未确认或翻页未完成');
      checkAccount();
      if(video)requireValue(all('.ovui-radio-item--checked').some(n=>clean(n)==='视频'),'视频维度未选中');
      if(applyFilter)requireValue(single(),'项目筛选已变化');
      const current=dates();
      if(t==='empty')return {...current,metric:null,rows:[],totals:null,empty:true};
      range??=current;
      requireValue(current.start===range.start&&current.end===range.end,'同步期间日期已变化');
      const [head,sum,...lines]=Array.from(t.rows);
      const labels=Array.from(head.cells,clean);
      const {dateCol,cols,metric:conversion,error}=localColumns(labels,dateLabel);
      requireValue(!error,name+'报表 · '+error);
      metric??=conversion;
      const values=r=>cols.map((i,k)=>number(text(r.cells[i]),k===0));
      const count=Number(clean(sum.cells[0]).match(/^共([\d,]+)条数据$/)?.[1]?.replaceAll(',',''));
      const sizeField=()=>all(pagination+'.ovui-select__input input');
      const shownSize=sizeField().length===1?sizeField()[0].value:'';
      // Changing dimensions can reset the server to 10 rows but leave the
      // selector at 100. In that state selecting 100 again doesn't reload.
      const stale=shownSize==='100条/页'&&[10,20,50].includes(lines.length)&&lines.length<Math.min(count,100);
      if(page===1&&!resized&&count>lines.length&&(stale||/^(10|20|50)条\/页$/.test(shownSize))){
        resized=true;
        const resize=async size=>{
          checkAccount();dates();
          requireValue(active(name)&&!busy()&&(!applyFilter||single())&&sizeField().length===1,'报表分页条件变化');
          const field=sizeField()[0];
          field.click();
          const options=await wait(()=>{
            const entries=all('.ovui-option').filter(n=>/^\d+条\/页$/.test(clean(n)));
            return entries.length&&entries.filter(n=>clean(n)===size+'条/页');
          },'报表分页选项未就绪',2500).catch(()=>[]);
          if(options.length!==1){field.blur();return false}
          checkAccount();dates();
          options[0].click();
          await wait(()=>!busy()&&active(name)&&sizeField()[0]?.value===size+'条/页'&&table(name)?.rows.length===2+Math.min(count,size),'报表分页大小未生效',8000);
          return true;
        };
        if(stale){
          total=count;summary=values(sum);
          requireValue(await resize(lines.length===20?50:20),'报表分页大小无法重新选择');
        }
        if(await resize(100)){
          last='';page=0;continue;
        }
        requireValue(!stale,'报表分页大小未恢复');
      }
      total??=count;
      const checkSum=values(sum);
      summary??=checkSum;
      requireValue(summary.every((v,i)=>v===checkSum[i]),'翻页期间汇总有变化，等待重新核对');
      requireValue(count===total&&total>0&&total<=30000&&metric===conversion,'明细总数或指标在翻页时变化');
      for(const r of lines){
        const label=text(r.cells[0]),id=label.match(/(?:^|\s)ID[:：]\s*(\d+)\s*$/i)?.[1];
        const stamp=text(r.cells[dateCol]),day=hourly?stamp.slice(0,10):stamp;
        const bucket=hourly?stamp.match(/^\d{4}-\d\d-\d\d\s+([01]\d|2[0-3]):00$/)?.[1]:undefined;
        requireValue(!hourly||bucket,'分时小时格式不符');
        requireValue(id&&/^\d{4}-\d\d-\d\d$/.test(day)&&day>=range.start&&day<=range.end,'缺少原始 ID 或日期');
        const ix=labels.indexOf('项目ID'),projectID=byPlan&&ix>=0?clean(r.cells[ix]):'';
        if(byPlan)requireValue(ix>=0&&ix===labels.lastIndexOf('项目ID')&&/^[1-9]\d{4,24}$/.test(projectID),'项目ID格式未核实');
        const rowKey=stamp+'/'+id+'/'+projectID;
        requireValue(!seen.has(rowKey),'重复的日期和对象 ID');
        seen.add(rowKey);
        const [cents,impressions,clicks,conversions]=values(r);
        rows.push({objectId:id,...(byPlan?{planId:projectID}:{}),...(!video&&!detail?reportFields(labels,r.cells):{}),...(hourly?{bucket}:{}),name:label.replace(/\s*ID[:：]\s*\d+\s*$/i,'').replace(/\s*新版$/,'').trim().slice(0,140)||id,
          day,cents,impressions,clicks,conversions});
      }
      if(rows.length>=total)break;
    }
    requireValue(rows.length===total,'明细数量与汇总不符');
    const sums=['cents','impressions','clicks','conversions'].map(k=>rows.reduce((s,r)=>s+r[k],0));
    // Monetary cells are individually rounded. Never relax integer counters
    // or the invariant that every page reported the same grand total.
    requireValue(sums.every((v,i)=>v===summary[i]||(i===0&&Math.abs(v-summary[i])<=Math.floor(rows.length/2))),'翻页期间汇总有变化，等待重新核对');
    const live=preview?rows.filter(r=>r.day===today):[];
    const totals=live.length?Object.fromEntries(['cents','impressions','clicks','conversions'].map(k=>[k,live.reduce((s,r)=>s+r[k],0)])):null;
    return {...range,metric,totals,rows:rows.filter(r=>r.day<today)};
  };
  try{
    requireValue(!history||(!preview&&/^\d{4}-\d\d-\d\d$/.test(target.start)&&/^\d{4}-\d\d-\d\d$/.test(target.end)&&
      target.start>=day(-749)&&target.start<=target.end&&target.end<today&&Date.parse(target.end)-Date.parse(target.start)<=29*86400000),'历史日期不正确');
    await wait(()=>tab('项目')&&tab('素材')&&!busy()&&readDate('开始时间')&&readDate('结束时间')&&
      all('button.ovui-dropdown-button,[role="button"].ovui-dropdown-button').some(n=>text(n).includes(account)),'请检查本地推登录状态和标准投放权限');
    checkAccount();
    if(!hourly&&all('.ovui-select input.ovui-input').some(n=>n.value==='分时')){
      const field=all('.ovui-select input.ovui-input').filter(n=>n.value==='分时');
      requireValue(field.length===1,'未找到分日选项');
      field[0].click();
      const option=await wait(()=>all('.ovui-option').find(n=>clean(n)==='分日'),'未找到分日选项');
      option.click();
      await wait(()=>all('input.ovui-input').some(n=>n.value==='分日')&&!busy(),'分日未就绪');
      await pause(600);
    }
    if(detail?.mode==='unit'){
      dates();
      const name='单元',labels=headers(name),state={};
      const add=missingLocalColumns(labels,dateLabel);
      requireValue(active(name)&&typeof detail.read==='function'&&add.length&&columnsButton().length===1,'单元报表缺少基础指标');
      try{
        await changeColumns(name,labels,add,false,state);
        return await detail.read();
      }finally{
        if(state.applied){
          await wait(()=>!busy()&&active(name)&&headers(name).length,'单元报表恢复未就绪',11000);
          await changeColumns(name,labels,add,true,state);
        }
      }
    }
    if(detail){
      requireValue(!history&&!preview&&(filtered||hourly)&&/^\d{4}-\d\d-\d\d$/.test(target.start)&&/^\d{4}-\d\d-\d\d$/.test(target.end)&&
        target.start>=day(-749)&&target.start<=target.end&&target.end<today&&Date.parse(target.end)-Date.parse(target.start)<=6*86400000,'明细日期不符');
      if(!active('项目'))tab('项目').click();
      await wait(()=>active('项目')&&!busy(),'项目报表未就绪');
      // Set historical dates in the daily view first. Some versions limit
      // the picker to a week as soon as the hour dimension is active.
      const setRange=()=>selectReportDates(target,{all,click:n=>n.click(),wait,checkAccount,readDate,busy,pause,maxDays:7});
      if(hourly&&!all('input.ovui-input').some(n=>n.value==='分时')){
        await setRange();
        const selector=all('.ovui-select input.ovui-input').filter(n=>n.value==='分日');
        requireValue(selector.length===1,'未找到分时选项');
        selector[0].click();
        const option=await wait(()=>all('.ovui-option').find(n=>clean(n)==='分时'),'未找到分时选项');
        option.click();
        await wait(()=>all('input.ovui-input').some(n=>n.value==='分时')&&!busy(),'分时未就绪');
        await pause(600);
      }
      await setRange();
      if(detail.exportKind!==undefined)return await exportDetails(detail.exportKind);
      let basis=null;
      if(filtered&&detail.includeVideos){
        // Only the separately verified unfiltered report can fill missing
        // material dailies. A missing unfiltered report must not block edges
        // for the many videos that already have a daily on the server.
        try{
          const allVideo=await read('素材',false);
          if(projectInput()?.value===''&&!allVideo.empty&&!headers('素材').includes('项目ID'))basis=allVideo;
        }catch(e){
          checkAccount();
          // A grouped report requires the independent basis. Keep its exact
          // failure so the workbench can schedule a narrower retry.
          if(detail.projectIds!==undefined)throw e;
        }
      }
      if(detail.projectIds!==undefined){
        checkAccount();dates();
        const ids=detail.projectIds;
        requireValue(filtered&&detail.asBatch&&detail.includeVideos&&detail.planId===''&&
          Array.isArray(ids)&&ids.length>=1&&ids.length<=8&&new Set(ids).size===ids.length&&
          ids.every(id=>typeof id==='string'&&/^[1-9]\d{4,24}$/.test(id)),'项目范围不符');
        requireValue(basis?.rows?.length&&active('素材')&&projectInput()?.value==='','未匹配原始素材报表');
        const labels=headers('素材'),add=['项目ID',...missingLocalColumns(labels,dateLabel,basis.metric)],state={};
        try{
          await changeColumns('素材',labels,add,false,state);
          const joined=await checkedPages('素材',false,false,true);
          checkAccount();dates();
          requireValue(active('素材')&&joined.metric===basis.metric&&projectInput()?.value===''&&joined.rows.length,'项目维度未加载');
          const rows=joined.rows.filter(r=>ids.includes(r.planId)).map(({name,objectId,...other})=>({...other,materialId:objectId}));
          requireValue(rows.length>0,'未找到项目对应素材');
          return {account,start:joined.start,end:joined.end,kind:'pairs',metric:joined.metric,planId:'',
            dimension:'项目ID',verified:true,videos:basis.rows,rows};
        }finally{
          if(state.applied)await changeColumns('素材',labels,add,true,state);
        }
      }
      const result=await read(hourly?'项目':'素材');
      checkAccount();
      const planId=detail.planId||'';
      if(!detail.asBatch)return {account,...result,planId};
      requireValue(result.metric&&result.rows.length,'报表没有对应明细');
      return {account,start:result.start,end:result.end,kind:detail.mode,metric:result.metric,planId,verified:true,
        ...(basis?.metric===result.metric?{videos:basis.rows}:{}),
        rows:result.rows.map(({objectId,name,...r})=>({...r,...hourly?{planId:objectId}:{planId,materialId:objectId}}))};
    }
    const load=async period=>{
      target=period;
      await selectReportDates(target,{all,click:n=>n.click(),wait,checkAccount,readDate,busy,pause});
      const readLevel=async (level,preferred)=>{
        try{return await read(level,false,preferred)}
        catch(e){if(!e.message.startsWith(level+'报表'))e.level=level;throw e}
      };
      const project=await readLevel('项目'),video=await readLevel('素材',project.metric||undefined);
      requireValue(project.start===video.start&&project.end===video.end&&
        (!project.metric||!video.metric||project.metric===video.metric),'两份报表的日期或转化口径不一致');
      const empty=!!project.empty&&!!video.empty;
      return {account,today,start:project.start,end:history?target.end:day(-1),historyVersion:1,
        ...(history?{backfill:true}:{}),empty,metric:project.metric||video.metric,project:project.rows,video:video.rows,
        ...(preview&&!empty?{preview:{project:project.totals,video:video.totals}}:{})};
    };
    return await (history?readCheckedRange(target,load,narrow):preview?recentPreview(target,day(-1),load):load(target));
  }catch(e){return {error:((e.level?e.level+'报表 · ':'')+e.message).slice(0,90)}}
}
module.exports={localColumns,missingLocalColumns,accountFrom,reportURL,collect,confirmedEmpty,selectReportDates,readCheckedRange,recentPreview,reportFields};
