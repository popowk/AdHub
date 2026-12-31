// Only the project report, its calendar shortcuts and pagination are used.
async function advertising(id,today,yesterday,search,preview){
 const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 const assert=(ok,msg)=>{if(!ok)throw Error(msg)};
 const list=s=>[...document.querySelectorAll(s)].filter(n=>n.getClientRects().length&&getComputedStyle(n).visibility!=='hidden');
 const text=n=>n?.innerText?.trim()||'';
 const wait=async(fn,n=70)=>{while(n--){const v=fn();if(v)return v;await pause(200)}throw Error('等待巨量广告报表超时')};
 const match=()=>{
  const u=new URL(location.href);
  return u.origin==='https://ad.oceanengine.com'&&u.pathname==='/promotion/promote-manage/project'+(search?'/search':'')&&
   u.searchParams.getAll('aadvid').length===1&&u.searchParams.get('aadvid')===id&&
   list('button.navigator-dropdown-button').some(n=>text(n).match(/ID[:：]\s*(\d+)/)?.[1]===id)&&
   list('.overview-type-tabs.ovui-tabs__tab--active').some(n=>text(n)===(search?'搜索':'通投'));
 };
 const dates=()=>list('.ovui-range-picker__input input');
 const ready=day=>match()&&dates().length===2&&dates().every(n=>n.value===day)&&
   !list('.ovui-loading__mask,.ovui-loading__spinner,.ovui-loading-mask,.ovui-spin').length;
 const head=()=>list('.ovui-table__head-wrapper table.ovui-table tr').find(r=>Array.from(r.cells).some(c=>text(c)==='项目名称'));
 const lines=()=>list('.ovui-table__body-wrapper table.ovui-table tr').filter(r=>r.cells.length>2);
 const number=(v,money)=>{
  v=v.trim().replace(/[,，]/g,'').replace(/^[¥￥]\s*/,'');
  assert((money?/^\d+(?:\.\d{1,2})?$/:/^\d+$/).test(v),'巨量广告指标缺失');
  const n=money?Math.round(Number(v)*100):Number(v);
  assert(Number.isSafeInteger(n),'指标格式有误');return n;
 };
 const metrics=['cents','impressions','clicks','conversions'];
 const read=async day=>{
  await wait(()=>match()&&dates().length===2&&head());
  if(!dates().every(n=>n.value===day)){
   dates()[0].click();
   const button=await wait(()=>list('.oc-range-picker-shortcut-item').find(n=>text(n)===(day===today?'今天':'昨天')));
   button.click();
   await wait(()=>dates().every(n=>n.value===day));
   await pause(1300);
  }
  const seen=new Map();
  let sum,columns,count;
  for(let page=1;page<=150;page++){
   await wait(()=>ready(day)&&head()&&list('.ovui-table__head-wrapper .ovui-t-summary').length);
   await pause(450);
   assert(ready(day),'平台或报表日期发生变化');
   // The management table can publish IDs before the numeric columns.
   // Wait for a complete stable page, including its grand total.
   const label=c=>text(c).replace(/[\s\u200b-\u200d\ufeff]/g,'').replace(/（/g,'(').replace(/）/g,')');
   let stable='',candidate=null;
   for(let poll=0;poll<24;poll++){
    if(!match()||!dates().every(n=>n.value===day))throw Error('平台或报表日期发生变化');
    const h=head(),s=h?.closest('table')?.querySelector('.ovui-t-summary'),rows=lines();
    if(ready(day)&&s){
     const labels=Array.from(h.cells,label);
     const cols=['消耗(元)','展示数','点击数','转化数'].map(k=>labels.indexOf(k));
     const key=[h,s,...rows].map(text).join('\n');
     if(rows.some(r=>text(r).includes('这里是一个项目标题'))){
       if(key===stable)throw Error('项目列表显示示例');
       stable=key;await pause(250);continue;
     }
     const empty=/总计\s*0\s*项/.test(text(s))&&!rows.length&&document.body.innerText.includes('暂无项目');
     const complete=cols.every(i=>i>=0)&&rows.length&&[s,...rows].every(r=>cols.every(i=>/\d/.test(text(r.cells[i]))));
     if((empty||complete)&&key===stable){candidate={h,labels,s,rows};break}
     stable=empty||complete?key:'';
    }else stable='';
    await pause(250);
   }
   assert(candidate,'巨量广告指标缺失');
   const {h,labels,s,rows:records}=candidate;
   const size=Number(text(s).match(/总计\s*([\d,]+)\s*项/)?.[1].replaceAll(',',''));
   assert(Number.isSafeInteger(size)&&size<=30000,'无法确认广告项目数量');
   if(!size&&page===1&&!lines().length&&document.body.innerText.includes('暂无项目'))return [];
   count??=size;
   assert(count===size&&size>0&&lines().length,'广告报表未完整加载');
   const get=k=>{const i=labels.indexOf(k);assert(i>=0&&labels.lastIndexOf(k)===i,'缺少广告列 '+k);return i};
   const cols=['消耗(元)','展示数','点击数','转化数'].map(get);
   const values=r=>cols.map((i,k)=>number(text(r.cells[i]),k===0));
   const totals=values(s);
   sum??=totals;columns??=labels.join();
   assert(columns===labels.join()&&sum.every((v,k)=>v===totals[k]),'翻页期间数据已变化');
   for(const row of records){
    const cell=text(row.cells[get('项目名称')]);
    const objectId=cell.match(/(?:^|\s)ID[:：]\s*([1-9]\d{4,24})(?!\d)/)?.[1];
    assert(objectId&&!seen.has(objectId)&&!cell.includes('这里是一个项目标题'),'项目 ID 重复或处于演示页');
    const [cents,impressions,clicks,conversions]=values(row);
    const settings={};
    for(const key of ['项目预算','预算','出价','项目出价','项目状态','状态','投放目的','优化目标','投放时间','投放模式','营销场景','竞价策略','投放时段']){
      const i=labels.indexOf(key);
      if(i<0||!row.cells[i])continue;
      const value=text(row.cells[i]);
      if(value&&value!=='-'&&value.length<=800)settings[key]=value;
    }
    seen.set(objectId,{day,objectId,settings,name:cell.split('\n')[0].slice(0,120),cents,impressions,clicks,conversions});
   }
   if(seen.size===count)break;
   const next=list('.oc-pagination .ovui-page-turner__item').find(n=>text(n)===String(page+1));
   assert(next,'广告项目分页不完整');
   const last=text(lines()[0].cells[get('项目名称')]);next.click();
   await wait(()=>lines().length&&text(lines()[0].cells[get('项目名称')])!==last);
  }
  const rows=[...seen.values()];
  assert(rows.length===count&&metrics.every((key,i)=>rows.reduce((t,r)=>t+r[key],0)===sum[i]),'巨量广告明细与合计不符');
  return rows;
 };
 try{
  await wait(()=>match()&&head(),125);
  const live=preview?await read(today):[];
  const rows=await read(yesterday);
  return {rows,live};
 }catch(e){return {error:e.message.slice(0,90)}}
}
