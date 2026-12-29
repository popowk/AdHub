// Only official account selectors and read-only merchant information.
async function discover(mode,id) {
  const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const visible=n=>n&&n.getClientRects().length&&getComputedStyle(n).visibility!=='hidden';
  const list=s=>[...document.querySelectorAll(s)].filter(visible);
  const text=n=>n.innerText.trim();
  const exact=(s,v)=>list(s).find(n=>text(n)===v);
  const wait=async (fn,n=60)=>{while(n--){const v=fn();if(v)return v;await sleep(200)}};
  const ids=nodes=>nodes.map(n=>text(n).match(/(?:^|\s)ID[:：]\s*([1-9]\d{4,24})(?!\d)/i)?.[1]).filter(Boolean);
  const local='https://localads.chengzijianzhan.cn';
  if(mode==='seed'){
    if(location.origin===local&&location.pathname.startsWith('/lamp/pc/')){
      const a=new URL(location.href).searchParams.get('advid');
      return /^[1-9]\d{4,24}$/.test(a)?[a]:[];
    }
    if(location.origin!=='https://business.oceanengine.com'||!location.pathname.startsWith('/ebp/account-manage/bentham/'))return [];
    if(!exact('.ovui-table__head-wrapper th,.ovui-table__head-wrapper td','账户信息'))return [];
    return ids(list('.ovui-table__body-wrapper table.ovui-table tr').map(r=>r.cells[2]).filter(Boolean));
  }
  if(location.origin!==local||!/^\/lamp\/pc\/account\/?$/.test(location.pathname)||new URL(location.href).searchParams.get('advid')!==id)return null;
  const header=()=>list('button.ovui-dropdown-button,[role=button].ovui-dropdown-button').find(n=>ids([n])[0]===id);
  const button=await wait(header);
  if(!button)return null;
  if(mode==='directory'){
    for(let n=button,i=0;n&&i<4;n=n.parentElement,i++){
      n.dispatchEvent(new MouseEvent('mouseover',{bubbles:true}));
      n.dispatchEvent(new MouseEvent('mouseenter'));
    }
    const open=await wait(()=>exact('.current-account-info button','切换'),15);
    if(!open)return null;
    open.click();
    const found=new Map();
    for(let step=0;step<80;step++){
      await sleep(350);
      const rows=list('.navigator-account');
      for(const row of rows){
        const a=ids([row])[0],name=row.querySelector('.oc-item-group-content-title');
        if(a&&name)found.set(a,{id:a,name:text(name).slice(0,120)});
      }
      const box=rows[0]?.closest('.ovui-infinite-scroll');
      if(box?.classList.contains('ovui-infinite-scroll--nomore')&&found.size===rows.length&&found.has(id))return [...found.values()];
      rows.at(-1)?.scrollIntoView({block:'end'});
      const scroll=box?.closest('.scroll-container');
      if(scroll)scroll.scrollTop=scroll.scrollHeight;
    }
    return null;
  }
  if(mode!=='merchant')return null;
  const info=await wait(()=>exact('button','商家账户信息'));
  if(!info)return null;
  info.click();
  return await wait(()=>{
    const keys={};
    for(const row of list('.merchants-account-box .oc-key-value')){
      const k=text(row.firstElementChild);
      if(['开户商家账户ID','开户商家账户名称','关联主账户ID','账户类型'].includes(k))keys[k]=text(row.lastElementChild);
    }
    const merchant=keys['开户商家账户ID'],title=keys['开户商家账户名称'];
    if(header()&&/^[1-9]\d{4,24}$/.test(merchant)&&title&&title!=='-')return {id,merchant,title:title.slice(0,120),kind:keys['账户类型']||'',parent:keys['关联主账户ID']||''};
  })||null;
}
