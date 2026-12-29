import {AsyncLocalStorage} from 'node:async_hooks';
import {check} from './domain.mjs';

// A subject is a reporting filter, not a permission boundary. Keep the selection
// local to one HTTP/MCP call, including its nested comparisons and exports.
const selections=new AsyncLocalStorage();
export const selected=()=>selections.getStore();
const key=({platform,account})=>platform+'/'+account;
export const visible=row=>!selected()||selected().keys.has(key(row));
export const visibleKey=value=>{
  const [platform,account]=value.split('/');
  return visible({platform,account});
};
export function visibleQuery(q){
  if(!selected())return true;
  if(q.subject&&q.subject!==selected().id)return false;
  return q.account?visible(q):q.subject===selected().id;
}
export const ideaClause=()=>selected()?' AND visible_idea(payload)':'';
export function filterAccounts(clauses,args){
  if(!selected())return;
  clauses.push("(platform,account) IN (SELECT value->>0,value->>1 FROM json_each(?))");
  args.push(selected().pairs);
}
export function subjectStore(db){
  // Local Ads supplies a merchant ID. Ads supplies a verified legal name,
  // namespaced with ad:. Neither the display name nor account digits alone
  // are suitable joins between the two platforms.
  const linked=db.prepare(`SELECT CASE WHEN d.account LIKE 'ad:%' THEN 'ad' ELSE 'local' END platform,
    CASE WHEN d.account LIKE 'ad:%' THEN substr(d.account,4) ELSE d.account END account,
    merchant,merchantName,accountName FROM desktop_links d LEFT JOIN desktop_merchants USING(account)
    ORDER BY merchantName,merchant,d.account`);
  const other=db.prepare(`SELECT platform,account FROM facts WHERE space='live'
    UNION SELECT platform,account FROM ad_accounts UNION SELECT platform,account FROM schedules
    UNION SELECT platform,account FROM ad_sync_status`);
  function directory(only){
    const groups=new Map(),seen=new Set();
    function add({platform,account,merchant,merchantName,accountName}){
      const id=merchant||'unassigned';
      if(only&&only!==id)return;
      if(!groups.has(id))groups.set(id,{id,name:merchantName||'未标注主体',accounts:[]});
      groups.get(id).accounts.push({platform,account,...accountName?{name:accountName}:{}});
    }
    for(const row of linked.all()){seen.add(key(row));add(row)}
    if(!only||only==='unassigned')for(const row of other.all())if(!seen.has(key(row)))add(row);
    return [...groups.values()].sort((a,b)=>Number(a.id==='unassigned')-Number(b.id==='unassigned')||
      a.name.localeCompare(b.name,'zh')||a.id.localeCompare(b.id));
  }
  function scoped(id,fn,historical=false){
    if(!id||id===selected()?.id)return fn();
    const entry=directory(id)[0];
    // A revoked pairing may still have advice. Show that advice as stale
    // against an empty selection, never against all remaining accounts.
    check(entry||historical,'主体已变化，请刷新后重新选择');
    const accounts=entry?.accounts||[];
    const keys=new Set(accounts.map(key));
    const pairs=JSON.stringify(accounts.map(a=>[a.platform,a.account]));
    return selections.run({id,keys,pairs},fn);
  }
  db.function('visible_idea',payload=>Number(visibleQuery(JSON.parse(payload).query)));
  db.function('visible_account',(platform,account)=>Number(visible({platform,account})));
  return {scoped,subjects:()=>directory(selected()?.id)};
}
