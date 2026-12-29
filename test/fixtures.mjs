import {DatabaseSync} from 'node:sqlite';
import {openStore} from '../src/store.mjs';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {axes} from '../src/analysis.mjs';
import { dayNow, shift } from '../src/domain.mjs';
const plans=[
  ['local','站房改造 · 济南','老站房监控还要全换吗','采样口盲区实拍',320],
  ['ad','工程商获客 · 华东','工程报价前先确认三件事','安装现场配置清单',405],
  ['ad','车牌识别 · 园区','雨天车牌识别实测','逆光出入口拍摄',268],
  ['local','充电车位管理 · 青岛','燃油车占位怎么管','车位检测现场演示',213],
  ['local','电梯安全 · 济南','电动车入梯提醒','电梯摄像机实拍',275],
  ['ad','渠道合作 · 华北','安防工程商产品选型','工程商常见问题',181]
];
function seedReports({ingest,review,propose}) {
  const end=shift(dayNow(),-1);
  let seed=157;
  const rand=()=>((seed=seed*16807%2147483647)/2147483647);
  const facts=[];
  for(let day=0;day<60;day++){
    const date=shift(end,day-59);
    plans.forEach(([platform,name,a,b,base],i)=>{
      const common={day:date,platform,account:platform==='local'?'8001':'8002'};
      const scale=(platform==='local'?[.78,1.12,1.01,1.3,.89,1.05,1.38]:[1.03,.94,1.29,1.12,1.45,.98,1.21])[day%7];
      const plan={...common,level:'plan',name,objectId:'10'+i};
      [a,b].forEach((title,j)=>{
        const cost=Math.round(base*scale*(j?.42:.58)*(.64+.65*rand())*(.84+day/255));
        // A controlled seven-day drop illustrates both CTR and account CPA diagnosis.
        const weakening=i===0&&day>=53;
        const impressions=Math.round(cost*(22+rand()*20)),clicks=Math.round(impressions*(.012+rand()*.013)*(weakening?.55:1));
        const conversions=Math.ceil(cost/((38+rand()*48)*(weakening?1.7:1)));
        const leads=Math.max(1,conversions-(rand()>.72?1:0));
        const pending=i===0&&day>54?Math.ceil(leads*.55):Number(day>57&&rand()>.68);
        const qualified=Math.round((leads-pending)*(.17+.55*rand()+(i===1?.17:0)));
        const quoted=Math.round(qualified*rand()*.83),won=Number(quoted>0&&day<57&&rand()>.68);
        const values={cost,impressions,clicks,conversions,leads,qualified,pending,quoted,won};
        for(const [k,v] of Object.entries(values))plan[k]=(plan[k]||0)+v;
        facts.push({...common,level:'material',name:title,objectId:'80'+i+j,...values});
      });
      facts.push(plan);
    });
  }
  ingest(facts,'示例数据');
  const view=review({space:'live',level:'plan',end,start:shift(end,-6)});
  const items=[
    [0,'high','检查站房改造素材的点击率下滑','保留原版，在相同区域和时段测试另一版开场，暂不加预算。','观察点击率能否恢复，并复核平台转化量和单次转化成本。',3],
    [1,'medium','保留工程报价素材做对照','保留原版，测试只改开场的一版，保持区域和预算一致。','对比两版点击率、平台转化量和单次转化成本。',7],
    [2,'low','拆分园区出入口的拍摄场景','分别标注逆光和雨天素材，独立观察转化。','在相同时段复核两版的点击率及平台转化成本。',7]
  ];
  propose({...view,source:'Codex · 模拟',suggestions:items.reverse().map(([i,priority,title,action,verify,days])=>{
    const r=view.objects.find(x=>x.objectId==='10'+i);
    return {target:r.key,priority,title,action,verify,days,goal:'cpa',evidence:`近 7 天消耗 ${r.cost} 元，平台转化 ${r.conversions} 次。点击率 ${r.previous.ctr}% → ${r.ctr}%，转化成本 ${r.previous.cpa} → ${r.cpa} 元。`};
  })});
}

// Only test processes create these synthetic reports in their own disposable database.
export function fixtureStore(t){
  const dir=mkdtempSync(join(tmpdir(),'adhub-fixture-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return createFixture(join(dir,'test.sqlite'));
}
export function createFixture(path){
  const store=openStore(path);
  const db=new DatabaseSync(path);
  const {catalog,review,submit:propose,studio,planning,knowledge}=store;
  seedReports({ingest:(rows,source)=>store.importRows(rows,source),review,propose});
  for(const o of db.prepare("SELECT DISTINCT platform,account,objectId FROM facts WHERE space='live' AND level='material'").all()){
    const scene=['站房改造','工程商获客','车牌识别','充电车位','电梯安全','渠道合作'][Number(o.objectId[2])];
    if(scene)db.prepare('INSERT OR IGNORE INTO material_labels VALUES(?,?,?,?,?,?)')
      .run('live',o.platform,o.account,o.objectId,scene,o.objectId.endsWith('0')?'问题切入':'实拍演示');
  }
  const end=catalog('live').find(c=>c.platform==='ad'&&c.level==='plan')?.end;
  if(end){
    const day=shift(end,-11);
    const sample=review({space:'live',level:'plan',platform:'ad',account:'8002',objectId:'101',start:shift(day,-7),end:shift(day,-1)});
    if(sample.objects.length){
      const [{id}]=propose({...sample,source:'AdHub · 模拟',suggestions:[{
        title:'测试工程商报价开场',priority:'medium',target:sample.objects[0].key,goal:'projectCost',days:7,
        evidence:'示例数据，用来演示已执行建议的前后变化。',action:'用安装现场替换开场画面，保持人群和预算一致。',
        verify:'对比执行前后各 7 天的有效项目成本和项目数。'
      }]});
      const history=[{ts:day+'T01:00:00Z',status:'accepted',note:'模拟采纳'},
        {ts:day+'T02:00:00Z',status:'applied',note:'模拟执行',goal:'projectCost',minimum:3}];
      db.prepare("UPDATE ideas SET ts=?,status='applied',history=? WHERE id=? AND space='live'")
        .run(day+'T00:10:00Z',JSON.stringify(history),id);
    }
  }
  function studioRows(){
    const {listTargets,studyAction:writeStudy}=studio,saveAsset=v=>studio.assetAction({...v,op:'save'});
    const targets=listTargets('live');
    const products=['站房监控','工程配套','车牌识别相机','车位检测','电梯四合一','渠道产品'];
    const hooks=[
      ['老站房升级，原来的监控还能用吗？先核对采样口位置。','实拍采样口，沿巡检路线找出监控盲区。'],
      ['做监控工程，报价之前先确认这三件事。','带你看一次现场勘查，按点位逐项核对设备。'],
      ['下雨天，出入口的车牌还能看清吗？','现场演示逆光入口，观察车辆进出时的识别画面。'],
      ['充电车位被燃油车占了，物业怎么知道？','从车位现场看一次占位检测流程。'],
      ['电动车进电梯，物业能及时收到提醒吗？','拍摄电梯入口，演示检测和提醒流程。'],
      ['给园区配监控，先从哪几个场景选型？','面对工程商，把常见的选型问题逐个讲清。']
    ];
    for(const r of targets){
      const i=Number(r.objectId[2]),j=Number(r.objectId[3]);
      if(!/^80[0-5][01]$/.test(r.objectId)||r.assetId||!r.name)continue;
      saveAsset({space:'live',title:r.name,product:products[i],variant:j?'B · 实拍版':'A · 问题版',
        script:hooks[i][j],share:true,targets:[r.key]});
    }
    const localA=targets.find(t=>t.objectId==='8000'),localB=targets.find(t=>t.objectId==='8001');
    if(localA&&localB){
      const local=writeStudy({space:'live',op:'save',title:'站房改造 · 问题与现场实拍',variable:'开场形式',
        hypothesis:'保持投放地域一致，观察采样口实拍能否降低平台转化成本。',a:localA.key,b:localB.key,
        start:shift(localA.lastDay,-6),end:localA.lastDay,goal:'cpa',margin:10});
      writeStudy({...local,space:'live',op:'start'});
    }
    const a=targets.find(t=>t.objectId==='8010'),b=targets.find(t=>t.objectId==='8011');
    if(!a||!b)return;
    const end=shift(a.lastDay,-4);
    const v=writeStudy({space:'live',op:'save',title:'工程商获客 · 开场对比',variable:'开场形式',
      hypothesis:'对比问题切入和安装现场实拍，观察哪一版的平台转化成本更低。',a:a.key,b:b.key,
      start:shift(end,-6),end,goal:'cpa',margin:10});
    writeStudy({...v,space:'live',op:'start'});
  }
  studioRows();
  function planningRows(){
    const save=planning.change;
    const plans=catalog('live').filter(t=>t.level==='plan');
    for(const a of plans){
      const local=a.platform==='local';
      save({space:'live',op:'save',title:local?'济南站房改造 · 项目线索':'华东工程商 · 线索转化',
        platform:a.platform,account:a.account,objectId:local?'100':'101',level:'plan',
        start:shift(a.end,-9),end:shift(a.end,4),metric:local?'projectCost':'cpa',
        target:local?35:100,budget:local?4200:7400,ceiling:local?120:65,tolerance:10});
    }
  }
  planningRows();
  function knowledgeRows(){
    const save=knowledge.change;
    save({space:'live',op:'save',title:'工程报价开场与安装实拍分组观察',mode:'retest',platform:'ad',metric:'projectCost',
      context:'工程商获客，同一地域、相同受众和回访周期。',action:'保留报价问题版作对照，只更换前三秒为安装现场，分别跟踪有效项目成本。',
      verify:'每组至少 3 个有效项目后复核。回访未齐时不判定优劣。',share:true});
    save({space:'live',op:'save',title:'站房改造先核实需求，再评估预算',mode:'use',platform:'local',metric:'projectCost',
      context:'站房改造项目中，待核实线索占比较高。',action:'按原获客日期补齐建设时间、点位和改造需求的回访统计。',
      verify:'补齐回访后核对有效项目数和成本。若项目数过少，继续观察。',share:true});
  }
  knowledgeRows();
  function analysisRows(){
    const metrics=['cents','impressions','clicks','conversions'];
    const add=db.prepare('INSERT INTO breakdowns VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
    const rows=db.prepare("SELECT * FROM facts WHERE space='live' ORDER BY day,platform,account,objectId").all();
    for(const r of rows)for(const axis of axes){
      const names=axis==='province'?['山东','江苏','浙江']:axis==='city'?['济南','南京','杭州']:['08','11','14','17','20'];
      const weights=names.length===3?[.46,.34,.2]:[.11,.23,.14,.18,.34];
      const part=(n,i)=>Math.round(n*weights.slice(0,i+1).reduce((s,n)=>s+n,0))-Math.round(n*weights.slice(0,i).reduce((s,n)=>s+n,0));
      names.forEach((b,i)=>add.run('live',axis,r.level,r.day,r.platform,r.account,r.objectId,b,
        ...metrics.map(k=>part(r[k],i)),null,null,null,null,null));
    }
  }
  analysisRows();
  db.close();
  store.reports.update();
  return store;
}
