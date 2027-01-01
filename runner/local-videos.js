// Video Analysis has two unrelated date controls. Only "详细数据" is
// authoritative here. It includes other products and has no plan join.
async function placementVideos(request,ui){
  const {all,text,clean,ensure,wait,stable,checkAccount,open,pause}=ui;
  await open('视频分析','material_center/analysis/video',true);
  const target=()=>{
    const keys=all('input[placeholder="可搜索视频素材ID"]');
    const ranges=all('input[placeholder="开始时间 ~ 结束时间"]');
    if(keys.length===1&&!keys[0].value&&ranges.length===2&&(keys[0].compareDocumentPosition(ranges[1])&4))return ranges[1];
  };
  const grids=()=>all('.mc-analysis-date-grid.mc-analysis-date-date');
  const month=s=>Number(s.slice(0,4))*12+Number(s.slice(5,7));
  const visible=n=>{
    const m=text(n?.parentElement).match(/^(\d{4})年(\d{1,2})月/);
    return m&&Number(m[1])*12+Number(m[2]);
  };
  const displayed=day=>target()?.value===day+' ~ '+day;
  async function select(day){
    checkAccount();
    const field=await wait(target,'账户视频日期筛选不明确');
    if(displayed(day))return;
    field.focus();field.click();
    await wait(()=>grids().length===2,'视频报表日历未打开');
    const grid=()=>grids().find(n=>visible(n)===month(day));
    await pause(500);
    for(let step=0;step<24&&!grid();step++){
      checkAccount();
      const from=visible(grids()[0]),gap=from-month(day);
      const keys=all('.mc-analysis-date-nav-prev .mc-analysis-icon-'+(gap>=12?'double-':'')+'left');
      ensure(gap>0&&keys.length===1,'视频报表日历方向变化');
      keys[0].click();await pause(260);
      if(grids().length===2&&visible(grids()[0])===from){
        await pause(500);checkAccount();
        if(grids().length===2&&visible(grids()[0])===from&&keys[0].isConnected)keys[0].click();
      }
      await wait(()=>grids().length===2&&visible(grids()[0])<from,'视频报表翻页失败',2800);
    }
    for(let i=0;i<2;i++){
      checkAccount();
      ensure(grid(),'视频报表未显示所选月份');
      const cells=all('.mc-analysis-date-item',grid()).filter(n=>!/grid-next|grid-prev/.test(n.className)&&Number(clean(n))===Number(day.slice(-2)));
      ensure(cells.length===1&&!cells[0].className.includes('disabled'),'视频报表日期未开放');
      cells[0].click();await pause(300);
    }
    await wait(()=>!grids().length&&displayed(day),'视频报表日期未确认');
    await pause(800);
  }
  const integer=value=>{
    const v=value.replace(/[,，]/g,'');
    ensure(/^\d+$/.test(v)&&Number.isSafeInteger(Number(v)),'视频指标未加载');
    return Number(v);
  };
  const seenDays=[];
  async function read(day){
    const rows=[],ids=new Set();
    let total,resize=true;
    const check=()=>{
      checkAccount();ensure(displayed(day)&&!grids().length,'视频日期变化');
      ensure(!all('[role=alert],.mc-analysis-message,.ovui-notification--error').some(n=>/失败|受限|超时|重试|错误/.test(clean(n))),'广告报表加载异常');
    };
    for(let page=1;page<=500;page++){
      check();
      if(page>1){
        const keys=all('.mc-analysis-pager-item').filter(n=>clean(n)===String(page));
        ensure(keys.length===1,'视频表翻页不完整');
        keys[0].click();await pause(400);
      }
      const data=await stable(()=>{
        check();
        const frames=all('.mc-analysis-Table-Frame').filter(n=>clean(n.querySelector('table')?.rows[0]?.cells[0])==='素材名称和ID');
        if(frames.length!==1||all('.mc-analysis-loading-spinner,.mc-analysis-spin__block').length)return;
        const frame=frames[0],tables=all('table',frame);
        if(tables.length!==2)return;
        const headers=Array.from(tables[0].rows[0].cells,clean);
        const columns=['消耗','展示数','点击数','转化数','播放数'].map(name=>headers.indexOf(name));
        if(columns.some(i=>i<1)||new Set(headers).size!==headers.length)return;
        const lines=Array.from(tables[1].rows);
        const count=all('.mc-analysis-pager-record'),turn=all('.mc-analysis-pager-item-checked');
        if(!lines.length&&page===1&&!count.length&&all('.mc-analysis-Table-Empty',frame).some(n=>clean(n)==='暂无数据'))return {empty:true};
        if(!lines.length||count.length!==1||turn.length!==1||clean(turn[0])!==String(page))return;
        const n=Number(clean(count[0]).match(/^共([\d,]+)条记录$/)?.[1].replaceAll(',',''));
        if(!n||n>20000)return;
        const entries=[];
        for(const r of lines){
          const label=text(r.cells[0]),id=label.match(/ID[:：]\s*([1-9]\d{4,24})(?!\d)/)?.[1];
          if(!id||ids.has(id))return;
          const [cents,impressions,clicks,conversions,plays]=columns.map((col,i)=>i?integer(clean(r.cells[col])):placementMoney(clean(r.cells[col])));
          entries.push({id,cents,impressions,clicks,conversions,plays});
        }
        return {n,entries};
      },page===1?1300:650);
      if(data.empty)return {day,cents:request.gaps[day],empty:true,rows:[]};
      total??=data.n;ensure(total===data.n,'视频表行数变化');
      if(page===1&&resize&&total>data.entries.length){
        resize=false;
        const field=all('input').filter(n=>/^(10|20|30|40)条\/页$/.test(n.value));
        if(field.length===1){
          check();field[0].click();
          const opt=await wait(()=>all('.mc-analysis-select-option').find(n=>clean(n)==='50条/页'),'视频分页选项未加载',3000);
          check();opt.click();await pause(600);page=0;continue;
        }
      }
      for(const r of data.entries){
        ensure(!ids.has(r.id),'同日视频重复');ids.add(r.id);rows.push(r);
      }
      if(rows.length>=total)break;
    }
    ensure(rows.length===total,'视频翻页不完整');
    return {day,cents:request.gaps[day],empty:false,rows};
  }
  // Going back day by day keeps the next requested month accessible.
  for(const day of Object.keys(request.gaps).sort().reverse()){
    await select(day);
    seenDays.push(await read(day));
  }
  return seenDays.reverse();
}
