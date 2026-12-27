import { dayNow, shift } from './domain.mjs';
const plans=[
  ['local','站房改造 · 济南','老站房监控还要全换吗','采样口盲区实拍',320],
  ['ad','工程商获客 · 华东','工程报价前先确认三件事','安装现场配置清单',405],
  ['ad','车牌识别 · 园区','雨天车牌识别实测','逆光出入口拍摄',268],
  ['local','充电车位管理 · 青岛','燃油车占位怎么管','车位检测现场演示',213],
  ['local','电梯安全 · 济南','电动车入梯提醒','电梯摄像机实拍',275],
  ['ad','渠道合作 · 华北','安防工程商产品选型','工程商常见问题',181]
];
export function seedDemo({ingest,review,propose}) {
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
  ingest(facts,'示例数据','demo');
  const view=review({space:'demo',level:'plan',end,start:shift(end,-6)});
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
