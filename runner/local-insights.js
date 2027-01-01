// Collect only visible daily report rows. The four independent views overlap.
async function localInsights(account,{channel,start,end},expanded=false){

const all=(s,r=document)=>Array.from(r.querySelectorAll(s)).filter(n=>n.getClientRects().length&&getComputedStyle(n).visibility!=='hidden')
const text=n=>n?.innerText?.trim()||'',clean=n=>text(n).replace(/\s/g,'').replace(/（/g,'(').replace(/）/g,')')
const pause=ms=>new Promise(r=>setTimeout(r,ms)),ensure=(x,k)=>{if(!x)throw Error(k)}
const wait=async(f,msg='loading',ms=9000)=>{const t=Date.now();do{const v=f();if(v)return v;await pause(90)}while(Date.now()-t<ms);throw Error(msg)}
const owned=()=>{const ids=all('button.ovui-dropdown-button,[role="button"].ovui-dropdown-button').map(n=>text(n).match(/ID[:：]\s*(\d+)/)?.[1]).filter(Boolean);return accountFrom(location.href)===account&&ids.length===1&&ids[0]===account}
const checkAccount=()=>ensure(owned(),'identity'),busy=()=>all('.ovui-loading__mask,.ovui-loading__spinner,.ovui-loading-mask,.ovui-spin__block,[aria-busy=true]').length
await wait(owned,'identity',15000);await pause(850)
const click=async(s,k)=>{checkAccount();const m=all(s).filter(n=>clean(n)===k&&!n.closest('table,form,[contenteditable=true]'));ensure(m.length===1,k+' count '+m.length);m[0].click();await pause(950);await wait(()=>owned()&&!busy());checkAccount()}
const menu=k=>click('span.oc-typography-value-int',k),tab=k=>click('.ovui-tabs__tab',k)
const pick=async(start,end=start)=>{
 const fieldName=k=>all('input[placeholder="'+k+'"]').length===1?k:k.replace('时间','日期')
 const readDate=k=>all('input[placeholder="'+fieldName(k)+'"]')[0]?.value
 await selectReportDates({start,end},{all,click:n=>n.click(),wait,checkAccount,readDate,busy,pause,fieldName})
 await pause(850);await wait(()=>!busy());checkAccount()
 ensure(readDate('开始时间')===start&&readDate('结束时间')===end,'range')
}

 const [key,path]=({关键词:['关键词','keyWordReport'],搜索词:['搜索词','searchWordReport'],投放单元:['单元','standard'],门店分析:['门店','cdpGoods']})[channel]
 const shop=key==='门店',unit=key==='单元'
 const active=(s,k)=>all(s).filter(n=>clean(n)===k&&/--checked|--active/.test(n.className)).length===1
 const field=k=>all('input').filter(n=>n.value===k)
 const read=k=>all('input').filter(n=>[k,k.replace('时间','日期')].includes(n.placeholder))[0]?.value
 const guard=()=>{
   checkAccount()
   ensure(location.pathname==='/lamp/pc/data2/'+path&&field('分日').length===1&&
     read('开始时间')===start&&read('结束时间')===end,'calendar')
   ensure((!shop||active('.ovui-radio-item',key))&&(!unit||active('.ovui-tabs__tab',key))&&!all('.ovui-modal').length,'filter')
   ensure(!all('.ovui-notification,.ovui-message,[role=alert]').some(n=>/失败|超时|错误|异常|权限|重试|频繁/.test(clean(n))),'platform')
   return !busy()
 }
 const metrics=['消耗(元)','展示次数','点击次数','线索留资数','线索留资数(计费时间)','转化数','表单提交数','确认意向数(计费时间)','预付定金数(计费时间)','私信意向数(计费时间)','短视频图文成交订单数','短视频图文成交金额(元)','总成交订单数','总成交金额(元)','私信留资数','电话接通数','团购线索数']
 const number=(label,s)=>{
   const money=label.endsWith('(元)')
   if(!s||/^[-—–]+$/.test(s))return null
   const value=s.replace(/^核心指标\s*/,'').replace(/[,，￥¥]/g,'')
   ensure((money?/^\d+(\.\d{1,2})?$/:/^\d+$/).test(value),'values')
   const n=Math.round(Number(value)*(money?100:1))
   ensure(Number.isSafeInteger(n),'values');return n
 }
 const output={kind:'insights',account,platform:'local',channel,start,end,verified:true,rows:[],totals:{}}
 const tables=()=>all('table.ovui-table').filter(t=>clean(t.rows[0]?.cells[0])===key)
 const pg=()=>Number(clean(all('.oc-pagination .ovui-page-turner__item--active')[0]))||1
 const empty=()=>!all('table.ovui-table tbody tr').length&&all('.oc-empty,.oc-msg,.ovui-table__empty').some(n=>clean(n)==='暂无数据'&&!n.closest('.oc-chart-base'))
 try{
   if(!unit)await menu(shop?'商品门店分析':key+'分析')
   if(shop&&!active('.ovui-radio-item',key))await click('.ovui-radio-item',key)
   if(unit&&!active('.ovui-tabs__tab',key))await tab(key)
   if(field('汇总').length===1){field('汇总')[0].click();await pause(320);await click('.ovui-option','分日')}
   await pick(start,end)
   const ready=await wait(()=>guard()&&(tables()[0]?.querySelector('tbody tr')?'rows':empty()?'empty':''),'loading')
   if(ready==='empty'){
     await pause(1300)
     if(guard()&&empty())return {...output,count:0}
   }
   if(unit&&!expanded&&tables().length===1){
     const head=Array.from(tables()[0].rows[0].cells,clean)
     if(missingLocalColumns(head,'时间-天').length){
       const result=await collect(account,end,false,null,{mode:'unit',start,end,read:()=>localInsights(account,{channel,start,end},true)})
       return result.verified?result:{error:'columns'}
     }
   }
   let resized=false,before='',signature=''
   for(let page=1;page<=500;page++){
     if(page!==pg()){
       const b=all('.oc-pagination .ovui-page-turner__item').filter(n=>clean(n)===String(page))
       ensure(guard()&&b.length===1,'pages');b[0].click();await pause(280)
     }
     let prev='',at=0
     const {head,sums,rows}=await wait(()=>{
       if(!guard()||pg()!==page||tables().length!==1)return
       const t=tables()[0],sum=t.querySelector('tr.ovui-t-summary')
       if(!sum)return
       const head=Array.from(t.rows[0].cells,clean),sums=Array.from(sum.cells,clean)
       const rows=all('tbody tr',t).filter(n=>n.cells.length===head.length).map(n=>Array.from(n.cells,text))
       const now=JSON.stringify(rows)
       if(!rows.length||now===before)return
       if(prev!==now){prev=now;at=Date.now();return}
       if(Date.now()-at>=180)return {head,sums,rows}
     },'pages',7800)
     const count=Number(sums[0]?.match(/^共([\d,]+)条数据$/)?.[1]?.replaceAll(',',''))
     ensure(count&&count<=15000&&head.length===sums.length,'columns')
     if(page===1&&count>rows.length&&!resized){
       resized=true
       const f=all('.oc-pagination .ovui-select input').find(n=>/^(10|20|50)条\/页$/.test(n.value))
       if(f){
         f.click();await pause(300)
         const choices=all('.ovui-option').filter(n=>/^(100|200)条\/页$/.test(clean(n)))
         if(choices.length){choices[0].click();await pause(600);page=0;continue}
         f.click()
       }
     }
     before=prev
     const sig=JSON.stringify([head,sums])
     if(!signature)signature=sig
     ensure(signature===sig,'pages')
     const dk=shop||unit?'时间-天':'日期'
     const columns=metrics.filter(k=>head.includes(k))
     for(const k of [dk,'消耗(元)',...columns,...key==='搜索词'?['关键词']:[]])ensure(head.includes(k)&&head.indexOf(k)===head.lastIndexOf(k),'columns')
     const values=cells=>Object.fromEntries(columns.flatMap(k=>{
       const n=number(k,cells[head.indexOf(k)].trim())
       return n==null?[]:[[k,n]]
     }))
     output.count=count;output.totals=values(sums)
     for(const cells of rows){
       const day=cells[head.indexOf(dk)],id=(unit||shop)&&cells[0].match(/(?:^|\s)ID[:：]\s*(\d+)\s*$/i)
       ensure(day>=start&&day<=end&&(!(unit||shop)||id),'values')
       const name=(id?cells[0].slice(0,id.index):cells[0]).trim()||id?.[1]
       ensure(name,'values')
       const row={day,name,values:values(cells)}
       if(id)row.id=id[1]
       if(key==='搜索词')row.keyword=cells[head.indexOf('关键词')].trim()
       if(unit)for(const k of ['营销场景','投放类型'])if(head.includes(k))row[k]=cells[head.indexOf(k)].trim()
       output.rows.push(row)
     }
     if(output.rows.length===count){
       ensure(guard(),'loading')
       for(const [k,n]of Object.entries(output.totals)){
         const diff=output.rows.reduce((s,r)=>s+(r.values[k]||0),0)-n
         ensure(Math.abs(diff)<=(k.endsWith('(元)')?Math.floor(count/2):0),'totals')
       }
       return output
     }
     ensure(output.rows.length<count,'pages')
   }
   throw Error('pages')
 }catch(e){
   const error=['loading','filter','identity','values','columns','platform','pages','calendar','totals'].includes(e.message)?e.message:'report'
   return {error}
 }
}
