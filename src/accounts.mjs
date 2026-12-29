import {visible} from './subjects.mjs';
import {check,dayNow,ident,levels,pick,platforms,windowDays,word} from './domain.mjs';
import {axes} from './analysis.mjs';

const key=r=>r.platform+'/'+r.account;
const label=(v,max)=>v==null||v===''?'':word(v,max,'账户信息');
function selection(list,choices,name){
  check(Array.isArray(list)&&new Set(list).size===list.length,name+'重复或格式不正确');
  return list.map(x=>pick(x,choices,name));
}
function selected(input){
  check(Array.isArray(input)&&input.length&&input.length<=30,'每次可选 1 至 30 个账户');
  const items=input.map(r=>({platform:pick(r?.platform,platforms,'平台'),account:ident(r.account)}));
  check(new Set(items.map(key)).size===items.length,'请勿重复选择账户');
  return items;
}
export function accountStore(db,{write,catalog,jobs}){
  db.exec(`CREATE TABLE IF NOT EXISTS ad_accounts(
    platform TEXT NOT NULL,account TEXT NOT NULL,alias TEXT NOT NULL,team TEXT NOT NULL,
    dimensions TEXT NOT NULL,PRIMARY KEY(platform,account)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ad_sync_status(
    platform TEXT NOT NULL,account TEXT NOT NULL,level TEXT NOT NULL,start TEXT NOT NULL,end TEXT NOT NULL,
    status TEXT NOT NULL,message TEXT NOT NULL,finished INTEGER NOT NULL,PRIMARY KEY(platform,account,level)
  ) STRICT;`);
  const get=db.prepare('SELECT * FROM ad_accounts WHERE platform=? AND account=?');
  function find(platform,account){
    const r=get.get(platform,account);
    return r?{...r,dimensions:JSON.parse(r.dimensions)}:{platform,account,alias:'',team:'',dimensions:[]};
  }
  function list(){
    const all=new Map();
    function group(r){
      if(!all.has(key(r)))all.set(key(r),{...find(r.platform,r.account),data:[],tasks:[],latest:[]});
      return all.get(key(r));
    }
    for(const r of db.prepare('SELECT platform,account FROM ad_accounts').all())group(r);
    // A paired advertiser can legitimately have no spend or imported rows.
    for(const {account} of db.prepare('SELECT account FROM desktop_links').all()){
      group(account.startsWith('ad:')?{platform:'ad',account:account.slice(3)}:{platform:'local',account});
    }
    for(const r of catalog('live'))group(r).data.push(r);
    for(const r of jobs.list())group(r).tasks.push(r);
    for(const r of db.prepare('SELECT * FROM ad_sync_status ORDER BY finished DESC').all())group(r).latest.push(r);
    return {items:[...all.values()].filter(visible).sort((a,b)=>a.team.localeCompare(b.team,'zh')||key(a).localeCompare(key(b)))};
  }
  function save(v){
    const items=selected(v.accounts);
    return write(()=>{
      const put=db.prepare('INSERT OR REPLACE INTO ad_accounts VALUES (?,?,?,?,?)');
      for(const [i,{platform,account}] of items.entries()){
        const r=v.accounts[i],prev=get.get(platform,account);
        check(!prev||v.op==='edit'&&items.length===1,'账户已在列表中，请使用编辑');
        const dims=selection(r.dimensions??[],axes,'同步维度');
        put.run(platform,account,label(r.alias,80),label(r.team,40),JSON.stringify(dims));
      }
      return {saved:items.length};
    });
  }
  function targets(v){
    const scope=selection(v.levels,levels,'层级');
    check(scope.length,'请选择计划或素材');
    if(v.op==='sync')check(windowDays(v.start,v.end)<=30&&v.end<=dayNow(),'请选择不晚于今天的 1 至 30 天');
    return selected(v.accounts).flatMap(r=>{
      check(/^\d{1,25}$/.test(r.account),'同步需要原始数字账户 ID');
      return scope.map(level=>({...r,level}));
    });
  }
  function schedule(items,{at,days}){
    return write(()=>({created:items.map(r=>jobs.save({...r,at,days,mode:'sync'}).id)}));
  }
  function finish(q,status,message,now){
    db.prepare('INSERT OR REPLACE INTO ad_sync_status VALUES (?,?,?,?,?,?,?,?)')
      .run(q.platform,q.account,q.level,q.start,q.end,status,message.slice(0,800),now);
  }
  return {list,save,find,targets,schedule,finish};
}
