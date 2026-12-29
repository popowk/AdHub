import {createHash} from 'node:crypto';
import {check,dayNow,shift,date,normalize,digest} from './domain.mjs';

const validAccount=id=>typeof id==='string'&&/^[1-9]\d{4,24}$/.test(id);
const hash=key=>createHash('sha256').update(key).digest('hex');
const validLink=id=>validAccount(id)||typeof id==='string'&&/^ad:[1-9]\d{4,24}$/.test(id);
export function desktopStore(db,{write,ingest}){
  db.exec('CREATE TABLE IF NOT EXISTS desktop_links(account TEXT PRIMARY KEY, fingerprint TEXT UNIQUE, expires INTEGER, last TEXT, status TEXT) STRICT');
  db.exec('CREATE TABLE IF NOT EXISTS desktop_rows(account TEXT,level TEXT,day TEXT,objectId TEXT,stamp TEXT,PRIMARY KEY(account,level,day,objectId)) STRICT');
  db.exec('CREATE TABLE IF NOT EXISTS desktop_logs(id INTEGER PRIMARY KEY,account TEXT,at TEXT,status TEXT,details TEXT) STRICT; CREATE INDEX IF NOT EXISTS desktop_recent ON desktop_logs(account,id)');
  db.exec('CREATE TABLE IF NOT EXISTS desktop_merchants(account TEXT PRIMARY KEY,merchant TEXT,merchantName TEXT,accountName TEXT) STRICT');
  db.exec('CREATE TABLE IF NOT EXISTS desktop_preview(account TEXT PRIMARY KEY,day TEXT,at TEXT,data TEXT) STRICT');
  const preview=db.prepare('SELECT at,data FROM desktop_preview WHERE account=? AND day=?');
  function current(account){
    const r=preview.get(account,dayNow());
    return r?{at:r.at,...JSON.parse(r.data)}:null;
  }
  const recent=db.prepare('SELECT at,status,details FROM desktop_logs WHERE account=? ORDER BY id DESC LIMIT 12');
  const list=()=>db.prepare('SELECT account,expires,last,status,merchant,merchantName,accountName FROM desktop_links LEFT JOIN desktop_merchants USING(account) ORDER BY merchantName,merchant,account').all().map(t=>({...t,preview:current(t.account),logs:recent.all(t.account).map(x=>({...x,details:JSON.parse(x.details)}))}));
  function log(account,status,details=[]){
    const at=new Date().toISOString();
    db.prepare('INSERT INTO desktop_logs(account,at,status,details) VALUES(?,?,?,?)').run(account,at,status,JSON.stringify(details));
    db.prepare('DELETE FROM desktop_logs WHERE account=? AND id NOT IN (SELECT id FROM desktop_logs WHERE account=? ORDER BY id DESC LIMIT 12)').run(account,account);
    db.prepare('UPDATE desktop_links SET last=?,status=? WHERE account=?').run(at,status,account);
    return {at,status,details};
  }
  function failure(auth,message){
    const account=owner(auth);
    if(account)return log(account,'同步失败 · '+message.slice(0,160));
  }
  function link({account,fingerprint,op,merchant,merchantName,accountName}){
    check(validLink(account),'投放账户 ID 无效');
    if(op==='revoke'){
      db.prepare('DELETE FROM desktop_logs WHERE account=?').run(account);
      db.prepare('DELETE FROM desktop_preview WHERE account=?').run(account);
      db.prepare('DELETE FROM desktop_merchants WHERE account=?').run(account);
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
    const account=owner(auth),today=dayNow(),end=shift(today,-1);
    check(account&&account===data?.account,'桌面授权与账户不一致');
    const ad=account.startsWith('ad:'),platform=ad?'ad':'local',raw=ad?account.slice(3):account;
    if(data.failure){
      const reasons={login:ad?'请重新登录巨量广告':'请重新登录本地推',report:'报表读取或汇总核对失败，请查看本机日志',network:'上次连接工作台失败'};
      check(Object.hasOwn(reasons,data.failure)&&typeof data.failure==='string','未知日志类型');
      return {ok:true,...failure(auth,reasons[data.failure])};
    }
    check(data.today===today&&date(data.start)>=shift(today,-30)&&data.start<=end,'请重新读取报表日期');
    check(['线索留资数(计费时间)','转化数'].includes(data.metric),'转化口径无效');
    const {project,video}=data;
    check(Array.isArray(project)&&Array.isArray(video)&&project.length+video.length<=30000,'日报格式或规模不受支持');
    if(ad)check(data.metric==='转化数'&&data.start===end&&!video.length&&!data.preview?.video,'巨量广告仅接收昨日项目与今日项目预览');
    const unique=new Set(),rows=[],byLevel={};
    for(const [level,items] of [['plan',project],['material',video]]){
      if(ad&&level==='material')continue;
      const block=new Map();
      byLevel[level]=block;
      for(const v of items){
        check(v&&typeof v.objectId==='string'&&/^\d{1,25}$/.test(v.objectId)&&v.day>=data.start&&v.day<today,'请核对对象 ID 和已结束日期');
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
      let skipped=0,conflicts=0;
      const details=[];
      function preserve(old,why){
        conflicts++;
        if(details.length<20)details.push(old.day+' · '+(old.level==='plan'?'项目':'视频')+' '+old.name.slice(0,60)+' ('+old.objectId+') · '+why);
      }
      for(const [level,block] of Object.entries(byLevel)){
        for(const old of previous.all(account,platform,raw,level,data.start,end)){
          const key=old.day+'/'+old.objectId,entry=block.get(key);
          if(!entry){preserve(old,'本次报表未返回，保留原记录');continue}
          const current=stamp(old);
          if(current===entry.stamp){
            if(old.stamp===null)own.run(account,level,old.day,old.objectId,current);
            skipped++;block.delete(key);continue;
          }
          if(current!==old.stamp){
            const n=normalize(entry.row);
            const diff=Object.entries({name:'名称',cents:'消耗',impressions:'展示',clicks:'点击',conversions:'转化'}).filter(([key])=>old[key]!==n[key]).map(([,label])=>label);
            preserve(old,(old.stamp?'人工更正':'其他来源')+'，保留原'+diff.join('、'));
            block.delete(key);
          }
        }
        for(const {row,stamp} of block.values()){
          rows.push(row);own.run(account,level,row.day,row.objectId,stamp);
        }
      }
      const {created,updated}=rows.length?ingest(rows,ad?'巨量广告助手 · 竞价项目 · 转化数':'本地推助手 · 项目与视频 · '+data.metric):{created:0,updated:0};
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
      const status=data.start+' 至 '+end+' · 新增 '+created+'，更新 '+updated+'，相同 '+skipped+'，保留 '+conflicts+' · '+data.metric+live;
      if(conflicts>details.length)details.push('另有 '+(conflicts-details.length)+' 条保留记录');
      return {ok:true,written:rows.length,created,updated,skipped,conflicts,...log(account,status,details)};
    });
  }
  function statistics({accounts,level,days}){
    check(Array.isArray(accounts)&&accounts.length>0&&accounts.every(validLink),'请勾选有效的广告账户');
    check(['plan','material'].includes(level)&&[0,1,7,30].includes(days),'统计维度或日期范围无效');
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
      const row={...link,stats:data?{...data,at:snap?.at,metric:snap?.metric}:null};
      rows.push(row);
      const key=link.merchant||'account-'+link.account;
      if(!groups.has(key))groups.set(key,{id:link.merchant,name:link.merchantName,rows:[]});
      groups.get(key).rows.push(row);
    }
    function total(rows){
      const valid=rows.map(r=>r.stats).filter(Boolean);
      if(!valid.length)return null;
      const sum={count:valid.length};
      for(const k of ['cents','impressions','clicks','conversions']){
        sum[k]=valid.reduce((a,r)=>a+r[k],0);
        check(Number.isSafeInteger(sum[k]),'统计值过大，请缩小范围');
      }
      if(new Set(valid.map(r=>r.metric)).size>1)sum.conversions=null;
      return sum;
    }
    return {start,end,days,level,total:total(rows),groups:[...groups.values()].map(g=>({...g,total:total(g.rows)}))};
  }
  return {list,link,owner,receive,failure,statistics};
}
