// Read only visible organization cards, product-scoped tabs and account tables.
async function workspace(mode,id,point){
 const delay=ms=>new Promise(r=>setTimeout(r,ms));
 const wait=async(fn,n=50)=>{for(let i=0;i<n;i++){const v=fn();if(v)return v;await delay(200)}};
 const list=(sel,root=document)=>Array.from(root.querySelectorAll(sel)).filter(n=>n.getClientRects().length&&getComputedStyle(n).visibility!=='hidden');
 const text=n=>n?.innerText?.trim()||'';
 const parse=n=>text(n).match(/ID\s*[:：]\s*([1-9]\d{4,24})(?!\d)/i)?.[1];
 const url=new URL(location.href);
 if(mode==='subject'){
  if(url.origin!=='https://ad.oceanengine.com'||!/^\/ac_info\/?$/.test(url.pathname)||url.searchParams.getAll('aadvid').length!==1||url.searchParams.get('aadvid')!==id)return null;
  const field=k=>text(list('.ac_info_content_item').find(n=>text(n.querySelector('.ac_info_content_item_header_label'))===k)?.querySelector('.ac_info_content_item_content_value'));
  return await wait(()=>{
   const name=field('账户名称'),title=field('主体名称');
   if([name,title].every(v=>v&&v.length<=120&&!/^[-—]+$/.test(v)))return {name,title,id:'ad:'+id,merchant:'ad:'+title,kind:'竞价投放'};
  })||null;
 }
 if(url.origin!=='https://business.oceanengine.com'||!url.pathname.startsWith('/ebp/'))return null;
 const org=url.searchParams.get('ebpid');
 const [expected,kind,account]=id.split(':');
 const locating=['enter','locate','assigned','check'].includes(mode);
 if(locating&&(org!==expected||!['local','ad'].includes(kind)||!/^\d{5,25}$/.test(account)))return mode==='enter'?false:null;
 // The workbench adds filters to the URL and reflows pinned columns after
 // hydration. Resolve the *visible text* of the name, not a cell midpoint.
 const sameScope=()=>{
  const now=new URL(location.href);
  return now.origin===url.origin&&now.pathname===url.pathname&&
   now.searchParams.getAll('ebpid').length===1&&now.searchParams.get('ebpid')===expected;
 };
 const blocked='input,select,textarea,form,[contenteditable=true],[disabled],[aria-disabled=true],[role=menuitem],[role=switch],[role=checkbox]';
 const action=/^(?:ID\s*[:：]|查看|操作|编辑|修改|复制|删除|充值|转账|启用|停用|解绑|授权|新建|创建|更多|申请|移除|冻结|去投放|资金管理)/i;
 const titleOf=cell=>text(cell).split(/\n|\s*ID\s*[:：]/i)[0].trim();
 const cardOK=card=>{
  const root=card?.closest('.org-select-panel');
  if(!root||!card.closest('.org-select-panel__list--account'))return false;
  const active=list('.org-select-panel__biz-tabs .ebp-main-tool-tabs__tab--active',root);
  return active.length===1&&(kind==='local'?text(active[0])==='巨量本地推':/^巨量(广告|营销)$/.test(text(active[0])))&&
   parse(card.querySelector('.account-card__id'))===account;
 };
 // This runs again in a fresh evaluation immediately before the native
 // click. No coordinates, row text or organization supplied by the page
 // can substitute for a verified account information cell or assigned card.
 const pointOK=(root,assigned,x,y,title)=>{
  if(!sameScope()||!root?.isConnected||!title||action.test(title))return false;
  const hit=document.elementFromPoint(x,y);
  if(!hit||hit.closest(blocked)||!root.contains(hit))return false;
  if(assigned){
   if(!cardOK(root)||!root.querySelector('.account-card__title')?.contains(hit))return false;
   if(text(root.querySelector('.account-card__title'))!==title)return false;
  }else{
   if(tableKind!==kind||parse(root)!==account||titleOf(root)!==title)return false;
   const data=table();
   if(!data||data.busy||!data.cells.includes(root))return false;
  }
  const control=hit.closest('a,button,[role=button],[role=link]');
  if(control&&control!==root&&(!root.contains(control)||text(control)!==title))return false;
  if(control?.matches('button[type=submit],button[type=reset],[download]'))return false;
  return true;
 };
 const position=async(root,assigned=false)=>{
  const scope=assigned?root.querySelector('.account-card__title'):root;
  const title=assigned?text(scope):titleOf(scope);
  if(!scope||!title||action.test(title)||!sameScope())return null;
  const walker=document.createTreeWalker(scope,NodeFilter.SHOW_TEXT);
  const parts=[];
  let name='';
  for(let n=walker.nextNode();n;n=walker.nextNode()){
   const s=n.data.trim(),el=n.parentElement;
   if(!s||!el.getClientRects().length||getComputedStyle(el).visibility==='hidden')continue;
   if(/^ID\s*[:：]/i.test(s))break;
   const piece=s.split(/\s*ID\s*[:：]/i)[0].trim();
   if(!piece||!title.replace(/\s/g,'').startsWith((name+piece).replace(/\s/g,'')))continue;
   const range=document.createRange(),offset=n.data.indexOf(piece);
   range.setStart(n,offset);range.setEnd(n,offset+piece.length);
   parts.push({el,range});name+=piece;
   if(name.replace(/\s/g,'')===title.replace(/\s/g,''))break;
  }
  if(!parts.length||name.replace(/\s/g,'')!==title.replace(/\s/g,''))return null;
  if(mode!=='check')parts[0].el.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});
  for(let retry=0;retry<(mode==='check'?1:6)&&sameScope();retry++){
   if(mode!=='check')await delay(100);
   for(const {el,range} of parts){
    for(const rect of range.getClientRects()){
     const x=Math.min(rect.left+rect.width/2,rect.left+14),y=rect.top+rect.height/2;
     if(x<=0||y<=0||!pointOK(root,assigned,x,y,title))continue;
     const hit=document.elementFromPoint(x,y);
     if(!el.contains(hit)&&!hit.contains(el))continue;
     if(mode==='enter'){hit.click();return true}
     return {x,y,title,assigned};
    }
   }
  }
  return null;
 };
 if(url.searchParams.getAll('ebpid').length!==1||!/^[1-9]\d{4,24}$/.test(org||''))return null;
 if(mode==='identity'){
  const head=await wait(()=>list('.ebp-header-account-info .bp-tree-container-name,.ebp-header-account-info .bp-tree-container')[0],25);
  if(!head)return null;
  for(let n=head,i=0;n&&i<4;n=n.parentElement,i++){
   n.dispatchEvent(new MouseEvent('mouseover',{bubbles:true}));
   n.dispatchEvent(new MouseEvent('mouseenter'));
  }
  // The visible tree header is the organization, never the signed-in user.
  return await wait(()=>{
   const names=list('.contont-bottom-user-info-name,.content-bottom-user-info-name');
   if(names.length!==1)return null;
   const name=text(names[0]);
   if(!name||name.length>80||/[\r\n@]|\d{7,}|^[-—]+$/.test(name))return null;
   return {nickname:name};
  },12)||null;
 }
 const localPath=/^\/ebp\/account-manage\/bentham\/standard\/(all|superior)\/account\/?$/;
 const marketingPath=/^\/ebp\/account-manage\/smart\/ad\/bidding\/all\/?$/;
 const tableKind=marketingPath.test(url.pathname)?'ad':localPath.test(url.pathname)?'local':'';
 const table=()=>{
  const header=list('.ovui-table__head-wrapper table.ovui-table tr').find(r=>Array.from(r.cells).some(c=>text(c)==='账户信息'));
  if(!header)return null;
  const col=Array.from(header.cells).findIndex(c=>text(c)==='账户信息');
  const cells=list('.ovui-table__body-wrapper table.ovui-table tr').map(r=>{
   const candidates=[r.cells[col],...Array.from(r.cells).filter(c=>c.querySelector('.id'))];
   return candidates.find(c=>c&&parse(c));
  }).filter(Boolean);
  const raw=list('.ovui-table__head-wrapper').map(text).join('')+' '+list('.oc-pagination').map(text).join('');
  const counts=[...raw.matchAll(/(?:合计\s*[（(]|共)\s*([\d,]+)\s*(?:项|条记录)/g)].map(m=>Number(m[1].replaceAll(',','')));
  const count=counts.find(n=>n>0)??counts[0];
  const busy=list('.ovui-loading__mask,.ovui-loading__spinner,.ovui-loading-mask,[aria-busy=true]').length;
  return {cells,count,busy,empty:list('.ovui-table__empty,.ovui-empty,.oc-empty,.ovui-table__body-wrapper').some(n=>/暂无(?:数据|账户|记录)|没有(?:可用)?账户/.test(text(n)))};
 };
 if(mode==='check'){
  if(!point||!Number.isFinite(point.x)||!Number.isFinite(point.y))return false;
  const hit=document.elementFromPoint(point.x,point.y);
  const row=hit?.closest(point.assigned?'.account-card':'td');
  if(!pointOK(row,point.assigned,point.x,point.y,point.title))return false;
  const actual=await position(row,point.assigned);
  return !!actual&&actual.x===point.x&&actual.y===point.y;
 }
 const entries=cells=>cells.map(n=>({id:(tableKind==='ad'?'ad:':'')+parse(n),name:titleOf(n).slice(0,120)}));
 if(mode==='portal'||mode==='organizations'||mode==='assigned'){
  const orgs=new Set([org]),rows=new Map();
  const panel=()=>list('.org-select-panel')[0];
  // The organization popover mounts after the navigation bar. Hover and
  // click are separate triggers on different workbench builds.
  for(let attempt=0;attempt<2&&!panel();attempt++){
   const head=await wait(()=>list('.bp-tree-container-name,.ebp-header-account-info .bp-tree-container')[0],attempt?12:45);
   if(!head)continue;
   const control=()=>list('.node-ebp-card-switch').find(n=>/访问其他组织.*账户/.test(text(n)));
   if(!control()){
    for(let n=head,i=0;n&&i<4;n=n.parentElement,i++){
     n.dispatchEvent(new MouseEvent('mouseover',{bubbles:true}));
     n.dispatchEvent(new MouseEvent('mouseenter'));
    }
    if(!await wait(control,5)&&!panel())head.click();
   }
   const open=await wait(()=>panel()||control(),20);
   if(open&&!panel())open.click();
   await wait(panel,24);
  }
  const root=panel();
  let partial=!root;
  if(root){
   const pill=re=>list('.org-select-panel__pill',root).find(n=>re.test(text(n)));
   const orgTab=await wait(()=>pill(/^升级版组织$/),20);
   if(!list('.org-card',root).length)orgTab?.click();
   await wait(()=>list('.org-card',root).length,16);
   for(let i=0;i<30;i++){
    for(const n of list('.org-card__id',root)){const value=parse(n);if(value)orgs.add(value)}
    const box=list('.org-select-panel__list',root)[0];
    if(!box||box.scrollTop+box.clientHeight>=box.scrollHeight-1)break;
    box.scrollTop=box.scrollHeight;await delay(400);
   }
   const extra=pill(/^非升级版组织分配/);
   if(extra&&mode!=='organizations'){
    extra.click();
    const tabs=()=>list('.org-select-panel__biz-tabs .ebp-main-tool-tabs__tab',root);
    if(!await wait(()=>tabs().length,40))partial=true;
    for(const label of ['巨量本地推','巨量营销','巨量广告']){
     const tab=tabs().find(n=>text(n)===label);if(!tab)continue;
     const prefix=label==='巨量本地推'?'':'ad:';
     if(mode==='assigned'&&(prefix==='ad:'?'ad':'local')!==kind)continue;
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
       if(mode==='assigned'&&value===account&&active()){
        return position(n,true);
       }
       if(value)rows.set(prefix+value,{id:prefix+value,name:text(n.querySelector('.account-card__title')).slice(0,120)});
      }
      if(text(box).includes('没有更多了')&&list('.account-card__id',box).some(parse))break;
      box.scrollTop=box.scrollHeight;
      if(i===44)partial=true;
     }
    }
   }
  }
  if(mode==='assigned')return null;
  if(tableKind&&mode==='portal'){
   const shown=table();
   if(shown&&!shown.busy)for(const row of entries(shown.cells))rows.set(row.id,row);
  }
  return {orgs:[...orgs],rows:[...rows.values()],partial};
 }
 // Enter through the visible account name so the workbench can finish its
 // own cross-domain sign-in. Never construct or copy SSO links or tokens.
 if(locating?(!tableKind||tableKind!==kind):(org!==id||tableKind!==mode))return null;
 const rows=new Map();
 let count;
 for(let i=1;i<=150;i++){
  let last='',stable=0,empty=0;
  const current=await wait(()=>{
   if(new URL(location.href).searchParams.get('ebpid')!==org||location.pathname!==url.pathname)return null;
   const t=table();
   if(!t||t.busy){stable=empty=0;return null}
   // The initial SSR shell shows a total of zero, even for populated accounts.
   // A real empty state must be explicit and remain visible for six seconds.
   if(!t.cells.length&&t.count===0&&t.empty&&!rows.size){
    if(++empty>=30)return {count:0,items:[]};
    return null;
   }
   empty=0;
   if(!t.cells.length||!Number.isSafeInteger(t.count)||t.count<t.cells.length){stable=0;return null}
   const items=entries(t.cells),key=t.count+'|'+items.map(r=>r.id).join(',');
   if(!items.some(r=>!rows.has(r.id)))return null;
   stable=key===last?stable+1:1;last=key;
   return stable>=3?{count:t.count,items}:null;
  },i===1?90:45);
  if(!current||count!==undefined&&count!==current.count)return null;
  count=current.count;
  for(const item of current.items)rows.set(item.id,item);
  if(locating){
   const matches=table()?.cells.filter(c=>parse(c)===account)||[];
   if(matches.length>1)return null;
   if(matches.length===1){
    const pos=await position(matches[0]);
    return mode==='enter'?!!pos:pos;
   }
  }
  if(rows.size===count)return locating?null:{rows:[...rows.values()]};
  const next=list('.oc-pagination .ovui-page-turner__item').find(n=>text(n)===String(i+1));
  if(!next)return null;
  next.click();
 }
 return null;
}
