import {randomUUID} from 'node:crypto';
import {check,num,pick} from './domain.mjs';
import {visible} from './subjects.mjs';

const fields=['cents','impressions','clicks','conversions'];
const labels=['消耗（分）','展示','点击','转化'];
const values=row=>Object.fromEntries(fields.map(key=>[key,row[key]]));

// Only a verified daily report can supply a proposed correction. Hourly and
// filtered material totals are evidence of a mismatch, never a replacement.
export function dailyDifferences(db,{write,ingest,detailSync}){
  db.exec(`CREATE TABLE IF NOT EXISTS desktop_differences(
    owner TEXT,level TEXT,day TEXT,objectId TEXT,revision TEXT UNIQUE NOT NULL,
    original TEXT NOT NULL,proposed TEXT NOT NULL,metric TEXT NOT NULL,
    at TEXT NOT NULL,kept INTEGER NOT NULL,manual INTEGER NOT NULL,
    PRIMARY KEY(owner,level,day,objectId)) STRICT;
    CREATE INDEX IF NOT EXISTS desktop_difference_list ON desktop_differences(owner,kept,day DESC);
    CREATE TRIGGER IF NOT EXISTS expire_daily_difference AFTER UPDATE OF name,cents,impressions,clicks,conversions ON facts
    WHEN OLD.space='live' AND (OLD.name<>NEW.name OR OLD.cents<>NEW.cents OR OLD.impressions<>NEW.impressions OR
      OLD.clicks<>NEW.clicks OR OLD.conversions<>NEW.conversions)
    BEGIN
      DELETE FROM desktop_differences WHERE owner=CASE OLD.platform WHEN 'ad' THEN 'ad:' ELSE '' END||OLD.account
        AND level=OLD.level AND day=OLD.day AND objectId=OLD.objectId;
    END;
    CREATE TRIGGER IF NOT EXISTS remove_daily_difference AFTER DELETE ON facts WHEN OLD.space='live'
    BEGIN
      DELETE FROM desktop_differences WHERE owner=CASE OLD.platform WHEN 'ad' THEN 'ad:' ELSE '' END||OLD.account
        AND level=OLD.level AND day=OLD.day AND objectId=OLD.objectId;
    END;`);
  const unlink=db.prepare('DELETE FROM desktop_differences WHERE owner=?');
  const clear=db.prepare('DELETE FROM desktop_differences WHERE owner=? AND level=? AND day=? AND objectId=?');
  const save=db.prepare(`INSERT INTO desktop_differences VALUES(?,?,?,?,?,?,?,?,?,0,?)
    ON CONFLICT(owner,level,day,objectId) DO UPDATE SET
      at=excluded.at,revision=excluded.revision,original=excluded.original,proposed=excluded.proposed,
      metric=excluded.metric,kept=0,manual=excluded.manual
    WHERE original<>excluded.original OR proposed<>excluded.proposed OR metric<>excluded.metric OR manual<>excluded.manual`);
  function observe(owner,old,incoming,metric){
    const key=[owner,old.level,old.day,old.objectId];
    if(!incoming||fields.every(k=>old[k]===incoming[k])){clear.run(...key);return}
    save.run(...key,randomUUID(),JSON.stringify(values(old)),JSON.stringify(values(incoming)),metric,
      new Date().toISOString(),Number(!!old.stamp));
  }
  const counts=db.prepare('SELECT count(*) total,COALESCE(sum(kept),0) kept FROM desktop_differences WHERE owner=?');
  const paired=db.prepare('SELECT 1 FROM desktop_links WHERE account=?');
  function scope(owner){
    check(typeof owner==='string'&&paired.get(owner),'请先配对账户');
    const ad=owner.startsWith('ad:');
    const ids={platform:ad?'ad':'local',account:ad?owner.slice(3):owner};
    check(visible(ids),'账户不属于当前主体');
    return ids;
  }
  const page=db.prepare(`SELECT d.revision,d.level,d.day,d.objectId,d.metric,d.at,d.kept,d.manual,d.original,d.proposed,f.name
      FROM desktop_differences d JOIN facts f ON f.space='live' AND f.platform=? AND f.account=?
        AND f.level=d.level AND f.day=d.day AND f.objectId=d.objectId
      WHERE d.owner=? AND d.kept=? ORDER BY d.day DESC,d.level DESC,d.objectId LIMIT 10 OFFSET ?`);
  function list({account:owner,offset=0,tab='pending'}){
    const {platform,account}=scope(owner);
    const kept=Number(pick(tab,['pending','kept'],'差异状态')==='kept');
    return {...counts.get(owner),rows:page.all(platform,account,owner,kept,num(offset,'起始行')).map(r=>({
      ...r,original:JSON.parse(r.original),proposed:JSON.parse(r.proposed)
    }))};
  }
  const find=db.prepare('SELECT * FROM desktop_differences WHERE owner=? AND revision=?');
  const fact=db.prepare("SELECT * FROM facts WHERE space='live' AND platform=? AND account=? AND level=? AND day=? AND objectId=?");
  function decide({account:owner,revision,decision}){
    return write(()=>{
      const {platform,account}=scope(owner);
      pick(decision,['platform','keep','resume'],'处理方式');
      const item=typeof revision==='string'&&find.get(owner,revision);
      check(item&&!!item.kept===(decision==='resume'),'差异已变化，请刷新后重新核对');
      const {level,day,objectId}=item,old=fact.get(platform,account,level,day,objectId);
      check(old&&JSON.stringify(values(old))===item.original,'日报已变化，请刷新后重新核对');
      const next=JSON.parse(item.proposed);
      if(decision==='platform'){
        ingest([{platform,account,level,day,objectId,name:old.name,cost:next.cents/100,
          impressions:next.impressions,clicks:next.clicks,conversions:next.conversions}],'网页确认平台日报 · '+item.metric);
        // A one-time correction does not grant the runner ownership of this row.
        db.prepare("INSERT OR REPLACE INTO desktop_rows VALUES(?,?,?,?,'protected')").run(owner,level,day,objectId);
      }else{
        db.prepare('UPDATE desktop_differences SET kept=?,revision=? WHERE revision=?').run(Number(decision==='keep'),randomUUID(),revision);
      }
      const action={platform:'已采用平台日报',keep:'已保留工作台日报',resume:'已恢复核对'}[decision];
      const diff=fields.flatMap((key,i)=>old[key]===next[key]?[]:[labels[i]+' '+old[key]+' → '+next[key]]);
      return detailSync.reviewed(owner,level,day,objectId,decision,action+' · '+day+' · '+
        (level==='plan'?'计划 ':'视频 ')+objectId+' · 工作台与平台对比 '+diff.join('、'));
    });
  }
  return {observe,list,decide,summary:owner=>counts.get(owner),remove:owner=>unlink.run(owner)};
}
