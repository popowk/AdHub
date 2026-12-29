import test from 'node:test';
import assert from 'node:assert/strict';
import {confirmedEmpty,selectReportDates} from '../runner/local-report.cjs';
import {shift} from '../src/domain.mjs';

test('empty reports require an explicit placeholder and three zero counters, with no table or warning',()=>{
  const data={
    '.data-wrap-new .oc-empty':['暂无数据'],
    '.oc-promotion-data-overview-content .oc-statistic':['消耗(元)\n0.00\n0.00%','展示次数\n0','点击次数\n0']
  };
  const check=()=>confirmedEmpty(s=>(data[s]||[]).map(innerText=>({innerText})),n=>n.innerText);
  assert(check());
  for(const [key,invalid] of Object.entries({
    '.data-wrap-new .oc-empty':['加载中'],
    '.data-wrap-new table.ovui-table':[''],
    '.ovui-message,.ovui-notification,[role="alert"],.data-wrap-new':['请求失败，请重试'],
    '.oc-promotion-data-overview-content .oc-statistic':['消耗(元)\n0.00','展示次数\n1','点击次数\n0']
  })){
    const old=data[key];data[key]=invalid;assert.equal(check(),false);data[key]=old;
  }
  data['.oc-promotion-data-overview-content .oc-statistic'].pop();assert(!check());
});

function picker(start,end){
  const fields=['开始时间','结束时间'],values=[start,end],visited=[];
  let panel,index,first;
  const draw=d=>{
    const date=new Date(d);
    const month=new Date(Date.UTC(date.getUTCFullYear(),date.getUTCMonth(),1));
    panel=month.toISOString().slice(0,10);
  };
  const open=i=>{index=i;first=true;draw(values[index])};
  const all=s=>{
    if(s.startsWith('input'))return [{focus(){},action(){open(s.includes(fields[0])?0:1)}}];
    if(!panel)return [];
    if(s.startsWith('td.')){
      const days=[];const next=new Date(panel);next.setUTCMonth(next.getUTCMonth()+2);
      for(let day=panel;day<next.toISOString().slice(0,10);day=shift(day,1)){
        const disabled=day<'2024-12-10'||day>'2026-12-29'||Math.abs(Date.parse(day)-Date.parse(values[1-index]))>365*86400000;
        days.push({title:day,classList:{contains:()=>disabled},action(){
          assert(!disabled);values[index]=day;
          if(first){index=1-index;draw(values[index]);first=false}
          else{panel=null;visited.push(values.slice())}
        }});
      }
      return days;
    }
    if(!s.startsWith('.ovui-date__header-'))return [];
    return [{action(){const d=new Date(panel);d.setUTCMonth(d.getUTCMonth()+(s.includes('-prev-')?-1:1)*(s.includes('-year')?12:1));draw(d)}}];
  };
  return {values,visited,ui:{all,click:n=>n.action(),wait:async(fn,message)=>{const r=fn();assert(r,message);return r},checkAccount(){},busy:()=>false,pause:async()=>{},readDate:key=>values[fields.indexOf(key)]}};
}
test('calendar can resume across two years in either direction, and stops at disabled dates',async()=>{
  const p=picker('2026-12-23','2026-12-29');
  for(const [start,end] of [['2026-11-23','2026-12-22'],['2024-12-10','2025-01-08'],['2026-12-23','2026-12-28'],['2026-12-20','2026-12-20']]){
    await selectReportDates({start,end},p.ui);
    assert.deepEqual(p.values,[start,end]);
  }
  assert(p.visited.length>4);
  await assert.rejects(selectReportDates({start:'2024-12-09',end:'2024-12-20'},p.ui),/平台未开放/);
});
