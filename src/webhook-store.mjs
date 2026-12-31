import {dailyReports} from './daily-digest.mjs';
import {digest,dayNow,shift} from './domain.mjs';

const label=(p,id)=>(p==='ad'?'巨量营销':'本地推')+(/^\d{5,}$/.test(id)?' · 尾号 '+id.slice(-4):'');
const desktopLabel=owner=>owner.startsWith('ad:')?label('ad',owner.slice(3)):label('local',owner);

// Never send raw browser exceptions, names, report values, URLs or credentials.
// Desktop receipts are already sanitized. Reduce legacy text to known reasons too.
function description(status){
  for(const [pattern,reason] of [
    [/重新登录|报表权限|登录、账户/,'请检查登录和报表权限'],
    [/转化指标列重复/,'转化列重复，请检查报表设置'],
    [/计费时间|转化数列|报表列或转化/,'转化指标未通过核对'],
    [/历史补采/,'历史补采中断，已保留进度'],
    [/翻页/,'报表翻页不完整'],
    [/超时|未完整加载|尚未返回数值/,'报表加载不完整'],
    [/工作台正在同步/,'工作台忙，未接收日报'],
    [/日期/,'报表日期核对失败'],
    [/合计/,'报表合计不符']
  ])if(pattern.test(status))return reason;
  return '日报同步失败，请检查同步日志';
}

export function webhookStore(db,subjects){
  db.exec(`CREATE TABLE IF NOT EXISTS webhook_channels(
    kind TEXT PRIMARY KEY,revision TEXT NOT NULL,settings TEXT NOT NULL,delivery TEXT NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS detail_failed ON detail_state(owner,day) WHERE attempt>0;`);
  const load=db.prepare('SELECT * FROM webhook_channels');
  const links=db.prepare('SELECT account,last,status,expires FROM desktop_links');
  const detail=db.prepare(`SELECT s.owner,count(*) n,max(s.attempt) tries,max(s.day) day,
      max(CASE WHEN s.reason IN ('totals','daily') THEN s.day END) mismatch
    FROM detail_state s JOIN desktop_links l ON s.owner=l.account
    WHERE s.attempt>0 AND s.kind IN ('hours','pairs','days') AND s.day<=?
      AND NOT (s.kind IN ('hours','pairs') AND s.reason='totals' AND EXISTS(
        SELECT 1 FROM desktop_differences d WHERE d.owner=s.owner AND d.day=s.day AND d.objectId=s.plan AND d.level='plan' AND d.kept=1))
      AND (s.owner LIKE 'ad:%' AND s.kind<>'days' OR s.day>=?)
      AND (s.kind='days' OR EXISTS(SELECT 1 FROM facts f WHERE f.space='live' AND f.level='plan'
        AND f.platform=CASE WHEN s.owner LIKE 'ad:%' THEN 'ad' ELSE 'local' END
        AND f.account=CASE WHEN s.owner LIKE 'ad:%' THEN substr(s.owner,4) ELSE s.owner END
        AND f.objectId=s.plan AND f.day=s.day AND (f.cents>0 OR f.clicks>0 OR f.impressions>0 OR f.conversions>0)))
    GROUP BY s.owner`);
  const gaps=db.prepare(`SELECT platform,account,max(day) day FROM sync_issues GROUP BY platform,account`);
  const tasks=db.prepare(`SELECT id,platform,account,mode,status FROM schedules WHERE enabled=1`);
  const read=r=>({kind:r.kind,rev:r.revision,...JSON.parse(r.settings),delivery:JSON.parse(r.delivery)});
  const list=()=>load.all().map(read);
  function save(kind,rev,config,delivery){
    db.prepare('INSERT OR REPLACE INTO webhook_channels VALUES(?,?,?,?)')
      .run(kind,rev,JSON.stringify(config),JSON.stringify(delivery));
  }
  function receipt(kind,rev,delivery){
    db.prepare('UPDATE webhook_channels SET delivery=? WHERE kind=? AND revision=?')
      .run(JSON.stringify(delivery),kind,rev);
  }
  function remove(kind,rev){
    db.prepare('DELETE FROM webhook_channels WHERE kind=? AND revision=?').run(kind,rev);
  }
  // Observe durable results from the same workbench that owns the reports.
  // No browser or database writes are required on the collection path.
  function snapshot(){
    const today=dayNow();
    return {accounts:links.all(),details:detail.all(shift(today,-1),shift(today,-749)),issues:gaps.all(),jobs:tasks.all()};
  }
  return {list,save,receipt,remove,snapshot,reports:dailyReports(db,subjects)};
}

export function incidents({accounts,details,issues,jobs},config,now){
  const open=new Map(),tracked=new Set(),enabled=new Set();
  function add(source,scope,title,problem,advice='',ready=true){
    const key=digest([source,scope]);
    tracked.add(key);
    if(problem)open.set(key,{source,title,problem,advice,ready});
  }
  for(const l of accounts){
    const id=l.account,title=desktopLabel(id),expired=l.expires<=now;
    if(!expired)enabled.add(id);
    const recent=Date.parse(l.last)||Math.max(config.since,l.expires-90*86400000);
    const reason=expired?'助手配对已过期，请重新配对':
      l.status?.startsWith('同步失败')?description(l.status):'';
    add('daily',id,title+' · 助手',reason);
    // A failed receipt is still a heartbeat. If the computer subsequently
    // stops reporting, flag that separately from the unresolved report.
    if(!expired&&config.idle)add('idle',id,title+' · 助手上报',
      now-recent>=config.idle*3600000?'超过 '+config.idle+' 小时未上报，请检查助手和定时任务':'');
    if(!expired)add('detail',id,title+' · 明细','');
  }
  for(const d of details)if(enabled.has(d.owner)){
    const problem=d.mismatch?'明细与日报待核对':'历史明细多次失败';
    add('detail',d.owner,desktopLabel(d.owner)+' · 明细',problem,
      (d.mismatch||d.day)+'，共 '+d.n+' 组待重试',d.tries>=2);
  }
  const official=new Set();
  for(const i of issues){
    const scope=[i.platform,i.account];
    official.add(digest(scope));
    add('api',scope,label(...scope)+' · 平台接口','同步有缺口',i.day+'，请查看账户管理');
  }
  for(const j of jobs){
    const scope=[j.platform,j.account];
    if(j.mode==='sync'&&official.has(digest(scope)))continue;
    const title=label(...scope)+(j.mode==='sync'?' · 定时同步':' · 定时复盘');
    // Running is not evidence that a previous failure has recovered.
    if(j.status==='running')add('job',[j.id,...scope],title,'定时任务失败','',false);
    else add('job',[j.id,...scope],title,j.status==='error'?'定时任务失败':'');
  }
  return {open,tracked};
}
