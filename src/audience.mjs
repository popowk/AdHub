import {check,date,digest,num,pick,ratio,shift,word,windowDays,dayNow} from './domain.mjs';
import {visible} from './subjects.mjs';

export const mobileTargets=['非直播全域商品购买','直播全域商品购买'];
export const localAxes=['性别','年龄','省份','城市','区县','平台','网络'];
export const adAxes=['性别','年龄','年龄细分','省份','城市','平台','网络','首选位置'];
export const audienceChannels=['标准投放','移动端门店投放','移动端直播投放','移动端线索获取','移动端内容加热','门店全域投放','直播全域投放','巨量广告'];
export const audienceGroups=['小镇中老年','小镇青年','都市银发','精致妈妈','资深中产','新锐白领','都市蓝领','Z世代','其他'];
const common=['展示次数','点击次数','转化数'],leads=['表单提交数','团购线索数','电话接通数','私信咨询数','私信留资数'];
const sales=['全域成交订单数','全域成交金额(元)'];
const allowed={
  巨量广告:common,
  标准投放:[...common,...leads],
  移动端线索获取:leads,
  移动端门店投放:['短视频图文成交订单数','短视频图文成交金额(元)','浏览商户人数','展示次数','点击次数','播放量'],
  移动端直播投放:['直播间成交订单数','直播间观看次数','直播间成交金额(元)'],
  移动端内容加热:['展示次数','点击次数','播放量','浏览商户人数','新增粉丝次数','主页访问量','点赞量','分享量','评论量','收藏量'],
  门店全域投放:[...sales,'全域成单人数'],
  直播全域投放:[...sales,'全域直播间曝光次数','全域直播间观看次数']
};
const goals={
  标准投放:['转化数',...leads],巨量广告:['转化数'],移动端线索获取:['私信留资数','私信咨询数','表单提交数','团购线索数','电话接通数'],
  移动端门店投放:['短视频图文成交订单数'],移动端直播投放:['直播间成交订单数'],移动端内容加热:[],
  门店全域投放:['全域成交订单数'],直播全域投放:['全域成交订单数']
};
const integer=(v,k)=>{check(typeof v==='number','指标必须是数字');return num(v,k)};
const only=(v,fields)=>check(v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).every(k=>fields.includes(k)),'人群字段不符');
const total=(items,f)=>items.reduce((s,r)=>s+f(r),0);
export function verifyAudience(input,task,owner,confirmedCost=()=>false){
  const ad=owner.startsWith('ad:'),account=ad?owner.slice(3):owner;
  const {channel,items}=task;
  check(input?.verified===true&&input.kind==='audience'&&input.account===account&&input.platform===(ad?'ad':'local')&&
    input.channel===channel&&audienceChannels.includes(channel)&&ad===(channel==='巨量广告')&&Array.isArray(input.days)&&
    input.days.length===items.length&&items.length>0&&items.length<=8,'人群报表账户或渠道不匹配');
  const left=new Map(items.map(v=>[v.day,v])),keys=ad?adAxes:localAxes;
  function decode(group,cents,metrics){
    const extra=!ad&&(channel==='标准投放'||channel.startsWith('移动端'))&&group.some(a=>a?.key==='八大人群');
    const expected=extra?[...keys,'八大人群']:keys;
    check(cents>=0&&group.length===expected.length,'人群消耗或维度未对齐');
    const kinds=new Set();
    let count=0;
    const axes=group.map(a=>{
      if(!ad&&task.compact&&a?.fields!==undefined){
        only(a,['key','fields','rows']);
        const fields=a.fields;
        check(Array.isArray(fields)&&fields.length<=metrics.length&&new Set(fields).size===fields.length&&
          fields.every(k=>metrics.includes(k))&&Array.isArray(a.rows)&&a.rows.length<=8000,'人群列定义无效');
        a={key:a.key,rows:a.rows.map(line=>{
          check(Array.isArray(line)&&line.length===fields.length+2,'人群行列不符');
          return {bucket:line[0],cents:line[1],values:Object.fromEntries(fields.flatMap((k,i)=>line[i+2]===null?[]:[[k,line[i+2]]]))};
        })};
      }
      only(a,['key','empty','rows']);
      const key=pick(a.key,expected,'人群维度');
      check(!kinds.has(key)&&Array.isArray(a.rows)&&a.rows.length<=8000,'人群维度重复或超限');
      kinds.add(key);
      if(a.empty===true){
        check(!ad&&key!=='八大人群'&&a.rows.length===0,'空维度未确认');
        return {key,empty:true,rows:[]};
      }
      check(a.rows.length>0,'缺少人群分组');
      const seen=new Set();
      const rows=a.rows.map(r=>{
        only(r,['bucket','cents','values']);
        const bucket=word(r.bucket,80,'人群分组');
        check(!/[\r\n\t]/.test(bucket)&&!seen.has(bucket),'人群分组无效或重复');
        seen.add(bucket);
        only(r.values,metrics);
        const values=Object.fromEntries(Object.entries(r.values).map(([k,n])=>[k,integer(n,k)]));
        if(ad)check(common.every(k=>Object.hasOwn(values,k)),'巨量广告缺少必需指标');
        count++;
        return {bucket,cents:integer(r.cents,'消耗'),values};
      });
      if(key==='八大人群')check(seen.size===audienceGroups.length&&audienceGroups.every(k=>seen.has(k)),'八大人群明细不全');
      check(total(rows,r=>r.cents)===cents,'人群分组金额与当日消耗不一致');
      return {key,rows};
    });
    check(count>0,'全部人群分组为空');
    return {axes,count};
  }
  return input.days.map(v=>{
    only(v,['day','cents','empty','axes','sources']);
    const target=left.get(v.day);check(target&&left.delete(v.day)&&Array.isArray(v.axes),'人群日期重复或超出本次任务');
    const cents=integer(v.cents,'消耗');
    if(target.scopes){
      // Read every expected selector, including the mobile target with no
      // spend. Per-author amounts come from the reconciled daily live report.
      const sources=v.sources;
      const selectors=Object.keys(target.scopes);
      check(sources&&typeof sources==='object'&&!Array.isArray(sources)&&
        selectors.length===Object.keys(sources).length&&selectors.every(k=>Object.hasOwn(sources,k))&&
        total(selectors,k=>integer(sources[k],'分组消耗'))===cents,'直播人群筛选或消耗不符');
      if(v.empty===true){
        check(!target.priorCents&&!v.axes.length&&cents===0,'直播空报表不得覆盖已有明细');
        return {target,empty:true};
      }
      check(cents===target.gap,'直播人群分组与当日消耗不符');
      check(v.axes.every(a=>a&&typeof a.scope==='string'&&Object.hasOwn(sources,a.scope)&&sources[a.scope]>0),'直播人群来源不符');
      const axes=[];
      let count=0;
      for(const k of selectors){
        const amount=sources[k];
        if(channel==='直播全域投放')check(amount===target.scopes[k],'直播人群抖音号与日报不符');
        if(!amount)continue;
        const group=v.axes.filter(a=>a.scope===k).map(({scope,...a})=>a);
        const fields=k===mobileTargets[1]?allowed.直播全域投放:allowed[channel];
        const part=decode(group,amount,fields);
        check(part.axes.filter(a=>a.rows.length&&a.key!=='八大人群').length>=3,'直播人群有效维度不足');
        axes.push(...part.axes.map(a=>({...a,scope:k})));
        count+=part.count;
      }
      return {target,axes,count,cents,partial:false};
    }
    check(v.sources===undefined,'非直播任务包含多余筛选');
    if(v.empty===true){
      check(!ad||target.gap>0,'巨量广告零消耗活动须核对下载明细');
      check(!v.axes.length&&cents===0,'空人群报表包含明细');
      return {target,empty:true};
    }
    const partial=!ad&&channel!=='标准投放'&&cents>0&&cents<target.gap&&confirmedCost(owner,channel,target,cents);
    check(cents===target.gap||partial,'人群消耗未对齐');
    const {axes,count}=decode(v.axes,cents,allowed[channel]);
    if(!target.gap){
      check(task.zero===true&&(ad||channel==='标准投放')&&target.impressions+target.clicks+target.conversions>0,'零消耗缺少日报活动');
      const active=axes.filter(a=>a.rows.length&&a.key!=='八大人群');
      check(active.length>0,'缺少活动分组');
      for(const a of active){
        for(const [key,n]of [['展示次数',target.impressions],['点击次数',target.clicks],...ad?[['转化数',target.conversions]]:[]])
          check(a.rows.every(r=>Object.hasOwn(r.values,key))&&total(a.rows,r=>r.values[key])===n,'零消耗活动未对齐');
      }
    }
    if(partial)check(axes.filter(a=>a.rows.length&&a.key!=='八大人群').length>=3,'部分覆盖的可核对维度不足');
    return {target,axes,count,cents,partial};
  });
}

const rowKey=(day,channel)=>day+'/'+channel;
const std=ad=>ad?'巨量广告':'标准投放';
const basis=r=>[r.gap,r.impressions,r.clicks,r.conversions].join('/');
export function audienceStore(db){
  db.exec(`CREATE TABLE IF NOT EXISTS audience_reports(
    owner TEXT,day TEXT,channel TEXT,basis TEXT,rows INTEGER,covered INTEGER,report TEXT,
    PRIMARY KEY(owner,day,channel)) STRICT`);
  const stored=db.prepare('SELECT day,channel,basis,rows,covered FROM audience_reports WHERE owner=?');
  const save=db.prepare('INSERT OR REPLACE INTO audience_reports VALUES(?,?,?,?,?,?,?)');
  const reports=db.prepare('SELECT day,channel,basis,covered,report FROM audience_reports WHERE owner=? AND channel=? AND day BETWEEN ? AND ? ORDER BY day');
  const channelDay=db.prepare('SELECT report FROM channel_details WHERE owner=? AND day=? AND channel=?');
  // Some local reports include only a subset of plans. Require independent
  // support from the reconciled plan amounts. We cannot infer plan identity.
  function confirmedCost(owner,channel,r,cents){
    const src=channelDay.get(owner,r.day,channel);
    if(!src)return false;
    const active=JSON.parse(src.report).daily.filter(v=>v.cents>0);
    return active.length>=2&&total(active,v=>v.cents)===r.gap&&active.some(v=>v.cents===cents||v.cents===r.gap-cents);
  }
  // Derive the eligible set independently of task flags, including historical
  // accounts that completed their ordinary daily backfill on an older client.
  function targets(facts,ledger,ad){
    const days=new Map();
    for(const r of facts){
      if(!days.has(r.day))days.set(r.day,{day:r.day,plan:std(ad),gap:0,impressions:0,clicks:0,conversions:0});
      const d=days.get(r.day);d.gap+=r.cents;d.impressions+=r.impressions;d.clicks+=r.clicks;d.conversions+=r.conversions;
    }
    const groups=[];
    if(!ad)for(const r of ledger?.rows||[]){
      if(r.residual!==0)continue;
      for(const c of r.channels||[])if(c.detail&&c.cents>0)groups.push({day:r.day,plan:c.channel,gap:c.cents});
    }
    return groups.concat([...days.values()].filter(v=>v.gap||v.impressions||v.clicks||v.conversions)).map(r=>({...r,stamp:basis(r)}));
  }
  function progress(owner,items,map,status,consider){
    const done=new Map(stored.all(owner).map(r=>[rowKey(r.day,r.channel),r]));
    const first=owner.startsWith('ad:')?map.get('audienceFloor//')?.stamp:null;
    const v=status.audience={total:items.length,done:0,empty:0,partial:0,expired:0,rows:0};
    if(first)v.firstAvailable=first;
    for(const r of items){
      const prev=map.get('audience/'+r.day+'/'+r.plan),receipt=done.get(rowKey(r.day,r.plan));
      // A blank spend portrait in 0.6.40 did not prove the exports empty.
      // Accept existing reconciled rows. Require an export for other active days.
      if(r.plan==='巨量广告'&&!r.gap&&!(receipt?.rows&&receipt.basis===r.stamp))r.stamp+='/xlsx';
      if(r.plan==='移动端直播投放'||r.plan==='直播全域投放'){
        // Revisit only incomplete legacy reports. A new live receipt is tied
        // to the author mix even when a correction leaves total spend intact.
        if(!(receipt?.basis===r.stamp&&receipt.covered===r.gap)){
          if(r.plan==='移动端直播投放')r.scopes=Object.fromEntries(mobileTargets.map(k=>[k,0]));
          else{
            const daily=JSON.parse(channelDay.get(owner,r.day,r.plan).report).daily;
            const amounts=new Map();
            for(const v of daily)if(v.cents)amounts.set(v.author,(amounts.get(v.author)||0)+v.cents);
            r.scopes=Object.fromEntries([...amounts].sort(([a],[b])=>a.localeCompare(b)));
          }
          if(receipt?.basis===r.stamp)r.priorCents=receipt.covered;
          r.stamp+='/live/'+digest(r.scopes);
        }
      }
      if(receipt?.basis===r.stamp&&prev?.stamp===r.stamp&&!prev.attempt){
        r.incomplete=!receipt.rows||receipt.covered!==r.gap;v.done++;v.rows+=receipt.rows;if(!receipt.rows)v.empty++;else if(receipt.covered<r.gap)v.partial++;
      }else if(first&&r.day<first){
        r.expired=first;v.expired++;
      }else consider('audience',r);
    }
  }
  function persist(owner,r,axes,count,cents){
    save.run(owner,r.day,r.plan,r.stamp,count,cents,JSON.stringify(axes));
  }
  function read(q,inspect){
    check(!q.space||q.space==='live','人群报表仅提供正式数据');
    const platform=pick(q.platform||'all',['all','ad','local'],'平台');
    const owners=db.prepare('SELECT account FROM desktop_links ORDER BY account').all().flatMap(r=>{
      const ad=r.account.startsWith('ad:'),p=ad?'ad':'local',account=ad?r.account.slice(3):r.account;
      if(!visible({platform:p,account})||platform!=='all'&&platform!==p||q.account&&q.account!=='all'&&q.account!==account)return [];
      return [{owner:r.account,platform:p,account}];
    });
    if(q.account&&q.account!=='all')check(owners.length===1,'账户未配对或不属于当前主体');
    const list=owners.map(o=>({...o,items:inspect(o.owner).audienceTargets}));
    const last=list.flatMap(o=>o.items.map(r=>r.day)).sort().at(-1)||shift(dayNow(),-1);
    const end=date(q.end||last),start=date(q.start||shift(end,-6));
    windowDays(start,end);
    const choices=audienceChannels.filter(c=>platform==='all'||(platform==='ad')===(c==='巨量广告'));
    const options=choices.map(channel=>{
      const items=list.flatMap(o=>o.items.filter(v=>v.plan===channel));
      const days=items.filter(r=>r.day>=start&&r.day<=end);
      return {channel,count:days.length,cents:total(days,v=>v.gap),last:items.map(v=>v.day).sort().at(-1)||''};
    });
    const channel=pick(q.channel||options.find(c=>c.count)?.channel||choices[0],choices,'投放渠道');
    const dimensions=channel==='巨量广告'?adAxes:channel.endsWith('全域投放')?localAxes:[...localAxes,'八大人群'];
    const dimension=pick(q.dimension||'性别',dimensions,'受众维度');
    const mobile=channel==='移动端直播投放',included=new Set();
    const target=q.target?pick(q.target,mobile?mobileTargets:[],'提升目标'):null;
    const days=[],by=new Map();
    const coverage={total:0,checked:0,present:0,empty:0,partial:0,expired:0,unavailable:0,pending:0,baseCents:0,matchedCents:0};
    for(const o of list){
      const eligible=o.items.filter(v=>v.plan===channel&&v.day>=start&&v.day<=end);
      if(!eligible.length)continue;
      const saved=new Map(reports.all(o.owner,channel,start,end).map(r=>[r.day,r]));
      for(const r of eligible){
        const record=saved.get(r.day);
        const current=record?.basis===r.stamp||!!r.priorCents;
        const data=current?JSON.parse(record.report):[];
        const selected=target?data.filter(a=>(a.scope||mobileTargets[0])===target):data;
        // For an individual mobile target, exclude dates known to belong
        // entirely to the other one. Never use the combined spend for CPA.
        if(target&&data.length&&!selected.length)continue;
        const d={day:r.day,platform:o.platform,account:o.account,cents:r.gap,status:'pending'};
        if(target)d.cents=total(selected.find(v=>v.rows.length)?.rows||[],r=>r.cents);
        days.push(d);coverage.total++;coverage.baseCents+=d.cents;
        if(r.expired){
          d.status='expired';d.firstAvailable=r.expired;
          coverage.expired++;coverage.checked++;continue;
        }
        if(!current){coverage.pending++;continue}
        const sets=selected.filter(v=>v.key===dimension),rows=sets.flatMap(v=>v.rows);
        coverage.checked++;
        if(selected.length&&!sets.length){d.status='unavailable';coverage.unavailable++;continue}
        if(!rows.length){d.status='empty';coverage.empty++;continue}
        const amount=total(rows,v=>v.cents);
        coverage.present++;coverage.matchedCents+=amount;d.status='present';d.rows=rows.length;
        if(amount<d.cents){coverage.partial++;d.status='partial';d.covered=amount}
        if(mobile)for(const a of sets)if(a.rows.length)included.add(a.scope||mobileTargets[0]);
        for(const v of rows){
          if(!by.has(v.bucket))by.set(v.bucket,{bucket:v.bucket,cents:0,rows:0,values:{},n:{}});
          const v1=by.get(v.bucket);
          v1.rows++;v1.cents+=v.cents;
          for(const [k,x] of Object.entries(v.values)){
            v1.values[k]=(v1.values[k]||0)+x;v1.n[k]=(v1.n[k]||0)+1;
          }
        }
      }
    }
    const mixed=mobile&&included.size>1;
    const metrics=mixed?[]:mobile&&(target||[...included][0])===mobileTargets[1]?['全域成交订单数']:goals[channel];
    const goal=metrics.length?pick(q.goal||metrics[0],metrics,'转化口径'):null;
    days.sort((a,b)=>b.day.localeCompare(a.day)||a.account.localeCompare(b.account));
    const items=[...by.values()].map(v=>{
      const full=k=>k&&v.n[k]===v.rows?v.values[k]:null;
      const conversions=full(goal),clicks=full('点击次数'),impressions=full('展示次数');
      return {bucket:v.bucket,cost:v.cents/100,share:ratio(v.cents,coverage.matchedCents,100),clicks,impressions,conversions,
        cpa:conversions&&v.cents?ratio(v.cents,conversions,0.01):null,cvr:conversions!=null?ratio(conversions,clicks,100):null,
        values:Object.fromEntries(Object.keys(v.values).map(k=>[k,full(k)]))};
    }).sort((a,b)=>b.cost-a.cost||a.bucket.localeCompare(b.bucket,'zh'));
    const conversions=items.length&&items.every(r=>r.conversions!=null)?total(items,r=>r.conversions):null;
    const clicks=items.length&&items.every(r=>r.clicks!=null)?total(items,r=>r.clicks):null;
    const cost=coverage.matchedCents/100;
    const totals={cost,conversions,clicks,cpa:conversions&&cost?ratio(cost,conversions):null,cvr:conversions!=null?ratio(conversions,clicks,100):null};
    coverage.comparable=!!cost&&!!coverage.total&&coverage.present===coverage.total&&!coverage.partial&&!!goal&&conversions!=null;
    // A single small bucket or a missing metric is not an efficiency signal.
    const insights=[];
    if(coverage.comparable&&conversions>=10&&items.length>1){
      for(const r of items.filter(r=>r.share>=10&&!/未知|其他|其它|未识别/.test(r.bucket))){
        if(!r.conversions||r.cpa>totals.cpa*1.3)insights.push({kind:'high',bucket:r.bucket,cost:r.cost,conversions:r.conversions,cpa:r.cpa});
        if(r.conversions>=5&&r.cpa<totals.cpa*0.7)insights.push({kind:'low',bucket:r.bucket,cost:r.cost,conversions:r.conversions,cpa:r.cpa});
      }
    }
    return {query:{platform,account:q.account||'',start,end,channel,dimension,goal,...target?{target}:{}},targets:mobile?mobileTargets:[],mixed,options,dimensions,metrics,coverage,totals,days,items,insights,
      note:'同一笔消耗按单一维度拆分，不能与其他维度或日报相加。仅在指标齐全且有点击时计算点击转化率。金额字段的原始值按分保存。'};
  }
  return {targets,progress,persist,read,confirmedCost};
}
