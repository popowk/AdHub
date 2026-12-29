import {ideaClause} from './subjects.mjs';
import { dayNow,resolveQuery,span } from './domain.mjs';

// Another account's report on the same day cannot fill a gap in this one.
function coverageReason(view,rows,today){
  const {query,totals,previous,freshness}=view;
  if(freshness?.blocked||freshness?.previousBlocked)return '本期或上期的日报同步未完成，请在账户管理中核对';
  if(query?.end>=today)return '本期尚未结束，请选择截至昨天或更早的日期';
  if(!totals?.rowCount)return '本期暂无投放记录';
  if(!previous?.rowCount)return '上期暂无投放记录';
  if(!query||!rows?.length||rows.length!==totals.rowCount+previous.rowCount)return '两期的投放记录不完整';
  const days=span(query.start,query.end),accounts=new Map();
  for(const {platform,account,day} of rows){
    const key=platform+'/'+account;
    if(!accounts.has(key))accounts.set(key,{current:new Set(),prior:new Set()});
    const dates=accounts.get(key);
    (day<query.start?dates.prior:dates.current).add(day);
  }
  for(const {current,prior} of accounts.values()){
    if(!current.size||!prior.size)return '两期的平台或账户范围不同，请选择同一账户';
    if(current.size!==days||prior.size!==days)return '部分账户缺少日报，请补齐两期的每日记录';
  }
  return null;
}

export function comparisonStatus(view,rows,today=dayNow()){
  const reason=coverageReason(view,rows,today);
  const {totals:t,previous:b}=view;
  const projectReason=reason||(
    !t.crmComplete||!b.crmComplete?'本期或上期的回访记录未填齐':
    t.pending||b.pending?'本期或上期仍有线索待核实':
    !t.qualified||!b.qualified?'本期或上期没有有效项目':
    t.projectCost==null||b.projectCost==null?'项目成本数据不完整':
    b.projectCost===0?'上期有效项目成本为零':null);
  return {comparable:!reason,projectComparable:!projectReason,reason,projectReason};
}

export function pendingIdeas(db,q){
  // A target may narrow a cross-platform review to one account. Trailing slashes
  // distinguish IDs such as 12 and 123, without treating underscores as wildcards.
  const prefix=q.platform==='all'?'':[q.platform,q.account,q.objectId].filter(Boolean).join('/')+'/';
  const rows=db.prepare(`WITH pending AS (
    SELECT id,json_extract(payload,'$.title') title,json_extract(payload,'$.priority') priority,
      json_extract(payload,'$.targetName') targetName,json_extract(payload,'$.target') target,
      json_extract(payload,'$.query') scope
    FROM ideas WHERE space=? AND status='new'${ideaClause()}
  )
  SELECT * FROM pending
    WHERE json_extract(scope,'$.level')=?
      AND json_extract(scope,'$.start')<=? AND json_extract(scope,'$.end')>=?
      AND instr(coalesce(target,json_extract(scope,'$.platform')||'/'||
        coalesce(json_extract(scope,'$.account'),'')||'/'||coalesce(json_extract(scope,'$.objectId'),''))||'/',?)=1
    ORDER BY id DESC LIMIT 3`).all(q.space,q.level,q.end,q.start,prefix);
  return rows.map(({scope,...idea})=>({...idea,query:resolveQuery(JSON.parse(scope))}));
}
