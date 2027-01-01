const placementMetrics=["表单提交数","团购线索数","私信留资数","电话拨打数","电话接通数","私信咨询数","全域成交金额(元)","全域成交订单数","全域成单人数","短视频图文成交订单数","短视频图文成交金额(元)","浏览商户人数","点赞量","评论量","分享量","收藏量","播放量","新增粉丝次数","主页访问量","展示次数","点击次数","全域视频播放次数","全域视频评论次数","全域直播间曝光次数","全域直播间观看次数","全域直播间粉丝关注次数","全域商品点击次数"];
// Mobile and all-domain detail are separate views of the same spend.
// Only use the report tabs. Never open a promotion or a payment order.
async function placementDetail(request,ui){
  const {start,end,channel,gaps}=request;
  const {all,text,clean,ensure,wait,busy,readDate,card,stable,guard,open,choose,tabs,active,checkAccount,pause}=ui;
  const range={start,end},mobile=channel.startsWith('移动端'),live=channel==='直播全域投放';
  const began=Date.now();
  const type=mobile?channel.slice(3):'';
  const radio=name=>all('.ovui-radio-item').filter(n=>clean(n)===name);
  const selected=name=>radio(name).length===1&&radio(name)[0].classList.contains('ovui-radio-item--checked');
  const select=async name=>{
    checkAccount();
    await wait(()=>radio(name).length===1,'报表维度未加载');
    if(!selected(name)){radio(name)[0].click();await pause(950)}
    await wait(()=>selected(name)&&!busy(),'报表维度切换未生效');
  };
  const dropdown=async(from,to)=>{
    checkAccount();
    const fields=all('input.ovui-input').filter(n=>from.includes(n.value));
    ensure(fields.length===1,'报表筛选不明确');
    if(fields[0].value===to)return;
    fields[0].click();
    const option=await wait(()=>{
      const opts=all('.ovui-option').filter(n=>clean(n)===to&&!n.className.includes('disabled'));
      if(opts.length===1)return opts[0];
    },'找不到报表选项',3600);
    checkAccount();option.click();await pause(800);
    await wait(()=>!busy()&&all('input.ovui-input').some(n=>n.value===to),'筛选未生效');
  };
  // The live report mounts the table only after scrolling past the chart.
  const reveal=async()=>{
    if(all('table.ovui-table').length)return;
    for(let i=0;i<3;i++){
      checkAccount();
      for(const n of [document.scrollingElement,...all('div,main,section').filter(n=>
        n.clientHeight>=230&&n.scrollHeight>n.clientHeight&&/auto|scroll/.test(getComputedStyle(n).overflowY))])n.scrollTo(0,n.scrollHeight);
      await pause(440);
      if(all('table.ovui-table').length)return;
    }
  };
  const types=['直播间画面','短视频','图文','团购卡','搜索霸屏素材','其他素材'].slice(live?0:1);
  const grain=['分日','分时'];
  const checked=label=>all('input.ovui-input').filter(n=>n.value===label).length===1;
  let authorFilter;
  const dimensions=mobile?'':live?'直播间':'计划';
  const count=(s,k)=>{
    if(k.endsWith('(元)'))return placementMoney(s);
    const v=s.replace(/[,，]/g,'');
    ensure(/^\d+$/.test(v)&&Number.isSafeInteger(Number(v)),'渠道指标数值未加载');
    return Number(v);
  };
  const reportId=n=>text(n).match(/ID[:：]\s*([1-9]\d{4,24})\s*$/i)?.[1];
  async function table(hourly=false,media=''){
    const label=hourly?'时间-小时':'时间-天',mode=grain[+hourly];
    const dim=media?'素材':dimensions;
    const names=media?['素材']:mobile?type==='门店投放'?[]:['订单']:live?['直播间','抖音号']:['计划'];
    const ok=()=>{
      if(!guard(range))return false;
      if(authorFilter)ensure(authorFilter.matches(),'素材抖音号变化');
      ensure((mobile?active(type):selected(dim))&&checked(mode)&&(!media||checked(media)),'渠道筛选变化');
      if(radio('投放明细').length)ensure(selected('投放明细'),'投放明细未选中');
      if(media&&radio('全域计划素材明细').length)ensure(selected('全域计划素材明细'),'全域素材筛选变化');
      return true;
    };
    const pageNo=()=>Number(clean(all('.oc-pagination .ovui-page-turner__item--active')[0]));
    const go=async page=>{
      ensure(ok(),'报表未就绪');
      const buttons=all('.oc-pagination .ovui-page-turner__item').filter(n=>clean(n)===String(page)&&!n.className.includes('disabled'));
      ensure(buttons.length===1,'渠道翻页不完整');buttons[0].click();await pause(450);
    };
    const rows=[];
    let signature='',prior='',resized=false,total;
    await reveal();
    if(pageNo()>1)await go(1);
    for(let page=1;page<=300;page++){
      if(mobile)ensure(Date.now()-began<85000,'分日查询跨度受限');
      if(page>1)await go(page);
      const raw=await stable(()=>{
        if(!ok()||pageNo()&&pageNo()!==page)return;
        const tables=all('table.ovui-table').filter(t=>Array.from(t.rows[0]?.cells||[],clean).includes(label));
        if(tables.length!==1)return;
        const [head,summary,...lines]=tables[0].rows;
        const labels=Array.from(head.cells,clean);
        if(labels.indexOf(label)!==names.length||!names.every((k,i)=>labels[i]===k))return;
        const amount=media==='其他素材'?undefined:card();
        if(media&&!lines.length&&(amount===0||media==='其他素材')&&all('.oc-msg').some(n=>clean(n)==='暂无数据'))return {empty:true};
        if(!lines.length||!summary.classList.contains('ovui-t-summary'))return;
        const sums=Array.from(summary.cells,clean);
        const n=Number(sums[0].match(/^共([\d,]+)条数据$/)?.[1]?.replaceAll(',',''));
        if(!n||n>30000||new Set(labels).size!==labels.length)return;
        const cost=labels.indexOf('消耗(元)');
        // A dash in the summary is only acceptable with a verified zero
        // card and an independently summed zero set of material rows.
        const blank=media&&amount===0&&sums[cost]==='-';
        if(cost>=0?!blank&&amount!==placementMoney(sums[cost]):media!=='其他素材')return;
        const cols=labels.map((k,i)=>placementMetrics.includes(k)?i:-1).filter(i=>i>=0);
        const entries=lines.map(r=>{
          const read=i=>clean(r.cells[i]);
          const match=text(r.cells[names.length]).match(hourly?/^(\d{4}-\d\d-\d\d)\s+([01]\d|2[0-3]):00$/:/^(\d{4}-\d\d-\d\d)$/);
          ensure(match&&match[1]>=start&&match[1]<=end,'渠道日期变化');
          const row={day:match[1],values:{}};
          if(hourly)row.hour=Number(match[2]);
          if(names.length){
            const id=reportId(r.cells[0]);
            if(id)row.id=id;
            else ensure(['团购卡','其他素材','搜索霸屏素材'].includes(media),'渠道缺少对象 ID');
            if(names.length===2){row.author=reportId(r.cells[1]);ensure(row.author,'缺少抖音号 ID')}
          }
          if(cost>=0)row.cents=placementMoney(read(cost));
          for(const i of cols)if(!['-','--'].includes(read(i)))row.values[labels[i]]=count(read(i),labels[i]);
          return row;
        });
        if(prior===JSON.stringify(entries))return;
        return {labels,sums,entries,n,amount,cols};
      },650);
      if(raw.empty)return [];
      const {labels,sums,entries,n,amount,cols}=raw;
      signature||=JSON.stringify([labels,sums]);
      ensure(signature===JSON.stringify([labels,sums]),'渠道合计变化');
      if(!resized&&page===1&&n>entries.length&&all('.oc-pagination input').some(n=>/^(10|20|50)条\/页$/.test(n.value))){
        resized=true;
        await dropdown(['10条/页','20条/页','50条/页'],'100条/页');
        page=0;continue;
      }
      prior=JSON.stringify(entries);rows.push(...entries);total=n;
      if(rows.length>=n){
        if(amount!==undefined)ensure(rows.reduce((s,r)=>s+r.cents,0)===amount,'渠道明细与合计不符');
        for(const i of cols){
          const k=labels[i];
          if(k.endsWith('人数')||['-','--'].includes(sums[i]))continue;
          ensure(rows.reduce((s,r)=>s+(r.values[k]||0),0)===count(sums[i],k),'渠道合计不符 '+k);
        }
        break;
      }
    }
    ensure(rows.length===total,'渠道翻页不完整');
    return rows;
  }
  // The default lead list omits answered calls. Select extra performance
  // fields only in the verified data table, then restore that same selection.
  async function withMeasures(fn){
    if(!mobile)return fn();
    const wanted={
      线索获取:['表单提交数','团购线索数','私信留资数','电话拨打数','电话接通数','私信咨询数','展示次数','点击次数','播放量'],
      内容加热:['点赞量','评论量','分享量','收藏量','播放量','浏览商户人数','新增粉丝次数','主页访问量','展示次数','点击次数'],
      门店投放:['短视频图文成交订单数','短视频图文成交金额(元)','浏览商户人数','播放量','新增粉丝次数','主页访问量','展示次数','点击次数'],
      直播投放:['全域成交金额(元)','全域成交订单数','全域直播间曝光次数','全域直播间观看次数','全域直播间粉丝关注次数','全域商品点击次数']
    }[type];
    const valid=()=>guard(range)&&active(type);
    const headers=()=>Array.from(all('table.ovui-table')[0]?.rows[0]?.cells||[],clean);
    const original=await stable(()=>valid()&&headers().includes('时间-天')&&headers(),500);
    const add=wanted.filter(k=>!original.includes(k));
    if(!add.length)return fn();
    let applied=false;
    async function set(restore){
      const buttons=all('.oc-title .custom-column-btn').filter(n=>clean(n.closest('.oc-title')).startsWith('数据明细')&&!n.closest('form,table,.ovui-modal'));
      ensure(valid()&&buttons.length===1&&!all('.ovui-modal').length,'指标选择器不明确');
      (buttons[0].querySelector('button')||buttons[0]).click();
      const dialog=await wait(()=>{
        const list=all('.ovui-modal');
        if(list.length===1&&list[0].querySelector('.oc-custom-column-modal-body'))return list[0];
      },'指标弹窗未加载',6000);
      const boxes=()=>[...dialog.querySelectorAll('.metric-item-checkbox label.ovui-checkbox')];
      const field=b=>b.querySelector('input[type=checkbox]');
      const matches=expected=>{
        const current=boxes().filter(b=>field(b)?.checked).map(clean);
        return current.length===expected.length&&new Set(current).size===current.length&&current.every(k=>expected.includes(k));
      };
      const saved=original.filter(k=>boxes().some(n=>clean(n)===k)),more=saved.concat(add);
      ensure(valid()&&saved.includes('消耗(元)')&&matches(restore?more:saved)&&clean(dialog).startsWith('数据明细'),'渠道指标列发生变化');
      for(const k of add){
        const hits=boxes().filter(b=>clean(b)===k),input=hits.length===1&&field(hits[0]);
        ensure(input&&!input.disabled&&input.checked===restore,'缺少渠道指标 '+k);
        input.click();await wait(()=>input.checked!==restore,'指标未选中',1600);
      }
      const ok=all('button',dialog).filter(n=>clean(n)==='确定'&&!n.disabled);
      ensure(ok.length===1&&valid()&&matches(restore?saved:more),'指标未确认');
      ok[0].click();applied=!restore;
      await wait(()=>!all('.ovui-modal').length&&valid()&&(restore?JSON.stringify(headers())===JSON.stringify(original):more.every(k=>headers().includes(k))),'渠道指标未生效',9500);
      await pause(450);
    }
    try{await set(false);return await fn()}
    finally{
      if(applied){
        await dropdown(grain,'分日');
        await wait(valid,'未能恢复报表');
        await set(true);
      }
    }
  }
  if(mobile){
    await open('移动端','mobile');
    await wait(()=>tabs(type).length===1,'移动端投放未就绪');
    if(!active(type)){tabs(type)[0].click();await pause(1000)}
    await wait(()=>active(type)&&!busy(),'移动端投放切换未生效');
  }else{
    await open(channel,live?'promotionDataNew/live':'promotionDataNew/poi');
    await select(dimensions);
  }
  await dropdown(grain,'分日');
  await choose(range);
  const days=Object.entries(gaps).sort().map(([day,cents])=>({day,cents,daily:[],hours:[],media:[]}));
  const assign=(rows,field,kind)=>{
    for(const {day,...row} of rows){
      const dest=days.find(r=>r.day===day);
      if(dest)dest[field].push(kind?{type:kind,...row}:row);
    }
  };
  const read=async()=>{
    assign(await table(),'daily');
    await dropdown(grain,'分时');await choose(range);
    assign(await table(true),'hours');
  };
  await withMeasures(read);
  if(!mobile){
    await select('素材');
    await dropdown(grain,'分日');await choose(range);
    const collectMedia=async author=>{
      for(const name of types){
        await dropdown(types,name);
        const rows=await table(false,name);
        if(!author){assign(rows,'media',name);continue}
        // Only retain the author's rows on dates that actually billed it.
        for(const {day,...row} of rows){
          const dest=days.find(d=>d.day===day&&d.authors.includes(author));
          if(dest)dest.media.push({...row,type:name,author});
        }
      }
    };
    if(!live||!request.liveMedia)await collectMedia();
    else{
      for(const d of days){
        d.authors=[...new Set(d.daily.filter(r=>r.cents).map(r=>r.author))].sort();
        ensure(d.authors.length>0,'直播间缺少抖音号');
      }
      for(const author of new Set(days.flatMap(d=>d.authors))){
        ensure(Date.now()-began<113000,'直播素材需分日查询');
        authorFilter=liveReportFilter(true,author,{all,label:clean,text,checkAccount,ready:()=>selected('素材'),busy,wait,ensure,pause});
        try{await authorFilter.apply();await collectMedia(author)}
        finally{await authorFilter.restore();authorFilter=null}
      }
    }
  }
  for(const d of days){
    for(const list of [d.daily,d.hours]){
      ensure(list.length&&list.reduce((n,r)=>n+r.cents,0)===d.cents,'渠道分日和分时合计不符');
    }
  }
  checkAccount();
  return days;
}
