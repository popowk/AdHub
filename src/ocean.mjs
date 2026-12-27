import { check, windowDays, pick, platforms, levels, BadInput, normalize, rowKey } from './domain.mjs';

const metrics=['stat_cost','show_cnt','click_cnt','convert_cnt'];
const pageSize=100;
// Avoid rounding large identifiers before conversion to strings.
export const parseAPI=text=>JSON.parse(text,(_,v,ctx)=>typeof v==='number' && Number.isInteger(v) && !Number.isSafeInteger(v)?ctx.source:v);

export async function getReport({platform,level,account,start,end},token,request=fetch) {
  pick(platform,platforms,'平台');pick(level,levels,'层级');
  check(typeof account==='string'&&/^\d{1,25}$/.test(account),'请输入原始广告账户数字 ID');
  check(typeof token==='string'&&token.length>0&&!/\s/.test(token),'请配置对应平台的 Access Token');
  check(windowDays(start,end)<=30,'单次最多同步 30 天');
  const isLocal=platform==='local', material=level==='material';
  const kind=material?'material':'promotion';
  const endpoint=isLocal?'local/report/'+kind+'/get/':'report/custom/get/';
  const params=isLocal?{
    local_account_id:account,start_date:start,end_date:end,time_granularity:'TIME_GRANULARITY_DAILY'
  }:{
    advertiser_id:account,start_time:start+' 00:00:00',end_time:end+' 23:59:59',
    data_topic:material?'MATERIAL_DATA':'BASIC_DATA',
    dimensions:material?['stat_time_day','material_id']:['stat_time_day','cdp_promotion_id','cdp_promotion_name'],
    filters:[],order_by:[{field:'stat_cost',type:'DESC'}]
  };
  const result=[],seen=new Set();
  for(let page=1;page<=300;page++){
    const url=new URL('https://api.oceanengine.com/open_api/v3.0/'+endpoint);
    for (const [key,v] of Object.entries({...params,metrics,page,page_size:pageSize}))
      url.searchParams.set(key,typeof v==='object'?JSON.stringify(v):String(v));
    let body;
    try {
      const res=await request(url,{headers:{'Access-Token':token},redirect:'error',signal:AbortSignal.timeout(15000)});
      check(res.ok,'巨量接口 HTTP '+res.status+'，请核对授权及连接');
      body=parseAPI(await res.text());
    }catch(e){
      if(e instanceof BadInput)throw e;
      throw new BadInput('巨量接口连接或响应异常，未写入数据。可改用文件导入');
    }
    const code=Number(body?.code);
    check(code===0,'巨量接口错误 '+code+'，请核对账户权限、指标与日期。请求 ID '+String(body?.request_id??'').replace(/[^A-Za-z0-9_-]/g,'').slice(0,70));
    const rows=body.data?.[isLocal?kind+'_list':'rows'];
    check(Array.isArray(rows),'平台未返回可识别的明细，请核对授权和报表类型');
    for(const item of rows){
      const d=isLocal?item:item.dimensions, m=isLocal?item:item.metrics;
      const oid=material?d?.material_id:(d?.cdp_promotion_id??d?.promotion_id);
      const day=String(d?.stat_time_day||'').slice(0,10);
      check(oid!=null && m && day>=start && day<=end,'报表缺少日期或投放对象 ID，未同步');
      const row={day,platform,level,account,objectId:String(oid),name:d.material_name||d.cdp_promotion_name||d.promotion_name||String(oid),
        cost:m.stat_cost,impressions:m.show_cnt,clicks:m.click_cnt,conversions:m.convert_cnt};
      normalize(row);
      const k=rowKey(row);
      check(!seen.has(k),'平台返回重复行，未写入，请改用汇总报表导入');
      seen.add(k);result.push(row);
    }
    const paging=body.data.page_info;
    const lastPage=Number(paging?.total_page??Math.ceil(Number(paging?.total_number)/pageSize));
    if(Number.isFinite(lastPage)?page>=lastPage:rows.length<pageSize){
      check(result.length>0,'该账户在所选区间没有数据');
      check(paging?.total_number==null||Number(paging.total_number)===result.length,'报表分页不完整，未同步');
      return result;
    }
    check(rows.length,'报表分页异常');
  }
  throw new BadInput('超出单次同步上限，请缩短日期范围');
}
