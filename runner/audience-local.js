// Local Ads publishes one breakdown at a time and no date column. Bind
// every page to a single day, then restore the user's report column choices.
async function localAudience(account,request){
  if(!request.scopes)return readAudienceScope(account,request);
  // The mobile UI shows two mutually exclusive purchase targets. Desktop
  // live shows just one author. Neither default represents the account.
  const {channel,gaps,scopes}=request;
  const sources=new Map(),days=[];
  for(const [day,cents] of Object.entries(gaps)){
    if(!scopes[day]||!Object.keys(scopes[day]).length)return {error:'filter'};
    days.push({day,cents:0,axes:[],sources:{}});
    for(const [scope,amount] of Object.entries(scopes[day])){
      if(!sources.has(scope))sources.set(scope,{});
      sources.get(scope)[day]=amount||cents;
    }
  }
  const began=Date.now();
  for(const [scope,batch] of sources){
    const data=await readAudienceScope(account,{channel,gaps:batch,scope,began});
    if(data.error)return data;
    for(const item of data.days){
      const target=days.find(r=>r.day===item.day);
      if(!target||Object.hasOwn(target.sources,scope)||!item.empty&&scopes[item.day][scope]&&item.cents!==scopes[item.day][scope])return {error:'totals'};
      target.sources[scope]=item.cents;
      target.cents+=item.cents;
      target.axes.push(...item.axes.map(a=>({...a,scope})));
    }
  }
  for(const d of days){
    if(!d.cents&&!d.axes.length)d.empty=true;
    if(Object.keys(d.sources).length!==Object.keys(scopes[d.day]).length||!d.empty&&d.cents!==gaps[d.day])return {error:'totals'};
  }
  return {verified:true,kind:'audience',platform:'local',account,channel,days};
}

async function readAudienceScope(account,request){
  const all=(s,root=document)=>[...root.querySelectorAll(s)].filter(n=>n.getClientRects().length&&getComputedStyle(n).visibility!=='hidden');
  const text=n=>n?.innerText?.trim()||'',label=n=>text(n).replace(/\s/g,'').replace(/（/g,'(').replace(/）/g,')');
  const pause=ms=>new Promise(r=>setTimeout(r,ms));
  const ensure=(v,k)=>{if(!v)throw Error(k)};
  const wait=async(fn,reason,ms=11500)=>{
    const until=Date.now()+ms;
    do{const v=fn();if(v)return v;await pause(65)}while(Date.now()<until);
    throw Error(reason);
  };
  const owned=()=>{
    const ids=all('button.ovui-dropdown-button,[role="button"].ovui-dropdown-button').map(n=>text(n).match(/ID[:：]\s*(\d+)/)?.[1]).filter(Boolean);
    return accountFrom(location.href)===account&&ids.length===1&&ids[0]===account;
  };
  const here=()=>location.pathname==='/lamp/pc/data2/audienceReport2'&&owned();
  const checkAccount=()=>ensure(here(),'identity');
  const busy=()=>all('.ovui-loading__mask,.ovui-loading__spinner,.ovui-loading-mask,.ovui-spin__block,[aria-busy=true]').length;
  const warning=()=>all('.ovui-message,.ovui-notification,[role=alert]').some(n=>/失败|超时|重试|错误|权限|异常|频繁|限制/.test(text(n)));
  const fieldName=k=>k.replace('时间','日期');
  const readDate=k=>{const v=all('input[placeholder="'+fieldName(k)+'"]');if(v.length===1)return v[0].value};
  const {channel,gaps}=request;
  const mobile=channel.startsWith('移动端'),standard=channel==='标准投放';
  const scope=standard?['标准投放']:mobile?['移动端投放',channel.slice(3)]:['全域投放',channel];
  const radio=k=>all('.ovui-radio-group .ovui-radio-item').filter(n=>label(n)===k&&!n.closest('a,form,table,[role=dialog]'));
  const selected=k=>radio(k).length===1&&radio(k)[0].classList.contains('ovui-radio-item--checked');
  const wanted=request.scope,mobileLive=channel==='移动端直播投放';
  const filter=wanted&&liveReportFilter(channel==='直播全域投放',wanted,{
    all,label,text,checkAccount,ready:()=>scope.every(selected),busy,wait,ensure,pause
  });
  let restoring=false;
  const guard=(day,dialog=false)=>{
    checkAccount();ensure(scope.every(selected),'filter');
    if(filter)ensure(filter.matches(),'filter');
    if(!restoring)ensure(!warning(),'platform');
    if(day)ensure(readDate('开始时间')===day&&readDate('结束时间')===day,'calendar');
    if(!dialog)ensure(!all('.ovui-modal').length,'filter');
    if(standard){
      for(const root of all('.ovui-select').filter(n=>/^(?:投放类型|投放目的)[:：]/.test(label(n)))){
        ensure(!all('input',root).some(n=>n.value&&n.value!=='不限'),'filter');
      }
    }
    return !busy();
  };
  const days=Object.keys(gaps).sort().reverse();
  const output={kind:request.chart?'chart':'audience',channel,account,platform:'local',days:[]};
  const began=request.began||Date.now();
  const dimensions=['城市','性别','年龄','省份','区县','平台','网络'];
  const field=()=>{
    const s=all('.ovui-select').filter(n=>/^数据类型[:：]/.test(label(n))&&!n.closest('a,form,table,[role=dialog]'));
    const f=s.length===1?all('input',s[0]):[];
    return f.length===1&&dimensions.includes(f[0].value)?f[0]:null;
  };
  const headings=()=>all('table.ovui-table thead tr').filter(n=>dimensions.includes(label(n.cells?.[0])));
  const header=()=>headings().length===1?Array.from(headings()[0].cells,label):[];
  const controls=()=>all('.oc-promotion-custom-column .custom-column-btn').filter(n=>!n.closest('table,.ovui-modal,form,[contenteditable=true]'));
  const plans={
    标准投放:['展示次数','点击次数','转化数','表单提交数','团购线索数','电话接通数','私信咨询数','私信留资数'],
    移动端线索获取:['表单提交数','团购线索数','电话接通数','私信留资数','私信咨询数'],
    移动端内容加热:['展示次数','点击次数','播放量','浏览商户人数','新增粉丝次数','主页访问量','点赞量','分享量','评论量','收藏量'],
    移动端直播投放:['直播间成交订单数','直播间观看次数','直播间成交金额(元)'],
    移动端门店投放:['浏览商户人数','短视频图文成交订单数','短视频图文成交金额(元)','展示次数','点击次数','播放量'],
    门店全域投放:['全域成交订单数','全域成交金额(元)','全域成单人数'],
    直播全域投放:['全域成交订单数','全域成交金额(元)','全域直播间曝光次数','全域直播间观看次数']
  };
  const fullMobile=mobileLive&&wanted==='直播全域商品购买';
  const measures=plans[fullMobile?'直播全域投放':channel];
  let original,added=[],applied=false,entryDay,initial;
  const same=(arr,expect)=>arr.length===expect.length&&new Set(arr).size===arr.length&&arr.every(k=>expect.includes(k));
  async function columns(restore){
    await wait(()=>guard(null)&&controls().length===1,'columns',4800);
    const button=controls()[0];(button.querySelector('button')||button).click();
    const dlg=await wait(()=>{
      const list=all('.ovui-modal');
      return list.length===1&&list[0].querySelector('.oc-custom-column-modal-body')&&list[0];
    },'columns',4200);
    const boxes=[...dlg.querySelectorAll('.metric-item-checkbox label.ovui-checkbox')];
    const ctrl=n=>n.querySelector('input[type=checkbox]');
    const picked=()=>boxes.filter(n=>ctrl(n)?.checked).map(label);
    const match=k=>boxes.filter(n=>label(n)===k);
    const clickButton=k=>{
      const btn=all('button',dlg).filter(n=>label(n)===k&&!n.disabled);
      ensure(btn.length===1&&guard(null,true),'columns');btn[0].click();
    };
    ensure(label(dlg).startsWith('自定义')&&boxes.length>0,'columns');
    if(!restore){
      original=picked();
      ensure(original.length>0&&original.every(k=>header().includes(k)),'columns');
      added=['消耗(元)',...measures].filter(k=>!original.includes(k)&&match(k).length===1&&!ctrl(match(k)[0])?.disabled);
      if(!added.length){clickButton('取消');await wait(()=>!all('.ovui-modal').length,'columns');return}
    }
    ensure(same(picked(),restore?original.concat(added):original),'columns');
    for(const k of added){
      const hits=match(k),input=hits.length===1&&ctrl(hits[0]);
      ensure(input&&!input.disabled&&input.checked===restore,'columns');
      input.click();await wait(()=>input.checked!==restore,'columns',1200);
    }
    const target=restore?original:original.concat(added);
    ensure(same(picked(),target),'columns');
    clickButton('确定');applied=!restore;
    await wait(()=>!all('.ovui-modal').length&&guard(null)&&
      (restore?!header().length||added.every(k=>!header().includes(k)):target.every(k=>header().includes(k))),'columns',6800);
    await pause(300);
  }
  const axesOrder=()=>[field()?.value,...dimensions.filter(k=>k!==field()?.value)];
  const pg=()=>Number(label(all('.oc-pagination .ovui-page-turner__item--active')[0]))||1;
  // Charts can be empty while the table has rows. Only accept an
  // explicit empty message from the details section below the selector.
  const noRows=()=>!header().length&&!all('table.ovui-table tbody tr').length&&
    all('.oc-empty .oc-msg').some(n=>label(n)==='暂无数据'&&!n.closest('.oc-chart-base')&&
      field()&&(field().compareDocumentPosition(n)&Node.DOCUMENT_POSITION_FOLLOWING));
  async function axis(name,day){
    await wait(()=>guard(day)&&field(),'filter',4600);
    if(field().value===name)return;
    field().click();
    const opts=await wait(()=>{
      const list=all('.ovui-option').filter(n=>!n.closest('table,form,a,[role=dialog]')&&!n.classList.contains('ovui-option--disabled'));
      return dimensions.every(k=>list.some(n=>label(n)===k))&&list;
    },'filter',2400);
    const choice=opts.filter(n=>label(n)===name);
    ensure(choice.length===1,'filter');
    await wait(()=>guard(day)&&choice[0].isConnected,'filter',3000);
    choice[0].click();await pause(150);
    await wait(()=>guard(day)&&field()?.value===name&&(header()[0]===name||noRows()),'columns',4200);
  }
  const metric=(s,money=false)=>{
    if(/^[-—–]+$/.test(s))return null;
    const v=s.replace(/[,，¥￥]/g,'');
    ensure((money?/^\d+(\.\d{1,2})?$/:/^\d+$/).test(v),'values');
    const n=money?Math.round(Number(v)*100):Number(v);
    ensure(Number.isSafeInteger(n),'values');return n;
  };
  async function expand(day){
    const inputs=all('.oc-pagination .ovui-select input').filter(n=>/^(10|20|50)条\/页$/.test(n.value));
    if(inputs.length!==1||all('.ovui-option').length)return false;
    const input=inputs[0];
    ensure(guard(day),'pages');input.click();
    const choices=await wait(()=>{
      const list=all('.ovui-option').filter(n=>/^(10|20|50|100|200)条\/页$/.test(label(n))&&!n.closest('table,form,a,[role=dialog]'));
      return list.length&&list;
    },'pages',2000);
    const largest=choices.sort((a,b)=>parseInt(label(b))-parseInt(label(a)))[0];
    ensure(guard(day)&&input.isConnected&&label(largest)!==input.value,'pages');
    const size=label(largest);
    largest.click();await pause(320);
    await wait(()=>guard(day)&&pg()===1&&all('.oc-pagination .ovui-select input').some(n=>n.value===size),'pages',3500);
    return true;
  }
  const jump=async(page,day)=>{
    const button=await wait(()=>{
      if(!guard(day))return;
      const opts=all('.oc-pagination .ovui-page-turner__item').filter(n=>label(n)===String(page)&&!n.className.includes('disabled'));
      return opts.length===1&&opts[0];
    },'pages',3500);
    button.click();await pause(180);
  };
  const headCheck=(day,key,page)=>{
    if(!guard(day)||field()?.value!==key||pg()!==page)return;
    const head=headings();
    if(head.length!==1||label(head[0].cells[0])!==key)return;
    const cols=Array.from(head[0].cells,label),total=head[0].parentNode.querySelector('tr.ovui-t-summary');
    if(!total||total.cells.length!==cols.length||new Set(cols).size!==cols.length)return;
    const sums=Array.from(total.cells,label),cost=cols.indexOf('消耗(元)');
    const count=Number(sums[0]?.match(/^共([\d,]+)条数据$/)?.[1]?.replaceAll(',',''));
    if(!(count>0&&count<=8000&&cost>=1))return;
    const lines=all('table.ovui-table tbody tr').filter(n=>n.cells.length===cols.length);
    const size=parseInt(all('.oc-pagination .ovui-select input').find(n=>/^\d+条\/页$/.test(n.value))?.value);
    if(!lines.length||size&&lines.length!==Math.min(size,count-(page-1)*size))return;
    return {cols,sums,cost,count,lines:lines.map(n=>Array.from(n.cells,label))};
  };
  async function table(day,key){
    await axis(key,day);
    await wait(()=>guard(day)&&field()?.value===key,'filter',4000);
    if(noRows()){
      await pause(720);
      ensure(guard(day)&&field()?.value===key,'filter');
      if(noRows())return {key,empty:true,rows:[]};
    }
    if(pg()>1)await jump(1,day);
    const out={key,rows:[]},buckets=new Set();
    let summary,previous='',resized=false;
    for(let page=1;page<=800;page++){
      ensure(Date.now()-began<106000,'pages');
      if(page>1)await jump(page,day);
      let last='',at=0;
      const pageData=await wait(()=>{
        const v=headCheck(day,key,page);
        if(!v){at=0;return}
        const current=JSON.stringify(v);
        if(current===previous)return;
        if(!at||current!==last){last=current;at=Date.now();return}
        if(Date.now()-at>=130)return v;
      },'pages',8000);
      const {cols,sums,lines,count,cost}=pageData;
      if(!resized&&page===1&&count>lines.length){
        resized=true;
        if(await expand(day)){page=0;continue}
      }
      previous=last;
      const sig=JSON.stringify([cols,sums]);
      summary??=sig;ensure(sig===summary,'pages');
      const keys=cols.flatMap((k,j)=>measures.includes(k)&&metric(sums[j],k.endsWith('(元)'))!==null?[j]:[]);
      for(const row of lines){
        const bucket=row[0],cents=metric(row[cost],true),values={};
        ensure(bucket&&bucket.length<=80&&!buckets.has(bucket)&&cents!==null,'values');
        buckets.add(bucket);
        for(const j of keys){
          const k=cols[j],v=metric(row[j],k.endsWith('(元)'));
          if(v!==null)values[k]=v;
        }
        out.rows.push({bucket,cents,values});
      }
      if(out.rows.length>=count){
        ensure(out.rows.length===count&&out.rows.reduce((s,r)=>s+r.cents,0)===metric(sums[cost],true),'totals');
        for(const j of keys){
          const k=cols[j];
          if(!k.endsWith('人数'))ensure(out.rows.reduce((s,r)=>s+(r.values[k]||0),0)===metric(sums[j],k.endsWith('(元)')),'totals');
        }
        return out;
      }
    }
    throw Error('pages');
  }
  async function persona(day,ref){
    // The eight groups and the separate residual bucket are chart-only.
    // Read displayed tooltips by their labels. Never divide a percentage
    // back into currency or use a chart's screen order across metrics.
    const names=['小镇中老年','小镇青年','都市银发','精致妈妈','资深中产','新锐白领','都市蓝领','Z世代','其他'];
    const area=()=>{
      const h=all('span.oc-typography-value-int').filter(n=>label(n)==='八大人群');
      if(h.length!==1)return;
      let n=h[0];
      for(let i=0;i<10&&n&&!n.querySelector('canvas');i++)n=n.parentElement;
      const list=n&&!n.matches('body,html')?all('canvas',n):[];
      if(list.length===1&&n.querySelector('.lightcharts-container'))return list[0];
    };
    const chartField=()=>{
      const roots=all('.ovui-select').filter(n=>/^展示指标[:：]/.test(label(n)));
      return roots.length===1?all('input',roots[0])[0]:null;
    };
    if(request.chart)for(let i=0;i<10&&(!area()||!chartField());i++){
      await pause(200);ensure(guard(day),'filter');
    }
    if(!area()||!chartField())return;
    const entry=chartField().value;
    const change=async k=>{
      ensure(guard(day)&&chartField(),'filter');
      if(chartField().value===k)return true;
      chartField().click();
      const el=await wait(()=>{
        const opts=all('.ovui-option').filter(v=>!v.closest('table,form,a,[role=dialog]'));
        if(!opts.length)return;
        return {matches:opts.filter(v=>label(v)===k&&!v.classList.contains('ovui-option--disabled'))};
      },'columns',2200);
      await wait(()=>guard(day)&&chartField(),'filter',3000);
      if(el.matches.length!==1){
        chartField().click();
        await wait(()=>!all('.ovui-option').length,'filter',2500);
        return false;
      }
      ensure(el.matches[0].isConnected,'filter');el.matches[0].click();await pause(330);
      await wait(()=>guard(day)&&chartField()?.value===k,'filter',3000);
      return true;
    };
    const amount=ref.rows.reduce((n,v)=>n+v.cents,0);
    const groups=new Map();
    const target=standard?'转化数':channel==='移动端线索获取'?'私信留资数':channel==='移动端门店投放'?'短视频图文成交订单数':mobileLive?(fullMobile?'全域成交订单数':'直播间成交订单数'):'';
    try{
      for(const k of ['消耗(元)','点击次数',target,...standard?['展示次数']:[]]){
        if(!k||k!=='消耗(元)'&&!ref.rows.every(v=>Number.isInteger(v.values[k])))continue;
        const money=k==='消耗(元)',expected=money?amount:ref.rows.reduce((n,v)=>n+v.values[k],0);
        if(!money&&!groups.size)break;
        if(!await change(k))continue;
        let values,prior;
        // Sparse charts can omit whole categories. Accept only the same
        // labelled amounts twice, and only when they reconcile exactly.
        for(const delay of [38,42,58]){
          const scan=new Map();
          let el=area();
          // A metric switch can replace the canvas after the input settles.
          for(let n=0;!el&&n<6;n++){
            await pause(150);ensure(guard(day)&&chartField()?.value===k,'filter');
            el=area();
          }
          if(!el)break;
          el.scrollIntoView({block:'center'});await pause(65);
          const r=el.getBoundingClientRect();
          // Margins vary with the axis labels. Scan extra positions on
          // retry, always matching the tooltip label and control total.
          const steps=delay===38?12:delay===42?17:25;
          for(let i=0;i<steps;i++){
            el.dispatchEvent(new MouseEvent('mousemove',{clientX:r.left+r.width*(.05+.93*(i+.5)/steps),clientY:r.top+r.height*.58,bubbles:true}));
            await pause(delay);
            const tips=all('.lightcharts-tooltip').map(n=>text(n).split('\n').map(s=>s.trim())).filter(v=>names.includes(v[0])&&v[1]===(money?'消耗':k)&&(v.length===5&&v[3]==='占比'||v.length===3&&/^0(?:\.00)?$/.test(v[2])));
            if(tips.length===1&&/^[\d,.]+$/.test(tips[0][2]))scan.set(tips[0][0],metric(tips[0][2],money));
          }
          el.dispatchEvent(new MouseEvent('mouseout',{bubbles:true}));
          if(!scan.size||[...scan.values()].reduce((a,b)=>a+b,0)!==expected)continue;
          if(!money&&(scan.size!==groups.size||[...scan.keys()].some(name=>!groups.has(name))))continue;
          const signature=JSON.stringify([...scan].sort());
          if(scan.size===names.length||request.chart&&signature===prior){values=scan;break}
          prior=signature;
        }
        ensure(guard(day)&&chartField()?.value===k,'filter');
        if(!values)continue;
        for(const [bucket,n] of values){
          if(money)groups.set(bucket,{bucket,cents:n,values:{}});
          else groups.get(bucket).values[k]=n;
        }
      }
    }finally{if(chartField()?.value!==entry)ensure(await change(entry),'columns')}
    if(!amount&&![...groups.values()].some(r=>Object.values(r.values).some(n=>n>0)))return;
    if(groups.size)return {key:'八大人群',...groups.size<names.length?{sparse:true}:{},rows:[...groups.values()]};
  }
  const read=async day=>{
    const select=()=>selectReportDates({start:day,end:day},{all,click:n=>n.click(),wait,checkAccount,readDate,busy,pause,fieldName});
    try{await select()}catch(err){
      if(!/日期选择未生效|首个日期未选中/.test(err.message)||!guard(null)||all('td.ovui-date__cell--inview[title]').length)throw err;
      await pause(450);await select();
    }
    await pause(280);
    const hasData=await wait(()=>{
      if(!guard(day)||!field())return;
      if(header().length&&all('table.ovui-table tbody tr').length)return 'ok';
      if(noRows())return 'empty';
    },'loading',6000);
    if(hasData==='empty'){
      await pause(1300);
      ensure(guard(day),'loading');
      if(noRows()){
        for(const k of ['性别','城市']){
          await axis(k,day);await pause(700);
          if(!noRows())break;
        }
        if(guard(day)&&noRows())return {day,cents:0,empty:true,axes:[]};
      }
    }
    if(request.chart){
      const ref=request.refs?.[day];
      ensure(ref&&ref.cents===gaps[day]&&guard(day),'totals');
      const cols=header(),line=all('table.ovui-table tr.ovui-t-summary');
      ensure(line.length===1&&cols.includes('消耗(元)'),'columns');
      const sums=Array.from(line[0].cells,label);
      ensure(metric(sums[cols.indexOf('消耗(元)')],true)===ref.cents,'totals');
      for(const key of ['展示次数','点击次数']){
        if(cols.includes(key)&&ref.values[key]!=null)ensure(metric(sums[cols.indexOf(key)])===ref.values[key],'totals');
      }
      const extra=await persona(day,{rows:[ref]});
      ensure(guard(day),'loading');
      return {day,cents:ref.cents,axes:extra?[extra]:[]};
    }
    if(!original){
      entryDay=day;initial=field().value;
      await columns(false);
    }
    const axes=[];
    for(const k of axesOrder()){
      const a=await table(day,k);
      axes.push(a);
    }
    ensure(guard(day),'loading');
    const first=axes.find(a=>a.rows.length);ensure(first,'loading');
    if((mobile||standard)&&first.rows.some(r=>r.cents>0)){const extra=await persona(day,first);if(extra)axes.push(extra)}
    return {day,axes,cents:first.rows.reduce((s,r)=>s+r.cents,0)};
  };
  try{
    ensure(measures&&days.length&&days.length<=(request.chart?16:8),'filter');
    if(!here()){
      const menu=await wait(()=>{
        if(!owned()||location.pathname!=='/lamp/pc/data2/standard')return;
        const m=all('span.oc-typography-value-int').filter(n=>label(n)==='受众分析'&&!n.closest('a,button,table,form,[contenteditable=true]'));
        if(m.length===1)return m[0];
      },'identity',22000);
      await pause(1150);
      ensure(owned()&&location.pathname==='/lamp/pc/data2/standard'&&menu.isConnected,'identity');menu.click();
    }
    await wait(()=>here()&&readDate('开始时间')&&readDate('结束时间')&&radio(scope[0]).length===1&&!busy(),'loading');
    await pause(850);
    for(const k of scope){
      const n=await wait(()=>radio(k).length===1&&radio(k)[0],'filter');
      checkAccount();
      if(!selected(k)){n.click();await pause(620)}
      await wait(()=>selected(k)&&!busy(),'filter');
    }
    try{
      if(filter)await filter.apply();
      try{
        for(const day of days){
          ensure(Date.now()-began<92000,'loading');
          const item=await read(day);
          ensure(item.empty||(item.cents===gaps[day]||!standard&&item.cents>0&&item.cents<gaps[day])&&item.axes.every(a=>a.empty||a.rows.reduce((sum,r)=>sum+r.cents,0)===item.cents),'totals');
          output.days.push(item);
        }
      }finally{
        if(applied||initial){
          checkAccount();
          // Changing the breakdown can briefly restart table loading. A
          // failing selector must never skip restoring saved metric choices.
          restoring=true;
          try{
            if(initial&&field()&&field().value!==initial)await axis(initial,null);
          }finally{
            if(applied){
              await wait(()=>guard(null)&&field(),'loading',6000);
              if(!header().length&&!controls().length){
                await selectReportDates({start:entryDay,end:entryDay},{all,click:n=>n.click(),wait,checkAccount,readDate,busy,pause,fieldName});
                await wait(()=>guard(entryDay)&&header().length,'loading');
              }
              await columns(true);
            }
          }
        }
      }
    }finally{
      if(filter)await filter.restore();
    }
    output.verified=true;return output;
  }catch(e){
    const error=['columns','identity','values','totals','calendar','loading','platform','pages','filter'].includes(e.message)?e.message:'calendar';
    return {error};
  }
}
