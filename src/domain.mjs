import meta from '../package.json' with {type:'json'};
import { createHash } from 'node:crypto';
export class BadInput extends Error {}
export function check(condition, message) {
  if (!condition) throw new BadInput(message);
}
export const version = meta.version;
export const platforms = ['local', 'ad'];
export const levels = ['plan', 'material'];
export const statuses = ['new', 'accepted', 'applied', 'dismissed'];
export const priorities = ['high','medium','low'];
export const digest = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
export const dayNow = () => new Date(Date.now()+8*3600000).toISOString().slice(0,10);
export const shift = (day, n) => new Date(Date.parse(day)+86400000*n).toISOString().slice(0,10);
export const span = (a,b) => Math.round((Date.parse(b)-Date.parse(a))/86400000)+1;
export function date(s) {
  check(typeof s==='string' && /^20\d\d-\d\d-\d\d$/.test(s) && !isNaN(Date.parse(s)) && shift(s,0)===s,'日期需为有效的 YYYY-MM-DD');
  return s;
}
export function pick(val, choices, label) {
  check(choices.includes(val), label+'无效');
  return val;
}
export function word(s, limit, label) {
  check(typeof s === 'string' && s.trim() && s.length<=limit && !/[\0-\x08\x0b\x0c\x0e-\x1f]/.test(s),label+'必填，最多 '+limit+' 个字符');
  return s.trim();
}
export function ident(v) {
  check(typeof v==='string' && /^[a-z0-9_.:-]{1,80}$/i.test(v) && !/^\d+\.?\d*e[+-]?\d+$/i.test(v),'ID 请用原始文本，避免科学计数法或丢失精度');
  return v;
}
export function num(v, label, max=100000000000) {
  check((typeof v==='number'||typeof v==='string'&&/^\d+$/.test(v))&&Number.isSafeInteger(Number(v))&&Number(v)>=0&&Number(v)<=max,label+'需为非负整数');
  return Number(v);
}
export function money(v) {
  check(['string','number'].includes(typeof v)&&/^\d+(\.\d{1,6})?$/.test(String(v))&&Number(v)<1e9, '消耗请填写人民币金额，单位元');
  return Math.round((Number(v)+Number.EPSILON)*100);
}
export const targetKey = r => [r.platform,r.account,r.objectId].join('/');
export const rowKey = r => [r.day,r.level,targetKey(r)].join('/');
export function base(r) {
  return {day:date(r.day),platform:pick(r.platform,platforms,'平台'),level:pick(r.level,levels,'层级'),account:ident(r.account),objectId:ident(r.objectId)};
}
export function normalize(r, crmOnly=false) {
  const entry=base(r);
  if(!crmOnly) {
    Object.assign(entry,{name:word(r.name || r.objectId,140,'名称'), cents:money(r.cost),
      impressions:num(r.impressions,'展示'),clicks:num(r.clicks,'点击'),conversions:num(r.conversions,'平台转化')});
  }
  const fields=['leads','qualified','pending','quoted','won'];
  const has = k => r[k]!=null && r[k]!=='';
  if(crmOnly || fields.some(has)) {
    for (const f of fields) entry[f]=num(r[f],f+'（回访五项请填写完整，未知请全部留空）');
    check(entry.pending+entry.qualified<=entry.leads && entry.quoted<=entry.qualified && entry.won<=entry.qualified,
      '有效项目与待核实之和不能超过去重留资，报价、成交不能超过有效项目');
  }
  return entry;
}
export const ratio=(a,b,factor=1)=>b?Math.round(a*factor/b*100)/100:null;
export const windowDays=(start,end)=>{
  date(start);date(end);const days=span(start,end);
  check(days>0 && days<=366,'日期范围需在 1 到 366 天内');
  return days;
};
export function resolveQuery(q,endDefault) {
  const end=date(q.end || endDefault || dayNow()),start=date(q.start||shift(end,-6));
  windowDays(start,end);
  const query={space:pick(q.space??'live',['live'],'空间'),level:pick(q.level??'plan',levels,'层级'),
    platform:pick(q.platform??'all',['all',...platforms],'平台'),start,end};
  if(q.subject)query.subject=word(q.subject,140,'主体');
  if(q.account) {check(query.platform!=='all','按账户查询时请选择平台');query.account=ident(q.account)}
  if(q.objectId) {check(query.account,'按对象查询时请指定账户和平台');query.objectId=ident(q.objectId)}
  return query;
}

const counters=['leads','qualified','pending','quoted','won'];
export function aggregate(rows) {
  const a={rowCount:rows.length, days:new Set(rows.map(r=>r.day)).size,crmRows:0,cost:0,impressions:0,clicks:0,conversions:0,
    leads:0,qualified:0,pending:0,quoted:0,won:0};
  for (const r of rows) {
    a.cost+=r.cents;
    for(const f of ['impressions','clicks','conversions']) a[f]+=r[f];
    if(r.leads!=null) {a.crmRows++;for(const k of counters)a[k]+=r[k]}
  }
  const crmComplete=!!a.rowCount && a.crmRows===a.rowCount;
  if(!a.crmRows) for(const k of counters)a[k]=null;
  const yuan=a.cost/100;
  return {...a,cost:yuan,ctr:ratio(a.clicks,a.impressions,100),cpc:ratio(yuan,a.clicks),
    cpm:ratio(yuan,a.impressions,1000),cvr:ratio(a.conversions,a.clicks,100),cpa:ratio(yuan,a.conversions),
    crmComplete,provisional:!crmComplete||!!a.pending,
    leadCost:crmComplete?ratio(yuan,a.leads):null,projectCost:crmComplete?ratio(yuan,a.qualified):null,
    qualifiedRate:crmComplete?ratio(a.qualified,a.leads,100):null};
}
const group=(rows, key)=>Map.groupBy(rows,key);
export function summarize(query, data) {
  const days=span(query.start,query.end),prevStart=shift(query.start,-days),prevEnd=shift(query.start,-1);
  const now=data.filter(r=>r.day>=query.start),before=data.filter(r=>r.day<query.start);
  const byDate=group(now,r=>r.day), byPrev=group(before,targetKey);
  const daily=Array.from({length:days},(_,i)=>{
    const day=shift(query.start,i),rows=byDate.get(day)||[];
    return {day,...aggregate(rows),local:aggregate(rows.filter(r=>r.platform==='local')),ad:aggregate(rows.filter(r=>r.platform==='ad'))};
  });
  const objects=Array.from(group(now,targetKey),([key,rows])=>{
    const {name,platform,account,objectId}=rows.at(-1);
    return {key,name,platform,account,objectId,...aggregate(rows),previous:aggregate(byPrev.get(key)||[])};
  }).sort((a,b)=>b.cost-a.cost||a.key.localeCompare(b.key));
  const byPlatform=Object.fromEntries(platforms.filter(p=>data.some(r=>r.platform===p)).map(p=>[p,{
    totals:aggregate(now.filter(r=>r.platform===p)),previous:aggregate(before.filter(r=>r.platform===p))
  }]));
  return {query,snapshot:digest([query,data]),byPlatform,totals:aggregate(now),previous:aggregate(before),
    prevStart,prevEnd,daily,objects};
}
