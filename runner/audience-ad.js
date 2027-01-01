// Select only the built-in audience report. The official export returns
// one file per axis with no date column, so each temporary directory and
// download is bound to just one verified advertiser and one rendered day.
async function audienceAd(account,day,mode){
  const all=s=>Array.from(document.querySelectorAll(s)).filter(n=>n.getClientRects().length&&getComputedStyle(n).visibility!=='hidden');
  const text=n=>n?.innerText?.trim()||'',label=n=>text(n).replace(/\s/g,'').replace(/（/g,'(').replace(/）/g,')');
  const pause=ms=>new Promise(r=>setTimeout(r,ms));
  const wait=async(fn,msg,ms=14000)=>{
    const end=Date.now()+ms;
    do{const ok=fn();if(ok)return ok;await pause(100)}while(Date.now()<end);
    throw Error(msg);
  };
  const owns=()=>{
    const u=new URL(location.href),ids=all('button.navigator-dropdown-button').map(n=>text(n).match(/ID[:：]\s*(\d+)/)?.[1]).filter(Boolean);
    return u.origin==='https://ad.oceanengine.com'&&!u.username&&!u.password&&u.searchParams.getAll('aadvid').length===1&&
      u.searchParams.get('aadvid')===account&&ids.length===1&&ids[0]===account;
  };
  const onPage=()=>owns()&&location.pathname==='/statistics_pages/ad_report/insight-analysis/audience/report';
  const checkAccount=()=>{if(!onPage())throw Error('identity')};
  const busy=()=>all('.ovui-spin__block,.ovui-loading__mask,.ovui-loading__spinner,.ovui-loading-mask').length>0;
  const fieldName=k=>k==='开始时间'?'请选择开始日期':'请选择结束日期';
  const readDate=k=>{const inputs=all('input[placeholder="'+fieldName(k)+'"]');if(inputs.length===1)return inputs[0].value};
  const warning=()=>all('.ovui-message,.ovui-notification,[role=alert]').some(n=>/错误|失败|受限|权限|重试|频繁|超时/.test(text(n)));
  const ready=()=>{
    checkAccount();
    if(warning())throw Error('platform');
    if(busy()||readDate('开始时间')!==day||readDate('结束时间')!==day)return;
    const data=text(document.body).replace(/\s/g,'');
    if(!data.includes('数据周期:'+day+'~'+day)&&!data.includes('数据周期：'+day+'~'+day))return;
    const prices=[...data.matchAll(/账户总消耗为([\d,.]+)元/g)];
    if(prices.length===1&&/^[\d,]+(?:\.\d\d?)?$/.test(prices[0][1])){
      const cents=Math.round(Number(prices[0][1].replaceAll(',',''))*100);
      if(Number.isSafeInteger(cents)&&cents>=0)return {account,day,cents,empty:!cents&&data.includes('消耗人群画像：暂无数据解读')&&data.includes('暂无数据')};
    }
  };
  try{
    if(mode==='open'){
      const menu=await wait(()=>{
        if(!owns()||location.pathname!=='/statistics_pages/ad_report/data-center/report')return;
        const choices=all('.ovui-menu-item .oc-side-bar-item').filter(n=>label(n)==='受众分析');
        return choices.length===1&&choices[0];
      },'identity',23000);
      menu.click();
      await wait(()=>onPage()&&readDate('开始时间')&&readDate('结束时间')&&!busy(),'loading');
      return {account,day};
    }
    if(mode==='check')return ready()||{error:'loading'};
    checkAccount();
    await selectReportDates({start:day,end:day},{all,click:n=>n.click(),wait,checkAccount,readDate,busy,pause,fieldName});
    let at=0,prev=-1;
    const report=await wait(()=>{
      const v=ready();
      if(!v){at=0;return}
      if(!at||v.cents!==prev){prev=v.cents;at=Date.now()}
      return Date.now()-at>=450&&v;
    },'loading');
    if(report.empty)return report;
    const buttons=all('.oc-audience-download.download button').filter(n=>!n.closest('form,table,a')&&!n.disabled);
    if(buttons.length!==1||all('.ovui-modal').length)throw Error('columns');
    buttons[0].click();
    const dlg=await wait(()=>{const modals=all('.ovui-modal');return modals.length===1&&label(modals[0]).startsWith('下载报表')&&modals[0]},'loading',3500);
    const boxes=[...dlg.querySelectorAll('input[type=checkbox]')];
    const ok=all('.ovui-modal button').filter(n=>dlg.contains(n)&&label(n)==='确定'&&!n.disabled);
    if(!label(dlg).includes('请选择维度全部省份城市性别平台年龄年龄(细分)网络环境首选位置')||
      boxes.length!==9||!boxes[0].checked||boxes[0].disabled||ok.length!==1||ready()?.cents!==report.cents)throw Error('columns');
    ok[0].click();
    await wait(()=>!all('.ovui-modal').length,'loading',4500);
    return report;
  }catch(e){return {error:['identity','loading','columns','platform'].includes(e.message)?e.message:'calendar'}}
}
