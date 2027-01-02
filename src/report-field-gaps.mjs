// Dated report dimensions and current management settings are separate sources.
// A single verified date is never proof that a plan's other dates have columns.
import {check,dayNow,shift} from './domain.mjs';

const kind='reportFields',missing=new Set(['rowMissing','columnsMissing']);
const delay=n=>Math.min(1440,5*3**Math.min(n-1,6))*60000;
export function reportFieldGaps(db,delivery){
  const source=`WITH dates AS (
    SELECT f.day,f.objectId plan,r.day IS NOT NULL present,
      f.cents||'/'||f.impressions||'/'||f.clicks||'/'||f.conversions basis,
      s.stamp prior,s.reason,s.due,s.attempt
    FROM facts f LEFT JOIN plan_report_fields r ON r.platform=f.platform AND r.account=f.account AND r.planId=f.objectId AND r.day=f.day
    LEFT JOIN detail_state s ON s.owner=? AND s.kind='reportFields' AND s.day=f.day AND s.plan=f.objectId
    WHERE f.space='live' AND f.level='plan' AND f.platform=? AND f.account=? AND f.day BETWEEN ? AND ?
      AND length(f.objectId) BETWEEN 5 AND 25 AND substr(f.objectId,1,1) BETWEEN '1' AND '9' AND f.objectId NOT GLOB '*[^0-9]*'
  )`;
  const terminal="(prior=basis AND attempt=0 AND reason IN ('rowMissing','columnsMissing'))";
  const query=(old)=>db.prepare(source+`SELECT day,plan,basis stamp,CASE WHEN prior=basis THEN attempt ELSE 0 END attempt
    FROM dates WHERE NOT present AND NOT coalesce(${terminal},0) AND (coalesce(prior,'')!=basis OR due<=?)
    ORDER BY CASE WHEN prior=basis AND attempt>0 AND due=0 THEN 0 ELSE 1 END,
      CASE WHEN prior=basis AND attempt>0 AND due=0 THEN day END DESC,
      ${old?'day ASC':"CASE WHEN coalesce(prior,'')!=basis THEN 0 ELSE 1 END,day DESC"},plan LIMIT 64`);
  const recent=query(false),oldest=query(true);
  const turn=db.prepare("SELECT stamp FROM detail_state WHERE owner=? AND kind='reportFieldsTurn' AND day='' AND plan=''");
  const counts=db.prepare(source+`SELECT count(*) total,count(*) FILTER (WHERE present) present,
    count(*) FILTER(WHERE NOT present AND ${terminal}) unavailable FROM dates`);
  const present=db.prepare('SELECT 1 FROM plan_report_fields WHERE platform=? AND account=? AND day=? AND planId=?');
  const fact=db.prepare("SELECT cents||'/'||impressions||'/'||clicks||'/'||conversions stamp FROM facts WHERE space='live' AND level='plan' AND platform=? AND account=? AND day=? AND objectId=?");
  const state=db.prepare("SELECT attempt,reason,stamp FROM detail_state WHERE owner=? AND kind='reportFields' AND day=? AND plan=?");
  const save=db.prepare('INSERT OR REPLACE INTO detail_state VALUES(?,?,?,?,?,?,?,?)');
  const clear=db.prepare("DELETE FROM detail_state WHERE owner=? AND kind='reportFields' AND day=? AND plan=?");
  const ids=owner=>owner.startsWith('ad:')?['ad',owner.slice(3)]:['local',owner];
  const args=owner=>[owner,...ids(owner),shift(dayNow(),owner.startsWith('ad:')?-3651:-749),shift(dayNow(),-1)];
  function next(owner){
    const old=turn.get(owner)?.stamp==='oldest';
    const rows=(old?oldest:recent).all(...args(owner),Date.now());
    if(!rows.length)return [];
    const day=rows[0].day,single=rows[0].attempt>0;
    const start=old||single?day:shift(day,-6),end=!old||single?day:shift(day,6);
    // An independent second observation is a single-day read; never confirm a
    // temporarily missing partition solely by repeating the same multi-day view.
    return rows.filter(r=>r.day<=end&&r.day>=start&&(single?r.attempt>0:!r.attempt))
      .sort((a,b)=>a.day.localeCompare(b.day)||a.plan.localeCompare(b.plan));
  }
  // Alternate on a completed/failed ticket, not merely on polling: fresh data
  // cannot continually starve the oldest recoverable historical date.
  function advance(owner){save.run(owner,'reportFieldsTurn','','',turn.get(owner)?.stamp==='oldest'?'recent':'oldest',0,0,'')}
  function put(owner,r,reason,observed){
    const prev=state.get(owner,r.day,r.plan);
    const confirm=observed&&prev?.stamp===r.stamp&&prev.reason===reason&&prev.attempt>0;
    const n=confirm?0:(prev?.stamp===r.stamp?prev.attempt:0)+1;
    save.run(owner,kind,r.day,r.plan,r.stamp,n,n?Date.now()+delay(n):0,reason);
    return confirm;
  }
  function commit(owner,spec,v){
    const [platform,account]=ids(owner);
    check(v?.verified===true&&v.kind===kind&&v.platform===platform&&v.account===account&&v.start===spec.start&&v.end===spec.end
      &&Array.isArray(v.rows)&&v.rows.length<=spec.items.length,'历史项目字段来源或范围不符');
    const key=(day,id)=>day+'/'+id,want=new Set(spec.items.map(r=>key(r.day,r.plan))),got=new Map();
    for(const row of v.rows){
      const k=key(row?.day,row?.objectId);
      check(want.has(k)&&!got.has(k)&&row?.reportFields!==null,'历史字段日期或计划不符或重复');got.set(k,row);
    }
    const fresh=[];let unavailable=0,retry=0,kept=0;
    for(const r of spec.items){
      if(present.get(platform,account,r.day,r.plan)){kept++;continue}
      check(fact.get(platform,account,r.day,r.plan)?.stamp===r.stamp,'补采期间日报已变化，请重新领取');
      const row=got.get(key(r.day,r.plan));
      if(row?.reportFields!==undefined){
        fresh.push(row);clear.run(owner,r.day,r.plan);continue;
      }
      // These statuses are not zero amounts, successful settings or proof
      // that the platform has no historical data. Network errors never count.
      const reason=row?'columnsMissing':'rowMissing';
      if(put(owner,r,reason,true))unavailable++;else retry++;
    }
    const added=delivery.reportFields(owner,fresh);advance(owner);
    return ' · 新增 '+added+' 份，保留 '+kept+' 份，待单日复核 '+retry+' 份，两次未披露 '+unavailable+' 份';
  }
  return {next,status:owner=>counts.get(...args(owner)),commit,
    confirmedAbsent(owner,day,plan,prior){return prior?.attempt===0&&missing.has(prior.reason)&&fact.get(...ids(owner),day,plan)?.stamp===prior.stamp},
    fail(owner,spec,reason){for(const r of spec.items)put(owner,r,missing.has(reason)?'report':reason,false);advance(owner)}};
}
