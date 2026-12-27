import {check,windowDays,pick,platforms,levels,BadInput,normalize,rowKey,shift} from './domain.mjs';

const metrics=['stat_cost','show_cnt','click_cnt','convert_cnt'];
const pageSize=100;
// Decode 64-bit identifiers without rounding, even for numeric JSON fields.
export const parseAPI=text=>JSON.parse(text,(_,v,ctx)=>Number.isInteger(v)&&!Number.isSafeInteger(v)?ctx.source:v);
const numeric=id=>typeof id==='string'&&/^\d{1,25}$/.test(id);
const topic=q=>q.level==='material'?'MATERIAL_DATA':'BASIC_DATA';
const idField=q=>q.level==='material'?'material_id':'cdp_promotion_id';

async function call(endpoint,params,token,request){
  if(typeof token?.read==='function')return token.read(endpoint,params);
  check(typeof token==='string'&&token.length>0&&!/\s/.test(token),'请配置对应平台的 Access Token');
  const oauth=endpoint==='oauth2/advertiser/get/';
  const url=new URL('https://api.oceanengine.com/open_api/'+(oauth?'':'v3.0/')+endpoint);
  for(const [k,v] of Object.entries(params))url.searchParams.set(k,typeof v==='object'?JSON.stringify(v):String(v));
  if(oauth)url.searchParams.set('access_token',token);
  let body;
  try{
    const res=await request(url,{headers:oauth?{}:{'Access-Token':token},redirect:'error',signal:AbortSignal.timeout(15000)});
    check(res.ok,'巨量接口 HTTP '+res.status+'，请核对授权及连接');
    body=parseAPI(await res.text());
  }catch(e){
    if(e instanceof BadInput)throw e;
    throw new BadInput('巨量接口连接或响应异常，请稍后重试或改用文件导入');
  }
  check(body?.code===0||body?.code==='0','巨量接口错误 '+Number(body?.code)+'，请核对账户权限、指标与日期');
  check(body.data&&typeof body.data==='object','巨量未返回数据，请核对账户权限');
  return body.data;
}
async function pages(endpoint,params,field,token,request){
  const result=[];
  for(let page=1;page<=300;page++){
    const data=await call(endpoint,{...params,page,page_size:pageSize},token,request);
    const rows=data[field],paging=data.page_info;
    check(Array.isArray(rows),'平台未返回可识别的明细，请核对授权和报表类型');
    result.push(...rows);
    const last=Number(paging?.total_page??Math.ceil(Number(paging?.total_number)/pageSize));
    if(Number.isFinite(last)?page>=last:rows.length<pageSize){
      check(paging?.total_number==null||Number(paging.total_number)===result.length,'报表分页不完整，未同步');
      return result;
    }
    check(rows.length,'报表分页异常');
  }
  throw new BadInput('超出单次同步上限，请缩短日期范围');
}

export async function discoverAccounts(platform,token,request=fetch){
  pick(platform,platforms,'平台');
  const {list}=await call('oauth2/advertiser/get/',{},token,request);
  check(Array.isArray(list),'未获取到授权账户清单');
  const items=new Map(),warnings=[],managers=new Set();
  function add(id,name){
    const account=String(id);
    if(numeric(account)&&!items.has(account))items.set(account,{platform,account,alias:String(name??'').trim().slice(0,80)});
  }
  for(const r of list){
    const account=String(r.account_id??r.advertiser_id),role=r.account_type||r.account_role;
    if(!numeric(account)||[false,0,'0','false'].includes(r.is_valid))continue;
    if(platform==='ad'&&(role==='ADVERTISER'||(!role&&r.advertiser_id!=null))){
      add(account,r.account_name??r.advertiser_name);continue;
    }
    const life=role==='PLATFORM_ROLE_LIFE'&&platform==='local';
    if(!life&&!['CUSTOMER_ADMIN','CUSTOMER_OPERATOR'].includes(role))continue;
    const key=life+'/'+account;
    if(managers.has(key))continue;
    if(managers.size>=30){warnings.push('管理账户超过 30 个，部分账户请手动添加');break}
    managers.add(key);
    try{
      if(life){
        const rows=await pages('local/life/advertiser/list/',{life_account_id:account},'adv_list',token,request);
        for(const v of rows)add(v.local_account_id,v.local_account_name);
      }else{
        const account_type=platform==='ad'?'AD':'LOCAL';
        const rows=await pages('customer_center/account/list/',{account_id:account,filter:{account_type}},'accounts',token,request);
        for(const v of rows)if(!v.account_type||v.account_type===account_type)add(v.account_id,v.account_name);
      }
    }catch{warnings.push('管理账户 '+account+' 获取失败，请检查子账户权限')}
  }
  return {items:[...items.values()],warnings};
}
function validate(q){
  pick(q.platform,platforms,'平台');pick(q.level,levels,'层级');
  check(numeric(q.account),'请输入原始广告账户数字 ID');
  check(windowDays(q.start,q.end)<=30,'单次最多同步 30 天');
}
const stats=m=>({cost:m?.stat_cost,impressions:m?.show_cnt,clicks:m?.click_cnt,conversions:m?.convert_cnt});
function hourOf(d){
  const m=String(d.stat_time_hour??'').match(/^(?:(\d{4}-\d{2}-\d{2})[ T])?([01]?\d|2[0-3])(?::00(?::00)?)?$/);
  const day=String(d.stat_time_day||'').slice(0,10);
  check(m&&(!day||!m[1]||m[1]===day),'小时报表日期或时段不明确');
  return {day:m[1]||day,bucket:m[2].padStart(2,'0')};
}
async function report(q,token,request,axis,config){
  const {platform,level,account,start,end}=q;
  const local=platform==='local',material=level==='material',hour=axis==='hour';
  const kind=material?'material':'promotion';
  const endpoint=local?'local/report/'+kind+'/get/':'report/custom/get/';
  const params=local?{
    local_account_id:account,start_date:start,end_date:end,time_granularity:hour?'TIME_GRANULARITY_HOURLY':'TIME_GRANULARITY_DAILY'
  }:{
    advertiser_id:account,start_time:start+' 00:00:00',end_time:end+' 23:59:59',data_topic:config?.topic??topic(q),
    dimensions:config?.dims??(material?['stat_time_day','material_id']:['stat_time_day','cdp_promotion_id','cdp_promotion_name']),
    filters:[],order_by:[{field:'stat_cost',type:'DESC'}]
  };
  const rows=await pages(endpoint,{...params,metrics},local?kind+'_list':'rows',token,request);
  return rows.map(item=>{
    const d=local?item:item?.dimensions,m=local?item:item?.metrics;
    const oid=material?d?.material_id:(d?.cdp_promotion_id??d?.promotion_id);
    const time=hour?hourOf(d||{}):{day:String(d?.stat_time_day||'').slice(0,10)};
    check(oid!=null&&m&&time.day>=start&&time.day<=end,'报表缺少日期或投放对象 ID，未同步');
    const row={...time,platform,level,account,objectId:String(oid),name:d.material_name||d.cdp_promotion_name||d.promotion_name||String(oid),...stats(m)};
    if(axis&&!hour)row.bucket=d[config.field];
    normalize(row);
    return row;
  });
}
export async function getReport(q,token,request=fetch){
  validate(q);
  const rows=await report(q,token,request);
  check(rows.length>0,'该账户在所选区间没有数据');
  check(new Set(rows.map(rowKey)).size===rows.length,'平台返回重复行，未写入，请改用汇总报表导入');
  return rows;
}

async function dimensionsFor(q,axis,token,request){
  const topics=axis==='hour'?[topic(q)]:[topic(q),'DMP_DATA'];
  const {list}=await call('report/custom/config/get/',{advertiser_id:q.account,data_topics:topics},token,request);
  check(Array.isArray(list),'无法验证报表可用字段');
  for(const name of topics){
    const t=list.find(v=>v.data_topic===name);
    if(!Array.isArray(t?.dimensions)||!Array.isArray(t?.metrics))continue;
    for(const field of axis==='hour'?['stat_time_hour']:[axis+'_name',axis]){
      const dims=[...(axis==='hour'?[]:['stat_time_day']),idField(q),field];
      const fields=[...dims.map(k=>t.dimensions.find(d=>d.field===k)),...metrics.map(k=>t.metrics.find(m=>m.field===k))];
      if(fields.every(f=>f&&!f.exclusion_dims?.some(k=>dims.includes(k))&&!f.exclusion_metrics?.some(k=>metrics.includes(k))))
        return {topic:name,dims,field};
    }
  }
  throw new BadInput('该账户未开放所需的对象、日期与指标组合，可导入拆分文件');
}

export async function getBreakdown(q,axis,daily,token,request=fetch){
  validate(q);pick(axis,['province','city','hour'],'拆分维度');
  const active=daily.filter(r=>Number(r.cost)||Number(r.impressions)||Number(r.clicks)||Number(r.conversions));
  const rows=[],all=new Set(daily.map(rowKey));
  if(q.platform==='local'&&axis!=='hour'){
    check(q.level==='plan','本地推地域仅支持计划层级，请导入素材地域文件');
    check(active.length<=60,'本地推地域一次最多 60 个计划日，请缩短日期范围');
    // Audience responses omit both plan ID and date. Bind one plan and day per request.
    for(const r of active){
      check(/^[1-9]\d{0,18}$/.test(r.objectId),'地域查询需要原始数字计划 ID');
      const list=await pages('local/report/audience/get/',{
        local_account_id:q.account,start_date:r.day,end_date:r.day,audience_dimension:axis.toUpperCase(),
        data_dimension:'CDP_PROMOTION',fields:metrics,filtering:{promotion_ids:[JSON.rawJSON(r.objectId)]}
      },'list',token,request);
      for(const item of list)rows.push({...r,bucket:item[axis+'_name'],...stats(item.fields)});
      check(rows.length<=30000,'拆分超过 30000 行，请缩短日期范围');
    }
  }else{
    const config=q.platform==='ad'?await dimensionsFor(q,axis,token,request):null;
    for(let start=q.start;start<=q.end;start=shift(start,7)){
      const end=shift(start,6)<q.end?shift(start,6):q.end;
      rows.push(...await report({...q,start,end},token,request,axis,config));
      check(rows.length<=30000,'拆分超过 30000 行，请缩短日期范围');
    }
  }
  const seen=new Set(rows.map(rowKey));
  check(rows.length&&active.every(r=>seen.has(rowKey(r)))&&[...seen].every(k=>all.has(k)),'拆分未覆盖本次日报，已保留原明细');
  return rows;
}
