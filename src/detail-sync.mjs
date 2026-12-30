import {randomUUID} from 'node:crypto';
import {check,dayNow,date,digest,num,shift,span} from './domain.mjs';

const labels={days:'项目日报',hours:'分时',pairs:'素材关联'};
const reasons={identity:'账户未通过核对',calendar:'日期未通过核对',columns:'报表字段或口径异常',pages:'翻页不完整',
  totals:'合计与明细不符',loading:'报表未就绪',timeout:'读取超时',filter:'未确认唯一项目筛选',empty:'有投放但报表未返回对应明细',
  daily:'未找到对应日报',report:'平台报表未通过核对',network:'工作台未确认接收'};
const metrics=['cents','impressions','clicks','conversions'];
const valid=s=>typeof s==='string'&&/^[1-9]\d{4,24}$/.test(s);
const id=v=>{check(valid(v),'明细必须包含原始文本 ID');return v};
const sum=(rows,k)=>rows.reduce((s,r)=>s+r[k],0);
const signature=r=>digest(metrics.map(k=>r[k]));
const add=(map,key,v)=>{if(!map.has(key))map.set(key,[]);map.get(key).push(v)};
const accountOf=owner=>owner.startsWith('ad:')?{platform:'ad',account:owner.slice(3)}:{platform:'local',account:owner};
const lastDay=()=>shift(dayNow(),-1);

// Daily coverage is independent of hourly and creative coverage. In particular
// upgrading a fully backfilled account still queues all missing detail days.
export function detailSyncStore(db,{write,ingest,delivery}){
  db.exec(`CREATE TABLE IF NOT EXISTS detail_state(
    owner TEXT,kind TEXT,day TEXT,plan TEXT,stamp TEXT,attempt INTEGER,due INTEGER,reason TEXT,
    PRIMARY KEY(owner,kind,day,plan)) STRICT;
    CREATE TABLE IF NOT EXISTS detail_ticket(
    owner TEXT PRIMARY KEY,token TEXT,spec TEXT,expires INTEGER) STRICT;
    CREATE TABLE IF NOT EXISTS detail_events(
    id INTEGER PRIMARY KEY,owner TEXT,at TEXT,message TEXT) STRICT;
    CREATE INDEX IF NOT EXISTS detail_event_owner ON detail_events(owner,id);
    CREATE INDEX IF NOT EXISTS hourly_review ON breakdowns(space,dimension,level,platform,account,objectId,day);`);
  const base=db.prepare(`SELECT f.day,f.objectId plan,f.cents,f.impressions,f.clicks,f.conversions,
    EXISTS(SELECT 1 FROM breakdowns b WHERE b.space='live' AND b.level='plan' AND b.dimension='hour' AND
      b.platform=f.platform AND b.account=f.account AND b.day=f.day AND b.objectId=f.objectId) hours,
    EXISTS(SELECT 1 FROM plan_media m WHERE m.platform=f.platform AND m.account=f.account AND m.planId=f.objectId AND m.day=f.day) pairs
    FROM facts f WHERE f.space='live' AND f.level='plan' AND f.platform=? AND f.account=? AND f.day<=?
    AND (f.cents>0 OR f.impressions>0 OR f.clicks>0 OR f.conversions>0) ORDER BY f.day DESC,f.objectId`);
  const rows=db.prepare('SELECT * FROM detail_state WHERE owner=?');
  const save=db.prepare('INSERT OR REPLACE INTO detail_state VALUES(?,?,?,?,?,?,?,?)');
  const ticket=db.prepare('SELECT * FROM detail_ticket WHERE owner=?');
  const unlock=db.prepare('DELETE FROM detail_ticket WHERE owner=?');
  const fact=db.prepare("SELECT * FROM facts WHERE space='live' AND platform=? AND account=? AND level=? AND day=? AND objectId=?");
  const events=db.prepare('SELECT at,message FROM detail_events WHERE owner=? ORDER BY id DESC LIMIT 8');
  function record(owner,message){
    db.prepare('INSERT INTO detail_events(owner,at,message) VALUES(?,?,?)').run(owner,new Date().toISOString(),message);
    db.prepare('DELETE FROM detail_events WHERE owner=? AND id NOT IN (SELECT id FROM detail_events WHERE owner=? ORDER BY id DESC LIMIT 8)').run(owner,owner);
    return {ok:true,status:message};
  }
  function inspect(owner){
    const {platform,account}=accountOf(owner),through=lastDay(),ad=platform==='ad';
    const facts=base.all(platform,account,through).filter(r=>valid(r.plan));
    const from=shift(through,-748),map=new Map(rows.all(owner).map(r=>[[r.kind,r.day,r.plan].join('/'),r]));
    const status={total:0,hours:0,pairs:0,waiting:0,expired:0,from,through,events:events.all(owner)};
    const pending={days:[],hours:[],pairs:[]};
    const now=Date.now();
    function consider(kind,r){
      const prev=map.get([kind,r.day,r.plan].join('/'));
      if(kind==='days'?prev?.stamp==='ok':r[kind]&&(!prev||prev.stamp===signature(r))){
        status[kind]++;return;
      }
      if(prev?.attempt){
        status.waiting++;
        if(!status.issue)status.issue=labels[kind]+' · '+r.day+' · '+(reasons[prev.reason]||reasons.report);
      }
      if(!prev||prev.due<=now)pending[kind].push({...r,attempt:prev?.attempt||0});
    }
    for(const r of facts){
      if(r.day<from&&!ad){status.expired++;continue}
      status.total++;
      for(const kind of ['hours','pairs'])consider(kind,r);
    }
    if(ad){
      status.days=0;
      status.first=facts.findLast(r=>r.cents>0)?.day||'';
      for(let day=through;day>=from;day=shift(day,-1))consider('days',{day,plan:''});
    }
    return {status,pending,ad,facts};
  }
  function next(owner){
    const {status,pending,ad}=inspect(owner);
    // Retry a failed range one day at a time. Unread days and independent
    // dimensions keep moving while a particular date is in cooldown.
    const kinds=['hours','pairs','days'].filter(k=>pending[k].length);
    kinds.sort((a,b)=>{
      const x=pending[a][0],y=pending[b][0];
      return x.attempt-y.attempt||y.day.localeCompare(x.day);
    });
    if(!kinds.length){
      const count=2*status.total-status.hours-status.pairs+(ad?749-status.days:0);
      return {ok:true,status:count?'明细待重试 '+count+' 组':'可查明细已核对',pending:count};
    }
    const kind=kinds[0],candidates=pending[kind],first=candidates[0];
    const size=first.attempt?1:kind==='days'?30:7,end=first.day;
    const selected=[];
    for(const item of candidates){
      if(item.day<shift(end,1-size))break;
      if(kind==='pairs'&&!ad&&item.plan!==first.plan)continue;
      if(kind==='days'&&item.day!==shift(end,-selected.length))break;
      selected.push(item);
    }
    const task={kind,start:selected.at(-1).day,end,planId:!ad&&kind==='pairs'?first.plan:'',token:randomUUID()};
    const spec={...task,items:selected.map(r=>({day:r.day,plan:r.plan,attempt:r.attempt,stamp:kind==='days'?'ok':signature(r)}))};
    db.prepare('INSERT OR REPLACE INTO detail_ticket VALUES(?,?,?,?)').run(owner,task.token,JSON.stringify(spec),Date.now()+300000);
    return {ok:true,status:'待查'+labels[kind],task};
  }
  function reset(owner,remove=false,retryOnly=false){
    if(retryOnly){
      db.prepare('UPDATE detail_state SET due=0 WHERE owner=? AND attempt>0').run(owner);
      return;
    }
    unlock.run(owner);
    db.prepare('DELETE FROM detail_state WHERE owner=? AND (attempt>0 OR kind=?)').run(owner,'days');
    if(remove){
      db.prepare('DELETE FROM detail_events WHERE owner=?').run(owner);
      db.prepare('DELETE FROM detail_state WHERE owner=?').run(owner);
    }
  }
  function call(owner,input){
    check(owner&&owner===input.account&&valid(accountOf(owner).account),'桌面授权与账户不一致');
    if(input.op==='next')return next(owner);
    const t=ticket.get(owner);
    check(t&&t.token===input.token&&t.expires>Date.now(),'明细任务已失效，请重新领取');
    const spec=JSON.parse(t.spec),{kind,start,end,planId,items}=spec;
    const {account,platform}=accountOf(owner),ad=platform==='ad',ids=[platform,account];
    const title=labels[kind]+' · '+start+' 至 '+end;
    return write(()=>{
      unlock.run(owner);
      const done=(r,reason)=>{
        const attempt=reason?r.attempt+1:0;
        save.run(owner,kind,r.day,r.plan,reason?'':r.stamp,attempt,
          reason?Date.now()+Math.min(24,2**Math.min(5,attempt-1))*3600000:0,reason||'');
      };
      if(input.op==='failed'){
        const reason=typeof input.reason==='string'&&Object.hasOwn(reasons,input.reason)?input.reason:'report';
        for(const item of items)done(item,reason);
        return record(owner,title+' · '+reasons[reason]+'，稍后重试');
      }
      const v=input.report;
      check(input.op==='commit'&&v&&v.account===account&&v.start===start&&v.end===end&&v.kind===kind&&
        (v.planId||'')===planId&&end<=lastDay()&&span(start,end)<=(kind==='days'?30:7),'明细类型、账户、计划或日期与任务不符');
      check(v.metric==='转化数'||!ad&&v.metric==='线索留资数(计费时间)','明细转化口径无效');
      check(Array.isArray(v.rows)&&v.rows.length<=30000&&v.verified===true,'请提交通过汇总核对的完整报表');
      if(!v.rows.length&&kind==='days')check(ad&&v.empty===true,'空项目报表未确认');
      const daily=new Map(),byPlan=new Map(),byMaterial=new Map(),seen=new Set();
      const clean=(r,level)=>{
        check(r&&date(r.day)>=start&&r.day<=end,'明细日期超出任务范围');
        const obj={day:r.day};
        for(const k of metrics)obj[k]=num(r[k],k);
        if(level==='video')obj.materialId=id(r.objectId);
        else{
          obj.planId=id(r.planId);
          check(!planId||planId===obj.planId,'素材不属于指定计划');
          if(kind==='hours')obj.bucket=String(num(r.bucket,'小时',23)).padStart(2,'0');
          if(kind==='pairs')obj.materialId=id(r.materialId);
        }
        const key=[level,r.day,obj.planId,obj.materialId,obj.bucket].join('/');
        check(!seen.has(key),'明细包含重复 ID 或小时');seen.add(key);
        if(typeof r.name==='string'&&r.name.trim()&&r.name.trim()!=='-')obj.name=r.name.trim().slice(0,140);
        return obj;
      };
      for(const raw of v.rows){
        const r=clean(raw,'row');
        if(kind==='days')daily.set(r.day+'/'+r.planId,[r]);
        else add(byPlan,r.day+'/'+r.planId,r);
        if(kind==='pairs'&&ad)add(byMaterial,r.day+'/'+r.materialId,r);
      }
      // On local reports only the account-wide, unfiltered video table is
      // authoritative for a missing material daily. Never promote one edge.
      if(!ad&&kind==='pairs'&&v.videos!==undefined){
        check(Array.isArray(v.videos)&&v.videos.length<=30000,'视频日报格式不符');
        for(const raw of v.videos){
          const r=clean(raw,'video');
          byMaterial.set(r.day+'/'+r.materialId,[r]);
        }
      }
      const inserts=[];
      function ensure(level,group){
        const r=group[0],objectId=level==='plan'?r.planId:r.materialId;
        if(fact.get(...ids,level,r.day,objectId))return;
        const name=(level==='plan'?'[项目] ':'')+(r.name||(level==='material'?'视频 ':'')+objectId);
        inserts.push({platform,account,level,day:r.day,objectId,name:name.slice(0,140),cost:sum(group,'cents')/100,
          impressions:sum(group,'impressions'),clicks:sum(group,'clicks'),conversions:sum(group,'conversions')});
      }
      if(kind==='days'){
        for(const group of daily.values())ensure('plan',group);
        if(inserts.length)ingest(inserts,'巨量营销 · 项目报表历史补采');
        for(const item of items)done(item);
        return record(owner,title+' · 新增 '+inserts.length+' 条，核对 '+items.length+' 天');
      }
      const groups=[],accepted=[],errors=[];
      for(const item of items){
        const list=byPlan.get(item.day+'/'+item.plan),baseRow=fact.get(...ids,'plan',item.day,item.plan);
        let reason;
        if(!baseRow||signature(baseRow)!==item.stamp)reason='daily';
        else if(!list?.length)reason='empty';
        else{
          const delta=sum(list,'cents')-baseRow.cents;
          if(kind==='hours'?(Math.abs(delta)>Math.ceil(list.length/2)||metrics.slice(1).some(k=>sum(list,k)!==baseRow[k])):
            delta>Math.ceil(list.length/2)||metrics.slice(1).some(k=>sum(list,k)>baseRow[k]))reason='totals';
          if(kind==='pairs'&&!reason)for(const r of list){
            const key=r.day+'/'+r.materialId;
            if(byMaterial.has(key)){
              // The filtered spend is an edge, never the full account total.
              const basis=byMaterial.get(key);
              if(!ad&&metrics.some(k=>r[k]>basis[0][k]+(k==='cents'?1:0))){reason='totals';break}
              continue;
            }
            if(!fact.get(...ids,'material',r.day,r.materialId)){reason='daily';break}
          }
        }
        if(reason){errors.push(reason);done(item,reason);continue}
        accepted.push(item);groups.push(...list);
      }
      const materialKeys=new Set(groups.map(r=>r.day+'/'+r.materialId));
      if(kind==='pairs')for(const [k,group] of byMaterial)if(materialKeys.has(k))ensure('material',group);
      if(inserts.length)ingest(inserts,(ad?'巨量营销':'本地推')+' · 视频日报补缺');
      const c=groups.length?delivery.inBatch({platform,account,[kind]:groups},owner):{kept:0,different:0};
      for(const item of accepted)done(item);
      return record(owner,title+' · 核对 '+accepted.length+' 组，写入 '+(c[kind]||0)+' 条'+(c.kept?'，保护原明细 '+c.kept+' 组':'')+
        (c.different?'，同日有差额 '+c.different+' 组':'')+(errors.length?'，待重试 '+errors.length+' 组 · '+reasons[errors[0]]:''));
    });
  }
  return {call,status:owner=>inspect(owner).status,reset};
}
