import {check,num} from './domain.mjs';

// Preserve the platform's metric names. Currency, including GMV, is in
// cents. Views, unique visitors, leads and paid orders are never combined.
const leads=['表单提交数','团购线索数','私信留资数','电话拨打数','电话接通数','私信咨询数'];
const sales=['全域成交金额(元)','全域成交订单数'];
const short=['短视频图文成交订单数','短视频图文成交金额(元)'];
const traffic=['展示次数','点击次数','播放量'];
const audience=['浏览商户人数','新增粉丝次数','主页访问量'];
const watch=['全域直播间曝光次数','全域直播间观看次数'];
const measures={
  移动端门店投放:[...short,...traffic,...audience],
  移动端线索获取:[...leads,...traffic],
  移动端内容加热:['点赞量','评论量','分享量','收藏量',...traffic,...audience],
  移动端直播投放:[...sales,...watch,'全域直播间粉丝关注次数','全域商品点击次数'],
  门店全域投放:[...sales,'全域成单人数'],
  直播全域投放:[...sales,'全域成单人数']
};
const object=value=>{
  check(typeof value==='string'&&/^[1-9]\d{4,24}$/.test(value),'渠道明细缺少原始对象 ID');
  return value;
};
const sum=(rows,k)=>rows.reduce((v,r)=>v+(k?r.values[k]:r.cents) ,0);
const keys=(r,allowed)=>check(r&&typeof r==='object'&&!Array.isArray(r)&&Object.keys(r).every(k=>allowed.includes(k)),'渠道明细字段不符');

export function verifyPlacement(day,channel,cents,liveMedia=false){
  keys(day,['day','cents','daily','hours','media',...liveMedia?['authors']:[]]);
  check(!liveMedia||channel==='直播全域投放','素材渠道不符');
  const mobile=channel.startsWith('移动端'),aggregate=channel==='移动端门店投放',live=channel==='直播全域投放';
  const types=['直播间画面','短视频','图文','团购卡','搜索霸屏素材','其他素材'].slice(live?0:1);
  const required=channel==='移动端线索获取'?leads:aggregate?short:channel==='移动端内容加热'?['播放量']:sales;
  const decode=(input,mode)=>{
    const hourly=mode==='hours',media=mode==='media',seen=new Set();
    check(Array.isArray(input)&&input.length<=30000&&(media?!mobile||!input.length:input.length>0),'渠道明细行数不符');
    return input.map(row=>{
      keys(row,['id','author','hour','cents','values','type']);
      const out={};
      if(media){
        check(types.includes(row.type),'素材类型不符');
        out.type=row.type;
      }else check(row.type===undefined,'报表维度不符');
      if(aggregate)check(row.id===undefined,'移动端门店报表无订单维度');
      else if(row.id!==undefined||!media||['直播间画面','短视频','图文'].includes(row.type))out.id=object(row.id);
      if(live&&(!media||liveMedia))out.author=object(row.author);
      else check(row.author===undefined,'抖音号维度不符');
      if(hourly)out.hour=num(row.hour,'小时',23);
      else check(row.hour===undefined,'分日记录出现小时');
      if(row.type==='其他素材')check(row.cents===undefined,'其他素材不含消耗');
      else out.cents=num(row.cents,'投放消耗');
      const expected=media?[...sales,...watch,'全域视频播放次数','全域视频评论次数']:measures[channel];
      keys(row.values,expected);
      check((media?sales:required).every(k=>Object.hasOwn(row.values,k)),'渠道转化或效果列缺失');
      out.values=Object.fromEntries(Object.entries(row.values).map(([k,n])=>[k,num(n,k)]));
      // Some mobile orders display the same ID. Keep each source row,
      // and reconcile the group as a whole without inferring a join.
      const key=[out.type,out.author,out.id,out.hour].join('/');
      if((!mobile||aggregate)&&(!media||out.id))check(!seen.has(key),'渠道明细对象重复');
      seen.add(key);
      return out;
    });
  };
  const daily=decode(day.daily,'daily'),hours=decode(day.hours,'hours'),media=decode(day.media,'media');
  check(cents===num(day.cents,'渠道消耗')&&sum(daily)===cents&&sum(hours)===cents,'渠道分日或分时消耗不符');
  const groups=new Map();
  for(const [key,rows] of Object.entries({daily,hours}))for(const row of rows){
    const id=[row.author,row.id].join('/');
    if(!groups.has(id))groups.set(id,{daily:[],hours:[]});
    groups.get(id)[key].push(row);
  }
  const metrics=[...new Set(daily.flatMap(r=>Object.keys(r.values)))];
  for(const g of groups.values()){
    check(g.daily.length&&g.hours.length&&sum(g.daily)===sum(g.hours),'分时与日报对象不符');
    for(const k of metrics)if(!k.endsWith('人数'))check(sum(g.daily,k)===sum(g.hours,k),'渠道分时指标不符 '+k);
  }
  const summary={daily:daily.length,hours:hours.length,media:media.length,
    mediaCents:media.reduce((s,r)=>s+(r.cents||0),0),repeated:daily.length>groups.size,
    totals:Object.fromEntries(metrics.filter(k=>!k.endsWith('人数')||daily.length===1).map(k=>[k,sum(daily,k)]))};
  if(liveMedia){
    const authors=new Set(daily.filter(v=>v.cents).map(v=>v.author));
    check(Array.isArray(day.authors)&&authors.size===day.authors.length&&new Set(day.authors).size===authors.size&&
      day.authors.every(v=>authors.has(v))&&media.every(v=>authors.has(v.author)),'素材抖音号与直播间不符');
    for(const author of authors){
      const belongs=v=>v.author===author;
      const spend=media.filter(belongs).reduce((s,r)=>s+(r.cents||0),0);
      check(spend<=sum(daily.filter(belongs)),'抖音号素材消耗超出直播间日报');
    }
    summary.liveMedia=true;
  }
  return {summary,report:{daily,hours,media}};
}

export function verifyVideos(line,cents){
  keys(line,['day','cents','empty','rows']);
  check(num(line.cents,'流水消耗')===cents&&Array.isArray(line.rows)&&line.rows.length<=20000&&line.empty===(line.rows.length===0),'视频分析日期或总数不符');
  const seen=new Set(),metrics=['cents','impressions','clicks','conversions','plays'];
  const rows=line.rows.map(item=>{
    keys(item,['id',...metrics]);
    const id=object(item.id);
    check(!seen.has(id),'同日视频重复');seen.add(id);
    return {id,...Object.fromEntries(metrics.map(k=>[k,num(item[k],'视频指标')]))};
  });
  return {summary:{count:rows.length,cents:sum(rows)},report:{rows}};
}
