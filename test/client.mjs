// Integration-only dependencies. Keep runtime installations dependency-free.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import assert from 'node:assert/strict';

export async function checkClients(db,origin,token,fixtures=false){
  const app={name:'adhub-integration',version:'1.0.0'};
  const local=new Client(app),remote=new Client(app);
  try {
    await local.connect(new StdioClientTransport({
      command:process.execPath,args:['mcp.mjs'],env:{ADHUB_DB:db}
    }));
    await remote.connect(new StreamableHTTPClientTransport(new URL('/mcp',origin),{
      requestInit:{headers:{Authorization:'Bearer '+token}}
    }));
    for(const c of [local,remote]){
      const {tools}=await c.listTools();
      assert.deepEqual(tools.map(x=>x.name).sort(),['get_adjustments','get_allocation','get_analysis','get_assets','get_audience','get_catalog','get_cpa_breakdown','get_creative_review','get_data_quality','get_experiments','get_goals','get_insights','get_report','get_review','get_sales_review','get_strategies','get_strategy_effects','list_review_tasks','list_suggestions','submit_suggestions']);
    }
    const read=async(c,name,args={})=>{
      const response=await c.callTool({name,arguments:args});
      assert(!response.isError,response.content[0].text);
      assert.deepEqual(JSON.parse(response.content[0].text),response.structuredContent);
      return response.structuredContent;
    };
    if(fixtures){
      const salesArgs={space:'live',level:'material',minAgeDays:3,limit:2};
      const sales=await read(local,'get_sales_review',salesArgs);
      assert.equal(sales.items.length,2);
      assert.deepEqual(await read(remote,'get_sales_review',salesArgs),sales);
      assert.equal((await read(remote,'get_review',sales.query)).snapshot,sales.snapshot);
      const inputCPA={space:'live',platform:'ad',account:'8002',level:'plan',limit:2};
      const breakdown=await read(local,'get_cpa_breakdown',inputCPA);
      assert.deepEqual(breakdown,await read(remote,'get_cpa_breakdown',inputCPA));
      assert.equal(breakdown.items.length,2);
      assert(breakdown.comparable);
      const scopeBudget={space:'live',platform:'ad',account:'8002',goal:'cpa',budgetCents:125001,limitPct:10};
      const simulated=await read(local,'get_allocation',scopeBudget);
      assert.equal(simulated.budget,1250.01);
      assert.deepEqual(await read(remote,'get_allocation',scopeBudget),simulated);
      const costScope={...simulated.query,section:'drivers'};
      assert.deepEqual(await read(local,'get_insights',costScope),await read(remote,'get_insights',costScope));
      const simulatedAdvice={source:'SDK',query:simulated.query,snapshot:simulated.snapshot,
        allocation:simulated.allocation,allocationSnapshot:simulated.allocationSnapshot,
        suggestions:[{title:'预算复核',priority:'low',evidence:'模拟预算',action:'复核计划金额',verify:'三天后复核'}]};
      const savedBudget=await read(remote,'submit_suggestions',simulatedAdvice);
      assert.equal(savedBudget.receipts.length,1);
      assert((await read(local,'submit_suggestions',simulatedAdvice)).receipts[0].duplicate);
      console.log('Passed: allocation, drivers and validated suggestion replay through both MCP SDK transports');
      const experiment=(await read(local,'get_experiments',{space:'live'})).items.find(x=>x.spec.title==='工程商获客 · 开场对比');
      assert(experiment);
      const file=(await read(remote,'get_assets',{space:'live',id:experiment.spec.a.creative.id})).items[0];
      assert(file.script&&!file.media);
      const videoScope={space:'live',id:experiment.spec.a.creative.id};
      const placement=await read(remote,'get_creative_review',videoScope);
      assert.deepEqual(placement,await read(local,'get_creative_review',videoScope));
      assert.equal(placement.creativeId,videoScope.id);
      console.log('Passed: CPA contribution and creative source evidence via both MCP transports');
      const review=await read(remote,'get_review',experiment.query);
      const linked=await read(local,'submit_suggestions',{source:'MCP SDK',query:review.query,snapshot:review.snapshot,
        experimentId:experiment.id,experimentSnapshot:experiment.snapshot,suggestions:[{target:experiment.spec.a.key,priority:'low',title:'继续观察开场',
          action:'延长对照观察时间。',evidence:'演示实验记录',verify:'复核成本'}]});
      assert((await read(remote,'get_experiments',{space:'live',id:experiment.id})).items[0].suggestions.some(s=>s.id===linked.receipts[0].id));
      const goal=(await read(local,'get_goals',{space:'live',platform:'local'})).items[0];
      const strategy=(await read(remote,'get_strategies',{space:'live',platform:'local',metric:goal.spec.metric})).items[0];
      const data=await read(remote,'get_review',goal.query);
      const tied={source:'SDK',query:data.query,snapshot:data.snapshot,goalId:goal.id,goalSnapshot:goal.snapshot,
        strategyId:strategy.id,strategySnapshot:strategy.snapshot,suggestions:[{priority:'medium',target:data.objects[0].key,
          title:'核对项目转化',action:'先核实留资。',evidence:'演示预算及回访',verify:'查看项目成本。'}]};
      const received=(await read(remote,'submit_suggestions',tied)).receipts[0];
      assert.equal((await read(local,'submit_suggestions',tied)).receipts[0].duplicate,true);
      assert((await read(local,'get_goals',{space:'live',id:goal.id})).items[0].suggestions.some(s=>s.id===received.id));
      console.log('Passed: budget and strategy attribution across both MCP transports');
      const scope={space:'live',period:'week',level:'plan',platform:'ad'};
      const report=await read(remote,'get_report',scope);
      const detail=await read(local,'get_review',report.query);
      const qa=await read(local,'get_data_quality',report.query);
      assert.equal(report.reviewSnapshot,detail.snapshot);
      assert.deepEqual(report.quality,qa.summary);
      const paramsReport={source:'SDK',query:report.query,snapshot:detail.snapshot,reportPeriod:report.period,
        reportSnapshot:report.snapshot,suggestions:[{priority:'medium',target:report.top[0].key,title:'核对周报覆盖',
          action:'查看账户回访覆盖率。',evidence:'演示自然周数据',verify:'复查异常清单。'}]};
      const receipt=(await read(local,'submit_suggestions',paramsReport)).receipts[0];
      assert((await read(remote,'get_report',scope)).suggestions.some(o=>o.id===receipt.id&&!o.stale));
      console.log('Passed: weekly report, quality checks and linked suggestions across both MCP transports');
      const analysis=await read(remote,'get_analysis',{space:'live',dimension:'hour',level:'material',platform:'local'});
      const {dimension,analysisSnapshot}=analysis;
      assert.equal(analysis.items.length,24);
      assert(analysis.coverage.comparable);
      const opinion={source:'SDK',query:analysis.query,snapshot:analysis.snapshot,analysisDimension:dimension,analysisSnapshot,
        suggestions:[{title:'确认时段拆分',priority:'medium',evidence:'时段占比示例',action:'核对转化数据',verify:'对照日报'}]};
      const feedback=await read(local,'submit_suggestions',opinion);
      assert(feedback.receipts[0].id);
      assert((await read(remote,'submit_suggestions',opinion)).receipts[0].duplicate);
      const timeline=await read(local,'get_analysis',{space:'live',dimension:'lifecycle'});
      assert(timeline.items[0].firstSpend);
      const effects=await read(local,'get_strategy_effects',{space:'live'});
      assert(effects.summary.scored);
      const log=await read(remote,'get_adjustments',{space:'live',group:effects.items[0].group});
      assert.equal(log.total,effects.items[0].count);
      assert(!log.items.some(r=>Object.hasOwn(r,'note')));
      console.log('Passed: hourly analysis and lifecycle via SDK, suggestion deduplication and applied strategy effects');
      return;
    }
    const catalog=await read(remote,'get_catalog');
    assert.equal(catalog.accounts.length,1);
    const {query,snapshot,objects}=await read(local,'get_review',{level:'material'});
    assert.equal(objects[0].objectId,'9007199254740993');
    assert.equal(objects[0].qualified,3);
    const signals=await read(remote,'get_insights',{section:'materials'});
    assert.equal(signals.items[0].objectId,objects[0].objectId);
    assert.equal(signals.snapshot,snapshot);
    assert.deepEqual(await read(local,'get_insights',{section:'materials'}),signals);
    const params={source:'MCP SDK',query,snapshot,suggestions:[{
      target:objects[0].key,priority:'medium',title:'回访已齐，继续观察',
      evidence:'样本只有 3 条。',action:'继续收集样本。',verify:'复查有效项目成本。',days:3
    }]};
    const first=(await read(local,'submit_suggestions',params)).receipts[0];
    assert.equal(first.duplicate,false);
    const second=(await read(remote,'submit_suggestions',params)).receipts[0];
    assert.equal(second.duplicate,true);
    assert.equal(first.id,second.id);
    const {items}=await read(remote,'list_suggestions',{status:'new'});
    assert.equal(items.length,1);
    assert.equal(items[0].id,first.id);
    console.log('Passed: MCP SDK clients, STDIO and Streamable HTTP, shared data, retry deduplication');
  } finally {
    await Promise.allSettled([local.close(),remote.close()]);
  }
}
