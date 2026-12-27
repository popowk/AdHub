// Only loaded by the isolated browser test process.
import { fixture } from './channel.mjs';
const github=fixture();
globalThis.fetch=async(url,options)=>{
  const u=new URL(url);
  if(u.href==='https://api.oceanengine.com/open_api/oauth2/access_token/'){
    return Response.json({code:0,data:{access_token:'private-credential',refresh_token:'private-refresh',expires_in:86400,refresh_token_expires_in:864000,advertiser_ids:['123']}});
  }
  if(u.href.startsWith('https://api.oceanengine.com/open_api/v3.0/local/report/material/get/')){
    const day=u.searchParams.get('end_date');
    if(options.headers['Access-Token']!=='private-credential')throw Error('Missing token');
    return Response.json({code:0,data:{material_list:[{material_id:'345',material_name:'定时同步测试素材',stat_time_day:day,stat_cost:78.5,show_cnt:300,click_cnt:50,convert_cnt:5}]}});
  }
  return github(url,options);
};
