import {createHash,randomUUID} from 'node:crypto';
import {check,dayNow,shift,date,normalize,digest} from './domain.mjs';
import {dailyDifferences} from './daily-differences.mjs';
import {visible} from './subjects.mjs';

// The standard date picker exposes 750 dates including today. Only settled
// days are tracked. A gap in coverage is different from a day with no spend.
const historyDays=749,chunkDays=30;
const validAccount=id=>typeof id==='string'&&/^[1-9]\d{4,24}$/.test(id);
const hash=key=>createHash('sha256').update(key).digest('hex');
const validLink=id=>validAccount(id)||typeof id==='string'&&/^ad:[1-9]\d{4,24}$/.test(id);
const causes={identity:'登录、账户或报表权限未通过核对',general:'巨量广告通投项目页未就绪',search:'巨量广告搜索项目页未就绪',
  calendar:'报表日期或可选区间未通过核对',pages:'报表翻页未完成或明细重复',totals:'报表明细与平台合计不符',
  columns:'平台报表列或转化口径未通过核对',conversion:'未读取到计费时间留资数或转化数列',ambiguous:'转化指标列重复，无法唯一确认',
  values:'关键指标尚未返回数值',timeout:'报表加载超时或中断',loading:'报表尚未完整加载'};
const stages={project:'本地推项目',video:'本地推视频',general:'巨量广告通投',search:'巨量广告搜索'};
const safeLabel=(map,k)=>typeof k==='string'&&Object.hasOwn(map,k)?map[k]:'';
// Render only known enum values. Never persist raw browser exceptions, URLs or page contents.
function diagnostic(d,failed=false){
  if(!d||typeof d.version!=='string'||!/^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(d.version)||
    !Number.isInteger(d.attempts)||d.attempts<1||d.attempts>3)return [];
  const parts=['助手 v'+d.version];
  if(safeLabel(stages,d.stage))parts.push('首次读取 '+stages[d.stage]);
  if([d.from,d.through].every(v=>typeof v==='string'&&/^20\d\d-\d\d-\d\d$/.test(v)))parts.push(d.from+' 至 '+d.through);
  if(d.attempts>1){
    const cause=safeLabel(causes,d.first);
    if(cause)parts.push('首次异常 '+cause);
    parts.push('已重试 '+(d.attempts-1)+' 次'+(failed?'，本轮未通过':d.alternate?'':'，已恢复'));
  }
  if(d.first==='example')parts.push('管理页显示示例，已排除');
  if(d.alternate===true&&!failed)parts.push('已用数据中心核对昨日项目');
  if(d.skipped===true)parts.push('今日预览未刷新');
  return [parts.join(' · ')];
}
export function desktopStore(db,{write,ingest,detailSync}){
  db.exec('CREATE TABLE IF NOT EXISTS desktop_links(account TEXT PRIMARY KEY, fingerprint TEXT UNIQUE, expires INTEGER, last TEXT, status TEXT) STRICT');
  db.exec('CREATE TABLE IF NOT EXISTS desktop_rows(account TEXT,level TEXT,day TEXT,objectId TEXT,stamp TEXT,PRIMARY KEY(account,level,day,objectId)) STRICT');
  db.exec('CREATE TABLE IF NOT EXISTS desktop_logs(id INTEGER PRIMARY KEY,account TEXT,at TEXT,status TEXT,details TEXT) STRICT; CREATE INDEX IF NOT EXISTS desktop_recent ON desktop_logs(account,id)');
  db.exec('CREATE TABLE IF NOT EXISTS desktop_merchants(account TEXT PRIMARY KEY,merchant TEXT,merchantName TEXT,accountName TEXT) STRICT');
  db.exec('CREATE TABLE IF NOT EXISTS desktop_logins(account TEXT PRIMARY KEY, loginId TEXT NOT NULL, loginRemark TEXT NOT NULL) STRICT');
  db.exec('CREATE TABLE IF NOT EXISTS desktop_preview(account TEXT PRIMARY KEY,day TEXT,at TEXT,data TEXT) STRICT');
  db.exec('CREATE TABLE IF NOT EXISTS desktop_coverage(account TEXT, day TEXT, PRIMARY KEY(account,day)) STRICT');
  const mark=db.prepare('INSERT OR IGNORE INTO desktop_coverage(account,day) VALUES(?,?)');
  const coverage=db.prepare('SELECT day FROM desktop_coverage WHERE account=? AND day BETWEEN ? AND ?');
  const firstSpend=db.prepare("SELECT min(day) AS day FROM facts WHERE space='live' AND platform='local' AND account=? AND level='plan' AND cents>0 AND day<?");
  function history(account,today=dayNow()){
    if(account.startsWith('ad:'))return null;
    const from=shift(today,-historyDays),through=shift(today,-1);
    const checked=new Set(coverage.all(account,from,through).map(r=>r.day));
    let next=null;
    if(checked.size<historyDays){
      let end=through;
      while(checked.has(end))end=shift(end,-1);
      let start=end;
      for(let i=1;i<chunkDays&&start>from&&!checked.has(shift(start,-1));i++)start=shift(start,-1);
      next={start,end};
    }
    return {from,through,first:firstSpend.get(account,today).day,checked:checked.size,days:historyDays,next};
  }
  const preview=db.prepare('SELECT at,data FROM desktop_preview WHERE account=? AND day=?');
  function current(account){
    const r=preview.get(account,dayNow());
    return r?{at:r.at,...JSON.parse(r.data)}:null;
  }
  const recent=db.prepare('SELECT at,status,details FROM desktop_logs WHERE account=? ORDER BY id DESC LIMIT 24');
  // Long backfills can rotate out all 24 receipts in a single run.
  db.exec("CREATE TABLE IF NOT EXISTS desktop_success(account TEXT PRIMARY KEY,at TEXT NOT NULL) STRICT");
  db.exec("INSERT OR IGNORE INTO desktop_success SELECT account,max(at) FROM desktop_logs WHERE status GLOB '20??-??-?? 至 *' GROUP BY account");
  const good=db.prepare('SELECT at FROM desktop_success WHERE account=?');
  const differences=dailyDifferences(db,{write,ingest,detailSync});
  const list=()=>db.prepare('SELECT account,expires,last,status,merchant,merchantName,accountName,loginId,loginRemark FROM desktop_links LEFT JOIN desktop_merchants USING(account) LEFT JOIN desktop_logins USING(account) ORDER BY merchantName,merchant,account').all()
    .filter(t=>visible({platform:t.account.startsWith('ad:')?'ad':'local',account:t.account.replace(/^ad:/,'')}))
    .map(t=>({...t,lastDaily:good.get(t.account)?.at,history:history(t.account),detailProgress:detailSync.status(t.account),
      differences:differences.summary(t.account),preview:current(t.account),logs:recent.all(t.account).map(x=>({...x,details:JSON.parse(x.details)}))}));
  // Login notes belong to an explicitly selected set of paired advertisers.
  // Never infer login membership from a merchant name or a numeric ID alone.
  function saveLogin({id,remark,accounts,previous,priorRemark}){
    const valid=ids=>Array.isArray(ids)&&ids.length<=1000&&ids.every(validLink)&&new Set(ids).size===ids.length;
    check(typeof id==='string'&&id.length<=64&&valid(accounts)&&valid(previous),'登录账号或广告账户选择无效');
    check(typeof remark==='string'&&[...remark.trim()].length<=40&&!/\p{Cc}/u.test(remark),'登录账号备注最多 40 个字，请勿输入换行或控制字符');
    const label=remark.trim();
    check((label&&accounts.length)||(id&&!label&&!accounts.length),'请填写登录账号备注并勾选关联的广告账户');
    return write(()=>{
      const old=db.prepare('SELECT account,loginRemark FROM desktop_logins WHERE loginId=?').all(id);
      check((id?old.length>0:!previous.length)&&old.length===previous.length&&
        old.every(t=>previous.includes(t.account)&&t.loginRemark===priorRemark),'登录账号已变化，请刷新后重试');
      const lookup=db.prepare('SELECT loginId FROM desktop_links LEFT JOIN desktop_logins USING(account) WHERE account=?');
      for(const account of accounts){
        const row=lookup.get(account);
        check(row&&(!row.loginId||row.loginId===id),'广告账户已关联其他登录账号或配对已变化，请刷新后重试');
      }
      if(label)check(!db.prepare('SELECT 1 FROM desktop_logins WHERE loginRemark=? AND loginId!=?').get(label,id),'登录账号备注已存在，请编辑已有的登录账号');
      if(id)db.prepare('DELETE FROM desktop_logins WHERE loginId=?').run(id);
      const put=db.prepare('INSERT INTO desktop_logins(account,loginId,loginRemark) VALUES(?,?,?)');
      // A web edit takes priority over later device refreshes.
      const key=id&&!id.startsWith('runner:')?id:randomUUID();
      for(const account of accounts)put.run(account,key,label);
      return {ok:true,count:accounts.length};
    });
  }
  function syncLogin(auth,{account,loginId,remark}){
    check(validLink(account)&&owner(auth)===account,'桌面授权与账户不一致');
    check(typeof loginId==='string'&&/^[0-9a-f]{32}$/.test(loginId)&&typeof remark==='string'&&remark.trim()&&
      [...remark].length<=40&&!/\p{Cc}/u.test(remark),'登录账号信息无效');
    // A paired device can update only its own association. Never write to
    // another advertiser even if they report the same login ID.
    const id='runner:'+loginId;
    const row=db.prepare('SELECT loginId,loginRemark FROM desktop_logins WHERE account=?').get(account);
    if(row&&!row.loginId.startsWith('runner:'))return {ok:true,status:'工作台已单独设置登录备注'};
    if(row?.loginId!==id||row.loginRemark!==remark.trim()){
      db.prepare('INSERT OR REPLACE INTO desktop_logins(account,loginId,loginRemark) VALUES(?,?,?)').run(account,id,remark.trim());
    }
    return {ok:true,status:'已同步登录账号备注'};
  }
  function log(account,status,details=[],daily=false){
    const at=new Date().toISOString();
    if(daily)db.prepare('INSERT OR REPLACE INTO desktop_success VALUES(?,?)').run(account,at);
    db.prepare('INSERT INTO desktop_logs(account,at,status,details) VALUES(?,?,?,?)').run(account,at,status,JSON.stringify(details));
    db.prepare('DELETE FROM desktop_logs WHERE account=? AND id NOT IN (SELECT id FROM desktop_logs WHERE account=? ORDER BY id DESC LIMIT 24)').run(account,account);
    db.prepare('UPDATE desktop_links SET last=?,status=? WHERE account=?').run(at,status,account);
    return {at,status,details};
  }
  function failure(auth,message,details=[]){
    const account=owner(auth);
    if(account)return log(account,'同步失败 · '+message.slice(0,160),details);
  }
  function link({account,fingerprint,op,merchant,merchantName,accountName}){
    check(validLink(account),'投放账户 ID 无效');
    if(op==='retry-details'){
      check(db.prepare('SELECT 1 FROM desktop_links WHERE account=?').get(account),'请先配对');
      detailSync.reset(account,false,true);
      return {ok:true};
    }
    if(op==='rescan-ad'){
      check(account.startsWith('ad:')&&db.prepare('SELECT 1 FROM desktop_links WHERE account=?').get(account),'请先配对巨量营销账户');
      detailSync.reset(account);
      return {ok:true};
    }
    if(op==='rescan'){
      check(validAccount(account)&&db.prepare('SELECT 1 FROM desktop_links WHERE account=?').get(account),'请先配对本地推账户');
      detailSync.reset(account);
      db.prepare('DELETE FROM desktop_coverage WHERE account=?').run(account);
      return {ok:true};
    }
    if(op==='revoke'){
      detailSync.reset(account,true);
      differences.remove(account);
      db.prepare('DELETE FROM desktop_coverage WHERE account=?').run(account);
      db.prepare('DELETE FROM desktop_logs WHERE account=?').run(account);
      db.prepare('DELETE FROM desktop_success WHERE account=?').run(account);
      db.prepare('DELETE FROM desktop_preview WHERE account=?').run(account);
      db.prepare('DELETE FROM desktop_merchants WHERE account=?').run(account);
      db.prepare('DELETE FROM desktop_logins WHERE account=?').run(account);
      db.prepare('DELETE FROM openai_config WHERE owner=?').run(account);
      db.prepare('DELETE FROM desktop_links WHERE account=?').run(account);
      return {ok:true};
    }
    check(op==='pair'&&typeof fingerprint==='string'&&/^[0-9a-f]{64}$/.test(fingerprint),'配对信息无效');
    if(merchant!==undefined||account.startsWith('ad:')){
      check((account.startsWith('ad:')?merchant==='ad:'+merchantName:validAccount(merchant))&&[merchantName,accountName].every(s=>typeof s==='string'&&s.trim()&&s.length<=120),'商家或广告账户信息不完整');
      const known=db.prepare('SELECT merchant FROM desktop_merchants WHERE account=?').get(account);
      check(!known||known.merchant===merchant,'商家归属已变化，请先核对并撤销旧配对');
    }
    const expires=Date.now()+90*86400000;
    db.prepare('INSERT INTO desktop_links(account,fingerprint,expires) VALUES(?,?,?) ON CONFLICT(account) DO UPDATE SET fingerprint=excluded.fingerprint,expires=excluded.expires').run(account,fingerprint,expires);
    if(merchant)db.prepare('INSERT OR REPLACE INTO desktop_merchants VALUES(?,?,?,?)').run(account,merchant,merchantName,accountName);
    return {account,expires};
  }
  function owner(auth){
    const key=auth?.match(/^Bearer ([0-9a-f]{64})$/)?.[1];
    return key?db.prepare('SELECT account FROM desktop_links WHERE fingerprint=? AND expires>?').get(hash(key),Date.now())?.account:null;
  }
  const stamp=r=>digest([r.name,r.cents,r.impressions,r.clicks,r.conversions]);
  const own=db.prepare('INSERT OR REPLACE INTO desktop_rows(account,level,day,objectId,stamp) VALUES(?,?,?,?,?)');
  const previous=db.prepare("SELECT f.*,d.stamp FROM facts f LEFT JOIN desktop_rows d ON d.account=? AND d.level=f.level AND d.day=f.day AND d.objectId=f.objectId WHERE f.space='live' AND f.platform=? AND f.account=? AND f.level=? AND f.day BETWEEN ? AND ?");
  function receive(auth,data){
    const account=owner(auth),today=dayNow(),yesterday=shift(today,-1);
    check(account&&account===data?.account,'桌面授权与账户不一致');
    const ad=account.startsWith('ad:'),platform=ad?'ad':'local',raw=ad?account.slice(3):account;
    if(data.failure){
      const reasons={login:ad?'请重新登录巨量广告':'请重新登录本地推',report:'报表读取或汇总核对失败，请查看本机日志',history:'历史补采中断，已保留进度，下次继续',network:'上次连接工作台失败'};
      check(Object.hasOwn(reasons,data.failure)&&typeof data.failure==='string','未知日志类型');
      const cause=safeLabel(causes,data.reason);
      const message=cause&&data.failure==='report'?cause:reasons[data.failure]+(cause&&data.failure==='history'?' · '+cause:'');
      return {ok:true,...failure(auth,message,diagnostic(data.diagnostic,true))};
    }
    const tracked=data.historyVersion===1,backfill=data.backfill===true;
    check(data.historyVersion===undefined||tracked&&!ad,'此账户不支持历史补采');
    check(data.backfill===undefined||tracked&&backfill,'历史补采标记无效');
    const start=date(data.start),end=backfill?date(data.end):yesterday;
    check(data.today===today&&start<=end&&end<=yesterday,'请重新读取报表日期');
    const recheck=data.recheck!==undefined,supplement=data.supplement!==undefined;
    if(supplement){
      check(!recheck&&backfill&&tracked&&data.preview===undefined&&typeof data.empty==='boolean'&&start>=shift(today,-historyDays),'流水补采只接受有明确结果的历史日报');
    }else if(recheck){
      check(tracked&&backfill&&start===end&&data.preview===undefined&&data.empty===false&&Array.isArray(data.project)&&data.project.length>0,'复核只接受已核对的单日项目报表');
      check(data.project.length<=30000,'复核项目过多');
    }else if(backfill){
      const next=history(account,today).next;
      check(next&&start===next.start&&end===next.end&&data.preview===undefined,'历史进度已变化，请重新整理');
    }else{
      check(start>=shift(today,-30)&&(data.end===undefined||data.end===end),'请重新读取报表日期');
    }
    const {project,video}=data;
    check(Array.isArray(project)&&Array.isArray(video)&&project.length+video.length<=30000,'日报格式或规模不受支持');
    const empty=tracked&&data.empty===true;
    if(empty){
      check(!project.length&&!video.length&&data.metric===null&&!data.preview,'空报表不能包含明细或预览');
    }else{
      check(['线索留资数(计费时间)','转化数'].includes(data.metric),'转化口径无效');
      if(tracked)check(project.length||video.length||data.preview?.project||data.preview?.video,'报表尚未确认是否为空');
    }
    if(tracked&&data.merchant!==undefined){
      check(validAccount(data.merchant)&&[data.merchantName,data.accountName].every(v=>typeof v==='string'&&v.trim()&&v.length<=120),'商家或广告账户信息不完整');
      const known=db.prepare('SELECT merchant FROM desktop_merchants WHERE account=?').get(account);
      check(!known||known.merchant===data.merchant,'商家归属已变化，请先核对并撤销旧配对');
    }
    if(ad)check(data.metric==='转化数'&&start===end&&!video.length&&!data.preview?.video,'巨量广告仅接收昨日项目与今日项目预览');
    const unique=new Set(),rows=[],byLevel={};
    for(const [level,items] of [['plan',project],['material',video]]){
      if(ad&&level==='material')continue;
      const block=new Map();
      byLevel[level]=block;
      for(const v of items){
        check(v&&typeof v.objectId==='string'&&/^\d{1,25}$/.test(v.objectId)&&v.day>=start&&v.day<=end,'请核对对象 ID 和已结束日期');
        check(Number.isSafeInteger(v.cents)&&v.cents>=0,'报表金额错误');
        const key=level+'/'+v.day+'/'+v.objectId;
        check(!unique.has(key),'存在重复的投放明细');
        unique.add(key);
        const name=(typeof v.name==='string'?v.name.trim():'')||v.objectId;
        const row={platform,account:raw,level,day:v.day,objectId:v.objectId,name:(level==='plan'?'[项目] '+name:name).slice(0,140),
          cost:v.cents/100,impressions:v.impressions,clicks:v.clicks,conversions:v.conversions};
        const n=normalize(row);
        block.set(row.day+'/'+row.objectId,{row,stamp:stamp(n)});
      }
    }
    const snapshot={metric:data.metric};
    if(data.preview!==undefined){
      for(const level of ['project','video']){
        const item=data.preview?.[level];
        if(item===null){snapshot[level]=null;continue}
        snapshot[level]={};
        for(const k of ['cents','impressions','clicks','conversions']){
          check(Number.isSafeInteger(item?.[k])&&item[k]>=0,'今日汇总格式错误');
          snapshot[level][k]=item[k];
        }
      }
    }
    return write(()=>{
      if(recheck)detailSync.checkRecheck(account,data.recheck,start,project);
      if(supplement){
        const days=detailSync.supplement(account,data.supplement,start,end);
        for(const block of Object.values(byLevel))for(const [key,v] of block)if(!days.has(v.row.day))block.delete(key);
      }
      // Pairings created by pre-0.6.3 workbenches lack merchant labels.
      if(tracked&&data.merchant!==undefined)db.prepare('INSERT OR IGNORE INTO desktop_merchants VALUES(?,?,?,?)').run(account,data.merchant,data.merchantName,data.accountName);
      let skipped=0,conflicts=0;
      const details=diagnostic(data.diagnostic),changes=[];
      const diagnostics=details.length;
      function preserve(old,why){
        conflicts++;
        if(details.length<20)details.push(old.day+' · '+(old.level==='plan'?'项目':'视频')+' '+old.name.slice(0,60)+' ('+old.objectId+') · '+why);
      }
      for(const [level,block] of Object.entries(byLevel)){
        for(const old of previous.all(account,platform,raw,level,data.start,end)){
          const key=old.day+'/'+old.objectId,entry=block.get(key);
          // Wallet totals can include other delivery products. This pass is
          // insert-only and cannot resolve existing daily disagreements.
          if(supplement){
            if(entry){block.delete(key);skipped++}
            continue;
          }
          if(!entry){differences.observe(account,old,null);preserve(old,'本次报表未返回，保留原记录');continue}
          const current=stamp(old);
          const protectedRow=current!==old.stamp&&current!==entry.stamp;
          const proposed=protectedRow?normalize(entry.row):null;
          differences.observe(account,old,proposed,data.metric);
          if(current===entry.stamp){
            if(!recheck&&old.stamp===null)own.run(account,level,old.day,old.objectId,current);
            skipped++;block.delete(key);continue;
          }
          if(protectedRow){
            const n=proposed;
            const diff=Object.entries({name:'名称',cents:'消耗',impressions:'展示',clicks:'点击',conversions:'转化'}).filter(([key])=>old[key]!==n[key]).map(([,label])=>label);
            preserve(old,(old.stamp?'人工更正':'其他来源')+'，保留原'+diff.join('、'));
            block.delete(key);
          }else if(recheck&&level==='plan'&&changes.length<2&&old.conversions!==entry.row.conversions){
            changes.push('计划 '+old.objectId+' 转化 '+old.conversions+' → '+entry.row.conversions);
          }
        }
        for(const {row,stamp} of block.values()){
          rows.push(row);own.run(account,level,row.day,row.objectId,stamp);
        }
      }
      const {created,updated}=rows.length?ingest(rows,ad?'巨量广告助手 · 竞价项目 · 转化数':'本地推助手 · 项目与视频 · '+data.metric):{created:0,updated:0};
      if(tracked&&!ad)detailSync.reportFields(account,supplement?project.filter(p=>byLevel.plan.has(p.day+'/'+p.objectId)):project);
      let live='';
      if(data.preview!==undefined){
        if(snapshot.project||snapshot.video){
          db.prepare('INSERT OR REPLACE INTO desktop_preview VALUES(?,?,?,?)').run(account,today,new Date().toISOString(),JSON.stringify(snapshot));
          live=' · 今日预览已刷新';
        }else{
          db.prepare('DELETE FROM desktop_preview WHERE account=?').run(account);
          live=' · 报表暂无今日数据';
        }
      }
      // For ads the validated desktop daily batch covers exactly one closed day.
      // Persist it beyond the rolling 24 log entries (needed for calendar month reports).
      if((tracked||ad)&&!recheck&&!supplement)for(let d=start;d<=end;d=shift(d,1))mark.run(account,d);
      const result=empty?'暂无投放数据'+(conflicts?'，保留 '+conflicts+' 条旧记录':''):
        '新增 '+created+'，更新 '+updated+'，相同 '+skipped+'，保留 '+conflicts+' · '+data.metric+live;
      // A repair has its own receipt. Keep the most recent scheduled daily
      // result (including a failure) visible until a new recent run succeeds.
      if(recheck)return {...detailSync.finishRecheck(account,data.recheck,start,[result,...changes].join(' · ')),written:rows.length,created,updated,skipped,conflicts,details};
      if(supplement)return {...detailSync.supplement(account,data.supplement,start,end,result),written:rows.length,created,updated,skipped,conflicts,details};
      const status=(backfill?'历史补采 · ':'')+start+' 至 '+end+' · '+result;
      if(conflicts>details.length-diagnostics)details.push('另有 '+(conflicts-details.length+diagnostics)+' 条保留记录');
      return {ok:true,settingsQueue:true,...(tracked?{history:history(account,today)}:{}),written:rows.length,created,updated,skipped,conflicts,...log(account,status,details,!backfill)};
    });
  }
  function statistics({accounts,level,days}){
    check(Array.isArray(accounts)&&accounts.length>0&&accounts.every(validLink),'请勾选有效的广告账户');
    check(['plan','material'].includes(level)&&[0,1,7,30,90,365,historyDays].includes(days),'统计维度或日期范围无效');
    const ids=[...new Set(accounts)],today=dayNow(),start=shift(today,-days),end=days?shift(today,-1):today;
    const links=db.prepare(`SELECT account,merchant,merchantName,accountName FROM desktop_links
      LEFT JOIN desktop_merchants USING(account) WHERE account IN (SELECT value FROM json_each(?))
      ORDER BY merchantName,merchant,account`).all(JSON.stringify(ids));
    check(links.length===ids.length,'账户配对已变化，请刷新后重试');
    const facts=days?db.prepare(`SELECT CASE platform WHEN 'ad' THEN 'ad:'||account ELSE account END AS linkId,count(distinct day) AS covered,sum(cents) AS cents,
      sum(impressions) AS impressions,sum(clicks) AS clicks,sum(conversions) AS conversions
      FROM facts WHERE space='live' AND platform IN ('ad','local') AND level=? AND day BETWEEN ? AND ?
      AND linkId IN (SELECT value FROM json_each(?)) GROUP BY platform,account`).all(level,start,end,JSON.stringify(ids)):[];
    const index=new Map(facts.map(v=>[v.linkId,v]));
    const groups=new Map(),rows=[];
    for(const link of links){
      const snap=days?null:current(link.account);
      const data=days?index.get(link.account):snap?.[level==='plan'?'project':'video'];
      // A current preview is not evidence of the metric used by a historical import.
      const row={...link,stats:data?{...data,at:snap?.at,metric:snap?.metric??null}:null};
      rows.push(row);
      const key=link.merchant||'account-'+link.account;
      if(!groups.has(key))groups.set(key,{id:link.merchant,name:link.merchantName,rows:[]});
      groups.get(key).rows.push(row);
    }
    function total(rows){
      const valid=rows.filter(r=>r.stats);
      if(!valid.length)return null;
      function sum(list,k){
        const n=list.reduce((v,r)=>v+r.stats[k],0);
        check(Number.isSafeInteger(n),'统计值过大，请缩小范围');
        return n;
      }
      const traffic=list=>({count:list.length,cents:sum(list,'cents'),impressions:sum(list,'impressions'),clicks:sum(list,'clicks')});
      // Equal metric names do not imply equal attribution across platforms. Two
      // historical accounts without recorded metric names aren't a common basis.
      const basis=r=>[r.account.startsWith('ad:')?'ad':'local',r.stats.metric];
      const byBasis=Array.from(Map.groupBy(valid,r=>JSON.stringify(basis(r))).values(),list=>{
        const [platform,metric]=basis(list[0]);
        return {platform,metric,...traffic(list),conversions:metric!==null||list.length===1?sum(list,'conversions'):null};
      });
      const only=byBasis.length===1?byBasis[0]:null;
      return {...traffic(valid),metric:only?.metric??null,conversions:only?.conversions??null,byBasis};
    }
    return {start,end,days,level,total:total(rows),groups:[...groups.values()].map(g=>({...g,total:total(g.rows)}))};
  }
  return {list,link,owner,receive,failure,statistics,saveLogin,syncLogin,differences};
}
