// Financial spend outside the standard project report. Read only the
// advertiser's report menus, never order details or the promotion editor.
function placementMoney(value){
  const v=value.replace(/[,，¥￥]/g,'');
  if(!/^\d+(\.\d{1,2})?$/.test(v))throw Error('消耗指标值未加载');
  const amount=Math.round(Number(v)*100);
  if(!Number.isSafeInteger(amount))throw Error('报表金额异常');
  return amount;
}
function placementDates(rows,total,count,selectedDay=''){
  const days=new Map(),seen=new Set();
  for(const {day,id,cents} of rows){
    const key=day+'/'+id;
    if(selectedDay&&day!==selectedDay)throw Error('报表日期变化');
    if(seen.has(key)&&!selectedDay)throw Error('重复的日期和对象 ID');
    seen.add(key);
    if(cents)days.set(day,(days.get(day)||0)+cents);
  }
  if(rows.length!==count||[...days.values()].reduce((a,b)=>a+b,0)!==total)throw Error('明细与合计不符');
  // The mobile lead list can show the same ID on separate orders. Once
  // scoped to one day, use only the independently checked daily card total.
  // The table count, sum of values and summary must all agree with it.
  if(selectedDay)return total?[{day:selectedDay,cents:total}]:[];
  return [...days].sort().map(([day,cents])=>({day,cents}));
}
// Ties at a page boundary can return the same order twice. Discard the
// entire read. Both smaller reports and the original total must agree.
async function placementWindow(range,total,choose,read){
  try{return await read(range,total)}
  catch(e){
    if(range.start===range.end||!['重复的日期和对象 ID','明细与合计不符','报表翻页不完整'].includes(e.message))throw e;
    const middle=Math.floor((Date.parse(range.start)+Date.parse(range.end))/172800000);
    const iso=n=>new Date(n*86400000).toISOString().slice(0,10);
    const rows=[];
    for(const part of [{start:range.start,end:iso(middle)},{start:iso(middle+1),end:range.end}]){
      const amount=await choose(part);
      rows.push(...await placementWindow(part,amount,choose,read));
    }
    if(rows.reduce((n,r)=>n+r.cents,0)!==total)throw Error('分段明细与合计不符');
    return rows;
  }
}
async function placementReport(account,request){
  const {start,end,gaps}=request;
  const all=(selector,scope=document)=>[...scope.querySelectorAll(selector)].filter(n=>n.getClientRects().length&&getComputedStyle(n).visibility!=='hidden');
  const text=n=>n?.innerText?.trim()||'',clean=n=>text(n).replace(/\s+/g,'').replace(/（/g,'(').replace(/）/g,')');
  const pause=ms=>new Promise(r=>setTimeout(r,ms));
  const ensure=(v,msg)=>{if(!v)throw Error(msg)};
  const wait=async(fn,msg,ms=14000)=>{
    const deadline=Date.now()+ms;
    do{const v=fn();if(v)return v;await pause(200)}while(Date.now()<deadline);
    throw Error(msg);
  };
  const busy=()=>all('.ovui-spin__block').length>0;
  const readDate=key=>all('input[placeholder="'+key+'"]')[0]?.value;
  const base='/lamp/pc/data2/';
  let path=base+'standard',tab='';
  const tabs=key=>all('.ovui-tabs__tab').filter(n=>clean(n)===key);
  const active=key=>tabs(key).length===1&&tabs(key)[0].classList.contains('ovui-tabs__tab--active');
  const ownsReport=()=>{
    const ids=all('button.ovui-dropdown-button,[role="button"].ovui-dropdown-button').map(n=>text(n).match(/ID[:：]\s*(\d+)/)?.[1]).filter(Boolean);
    return accountFrom(location.href)===account&&location.pathname===path&&ids.length===1&&ids[0]===account;
  };
  const checkAccount=()=>{
    ensure(ownsReport(),'投放账户未核对');
    if(tab)ensure(active(tab),'投放报表分页条件变化');
  };
  const menu=key=>all('span.oc-typography-value-int').filter(n=>clean(n)===key&&!n.closest('form,button,[contenteditable=true],table'));
  const open=async(key,target,video=false)=>{
    tab='';
    await wait(ownsReport,'投放账户未核对');
    await wait(()=>menu(key).length===1,'投放报表入口未就绪');
    await pause(700);
    checkAccount();menu(key)[0].click();
    path=(video?'/lamp/pc/':base)+target;
    await wait(()=>ownsReport()&&(video||readDate('开始时间')&&readDate('结束时间'))&&!busy(),'投放报表未就绪');
    await pause(900);checkAccount();
  };
  const card=()=>{
    const titles=all('.oc-statistic-title').filter(n=>clean(n)==='消耗(元)');
    if(titles.length===1){
      const v=text(titles[0].parentNode).split('\n')[1]?.trim();
      if(v&&/^[￥¥\d,.]+$/.test(v))return placementMoney(v);
    }
  };
  const stable=async(fn,ms=900)=>{
    let prior='',at=0;
    return wait(()=>{
      const value=fn();
      if(!value){prior='';return}
      const key=JSON.stringify(value);
      if(key!==prior){prior=key;at=Date.now();return}
      if(Date.now()-at>=ms)return value;
    },'报表分页或指标未就绪');
  };
  const guard=range=>{
    checkAccount();
    ensure(readDate('开始时间')===range.start&&readDate('结束时间')===range.end,'报表日期变化');
    ensure(!all('.ovui-message--error,.ovui-notification--error,[role="alert"]').some(n=>/错误|失败|受限|超时|重试|权限/.test(clean(n))),'广告报表加载异常');
    return !busy();
  };
  const choose=async range=>{
    await wait(()=>readDate('开始时间')&&readDate('结束时间')&&!busy(),'报表日期未就绪');
    await selectReportDates(range,{all,click:n=>n.click(),wait,checkAccount,readDate,busy,pause});
    await pause(700);
    return (await stable(()=>{
      if(!guard(range))return;
      const amount=card();
      if(amount!==undefined)return {amount};
    },1300)).amount;
  };
  async function tableDays(range,total){
    const activePage=()=>Number(clean(all('.oc-pagination .ovui-page-turner__item--active')[0]));
    const go=async page=>{
      ensure(guard(range),'报表翻页未完成');
      const target=all('.oc-pagination .ovui-page-turner__item').filter(n=>clean(n)===String(page)&&!n.classList.contains('ovui-page-turner__item--disabled'));
      ensure(target.length===1,'报表翻页不完整');target[0].click();await pause(400);
    };
    if(activePage()>1)await go(1);
    const rows=[];
    let count=0,previous='';
    for(let page=1;page<=1000;page++){
      if(page>1)await go(page);
      const data=await stable(()=>{
        if(!guard(range)||card()!==total||activePage()&&activePage()!==page)return;
        const tables=all('table.ovui-table').filter(t=>t.rows.length>2&&t.rows[1].classList.contains('ovui-t-summary')&&Array.from(t.rows[0].cells,clean).includes('时间-天'));
        if(!tables.length&&!total&&page===1&&all('.oc-msg').some(n=>clean(n)==='暂无数据'))return {empty:true};
        if(tables.length!==1)return;
        const [head,sum,...lines]=tables[0].rows;
        const names=Array.from(head.cells,clean),date=names.indexOf('时间-天'),money=names.indexOf('消耗(元)');
        if(date<0||date!==names.lastIndexOf('时间-天')||money<0||money!==names.lastIndexOf('消耗(元)'))return;
        const n=Number(clean(sum.cells[0]).match(/^共([\d,]+)条数据$/)?.[1]?.replaceAll(',',''));
        if(!n||n>30000||placementMoney(clean(sum.cells[money]))!==total)return;
        const entries=[];
        for(const r of lines){
          const day=clean(r.cells[date]);
          if(!/^\d{4}-\d\d-\d\d$/.test(day)||day<range.start||day>range.end)return;
          const id=date===0?'':text(r.cells[0]).match(/ID[:：]\s*(\d{5,25})\s*$/i)?.[1];
          if(id===undefined)return;
          entries.push({day,id,cents:placementMoney(clean(r.cells[money]))});
        }
        if(JSON.stringify(entries)===previous)return;
        return {n,entries};
      });
      if(data.empty)return [];
      count||=data.n;ensure(data.n===count,'明细总数变化');
      previous=JSON.stringify(data.entries);rows.push(...data.entries);
      if(rows.length>=count)break;
    }
    return placementDates(rows,total,count,range.start===range.end?range.start:'');
  }
  const parts=[],remaining={...gaps};
  async function add(channel,cardOnly=false){
    const range={start,end},total=await choose(range);
    let rows=[];
    if(cardOnly){
      // Some live reports expose a date-range card without a daily table.
      // Verify every positive day on its own before recording its amount.
      if(total){
        let sum=0;
        const first=Object.keys(remaining).filter(d=>remaining[d]>0);
        const candidates=new Set(first);
        for(let d=start;d<=end;d=new Date(Date.parse(d)+86400000).toISOString().slice(0,10))candidates.add(d);
        for(const day of candidates){
          const cents=start===end?total:await choose({start:day,end:day});
          if(cents)rows.push({day,cents});
          sum+=cents;
          if(sum>=total)break;
        }
        ensure(sum===total,'直播明细与合计不符');
        rows.sort((a,b)=>a.day.localeCompare(b.day));
      }
    }else rows=await placementWindow(range,total,choose,tableDays);
    for(const r of rows)if(Object.hasOwn(remaining,r.day))remaining[r.day]-=r.cents;
    parts.push({channel,total,rows});
  }
  try{
    if(request.kind==='channelVideos'){
      const days=await placementVideos(request,{all,text,clean,ensure,wait,stable,checkAccount,open,pause});
      checkAccount();
      return {account,start,end,kind:request.kind,platform:'local',verified:true,days};
    }
    if(request.kind==='channelDetails'){
      const days=await placementDetail(request,{all,text,clean,ensure,wait,busy,readDate,card,stable,guard,open,
        choose,tabs,active,checkAccount,pause});
      checkAccount();
      return {account,start,end,kind:request.kind,channel:request.channel,platform:'local',verified:true,days};
    }
    await open('移动端','mobile');
    for(const name of ['门店投放','直播投放','内容加热','线索获取']){
      tab='';checkAccount();
      await wait(()=>tabs(name).length===1,'移动端投放报表未就绪');
      if(!active(name)){tabs(name)[0].click();await pause(950)}
      await wait(()=>active(name)&&!busy(),'移动端切换未就绪');
      tab=name;
      await add('移动端'+name);
    }
    await open('门店全域投放','promotionDataNew/poi');
    await add('门店全域投放');
    await open('直播全域投放','promotionDataNew/live');
    await add('直播全域投放',true);
    checkAccount();
    return {account,start,end,kind:'channels',platform:'local',verified:true,parts};
  }catch(e){return {error:e.message.slice(0,65),stage:parts.length}}
}
