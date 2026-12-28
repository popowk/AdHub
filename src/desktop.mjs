import {createHash} from 'node:crypto';
import {check,dayNow,shift,date,normalize,digest} from './domain.mjs';

const validAccount=id=>typeof id==='string'&&/^[1-9]\d{4,24}$/.test(id);
const hash=key=>createHash('sha256').update(key).digest('hex');
export function desktopStore(db,{write,ingest}){
  db.exec('CREATE TABLE IF NOT EXISTS desktop_links(account TEXT PRIMARY KEY, fingerprint TEXT UNIQUE, expires INTEGER, last TEXT, status TEXT) STRICT');
  db.exec('CREATE TABLE IF NOT EXISTS desktop_rows(account TEXT,level TEXT,day TEXT,objectId TEXT,stamp TEXT,PRIMARY KEY(account,level,day,objectId)) STRICT');
  const list=()=>db.prepare('SELECT account,expires,last,status FROM desktop_links ORDER BY account').all();
  function link({account,fingerprint,op}){
    check(validAccount(account),'本地推账户 ID 无效');
    if(op==='revoke'){
      db.prepare('DELETE FROM desktop_links WHERE account=?').run(account);
      return {ok:true};
    }
    check(op==='pair'&&typeof fingerprint==='string'&&/^[0-9a-f]{64}$/.test(fingerprint),'配对信息无效');
    const expires=Date.now()+90*86400000;
    db.prepare('INSERT INTO desktop_links(account,fingerprint,expires) VALUES(?,?,?) ON CONFLICT(account) DO UPDATE SET fingerprint=excluded.fingerprint,expires=excluded.expires').run(account,fingerprint,expires);
    return {account,expires};
  }
  function owner(auth){
    const key=auth?.match(/^Bearer ([0-9a-f]{64})$/)?.[1];
    return key?db.prepare('SELECT account FROM desktop_links WHERE fingerprint=? AND expires>?').get(hash(key),Date.now())?.account:null;
  }
  const stamp=r=>digest([r.name,r.cents,r.impressions,r.clicks,r.conversions]);
  const own=db.prepare('INSERT OR REPLACE INTO desktop_rows(account,level,day,objectId,stamp) VALUES(?,?,?,?,?)');
  const previous=db.prepare("SELECT f.*,d.stamp FROM facts f LEFT JOIN desktop_rows d USING(account,level,day,objectId) WHERE f.space='live' AND f.platform='local' AND f.account=? AND f.level=? AND f.day BETWEEN ? AND ?");
  function receive(auth,data){
    const account=owner(auth),today=dayNow(),end=shift(today,-1);
    check(account&&account===data?.account,'桌面授权与账户不一致');
    check(data.today===today&&date(data.start)>=shift(today,-30)&&data.start<=end,'请重新读取报表日期');
    check(['线索留资数(计费时间)','转化数'].includes(data.metric),'转化口径无效');
    const {project,video}=data;
    check(Array.isArray(project)&&Array.isArray(video)&&project.length+video.length<=30000,'日报格式或规模不受支持');
    const unique=new Set(),rows=[],byLevel={};
    for(const [level,items] of [['plan',project],['material',video]]){
      const block=new Map();
      byLevel[level]=block;
      for(const v of items){
        check(v&&typeof v.objectId==='string'&&/^\d{1,25}$/.test(v.objectId)&&v.day>=data.start&&v.day<today,'请核对对象 ID 和已结束日期');
        check(Number.isSafeInteger(v.cents)&&v.cents>=0,'报表金额错误');
        const key=level+'/'+v.day+'/'+v.objectId;
        check(!unique.has(key),'存在重复的投放明细');
        unique.add(key);
        const name=(typeof v.name==='string'?v.name.trim():'')||v.objectId;
        const row={platform:'local',account,level,day:v.day,objectId:v.objectId,name:(level==='plan'?'[项目] '+name:name).slice(0,140),
          cost:v.cents/100,impressions:v.impressions,clicks:v.clicks,conversions:v.conversions};
        const n=normalize(row);
        block.set(row.day+'/'+row.objectId,{row,stamp:stamp(n)});
      }
    }
    return write(()=>{
      for(const [level,block] of Object.entries(byLevel)){
        for(const old of previous.all(account,level,data.start,end)){
          const key=old.day+'/'+old.objectId,entry=block.get(key);
          check(entry,'已有数据与本次报表覆盖范围冲突，已停止写入');
          const current=stamp(old);
          if(current===entry.stamp){block.delete(key);continue}
          check(current===old.stamp,'发现别的来源或人工更正，已保留原数据');
        }
        for(const {row,stamp} of block.values()){
          rows.push(row);own.run(account,level,row.day,row.objectId,stamp);
        }
      }
      if(rows.length)ingest(rows,'本地推助手 · 项目与视频 · '+data.metric);
      const status=data.start+' 至 '+end+' · 项目 '+project.length+' 行，视频 '+video.length+' 行 · 写入 '+rows.length+' 行 · '+data.metric;
      db.prepare('UPDATE desktop_links SET last=?,status=? WHERE account=?').run(new Date().toISOString(),status,account);
      return {ok:true,written:rows.length,status};
    });
  }
  return {list,link,owner,receive};
}
