// Only loaded by the isolated browser test process.
import { fixture } from './channel.mjs';
const github=fixture();
let failFirstHourlyPage=true;
globalThis.fetch=async(url,options)=>{
  const u=new URL(url);
  if(u.href==='https://open.feishu.cn/open-apis/bot/v2/hook/browser-test-only'){
    const body=JSON.parse(options.body);
    return Response.json({code:body.sign&&body.content?.text.includes('测试')&&options.redirect==='error'?0:1234});
  }
  if(u.href==='https://open.oceanengine.com/fixture/mcp'){
    const {id,method}=JSON.parse(options.body);
    if(options.headers.authorization!=='Bearer private-upstream')return new Response(null,{status:403});
    if(method==='notifications/initialized')return new Response(null,{status:202});
    const result=method==='initialize'?{protocolVersion:'2025-06-18',capabilities:{tools:{}}}:
      {tools:[{name:'oauth2_advertiser_get'},{name:'report_custom_get_v3'}]};
    return Response.json({jsonrpc:'2.0',id,result});
  }
  if(u.href==='https://api.oceanengine.com/open_api/oauth2/access_token/'){
    return Response.json({code:0,data:{access_token:'private-credential',refresh_token:'private-refresh',expires_in:86400,refresh_token_expires_in:864000,advertiser_ids:['123']}});
  }
  if(u.href.startsWith('https://api.oceanengine.com/open_api/v3.0/local/report/material/get/')){
    const day=u.searchParams.get('end_date');
    if(options.headers['Access-Token']!=='private-credential')throw Error('Missing token');
    return Response.json({code:0,data:{material_list:[{material_id:'345',material_name:'定时同步测试素材',stat_time_day:day,stat_cost:78.5,show_cnt:300,click_cnt:50,convert_cnt:5}]}});
  }
  if(u.origin==='https://api.oceanengine.com'&&u.pathname==='/open_api/oauth2/advertiser/get/'){
    if(u.searchParams.get('access_token')!=='private-credential')throw Error('Missing token');
    return Response.json({code:0,data:{list:[{account_type:'ADVERTISER',account_id:'90071992547409883',account_name:'华东 <样例>'}]}});
  }
  if(u.href.startsWith('https://api.oceanengine.com/open_api/v3.0/report/custom/')&&u.searchParams.get('advertiser_id')==='90071992547409883'){
    if(options.headers['Access-Token']!=='private-credential')throw Error('Missing token');
    if(u.pathname.endsWith('config/get/'))return Response.json({code:0,data:{list:[{data_topic:'BASIC_DATA',
      dimensions:['cdp_promotion_id','stat_time_hour'].map(field=>({field})),
      metrics:['stat_cost','show_cnt','click_cnt','convert_cnt'].map(field=>({field}))}]}});
    const hour=JSON.parse(u.searchParams.get('dimensions')).includes('stat_time_hour');
    if(hour&&failFirstHourlyPage){
      failFirstHourlyPage=false;
      return Response.json({code:44001,message:'private-credential'});
    }
    const start=u.searchParams.get('start_time').slice(0,10),end=u.searchParams.get('end_time').slice(0,10),rows=[];
    const today=new Date(Date.now()+8*3600000).toISOString().slice(0,10);
    for(let t=Date.parse(start);t<=Date.parse(end);t+=86400000){
      const day=new Date(t).toISOString().slice(0,10);
      const cost=Date.parse(today)-t>7*86400000?200:400;
      rows.push({dimensions:{cdp_promotion_id:'321',cdp_promotion_name:'计划成本测试',...(hour?{stat_time_hour:day+' 08:00:00'}:{stat_time_day:day})},
        metrics:{stat_cost:cost,show_cnt:2500,click_cnt:200,convert_cnt:10}});
    }
    return Response.json({code:0,data:{rows}});
  }
  return github(url,options);
};
