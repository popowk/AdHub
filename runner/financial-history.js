// Only read the two lists in the verified advertiser's financial center.
// Never inspect order numbers or click payment, wallet or export controls.
async function financialHistory(id,request,enter){
  const {kind,start,end}=request;
  const local=request.platform==='local';
  let doc=document;
  const all=(selector,root=doc)=>[...root.querySelectorAll(selector)].filter(n=>n.getClientRects().length&&getComputedStyle(n).visibility!=='hidden');
  const text=n=>n?.innerText?.trim()||'',clean=n=>text(n).replace(/\s+/g,'').replace(/（/g,'(').replace(/）/g,')');
  const assert=(ok,message)=>{if(!ok)throw Error(message)};
  const pause=ms=>new Promise(r=>setTimeout(r,ms));
  const wait=async(fn,message,ms=15000)=>{
    const deadline=Date.now()+ms;
    do{const value=fn();if(value)return value;await pause(200)}while(Date.now()<deadline);
    throw Error(message);
  };
  const owner=()=>{
    const u=new URL(location.href);
    const key=local?'advid':'aadvid';
    const buttons=local?'button.ovui-dropdown-button,[role="button"].ovui-dropdown-button':'button.navigator-dropdown-button';
    const ids=all(buttons,document).map(n=>text(n).match(/ID[:：]\s*(\d+)/)?.[1]).filter(Boolean);
    return u.origin===(local?'https://localads.chengzijianzhan.cn':'https://ad.oceanengine.com')&&u.searchParams.getAll(key).length===1&&u.searchParams.get(key)===id&&
      ids.length===1&&ids[0]===id;
  };
  const wallet=()=>{
    if(!owner()||location.pathname!=='/lamp/pc/finance')return;
    const frames=all('iframe',document).filter(n=>new URL(n.src,location.href).pathname==='/cg_trade/finance');
    if(frames.length!==1||!frames[0].contentDocument)return;
    const frame=frames[0],src=new URL(frame.src,location.href),inner=new URL(frame.contentDocument.location.href);
    if(!financialScope(src,id,location.origin)||!financialScope(inner,id,location.origin)||!inner.pathname.startsWith('/cg_trade/finance/'))return;
    return frame.contentDocument;
  };
  const inside=()=>local?wallet()===doc:owner()&&location.pathname.startsWith('/cg_trade/finance/');
  const check=()=>assert(inside(),'财务账户身份不符');
  const click=n=>{
    check();
    assert(n&&!n.closest('form,[contenteditable=true]')&&!/立即充值|转账|申请|提交|付款|提现|保存|修改|批量/.test(clean(n)),'财务筛选控件异常');
    n.click();
  };
  const move=(s,n)=>new Date(Date.parse(s)+n*86400000).toISOString().slice(0,10);
  const views=()=>all('.byted-finance-date-view');
  const months=()=>views().map(v=>{
    const m=clean(all('.byted-finance-date-nav-center',v)[0]).match(/^(\d{4})年(\d{1,2})月$/);
    return m&&Number(m[1])*12+Number(m[2])-1;
  });
  const choose=async date=>{
    const wanted=Number(date.slice(0,4))*12+Number(date.slice(5,7))-1;
    for(let i=0;i<30;i++){
      check();
      const m=months();
      assert(m.length===2&&m.every(Boolean),'财务日历未展开');
      if(m.includes(wanted)){
        const nodes=all('.byted-finance-date-item',views()[m.indexOf(wanted)]).filter(n=>
          !/-grid-(prev|next)|-disabled/.test(n.className)&&clean(n)===String(Number(date.slice(8)))&&getComputedStyle(n).cursor!=='not-allowed');
        assert(nodes.length===1,'财务日历日期未开放');
        click(nodes[0]);await pause(220);return;
      }
      const left=wanted<m[0],jump=wanted<=m[0]-12||wanted>=m[1]+12;
      const btn=all('.byted-finance-date-nav-'+(left?'prev':'next')+' .byted-finance-icon-'+(jump?'double-':'')+(left?'left':'right'));
      assert(btn.length===1,'财务日历翻页异常');
      click(btn[0]);await pause(95);
      await wait(()=>months().length===2&&months()[0]!==m[0],'财务日历翻页未完成',2500);
    }
    throw Error('财务日期超出范围');
  };
  const input=()=>all('input[placeholder="开始时间 ~ 结束时间"]')[0];
  const count=()=>{
    const found=all('.byted-finance-pager-record').map(n=>clean(n).match(/^共([\d,]+)条记录$/)?.[1]).filter(Boolean);
    return found.length===1?Number(found[0].replaceAll(',','')):undefined;
  };
  const credits={};
  const read=async(title,a,b,collectAll=false)=>{
    check();
    const deposit=title==='充值记录';
    const menu=await wait(()=>{
      const items=all(local?'li.coobee-menu-item':'.byted-finance-menu-item').filter(n=>clean(n)===title);
      return items.length===1&&items[0];
    },'财务报表入口未就绪');
    click(menu);
    const when=deposit?'充值时间':'日期',who=deposit?'账户ID':'账户信息',value=deposit?'实际充值金额(元)':'余额总消耗(元)';
    const header=()=>all('table tr').find(r=>r.querySelector('th')&&Array.from(r.cells,clean).includes(value));
    await wait(()=>input()&&header(),'财务列未就绪');
    await pause(500);check();
    input().focus();click(input());
    await wait(()=>months().length===2,'财务日历未就绪');await pause(220);
    await choose(a);await choose(b);await pause(1000);
    const current=()=>input()?.value===a+' ~ '+b&&(!local||doc.location.pathname==='/cg_trade/finance/'+(deposit?'recharge/record':'flow/list'));
    const page=()=>Number(clean(all('.byted-finance-pager-item-checked')[0]));
    const snapshot=()=>{
      check();
      const h=header();
      // The flow page always displays the account reconciliation formula
      // in an informational alert. Other alerts must still block a receipt.
      const notices=all('[role="alert"],.byted-finance-message-error');
      if(notices.some(n=>!n.classList.contains('coobee-alert-info')||!financialNotice(clean(n),local,deposit)))throw Error('广告报表加载异常');
      if(!current()||!h||all('.byted-finance-spin-spinning').length)return;
      const names=Array.from(h.cells,clean);
      const index=k=>{
        const i=names.indexOf(k);
        assert(i>=0&&names.lastIndexOf(k)===i,'财务列不明确');
        return i;
      };
      // Local flow omits the ID column. In that case require the dedicated
      // single-account frame, its account selectors and the outer owner.
      const at=index(when),money=index(value),state=deposit&&index('充值状态');
      const scoped=local&&!deposit&&!names.includes(who)&&!names.includes('账户ID');
      if(scoped)assert(financialScope(new URL(doc.location.href),id,location.origin,true),'本地推流水账户不符');
      const account=scoped?-1:index(local&&!deposit&&names.includes('账户ID')?'账户ID':who);
      const list=all('table tbody tr').filter(r=>r.cells.length===names.length&&!r.querySelector('th')&&/^\d{4}-\d\d-\d\d/.test(text(r.cells[at])));
      const n=count();
      if(!list.length){
        if(!n&&all('.byted-finance-empty,.byted-finance-table-empty,td,div,span').some(n=>n.children.length<2&&/^(暂无数据|暂无记录|暂无相关数据)$/.test(clean(n))))return {n:0,rows:[]};
        return;
      }
      if(!n||n<list.length)return;
      const rows=[];
      for(const r of list){
        const day=text(r.cells[at]).slice(0,10);
        if(day<a||day>b||day!==move(day,0))return;
        if(!scoped)assert(text(r.cells[account]).match(/\d{5,}/g)?.join()===id,'财务流水账户不匹配');
        const cents=local&&!deposit?localExpense(names,i=>clean(r.cells[i])):financialCents(clean(r.cells[money]));
        assert(Number.isSafeInteger(cents),'财务数值异常');
        if(rows.length)assert(rows.at(-1).day>=day,'财务日期顺序不符');
        const entry={day,cents:!deposit||clean(r.cells[state])==='充值成功'?cents:0};
        if(local&&!deposit){
          entry.transfer=financialCents(clean(r.cells[index('总转入(元)')]))>0;
          entry.credit=financialCents(clean(r.cells[index('总存入(元)')]),true)>0;
        }
        rows.push(entry);
      }
      return {n,rows};
    };
    const stable=async(p,ready=()=>true)=>{
      let previous='',at=0;
      return wait(()=>{
        if(page()&&page()!==p)return;
        const s=snapshot();
        if(!s||!ready(s)){previous='';return}
        const key=JSON.stringify(s);
        if(key!==previous){previous=key;at=Date.now();return}
        if(Date.now()-at>=(s.n?400:1600))return s;
      },'财务报表分页或日期未就绪');
    };
    const first=await stable(1),size=first.rows.length;
    if(!first.n)return [];
    const pages=Math.ceil(first.n/size),rows=[];
    assert(pages<=1000,'财务分页过多');
    let previous=first;
    for(let p=pages;p>0;p--){
      if(pages>1){
        const buttons=all('.byted-finance-pager-item').filter(n=>clean(n)===String(p));
        assert(buttons.length===1,'财务分页不完整');
        click(buttons[0]);await pause(750);
      }
      // The highlighted page can change before the old rows disappear.
      const expected=p===pages?first.n-size*(pages-1):size;
      const result=pages===1?first:await stable(p,s=>page()===p&&s.n===first.n&&s.rows.length===expected&&
        JSON.stringify(previous)!==JSON.stringify(s));
      assert(result.n===first.n&&result.rows.length===expected,'财务翻页不完整');
      if(pages>1)assert(p===pages?result.rows[0].day<=first.rows.at(-1).day:result.rows.at(-1).day>=previous.rows[0].day,'财务翻页日期重叠');
      previous=result;
      for(const r of [...result.rows].reverse()){
        if(r.transfer)credits.transferred??=r.day;
        if(r.credit)credits.deposited??=r.day;
        if(!r.cents)continue;
        assert(deposit||!rows.length||r.day>rows.at(-1).day,'财务流水日期重复');
        rows.push({day:r.day,cents:r.cents});
        if(!collectAll)return rows;
      }
    }
    check();assert(current(),'财务报表日期变化');
    return rows;
  };
  try{
    if(enter){
      const menu=await wait(()=>{
        if(!owner())return;
        const nodes=all('a,li,span,div,button,p').filter(n=>String(n.className).includes('first-con-a')&&clean(n)==='财务'&&!n.closest('form,table'));
        return nodes.length===1&&nodes[0];
      },'账户财务入口未就绪');
      await pause(1000);
      assert(owner()&&menu.isConnected&&clean(menu)==='财务','财务账户未就绪');
      menu.click();return true;
    }
    if(local)doc=await wait(wallet,'本地推财务账户未就绪',22000);
    await wait(inside,'财务账户未就绪',20000);
    const result={kind,account:id,start,end,verified:true,...local?{platform:'local',scope:'account'}:{}};
    if(kind==='ledger'){
      const rows=await read('财务流水',start,end,true);
      check();return {...result,source:'财务流水',rows,empty:!rows.length,...credits};
    }
    assert(kind==='origin','首投任务不匹配');
    const [first]=await read('充值记录',start,end);
    const spent=await firstExpense(start,end,read);
    check();return {...result,source:'充值记录',checkedFrom:start,...credits,...first?{funded:first.day,success:true}:{empty:true},
      ...spent?{ledger:'财务流水',spent:spent.day,cents:spent.cents}:{}};
  }catch(e){return {error:e.message.slice(0,80)}}
}

function financialScope(url,id,origin,strict=false){
  return url.origin===origin&&['aadvid','advid','aavid','account_id'].every(k=>{
    const values=url.searchParams.getAll(k);
    return !strict&&k!=='aadvid'&&!values.length||values.length===1&&values[0]===id;
  });
}
function financialNotice(s,local,deposit){
  if(/错误|失败|权限|受限|重试|超时|跨度/.test(s))return false;
  return s.startsWith('对账公式')||local&&deposit&&s==='挂接代理商的账户不显示代理商充值记录，请移步财务流水总转入/总转出页面查阅代理商加款/减款记录';
}
function financialCents(text,signed=false){
  const s=text.replace(/[,，¥￥]/g,'');
  if(!/^-?\d+(\.\d{1,2})?$/.test(s)||!signed&&s.startsWith('-'))throw Error('财务数值未就绪');
  const n=Math.round(Number(s)*100);
  if(!Number.isSafeInteger(n))throw Error('财务数值异常');
  return n;
}
// The local balance column excludes shared funds and both coupon columns.
// The non-gift and gift breakdowns are already part of the balance.
function localExpense(names,cell){
  const parts=['余额总消耗(元)','共享钱包消耗(元)','消返红包消耗(元)','立减红包消耗(元)'];
  if(names.includes('共享赠款消耗(元)'))parts.push('共享赠款消耗(元)');
  return parts.reduce((sum,name)=>{
    const i=names.indexOf(name);
    if(i<0||i!==names.lastIndexOf(name))throw Error('财务列不明确');
    return sum+financialCents(cell(i));
  },0);
}

// Transfers and grants can fund spend years before the first successful
// recharge. Empty years establish coverage, never a stopping condition.
async function firstExpense(start,end,read){
  const move=(day,n)=>new Date(Date.parse(day)+n*86400000).toISOString().slice(0,10);
  for(let day=start;day<=end;day=move(day,365)){
    const through=move(day,364);
    const [spent]=await read('财务流水',day,through>end?end:through);
    if(spent)return spent;
  }
  return null;
}
