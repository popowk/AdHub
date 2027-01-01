// Read the authenticated data-center tables. IDs for built-in reports vary
// by advertiser. Reach them through the sidebar, never a saved report ID.
// Do not click save, export, subscription, password or campaign actions.
async function adReport(account,today,request){
  const {kind,start,end}=request;
  const hours=kind==='hours',pairs=kind==='pairs';
  const combination=pairs&&request.combination===true;
  const name=combination?'全部报表':pairs?'基础素材报表':'项目报表';
  const idColumn=combination?'视频ID':pairs?'素材ID':'项目ID';
  const text=n=>n?.innerText?.trim()||'';
  const all=s=>[...document.querySelectorAll(s)].filter(n=>n.getClientRects().length&&getComputedStyle(n).visibility!=='hidden');
  const clean=n=>text(n).replace(/\s/g,'').replace(/（/g,'(').replace(/）/g,')');
  const assert=(v,msg)=>{if(!v)throw Error(msg)};
  const pause=ms=>new Promise(r=>setTimeout(r,ms));
  const wait=async(fn,msg,ms=16000)=>{
    const deadline=Date.now()+ms;
    do{const value=fn();if(value)return value;await pause(200)}while(Date.now()<deadline);
    throw Error(msg);
  };
  const atReport=()=>/^\/statistics_pages\/ad_report\/customize\/report\/detail\/\d+\/?$/.test(location.pathname);
  const identity=()=>{
    const u=new URL(location.href);
    const ids=all('button.navigator-dropdown-button').map(n=>text(n).match(/ID[:：]\s*(\d+)/)?.[1]).filter(Boolean);
    return u.origin==='https://ad.oceanengine.com'&&u.searchParams.getAll('aadvid').length===1&&u.searchParams.get('aadvid')===account&&
      ids.length===1&&ids[0]===account;
  };
  const checkAccount=()=>assert(identity()&&atReport(),'巨量广告账户与报表不匹配');
  const busy=()=>all('.ovui-spin__block,.ovui-loading__mask,.ovui-loading__spinner,.ovui-loading-mask').length>0;
  const fieldName=k=>k==='开始时间'?'请选择开始日期':'请选择结束日期';
  const readDate=k=>all('input[placeholder="'+fieldName(k)+'"]')[0]?.value;
  const header=()=>all('.ovui-table__head-wrapper table.ovui-table tr').find(r=>[...r.cells].some(c=>clean(c)===idColumn)&&[...r.cells].some(c=>clean(c)==='消耗(元)'));
  const buttons=key=>all('button').filter(n=>clean(n)===key);
  const click=n=>{checkAccount();n.click()};
  const current=()=>readDate('开始时间')===start&&readDate('结束时间')===end;
  const warning=()=>{
    const failures=all('[role="alert"],.ovui-message,.ovui-notification').map(clean)
      .filter(s=>/失败|不支持|错误|超时|权限|超过|重试|频繁/.test(s));
    if(!failures.length)return '';
    if(failures.some(s=>/权限|登录/.test(s)))return '报表权限异常';
    return failures.every(s=>/^(?:获取表格数据失败[，,:：！!。]?)?分日查询[，,]?时间跨度不能超过(?:90|「90」)天[！!。]?$/.test(s))?
      '分日查询跨度受限':'广告报表加载异常';
  };
  const labels=()=>[...(header()?.cells||[])].map(clean);
  const num=(n,cash=false)=>{
    const s=text(n).replace(/[,，¥￥\s]/g,'');
    assert((cash?/^\d+(?:\.\d{1,2})?$/:/^\d+$/).test(s),'广告报表指标缺失');
    const v=cash?Math.round(Number(s)*100):Number(s);
    assert(Number.isSafeInteger(v),'广告报表指标溢出');
    return v;
  };
  const parseID=n=>{
    const s=text(n).replace(/^ID[:：]\s*/i,'');
    assert(/^[1-9]\d{4,24}$/.test(s),'报表缺少完整项目或素材 ID');
    return s;
  };
  const extra=['项目类型','营销目的','优化目标','投放模式','营销场景','计费类型','深度转化目标'];
  const enrich=kind==='days'&&request.fields===true;
  const restore=[];
  try{
    const preview=kind==='preview'&&start===today&&end===today;
    assert((preview||['days','hours','pairs'].includes(kind)&&end<today)&&/^\d{4}-\d\d-\d\d$/.test(start)&&/^\d{4}-\d\d-\d\d$/.test(end)
      &&start<=end&&Date.parse(end)-Date.parse(start)<(kind==='days'?30:7)*86400000,'报表日期或维度无效');
    const entry=await wait(()=>{
      if(!identity()||location.pathname!=='/statistics_pages/ad_report/data-center/report')return;
      const menus=all('.ovui-menu-item .oc-side-bar-item').filter(n=>clean(n)===name);
      if(menus.length===1)return menus[0];
    },'巨量广告数据中心账户或报表入口未就绪',24000);
    entry.click();
    if(combination){
      const link=await wait(()=>{
        if(!identity()||busy()||atReport())return;
        const rows=all('.ovui-table__body-wrapper table tr,table tbody tr').filter(row=>
          [...row.cells].some(c=>clean(c).replace(/^置顶/,'')==='素材组合报表'));
        if(rows.length!==1)return;
        return [...rows[0].querySelectorAll('span,a,div,td')].filter(n=>n.getClientRects().length&&
          clean(n)==='素材组合报表'&&getComputedStyle(n).cursor==='pointer'&&!n.closest('button,form,[contenteditable=true]')).at(-1);
      },'素材组合报表入口不明确');
      assert(identity(),'素材组合报表账户不匹配');
      link.click();
    }
    await wait(()=>identity()&&atReport()&&header()&&readDate('开始时间')&&readDate('结束时间')&&!busy(),'巨量广告报表未就绪',24000);
    checkAccount();
    // Data Center opens on 30 days. Activating hourly first triggers a
    // platform error (7-day limit) and can leave the old daily table visible.
    const setRange=(range={start,end})=>selectReportDates(range,{all,click,wait,checkAccount,readDate,fieldName,busy,pause,maxDays:hours?7:30});
    if((hours||combination)&&!current()){
      await setRange();
      await wait(()=>current()&&header()&&!busy(),'分时查询日期未就绪');
    }
    const required=combination?['视频ID','项目ID','时间-天']:pairs?['素材ID','素材类型','项目ID','时间-天']:['项目ID','时间-天',...hours?['时间-小时']:[]];
    if(enrich||required.some(k=>!labels().includes(k))||!hours&&labels().includes('时间-小时')){
      if(buttons('展开自定义').length===1)click(buttons('展开自定义')[0]);
      const toggle=async(key,on)=>{
        if(labels().includes(key)===on)return;
        const label=await wait(()=>{
          const set=all('label.ovui-checkbox').filter(n=>clean(n)===key);
          return set.length===1&&set[0];
        },'报表缺少维度 '+key,6500);
        const input=label.querySelector('input[type="checkbox"]');
        assert(input&&!input.disabled&&input.checked!==on,'报表维度无法核对');
        click(label);
        await wait(()=>!!header()&&labels().includes(key)===on&&!busy(),'报表维度未就绪');
        await pause(350);
      };
      if(!hours&&labels().includes('时间-小时')){
        if(combination)restore.push(()=>toggle('时间-小时',true));
        await toggle('时间-小时',false);
      }
      for(const k of required)if(!labels().includes(k)){
        if(combination)restore.push(()=>toggle(k,false));
        await toggle(k,true);
      }
      // Add only project-level labels. Unit bids, targeting dimensions and
      // personal identifiers would change the grain of the report.
      if(enrich)for(const k of extra){
        if(labels().includes(k))continue;
        const controls=all('label.ovui-checkbox').filter(n=>clean(n)===k);
        const box=controls.length===1&&controls[0].querySelector('input[type="checkbox"]');
        if(!box||box.disabled||box.checked)continue;
        restore.push(()=>toggle(k,false));
        await toggle(k,true);
      }
    }
    await setRange();
    await pause(850);
    const fields=['消耗(元)','展示数','点击数','转化数'];
    const pager='.oc-pagination .ovui-page-turner__item';
    const active=()=>text(all(pager+'--active')[0]);
    const pg=n=>all(pager).find(x=>text(x)===String(n));
    if(active()&&active()!=='1'){
      assert(pg(1),'报表分页不完整');click(pg(1));
      await wait(()=>active()==='1'&&!busy(),'报表第一页未就绪');
    }
    const output=[],seen=new Set(),reportedDays=new Set(),totals=[0,0,0,0],edges=new Map();
    let previous='',grand,expected,columnKey,resized=false,requeried=false;
    for(let page=1;page<=3000;page++){
      if(page>1){
        const next=pg(page);
        assert(next&&!next.classList.contains('ovui-page-turner__item--disabled'),'广告报表翻页不完整');
        click(next);
      }
      let stable='',since=0;
      const table=await wait(()=>{
        if(busy()||!current()||!identity()||!atReport()||active()&&active()!==String(page)){stable='';return}
        const head=header(),summary=head?.closest('table')?.querySelector('.ovui-t-summary');
        const size=clean(summary?.cells[0]).match(/^总计共([\d,]+)条记录$/);
        if(!head||!size)return;
        const count=Number(size[1].replaceAll(',','')),cols=Array.from(head.cells,clean);
        const rows=all('.ovui-table__body-wrapper table.ovui-table tr').filter(n=>n.cells.length===cols.length);
        if(required.some(k=>!cols.includes(k))||!hours&&cols.includes('时间-小时')||count&&!rows.length||!count&&rows.length)return;
        if(!count&&!document.body.innerText.includes('暂无数据'))return;
        if(rows.some(r=>{const d=text(r.cells[cols.indexOf('时间-天')]);return d<start||d>end}))return;
        const key=rows.map(n=>text(n)).join('\n');
        if(page>1&&key===previous)return;
        const content=key+text(summary)+cols.join();
        if(content!==stable){stable=content;since=Date.now();return}
        if(Date.now()-since<(count?400:1400))return;
        return {summary,cols,rows,count,key};
      },'广告报表未就绪或翻页未完成');
      const {summary,cols,rows,count,key}=table;
      checkAccount();assert(current()&&count<=30000,'报表日期或条数超出范围');
      const problem=warning();
      if(problem==='分日查询跨度受限'&&page===1&&!requeried&&expected===undefined){
        // A long calendar jump can leave a 90-day warning over a short
        // result. Never accept that table, even when the target dates match.
        // Perform a fresh, short query and require a second clean result.
        requeried=true;
        await wait(()=>{checkAccount();return !warning()&&!busy()&&current()},problem,8000);
        const nextDay=new Date(Date.parse(end)+86400000).toISOString().slice(0,10);
        const anchor=start!==end?end:nextDay<today?nextDay:new Date(Date.parse(start)-86400000).toISOString().slice(0,10);
        await setRange({start:anchor,end:anchor});
        await wait(()=>{checkAccount();return !busy()&&header()&&readDate('开始时间')===anchor&&readDate('结束时间')===anchor},problem);
        await pause(600);
        assert(!warning(),warning()||problem);
        await setRange();
        await pause(850);
        page=0;continue;
      }
      assert(!problem,problem);
      const index=k=>{const i=cols.indexOf(k);assert(i>=0&&cols.lastIndexOf(k)===i,'报表缺少唯一的'+k+'列');return i};
      const dimensions=combination?[...required,'标题ID','标题内容','图片ID','图片内容','视频内容']:
        pairs?['时间-天','素材类型','素材ID','项目ID','素材名称','素材内容']:['项目ID','项目名称','时间-天',...hours?['时间-小时']:[],...extra];
      const dims=cols.slice(0,index('消耗(元)'));
      assert(required.every(k=>dims.includes(k))&&dims.every(k=>dimensions.includes(k)),'报表维度包含额外分组');
      const indices=fields.map(index),values=r=>indices.map((i,j)=>num(r.cells[i],j===0));
      const sums=values(summary);
      expected??=count;grand??=sums;columnKey??=cols.join();
      assert(count===expected&&columnKey===cols.join()&&sums.every((v,i)=>v===grand[i]),'翻页期间汇总有变化');
      if(!count){
        assert(page===1&&sums.every(n=>!n),'空表合计不符');
        break;
      }
      const size=()=>all('.oc-pagination .ovui-select__input input');
      if(page===1&&!resized&&count>rows.length&&size().length===1&&/^(10|20|50)条\/页$/.test(size()[0].value)){
        resized=true;click(size()[0]);
        const option=await wait(()=>all('.ovui-option').find(n=>clean(n)==='100条/页'),'无大分页',2200).catch(()=>null);
        if(option){
          click(option);
          await wait(()=>!busy()&&size()[0]?.value==='100条/页'&&all('.ovui-table__body-wrapper table.ovui-table tr').filter(n=>n.cells.length===cols.length).length===Math.min(100,count),'调整分页未就绪',8500);
          page=0;continue;
        }
        size()[0]?.blur();
      }
      previous=key;
      for(const r of rows){
        const get=k=>r.cells[index(k)],day=text(get('时间-天'));
        assert(/^\d{4}-\d\d-\d\d$/.test(day)&&day>=start&&day<=end,'明细日期与筛选不一致');
        const nums=values(r);
        nums.forEach((v,i)=>totals[i]+=v);
        const [cents,impressions,clicks,conversions]=nums;
        const type=combination?'视频':pairs?clean(get('素材类型')):'';
        const isVideo=/^(?:横版|竖版|横屏|竖屏|方版|方形|原生|短)?视频$/.test(type);
        let bucket='';
        if(hours){
          const hit=text(get('时间-小时')).match(/^(\d{4}-\d\d-\d\d)\s+([01]\d|2[0-3]):00(?:\s*[-~至]\s*\2:59)?$/);
          assert(hit&&hit[1]===day,'分时日期或小时无效');bucket=hit[2];
        }
        const planId=parseID(get('项目ID')),materialId=pairs?parseID(get(idColumn)):'';
        const parts=[day,planId,bucket,materialId,type];
        if(combination)for(const field of ['标题ID','图片ID'])if(cols.includes(field)){
          const s=clean(get(field));
          parts.push(!s||s==='-'||s==='--'||s==='0'?'':parseID(get(field)));
        }
        const key=parts.join('/');
        assert(!seen.has(key),'重复的日期和对象 ID');seen.add(key);
        // The platform reports spend once for the title and again for the
        // video. Reconcile the complete report first, emit video edges only.
        if(pairs)reportedDays.add(day);
        if(pairs&&!isVideo)continue;
        if(combination){
          // Different titles/images can share one video. Sum once per
          // unique combination, even when they straddle a page boundary.
          const key=[day,planId,materialId].join('/');
          if(!edges.has(key))edges.set(key,{day,planId,materialId,cents:0,impressions:0,clicks:0,conversions:0});
          const edge=edges.get(key);
          edge.cents+=cents;edge.impressions+=impressions;edge.clicks+=clicks;edge.conversions+=conversions;
          continue;
        }
        const label=pairs?'素材名称':'项目名称',name=cols.includes(label)?text(get(label)).slice(0,120):'';
        output.push({day,planId,cents,impressions,clicks,conversions,...hours?{bucket}:{},...pairs?{materialId}:{},
          ...enrich?reportFields(cols,r.cells):{},...name&&name!=='-'?{name}:{}});
      }
      if(seen.size>=expected)break;
    }
    assert(seen.size===expected&&totals.every((v,i)=>v===grand[i]||i===0&&Math.abs(v-grand[i])<=Math.floor(expected/2)),'广告报表明细与合计不符');
    checkAccount();assert(current(),'日期已改变');assert(!busy()&&!warning(),warning()||'广告报表未就绪');
    return {account,kind,start,end,planId:'',rows:combination?[...edges.values()]:output,metric:'转化数',verified:true,empty:expected===0,
      ...combination?{source:'素材组合报表',dimension:'视频ID'}:{},
      ...pairs?{reportedDays:[...reportedDays]}:{}};
  }catch(e){return {error:e.message.slice(0,90)}}
  finally{for(const undo of restore.reverse())try{checkAccount();await undo()}catch{break}}
}
