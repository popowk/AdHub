// Only read visible settings. Do not follow campaign links or touch inputs.
async function readSettings(account,ids,modern){
  const text=n=>n?.innerText?.trim()||'';
  const visible=n=>n?.getClientRects().length&&getComputedStyle(n).visibility!=='hidden';
  const all=(s,node=document)=>Array.from(node.querySelectorAll(s)).filter(visible);
  const pause=ms=>new Promise(r=>setTimeout(r,ms));
  const wait=async(fn,limit=48)=>{
    for(let i=0;i<limit;i++){const result=fn();if(result)return result;await pause(250)}
    return null;
  };
  const verified=()=>{
    const url=new URL(location.href),labels=all('button.ovui-dropdown-button,[role="button"].ovui-dropdown-button')
      .map(n=>text(n).match(/ID[:：]\s*(\d+)/)?.[1]).filter(Boolean);
    return url.origin==='https://localads.chengzijianzhan.cn'&&url.pathname==='/lamp/pc/cdp_promotion/promote-manage/project'&&
      url.searchParams.getAll('advid').length===1&&url.searchParams.get('advid')===account&&
      (url.searchParams.get('isOC')==='1')===modern&&labels.length===1&&labels[0]===account;
  };
  const head=()=>all('.ovui-table__head-wrapper table.ovui-table tr')
    .map(r=>Array.from(r.cells,text)).find(h=>h.includes('项目名称')&&h.includes('项目状态'));
  const lines=()=>all('.ovui-table__body-wrapper table.ovui-table tr').filter(r=>!r.closest('.info-drawer'));
  const wanted=new Set(ids),settings=[];
  const allowed=new Set('营销场景 投放目的 项目类型 单元类型 投放类型 投放模式 优化目标 投放内容 投放门店 跳转页面 智能生成营销页 地域 年龄 性别 过滤高活跃用户 过滤高关注数用户 过滤已转化用户 过滤时间 智能定向拓展 竞价策略 投放时间 投放时段 项目预算 出价 续投'.split(' '));
  if(!await wait(()=>verified()&&head()&&lines().length))return [];
  await pause(600);
  for(let page=1;page<=12&&wanted.size;page++){
    if(!verified())return [];
    const labels=head();
    if(!labels)break;
    const cell=(r,k)=>r.cells[labels.indexOf(k)];
    const idOf=r=>text(cell(r,'项目名称')).match(/\bID[:：]\s*(\d+)(?!\d)/)?.[1];
    const first=idOf(lines()[0]||{cells:[]});
    for(const row of lines()){
      const planId=idOf(row);
      if(!wanted.has(planId)||!verified()||!row.isConnected)continue;
      const fields={};
      for(const label of ['项目状态','投放目的','优化目标','项目预算','项目出价','项目设置']){
        const value=text(cell(row,label)).replace(/\n保$/,'');
        if(value&&value!=='-'&&value.length<=800)fields[label==='项目设置'?'预算与出价':label]=value;
      }
      const action=cell(row,'操作');
      const link=modern&&action&&all('*',action).find(n=>!n.childElementCount&&text(n)==='详情');
      if(link){
        if(all('.info-drawer').length)return settings;
        link.click();
        const validDrawer=n=>text(n).match(/项目\s*ID\s*[:：]\s*(\d+)/)?.[1]===planId;
        const drawer=await wait(()=>all('.info-drawer').find(n=>validDrawer(n)&&all('.oc-promotion-detail-card-body-item',n).length));
        if(!drawer||!verified())return settings;
        await pause(450);
        if(!validDrawer(drawer))return settings;
        const add=(label,value)=>{
          const key=label.replace(/[:：]\s*$/,'').trim();
          if(allowed.has(key)&&value&&value!=='-'&&value.length<=800)fields[key]=value;
        };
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
        const close=all('.oc-drawer-close');
        if(close.length===1&&verified())close[0].click();
        if(Object.keys(fields).length)settings.push({planId,fields});
        wanted.delete(planId);
        if(!await wait(()=>!visible(drawer),12))return settings;
      }else if(Object.keys(fields).length){
        settings.push({planId,fields});wanted.delete(planId);
      }
    }
    if(!wanted.size||!first||!verified())break;
    const next=all('.oc-pagination .ovui-page-turner__item').find(n=>text(n)===String(page+1));
    if(!next)break;
    next.click();
    if(!await wait(()=>lines().length&&idOf(lines()[0])&&idOf(lines()[0])!==first))break;
  }
  return verified()?settings:[];
}
