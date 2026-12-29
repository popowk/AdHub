'use strict';
const root='https://localads.chengzijianzhan.cn';
function accountFrom(value){
  try{
    const u=new URL(value),ids=u.searchParams.getAll('advid');
    if(u.origin===root&&!u.username&&!u.password&&u.pathname.startsWith('/lamp/pc/')&&
      ids.length===1&&/^[1-9]\d{4,24}$/.test(ids[0]))return ids[0];
  }catch{}
  return '';
}
function reportURL(account){
  if(!/^[1-9]\d{4,24}$/.test(account))throw Error('账户 ID 无效');
  return root+'/lamp/pc/data2/standard?advid='+account+'&from=%2Flamp%2Fpc%2Fhome';
}

// Runs in a separate Chromium world. Only read the visible standard report.
// The only clicks allowed here are report tabs, video dimension and page numbers.
async function collect(account,today,preview=false){
  const visible=n=>n&&n.getClientRects().length>0&&getComputedStyle(n).visibility!=='hidden';
  const all=s=>Array.from(document.querySelectorAll(s)).filter(visible);
  const text=n=>n.innerText.trim();
  const clean=n=>text(n).replace(/\s/g,'').replace(/（/g,'(').replace(/）/g,')');
  const pause=ms=>new Promise(r=>setTimeout(r,ms));
  const requireValue=(ok,m)=>{if(!ok)throw Error(m)};
  const checkAccount=()=>{
    requireValue(location.origin==='https://localads.chengzijianzhan.cn'&&location.pathname==='/lamp/pc/data2/standard'&&
      new URL(location.href).searchParams.get('advid')===account,'请重新登录本地推');
    const labels=all('button.ovui-dropdown-button,[role="button"].ovui-dropdown-button').map(n=>text(n).match(/ID[:：]\s*(\d+)/)?.[1]).filter(Boolean);
    requireValue(labels.length===1&&labels[0]===account,'当前登录账户与任务不匹配');
  };
  async function wait(fn,msg,ms=18000){
    const end=Date.now()+ms;
    do{
      const result=fn();
      if(result)return result;
      await pause(250);
    }while(Date.now()<end);
    throw Error(msg);
  }
  const tab=name=>all('.ovui-tabs__tab').find(n=>clean(n)===name);
  const active=name=>tab(name)?.classList.contains('ovui-tabs__tab--active');
  const busy=()=>all('.ovui-spin__block').length>0;
  const readDate=placeholder=>all('input[placeholder="'+placeholder+'"]')[0]?.value;
  const day=offset=>new Date(Date.parse(today)+offset*86400000).toISOString().slice(0,10);
  const dates=()=>{
    const start=readDate('开始时间'),end=readDate('结束时间');
    requireValue(all('input.ovui-input').some(n=>n.value==='分日')&&/^\d{4}-\d\d-\d\d$/.test(start)&&
      start>=day(-30)&&start<=day(-1)&&(end===today||end===day(-1)),'需要覆盖昨日的分日报表');
    return {start,end};
  };
  const table=()=>all('.data-wrap-new table.ovui-table').find(t=>t.rows.length>=3&&t.rows[1].classList.contains('ovui-t-summary'));
  const number=(value,money=false)=>{
    const v=value.replace(/[,，￥¥\s]/g,'');
    requireValue((money?/^\d+(\.\d{1,2})?$/:/^\d+$/).test(v),'报表金额或次数缺失');
    const n=money?Math.round(Number(v)*100):Number(v);
    requireValue(Number.isSafeInteger(n),'报表数字不完整');
    return n;
  };
  const read=async name=>{
    checkAccount();
    const video=name==='素材';
    if(!active(name))tab(name).click();
    await wait(()=>active(name)&&!busy(),'报表切换超时');
    if(video){
      const option=await wait(()=>all('.ovui-radio-item').find(n=>clean(n)==='视频'),'未找到视频维度');
      if(!option.classList.contains('ovui-radio-item--checked'))option.click();
    }
    const rows=[],seen=new Set();
    let total,summary,metric,last='',range;
    for(let page=1;page<=1000;page++){
      if(page>1){
        const next=all('.oc-pagination .ovui-page-turner__item').find(n=>text(n)===String(page));
        requireValue(next&&!next.classList.contains('ovui-page-turner__item--disabled'),'报表翻页不完整');
        next.click();
      }
      let snapshot='';
      const t=await wait(()=>{
        if(!active(name)||busy())return;
        const n=table(),idx=all('.ovui-page-turner__item--active')[0];
        if(!n||clean(n.rows[0].cells[0])!==name||(idx&&text(idx)!==String(page)))return;
        const key=n.innerText;
        if(key===last)return;
        if(key!==snapshot){snapshot=key;return}
        return n;
      },name+'报表为空、未就绪或翻页未完成');
      last=snapshot;
      checkAccount();
      if(video)requireValue(all('.ovui-radio-item--checked').some(n=>clean(n)==='视频'),'视频维度未选中');
      const current=dates();
      range??=current;
      requireValue(current.start===range.start&&current.end===range.end,'同步期间日期已变化');
      const [head,sum,...lines]=Array.from(t.rows);
      const labels=Array.from(head.cells,clean);
      const get=label=>{
        const i=labels.indexOf(label);
        requireValue(i>=0&&i===labels.lastIndexOf(label),'报表缺少唯一的'+label+'列');
        return i;
      };
      const dateCol=get('时间-天');
      const conversion=labels.includes('线索留资数(计费时间)')?'线索留资数(计费时间)':'转化数';
      metric??=conversion;
      const cols=['消耗(元)','展示次数','点击次数',conversion].map(get);
      const values=r=>cols.map((i,k)=>number(text(r.cells[i]),k===0));
      const count=Number(clean(sum.cells[0]).match(/^共([\d,]+)条数据$/)?.[1]?.replaceAll(',',''));
      total??=count;
      summary??=values(sum);
      requireValue(count===total&&total>0&&total<=30000&&metric===conversion,'明细总数或指标在翻页时变化');
      for(const r of lines){
        const label=text(r.cells[0]),id=label.match(/(?:^|\s)ID[:：]\s*(\d+)\s*$/i)?.[1];
        const day=text(r.cells[dateCol]);
        requireValue(id&&/^\d{4}-\d\d-\d\d$/.test(day)&&day>=range.start&&day<=range.end,'缺少原始 ID 或日期');
        requireValue(!seen.has(day+'/'+id),'重复的日期和对象 ID');
        seen.add(day+'/'+id);
        const [cents,impressions,clicks,conversions]=values(r);
        rows.push({objectId:id,name:label.replace(/\s*ID[:：]\s*\d+\s*$/i,'').replace(/\s*新版$/,'').trim().slice(0,140)||id,
          day,cents,impressions,clicks,conversions});
      }
      if(rows.length>=total)break;
    }
    requireValue(rows.length===total,'明细数量与汇总不符');
    const sums=['cents','impressions','clicks','conversions'].map(k=>rows.reduce((s,r)=>s+r[k],0));
    requireValue(sums.every((v,i)=>v===summary[i]),'翻页期间汇总有变化，等待重新核对');
    const live=preview?rows.filter(r=>r.day===today):[];
    const totals=live.length?Object.fromEntries(['cents','impressions','clicks','conversions'].map(k=>[k,live.reduce((s,r)=>s+r[k],0)])):null;
    return {...range,metric,totals,rows:rows.filter(r=>r.day<today)};
  };
  try{
    await wait(()=>tab('项目')&&tab('素材')&&!busy(),'请检查本地推登录状态和标准投放权限');
    checkAccount();
    const project=await read('项目'),video=await read('素材');
    requireValue(project.metric===video.metric&&project.start===video.start&&project.end===video.end,'两份报表的日期或转化口径不一致');
    return {account,today,start:project.start,metric:project.metric,project:project.rows,video:video.rows,
      ...(preview?{preview:{project:project.totals,video:video.totals}}:{})};
  }catch(e){return {error:e.message.slice(0,90)}}
}
module.exports={accountFrom,reportURL,collect};
