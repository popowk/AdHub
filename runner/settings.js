// Legacy local lists put the budget period and billing model on a second
// line. A dash over oCPM supplies the billing model and no numeric bid.
function splitLegacyCosts(fields){
  const budget=fields.项目预算?.match(/^([\d,，]+(?:\.\d+)?)(?:\s*元)?\n(按日预算|每日预算|总预算|项目总预算|七日总预算|预算择优分配)$/);
  if(budget&&(!fields.预算类型||fields.预算类型===budget[2])){
    fields.预算类型=budget[2];
    fields.项目预算=budget[1]+' 元';
  }
  if(/^[-—–]+\n不限$/.test(fields.项目预算))fields.项目预算='不限';
  const bid=fields.项目出价?.match(/^([-—–]+|[\d,，]+(?:\.\d+)?)(?:\s*元)?\n(oCPM|oCPC|CPM|CPC|CPA|CPV)$/i);
  if(bid&&(!fields.付费方式||fields.付费方式===bid[2])){
    fields.付费方式=bid[2];
    if(/^[-—–]+$/.test(bid[1]))delete fields.项目出价;
    else fields.项目出价=bid[1]+' 元';
  }
}

// Read-only list filters and the detail drawer. No campaign editing controls.
async function readSettings(account,ids,modern,ad=false,period=null,issues={},searchTab=false,live=false){
  if(live&&(ad||searchTab))return [];
  if(!Array.isArray(ids)||!ids.length||ids.length>8||ids.some(id=>typeof id!=='string'||!/^[1-9]\d{4,24}$/.test(id)))return [];
  const text=n=>n?.innerText?.trim()||'';
  const visible=n=>n?.getClientRects().length&&getComputedStyle(n).visibility!=='hidden';
  const all=(s,node=document)=>Array.from(node.querySelectorAll(s)).filter(visible);
  const pause=ms=>new Promise(r=>setTimeout(r,ms));
  const wait=async(fn,limit=48)=>{
    for(let i=0;i<limit;i++){const result=fn();if(result)return result;await pause(250)}
    return null;
  };
  const verified=()=>{
    const url=new URL(location.href),labels=all(ad?'button.navigator-dropdown-button':'button.ovui-dropdown-button,[role="button"].ovui-dropdown-button')
      .map(n=>text(n).match(/ID\s*[:：]\s*(\d+)/i)?.[1]).filter(Boolean);
    if(url.username||url.password||labels.length!==1||labels[0]!==account)return false;
    if(ad){
      const tabs=all('.overview-type-tabs.ovui-tabs__tab--active');
      return url.origin==='https://ad.oceanengine.com'&&url.pathname==='/promotion/promote-manage/project'+(modern?'':'/search')&&
        url.searchParams.getAll('aadvid').length===1&&url.searchParams.get('aadvid')===account&&
        tabs.length===1&&text(tabs[0])===(modern?'通投':'搜索');
    }
    const edition=all('.version-select button .version-text'),active=all('.overview-type-tabs.ovui-tabs__tab--active');
    const types=all('.project-type-tabs .type-tab.active'),goals=url.searchParams.getAll('marketingGoal');
    if(live&&(goals.length!==1||goals[0]!=='2'||types.length!==1||text(types[0])!=='直播间'))return false;
    if(!live&&(goals.includes('2')||types.some(n=>text(n)==='直播间')))return false;
    return url.origin==='https://localads.chengzijianzhan.cn'&&url.pathname==='/lamp/pc/cdp_promotion/promote-manage/project'+(searchTab?'/search':'')&&
      url.searchParams.getAll('advid').length===1&&url.searchParams.get('advid')===account&&
      url.searchParams.getAll('isOC').length===1&&url.searchParams.get('isOC')===(modern?'1':'0')&&
      (!active.length&&!searchTab||active.length===1&&text(active[0])===(searchTab?'搜索':'通投'))&&
      (edition.length===0||edition.length===1&&text(edition[0])===(modern?'新版':'旧版'));
  };
  const head=()=>all('.ovui-table__head-wrapper table.ovui-table tr')
    .map(r=>Array.from(r.cells,n=>text(n).replace(/[\s\u200b-\u200d\ufeff]/g,'').replace(/[（(]元[）)]$/,'')))
    .find(h=>h.includes('项目名称')&&h.indexOf('项目名称')===h.lastIndexOf('项目名称'));
  const lines=()=>all('.ovui-table__body-wrapper table.ovui-table tr').filter(r=>!r.closest('.info-drawer'));
  const wanted=new Set(ids),settings=[];
  const allowed=new Set('项目状态 状态 投放状态 深度优化目标 预算 项目出价 预算类型 出价方式 定向方式 付费方式 投放日期 转化目标 预算与出价 营销场景 投放目的 项目类型 单元类型 投放类型 投放模式 优化目标 投放内容 投放门店 跳转页面 智能生成营销页 地域 年龄 性别 过滤高活跃用户 过滤高关注数用户 过滤已转化用户 过滤时间 智能定向拓展 竞价策略 投放时间 投放时段 项目预算 出价 续投'.split(' '));
  const useful=fields=>Object.keys(fields).some(k=>!['项目状态','状态','投放状态'].includes(k));
  const valueOK=v=>v&&v.length<=800&&!/^[-—–]+$/.test(v);
  const busy=()=>all('.ovui-loading__mask,.ovui-loading__spinner,.ovui-loading-mask,.ovui-spin__block,[aria-busy=true]').length;
  const inputs=()=>all('.ovui-range-picker__input input');
  const datesOK=()=>!period||inputs().length===2&&inputs()[0].value===period.start&&inputs()[1].value===period.end;
  if(!await wait(()=>verified()&&head()&&!busy()))return [];
  // A first-visit tutorial replaces the real rows with a sample campaign.
  // Only skip this specific product tour on a verified management page.
  const tourSelector='.shepherd-element.shepherd-firefly-custom.shepherd-enabled';
  const example=r=>text(r).includes('这里是一个项目标题');
  if(ad){
    // The sample row and the tour mount separately, sometimes after the
    // table header. Wait for the real list or for both pieces of the tour.
    await wait(()=>verified()&&!busy()&&lines().length&&(!lines().some(example)||all(tourSelector).length),16);
  }
  if(ad&&lines().some(example)){
    const tours=all(tourSelector)
      .filter(n=>text(n).includes('推广架构升级')&&text(n).includes('切换列表'));
    const skip=tours.length===1?all('button.firefly-modal-multi-step-skip.shepherd-button',tours[0])
      .filter(n=>text(n)==='跳过'&&!n.disabled&&!n.closest('table,form,[contenteditable=true]')):[];
    if(skip.length===1&&verified()){
      skip[0].click();
      if(!await wait(()=>verified()&&head()&&!busy()&&!visible(tours[0])&&!lines().some(r=>text(r).includes('这里是一个项目标题'))))return [];
      await pause(500);
    }
  }
  if(period){
    // Use the same checked date picker as the daily collector. Never type
    // into a campaign field or infer historical configuration from costs.
    if(inputs().length!==2||typeof selectReportDates!=='function')return [];
    try{
      await selectReportDates(period,{
        all:sel=>sel.startsWith('input[placeholder=')?[inputs()[sel.includes('开始时间')?0:1]].filter(Boolean):all(sel),
        click:n=>n.click(),busy,pause,readDate:key=>inputs()[key==='开始时间'?0:1]?.value,
        checkAccount:()=>{if(!verified())throw Error('账户已切换')},
        wait:async(fn,msg,ms=9000)=>{const value=await wait(fn,Math.ceil(ms/250));if(!value)throw Error(msg);return value}
      });
    }catch(err){
      if(verified()&&/^平台未开放该日期/.test(err.message))for(const id of wanted)issues[id]='settingsDate';
      return [];
    }
  }
  const cleanPage=()=>verified()&&datesOK()&&!busy()&&head()&&
    !all('[role="alert"],.ovui-message,.ovui-notification').some(n=>/失败|错误|超时|权限|重试|频繁/.test(text(n)));
  // "不限" omits deleted campaigns. Only expand the project status list
  // filter; never click the similarly named controls inside a project row.
  const normalized=v=>v.replace(/\s/g,'').replace(/（/g,'(').replace(/）/g,')');
  const statusFilter=()=>all('.ovui-cascader input.ovui-input').filter(n=>
    !n.disabled&&!n.closest('table,form,.info-drawer,[role=dialog],[contenteditable=true]')&&
    /^项目状态[:：]$/.test(normalized(text(n.closest('.ovui-cascader')?.parentElement))));
  const archived='不限(包含已删除)';
  const option='.ovui-cascader-panel li.ovui-cascader-panel__selection-item .ovui-cascader-panel__item-label';
  const choices=()=>all(option).filter(n=>!n.closest('table,form,.info-drawer,[role=dialog],[aria-disabled=true]')&&normalized(text(n))===archived);
  // Some accounts paint the empty state before the actual filter loads.
  if(!ad&&all('.project-type-tabs').length)await wait(()=>cleanPage()&&statusFilter().length,12);
  const filters=statusFilter();
  if(cleanPage()&&filters.length===1&&filters[0].value==='不限'&&!all('.ovui-cascader-panel').length){
    const input=filters[0];
    input.click();
    await wait(()=>choices().length,5);
    const list=choices();
    if(cleanPage()&&input.isConnected&&statusFilter()[0]===input&&input.value==='不限'&&list.length===1&&all('.ovui-cascader-panel').length===1){
      list[0].click();
      if(!await wait(()=>cleanPage()&&statusFilter().length===1&&normalized(statusFilter()[0].value)===archived&&!choices().length))return [];
      await pause(450);
    }else if(cleanPage()&&input.isConnected&&all('.ovui-cascader-panel').length===1){
      input.click();
    }
  }
  // Never treat onboarding examples, including their illustrative budgets,
  // as project records. An empty promotion card can still have a search box.
  const empty=()=>!lines().length&&all('.ovui-table__container.is-empty,.oc-empty')
    .some(n=>/暂无(?:符合要求的)?项目/.test(text(n))||
      n.matches('.ovui-table__container.is-empty')&&/投放升级/.test(text(n))&&/立即创建/.test(text(n)));
  if(!await wait(()=>cleanPage()&&(lines().length||empty()),16))return [];
  await pause(600);
  // The default management list may omit older plans. Only use the
  // unambiguous list search box, and still require the full ID on the row.
  const searchField=()=>all('.oc-input-group input').filter(n=>
    n.type==='text'&&!n.disabled&&!n.readOnly&&!n.closest('form,table,.info-drawer,[role=dialog],[contenteditable=true]')&&
    /^(输入名称或ID后回车搜索|输入项目ID或名称后回车搜索)$/i.test(n.placeholder.replace(/\s/g,'')));
  const searched=new Set();
  let searching='';
  async function search(id){
    const fields=searchField(),input=fields[0];
    if(!cleanPage()||fields.length!==1||input.value&&input.value!==searching)return false;
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,id);
    input.dispatchEvent(new Event('input',{bubbles:true}));
    await pause(200);
    if(!verified()||!datesOK()||!input.isConnected||input.value!==id||searchField()[0]!==input)return false;
    for(const type of ['keydown','keyup'])input.dispatchEvent(new KeyboardEvent(type,{key:'Enter',code:'Enter',keyCode:13,which:13,bubbles:true}));
    searching=id;searched.add(id);
    await pause(850);
    const ready=()=>cleanPage()&&(lines().some(r=>!example(r)&&text(r).includes(id))||empty());
    if(!await wait(ready,10))return false;
    await pause(400);
    return ready();
  }
  for(let page=1;page<=150&&wanted.size;page++){
    if(!cleanPage())return [];
    const labels=head();
    if(!labels)break;
    const cell=(r,k)=>labels.indexOf(k)===labels.lastIndexOf(k)?r.cells[labels.indexOf(k)]:null;
    const idOf=r=>{
      if(example(r))return null;
      const matches=[...text(cell(r,'项目名称')).matchAll(/(?:^|\s|项目)ID\s*[:：]\s*([1-9]\d{4,24})(?!\d)/ig)];
      const separate=text(cell(r,'项目ID')).replace(/^ID\s*[:：]\s*/i,'');
      if(labels.includes('项目ID')&&(!/^[1-9]\d{4,24}$/.test(separate)||matches.some(m=>m[1]!==separate)))return null;
      return matches.length>1?null:matches[0]?.[1]||separate||null;
    };
    const first=idOf(lines()[0]||{cells:[]});
    for(const row of lines()){
      const planId=idOf(row);
      if(!wanted.has(planId)||searching&&planId!==searching||!cleanPage()||!row.isConnected||
        row.cells.length!==labels.length||lines().filter(r=>idOf(r)===planId).length!==1)continue;
      issues[planId]='incomplete';
      const fields={};
      for(const label of [...allowed,'项目设置']){
        const value=text(cell(row,label)).replace(/\n保$/,'');
        if(valueOK(value))fields[label==='项目设置'?'预算与出价':label]=value;
      }
      splitLegacyCosts(fields);
      const action=cell(row,'操作');
      const links=action?all('*',action).filter(n=>!n.childElementCount&&/^(?:项目)?详情$/.test(text(n))&&
        !n.closest('a[href],form,[contenteditable=true],input,[disabled]')):[];
      const link=links.length===1&&links[0];
      if(link){
        if(all('.info-drawer').length)return settings;
        link.click();
        const validDrawer=n=>{
          const ids=[...text(n).matchAll(/项目\s*ID\s*[:：]\s*(\d+)/ig)];
          return ids.length>0&&ids.every(m=>m[1]===planId);
        };
        const drawer=await wait(()=>all('.info-drawer').find(n=>validDrawer(n)&&all('.oc-promotion-detail-card-body-item,.oc-detail-bar-config-item,.oc-key-value',n).length));
        if(!drawer||!verified())return settings;
        await pause(450);
        if(!validDrawer(drawer)||!verified()||!datesOK())return settings;
        const add=(label,value)=>{
          const key=label.replace(/[:：]\s*$/,'').trim();
          if(allowed.has(key)&&valueOK(value))fields[key]=value;
        };
        for(const n of all('.oc-key-value',drawer)){
          if(n.children.length===2)add(text(n.firstElementChild),text(n.lastElementChild));
        }
        for(const n of all('.oc-detail-bar-config-item',drawer)){
          const [key,...v]=text(n).split('\n');add(key,v.join('\n'));
        }
        for(const n of all('.oc-promotion-detail-card-body-item',drawer)){
          add(text(n.querySelector('.oc-promotion-detail-card-body-item-label')),text(n.querySelector('.oc-promotion-detail-card-body-item-right')));
        }
        // The drawer may contain bare amounts while the row carries the
        // budget period and the bidding unit. Keep those qualifiers.
        const summary=fields['预算与出价']||'';
        const budget=summary.match(/(?:^|\n)((?:按日|每日|总|日|项目总)预算)\s*([0-9.,，]+\s*元)/);
        const bid=summary.match(/(?:^|\n)出价\s*([0-9.,，]+\s*元[^\n]*)/);
        const amount=v=>Number(v?.replace(/[,，]/g,'').match(/\d+(?:\.\d+)?/)?.[0]);
        if(budget&&bid&&(!fields.项目预算||amount(fields.项目预算)===amount(budget[2]))&&
          (!fields.出价||amount(fields.出价)===amount(bid[1]))){
          fields.预算类型=budget[1];
          fields.项目预算=budget[2];
          fields.出价=bid[1];
          delete fields['预算与出价'];
        }
        const close=all('.oc-drawer-close',drawer);
        if(close.length===1&&verified())close[0].click();
        if(useful(fields))settings.push({planId,fields});
        wanted.delete(planId);
        if(!await wait(()=>!visible(drawer),12))return settings;
      }else if(useful(fields)){
        settings.push({planId,fields});wanted.delete(planId);
      }
    }
    if(!wanted.size||!cleanPage())break;
    const next=!searching&&first&&all('.oc-pagination .ovui-page-turner__item').find(n=>text(n)===String(page+1));
    if(!next){
      if(empty()||first||lines().some(example))for(const id of wanted)issues[id]??='unavailable';
      const id=period&&[...wanted].find(id=>!searched.has(id)&&issues[id]!=='incomplete');
      if(id&&await search(id))continue;
      break;
    }
    next.click();
    if(!await wait(()=>!busy()&&lines().length&&idOf(lines()[0])&&idOf(lines()[0])!==first))break;
    await pause(350);
  }
  return cleanPage()?settings:[];
}
