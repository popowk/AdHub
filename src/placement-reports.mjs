import {check,date,word,num,pick,dayNow,windowDays,shift} from './domain.mjs';
import {visible} from './subjects.mjs';
import {audienceGroups} from './audience.mjs';

export const insightChannels=['投放单元','门店分析','关键词','搜索词'];
const metrics=["消耗(元)","展示次数","点击次数","线索留资数","线索留资数(计费时间)","转化数","表单提交数","确认意向数(计费时间)","预付定金数(计费时间)","私信意向数(计费时间)","短视频图文成交订单数","短视频图文成交金额(元)","总成交订单数","总成交金额(元)","私信留资数","电话接通数","团购线索数"];
function validateValues(values,fields=metrics){
  check(values&&typeof values==='object'&&!Array.isArray(values),'报表指标无效');
  for(const [key,value] of Object.entries(values)){
    check(fields.includes(key)&&typeof value==='number','报表字段不符');
    num(value,key);
  }
  return values;
}
export function verifyInsights(owner,spec,v){
  const {channel,start,end}=spec;
  check(!owner.startsWith('ad:')&&insightChannels.includes(channel)&&v?.account===owner&&v.verified===true&&
    v.kind==='insights'&&v.platform==='local'&&v.channel===channel&&v.start===start&&v.end===end&&
    Array.isArray(v.rows)&&v.rows.length===v.count&&v.count<=15000,'投放报表账户、日期或条数不符');
  const ids=new Set(),byDay=new Map(),sums=new Map();
  for(const r of v.rows){
    const day=date(r.day),name=word(r.name,512,'报表对象');
    check(day>=start&&day<=end,'报表日期越界');
    const row={name,values:validateValues(r.values)};
    check(Object.keys(row.values).length>0,'缺少报表指标');
    if(channel==='投放单元'||channel==='门店分析'){
      check(typeof r.id==='string'&&/^[1-9]\d{4,24}$/.test(r.id)&&!ids.has(day+'/'+r.id),'报表对象 ID 重复或无效');
      ids.add(day+'/'+r.id);row.id=r.id;
    }
    if(channel==='搜索词'&&r.keyword)row.keyword=word(r.keyword,512,'匹配关键词');
    if(channel==='投放单元')for(const k of ['营销场景','投放类型'])if(r[k])row[k]=word(r[k],80,k);
    for(const [k,n] of Object.entries(row.values))sums.set(k,(sums.get(k)||0)+n);
    if(!byDay.has(day))byDay.set(day,[]);
    byDay.get(day).push(row);
  }
  const totals=validateValues(v.totals);
  check(!v.count||Object.keys(totals).length>0,'没有可核对的汇总');
  for(const [k,n] of Object.entries(totals)){
    check(Math.abs((sums.get(k)||0)-n)<=(k.endsWith('(元)')?Math.floor(v.count/2):0),'报表汇总不符');
  }
  return byDay;
}
const sum=(arr,key)=>arr.reduce((n,r)=>n+r.values[key],0);
function reference(axes){
  const rows=axes.find(a=>a.key==='性别')?.rows;
  check(rows?.length,'受众缺少参考分组');
  const keys=['展示次数','点击次数','转化数','私信留资数','短视频图文成交订单数','直播间成交订单数','全域成交订单数'].filter(k=>rows.every(r=>Object.hasOwn(r.values,k)));
  return {cents:rows.reduce((n,r)=>n+r.cents,0),values:Object.fromEntries(keys.map(k=>[k,sum(rows,k)]))};
}
function verifiedChart(axis,ref){
  check(axis?.key==='八大人群'&&Array.isArray(axis.rows)&&(axis.rows.length===9||axis.sparse===true&&axis.rows.length>0&&axis.rows.length<9),'人群图表不全');
  // Use only metrics present in the same day and channel's verified reference.
  const names=new Set(audienceGroups),fields=Object.keys(ref.values);
  for(const r of axis.rows){
    check(names.delete(r.bucket)&&typeof r.cents==='number','人群名称无效');
    num(r.cents,'消耗');
    validateValues(r.values,fields);
  }
  check(axis.rows.reduce((n,r)=>n+r.cents,0)===ref.cents,'图表消耗不符');
  for(const k of Object.keys(ref.values)){
    const a=axis.rows.filter(r=>Object.hasOwn(r.values,k));
    check(!a.length||a.length===axis.rows.length&&sum(a,k)===ref.values[k],'图表分组合计不符');
  }
  // Zero spend alone cannot establish that this is the day's audience.
  if(!ref.cents)check(axis.rows.some(r=>Object.values(r.values).some(n=>n>0)),'零消耗图表缺少可核对的活动');
  return {key:axis.key,rows:axis.rows.map(({bucket,cents,values})=>({bucket,cents,values}))};
}
export function insightStore(db){
  const first=!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='insight_reports'").get();
  db.exec(`CREATE TABLE IF NOT EXISTS insight_reports(
    owner TEXT,day TEXT,channel TEXT,basis TEXT,rows INTEGER,report TEXT,PRIMARY KEY(owner,day,channel)) STRICT`);
  if(first)db.exec(`INSERT OR IGNORE INTO detail_state
    SELECT owner,'chart',day,channel,basis,0,0,'' FROM audience_reports WHERE (channel='标准投放' OR channel LIKE '移动端%') AND channel!='标准投放' AND instr(report,'"key":"八大人群"')>0`);
  const audience=db.prepare("SELECT * FROM audience_reports WHERE owner=? AND day=? AND channel=?");
  const save=db.prepare('INSERT OR REPLACE INTO insight_reports VALUES(?,?,?,?,?,?)');
  const update=db.prepare("UPDATE audience_reports SET rows=?,report=? WHERE owner=? AND day=? AND channel=? AND basis=?");
  function progress(items,map,status,consider,floor){
    const days=new Map(),x=status.extra={};
    for(const r of items)if(r.day>=floor){
      days.set(r.day,(days.get(r.day)||'')+r.plan+r.stamp);
      if((r.plan==='标准投放'||r.plan.startsWith('移动端'))&&map.get('audience/'+r.day+'/'+r.plan)?.stamp===r.stamp&&!r.incomplete){
        const prev=map.get('chart/'+r.day+'/'+r.plan);
        const stat=x.八大人群??={total:0,done:0,empty:0};stat.total++;
        if(prev?.stamp===r.stamp&&!prev.attempt){stat.done++;if(prev.reason)stat.empty++}
        else consider('chart',{day:r.day,plan:r.plan,gap:r.gap,stamp:r.stamp});
      }
    }
    for(const plan of insightChannels){
      const stat=x[plan]={total:days.size,done:0,empty:0};
      for(const [day,stamp]of days){
        const prev=map.get('insights/'+day+'/'+plan);
        if(prev?.stamp===stamp&&!prev.attempt){stat.done++;if(prev.reason)stat.empty++}
        else consider('insights',{day,plan,stamp});
      }
    }
  }
  function refs(owner,items){
    return Object.fromEntries(items.map(r=>{
      const a=audience.get(owner,r.day,r.plan);
      check(a?.basis===r.stamp&&a.covered===r.gap,'受众基础数据已变化');
      return [r.day,reference(JSON.parse(a.report))];
    }));
  }
  function commit(owner,spec,v,done){
    const {kind,items,channel}=spec;
    let count=0,empty=0;
    if(kind==='chart'){
      check((channel==='标准投放'||channel.startsWith('移动端'))&&v?.verified===true&&v.channel===channel&&v.platform==='local'&&v.account===owner&&v.kind===kind&&
        Array.isArray(v.days)&&v.days.length===items.length,'图表来源或日期不符');
      const byDay=new Map(v.days.map(d=>[d.day,d]));
      for(const r of items){
        const a=audience.get(owner,r.day,r.plan),d=byDay.get(r.day);
        check(a?.basis===r.stamp&&a.covered===r.gap&&Array.isArray(d?.axes)&&d.axes.length<=1,'受众日报不符');
        const axes=JSON.parse(a.report);
        const existing=axes.find(a=>a.key==='八大人群');
        if(!d.axes.length){
          if(existing){done(r,'');continue}
          empty++;
          if(!r.attempt||r.reason!=='chartMissing')done(r,'chartMissing');
          else done(r,'','chartMissing');
          continue;
        }
        check(d.cents===a.covered,'图表金额错误');
        const axis=verifiedChart(d.axes[0],reference(axes));
        const scope=axes.find(x=>x.key==='性别')?.scope;
        if(scope)axis.scope=scope;
        if(existing){
          // A legacy chart may have cost only. Enrich matching rows without
          // changing the original ordering, spend or any observed values.
          const previous=new Map(existing.rows.map(v=>[v.bucket,v]));
          check(previous.size===axis.rows.length&&axis.rows.every(v=>previous.get(v.bucket)?.cents===v.cents),'既有人群分布发生变化');
          for(const v of axis.rows){
            const before=previous.get(v.bucket);
            for(const [k,n] of Object.entries(v.values)){
              check(before.values[k]==null||before.values[k]===n,'已保存的人群指标发生变化');
              before.values[k]=n;
            }
          }
        }else axes.push(axis);
        update.run(a.rows+(existing?0:axis.rows.length),JSON.stringify(axes),owner,r.day,r.plan,r.stamp);
        count+=axis.rows.length;done(r,'');
      }
    }else{
      const byDay=verifyInsights(owner,spec,v);
      for(const r of items){
        const entries=byDay.get(r.day)||[];
        if(!entries.length)empty++;
        save.run(owner,r.day,channel,r.stamp,entries.length,JSON.stringify(entries));
        done(r,'',entries.length?'':'empty');
        count+=entries.length;
        byDay.delete(r.day);
      }
      // A range can also include off-days, for example delayed leads with
      // no matching plan activity. Never replace a commissioned daily view.
      const add=db.prepare('INSERT OR IGNORE INTO insight_reports VALUES(?,?,?,?,?,?)');
      for(const [day,entries]of byDay){
        add.run(owner,day,channel,'reportOnly',entries.length,JSON.stringify(entries));
      }
    }
    return ' · 读取 '+count+' 条'+(empty?'，无完整明细 '+empty+' 天':'');
  }
  function read(q,inspect){
    check(!q.space||q.space==='live','仅限正式账户');
    const end=date(q.end||shift(dayNow(),-1)),start=date(q.start||shift(end,-6));
    windowDays(start,end);
    const channel=pick(q.channel,insightChannels,'报表');
    const owners=db.prepare("SELECT account FROM desktop_links WHERE account NOT LIKE 'ad:%'").all().map(v=>v.account)
      .filter(account=>visible({platform:'local',account})&&(!q.account||q.account==='all'||account===q.account));
    if(q.account&&q.account!=='all')check(owners.length===1,'账户未配对或不属于当前主体');
    const query=db.prepare('SELECT day,basis,rows,report FROM insight_reports WHERE owner=? AND day BETWEEN ? AND ? AND channel=?');
    const days=[],rows=[];
    for(const account of owners){
      const expected=new Map();
      for(const r of inspect(account).audienceTargets)if(r.day>=start&&r.day<=end)expected.set(r.day,(expected.get(r.day)||'')+r.plan+r.stamp);
      const saved=new Map(query.all(account,start,end,channel).map(v=>[v.day,v]));
      for(const [day,v]of saved)if(!expected.has(day)&&v.basis==='reportOnly')expected.set(day,v.basis);
      for(const [day,stamp]of expected){
        const record=saved.get(day),ready=record?.basis===stamp;
        days.push({day,account,count:ready?record.rows:null});
        if(ready&&record.rows)for(const r of JSON.parse(record.report))rows.push({account,day,...r});
      }
    }
    rows.sort((a,b)=>b.day.localeCompare(a.day)||(b.values['消耗(元)']||0)-(a.values['消耗(元)']||0));
    return {channel,start,end,days,rows,metrics:metrics.filter(k=>rows.some(r=>Object.hasOwn(r.values,k)))};
  }
  return {progress,refs,commit,read};
}
