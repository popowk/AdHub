// Read only visible organization cards, product-scoped tabs and account tables.
async function workspace(mode,id){
 const delay=ms=>new Promise(r=>setTimeout(r,ms));
 const wait=async(fn,n=50)=>{for(let i=0;i<n;i++){const v=fn();if(v)return v;await delay(200)}};
 const list=(sel,root=document)=>Array.from(root.querySelectorAll(sel)).filter(n=>n.getClientRects().length&&getComputedStyle(n).visibility!=='hidden');
 const text=n=>n?.innerText?.trim()||'';
 const parse=n=>text(n).match(/ID\s*[:：]\s*([1-9]\d{4,24})(?!\d)/i)?.[1];
 const url=new URL(location.href);
 if(mode==='subject'){
  if(url.origin!=='https://ad.oceanengine.com'||url.pathname!=='/ac_info/'||url.searchParams.get('aadvid')!==id)return null;
  const field=k=>text(list('.ac_info_content_item').find(n=>text(n.querySelector('.ac_info_content_item_header_label'))===k)?.querySelector('.ac_info_content_item_content_value'));
  return await wait(()=>{
   const name=field('账户名称'),title=field('主体名称');
   if([name,title].every(v=>v&&v.length<=120&&!/^[-—]+$/.test(v)))return {name,title,id:'ad:'+id,merchant:'ad:'+title,kind:'竞价投放'};
  })||null;
 }
 if(url.origin!=='https://business.oceanengine.com'||!url.pathname.startsWith('/ebp/'))return null;
 const org=url.searchParams.get('ebpid');
 if(!/^[1-9]\d{4,24}$/.test(org||''))return null;
 if(mode==='portal'){
  const orgs=new Set([org]),rows=new Map();
  const panel=()=>list('.org-select-panel')[0];
  if(!panel()){
   const head=await wait(()=>list('.bp-tree-container-name')[0],20);
   if(head){
    head.dispatchEvent(new MouseEvent('mouseover',{bubbles:true}));
    if(!list('.node-ebp-card-switch').length)head.click();
    const open=await wait(()=>list('.node-ebp-card-switch').find(n=>text(n)==='访问其他组织/账户'),12);
    open?.click();
   }
  }
  const root=await wait(panel,12);
  let partial=!root;
  if(root){
   const pill=re=>list('.org-select-panel__pill',root).find(n=>re.test(text(n)));
   pill(/^升级版组织$/)?.click();
   await wait(()=>list('.org-card',root).length,16);
   for(let i=0;i<30;i++){
    for(const n of list('.org-card__id',root)){const value=parse(n);if(value)orgs.add(value)}
    const box=list('.org-select-panel__list',root)[0];
    if(!box||box.scrollTop+box.clientHeight>=box.scrollHeight-1)break;
    box.scrollTop=box.scrollHeight;await delay(400);
   }
   const extra=pill(/^非升级版组织分配/);
   if(extra){
    extra.click();
    const tabs=()=>list('.org-select-panel__biz-tabs .ebp-main-tool-tabs__tab',root);
    await wait(()=>tabs().length,20);
    for(const label of ['巨量本地推','巨量营销','巨量广告']){
     const tab=tabs().find(n=>text(n)===label);if(!tab)continue;
     const prefix=label==='巨量本地推'?'':'ad:';
     const active=()=>tab.classList.contains('ebp-main-tool-tabs__tab--active');
     const first=()=>list('.account-card__id',root).map(parse).join(',');
     if(!active()){
      const before=first();tab.click();
      if(!await wait(()=>active()&&first()&&first()!==before,25)){partial=true;continue}
     }
     const box=await wait(()=>list('.org-select-panel__list--account',root)[0],15);
     if(!box){partial=true;continue}
     for(let i=0;i<45;i++){
      await delay(360);
      if(!active()){partial=true;break}
      for(const n of list('.account-card',box)){
       const value=parse(n.querySelector('.account-card__id'));
       if(value)rows.set(prefix+value,{id:prefix+value,name:text(n.querySelector('.account-card__title')).slice(0,120)});
      }
      if(text(box).includes('没有更多了'))break;
      box.scrollTop=box.scrollHeight;
      if(i===44)partial=true;
     }
    }
   }
  }
  return {orgs:[...orgs],rows:[...rows.values()],partial};
 }
 const ad=mode==='ad';
 if(org!==id||url.pathname!==(ad?'/ebp/account-manage/smart/ad/bidding/all':'/ebp/account-manage/bentham/standard/all/account'))return null;
 const header=()=>list('.ovui-table__head-wrapper table.ovui-table tr').find(n=>Array.from(n.cells).some(c=>text(c)==='账户信息'));
 const head=await wait(header,65);
 if(!head)return null;
 const col=Array.from(head.cells).findIndex(c=>text(c)==='账户信息');
 const read=()=>list('.ovui-table__body-wrapper table.ovui-table tr').map(r=>r.cells[col]).filter(c=>c&&parse(c));
 const total=()=>Number(list('.ovui-table__head-wrapper').map(text).join('').match(/合计[（(]\s*([\d,]+)\s*项[）)]/)?.[1].replaceAll(',',''));
 if(!await wait(()=>total()===0||read().length,30))return null;
 const count=total(),rows=new Map();
 for(let i=1;i<=150;i++){
  if(total()!==count||!Number.isSafeInteger(count))return null;
  const old=read().map(parse).join(',');
  for(const n of read()){
   const value=parse(n);
   rows.set(value,{id:(ad?'ad:':'')+value,name:text(n).split('\n')[0].slice(0,120)});
  }
  if(rows.size===count)return {rows:[...rows.values()]};
  const next=list('.oc-pagination .ovui-page-turner__item').find(n=>text(n)===String(i+1));
  if(!next)return null;
  next.click();
  if(!await wait(()=>read().length&&read().map(parse).join(',')!==old,50))return null;
 }
 return null;
}
