import test from 'node:test';
import assert from 'node:assert/strict';
import {localColumns,missingLocalColumns,confirmedEmpty,selectReportDates,readCheckedRange} from '../runner/local-report.cjs';
import {shift} from '../src/domain.mjs';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

test('financial history crosses empty years and leap days, preserves gaps on failure and stops on positive spend',async()=>{
  const script=readFileSync(new URL('../runner/financial-history.js',import.meta.url),'utf8');
  const first=runInNewContext(script+'\nfirstExpense');
  const from='2018-01-01',end='2022-01-08',paid={day:'2020-06-07',cents:42};
  let next=from,n=0;
  const found=await first(from,end,async(title,a,b)=>{
    assert.equal(title,'财务流水');assert.equal(a,next);assert.ok(b<=shift(a,364));
    next=shift(b,1);n++;
    return a<=paid.day&&b>=paid.day?[paid]:[];
  });
  assert.equal(n,3);assert.equal(found,paid);
  await assert.rejects(first(from,end,async()=>{throw Error('pages')}),/pages/);
  let last;
  assert.equal(await first(from,end,async(_,a,b)=>{last=b;return []}),null);
  assert.equal(last,end);
});

test('late or duplicate conversions never select cost, another attribution clock or an arbitrary column',()=>{
  const labels=['项目','时间-天','消耗（元）','展示次数','点击次数','线索留资成本(计费时间)'];
  const check=(...extra)=>localColumns([...labels,...extra],'时间-天');
  assert.match(check('线索留资数(转化时间)').error,/未加载/);
  assert.match(check('转化数','转化数').error,/重复/);
  assert.match(check('线索留资数(计费时间)','线索留资数（计费时间）','转化数').error,/重复/);
  assert.deepEqual(check('转化数','线索留资数\n（计费时间）\u200b'),{dateCol:1,cols:[2,3,4,7],metric:'线索留资数(计费时间)'});
  assert.equal(check('转化数').metric,'转化数');
});

test('only request missing counters on custom report layouts without interpreting other conversions',()=>{
  const lead='线索留资数(计费时间)',base=['项目','时间-天','消耗(元)','展示次数','点击次数'];
  const check=(labels,metric)=>missingLocalColumns(labels,'时间-天',metric);
  assert.deepEqual(check(['项目','时间-天','私信留资数','电话接通数']),[...base.slice(2),lead]);
  assert.deepEqual(check([...base,'总成交订单数','核销到店人数']),['转化数']);
  assert.deepEqual(check([...base,'总成交订单数'],lead),[lead]);
  assert.deepEqual(check([...base,'转化数'],lead),[]);
  assert.deepEqual(check([...base,'点击次数']),[]);
  assert.deepEqual(check([...base,lead,lead]),[]);
  assert.deepEqual(check(base,'总成交订单数'),[]);
  assert.deepEqual(check(['时间-小时','消耗(元)','转化数']),[]);
});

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
  const key='.oc-promotion-data-overview-content .oc-statistic';
  const leads=['消耗(元)\n0.00\n0.00%','私信留资数\n0\n0.00%','转化成本（元）\n0.00\n0.00%'];
  data[key]=leads;assert(check());
  for(const other of [[...leads,'展示次数\n2'],[leads[0],leads[1],leads[1]],[leads[0],'私信留资数\n1',leads[2]],
    [leads[0],leads[1],'转化成本(元)\n--'],['消耗(元)\n1.00',...leads.slice(1)]]){
    data[key]=other;assert(!check());
  }
});

function picker(start,end,reuse=false){
  const fields=['开始时间','结束时间'],values=[start,end],visited=[];
  const slots=[];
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
      // The calendar can repaint the same first cell in place. In particular
      // 2026-03-01 and 2026-02-01 are both Sundays.
      return reuse?days.map((day,i)=>Object.assign(slots[i]??={},day)):days;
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

test('in-place calendar redraw resumes at the exact February gap and reaches all 749 days',async()=>{
  const p=picker('2026-03-28','2026-04-26',true);
  let end='2026-03-27',days=276;
  while(end>='2024-12-10'){
    const start=shift(end,-29)<'2024-12-10'?'2024-12-10':shift(end,-29);
    await selectReportDates({start,end},p.ui);
    assert.deepEqual(p.values,[start,end]);
    days+=1+(Date.parse(end)-Date.parse(start))/86400000;
    end=shift(start,-1);
  }
  assert.equal(days,749);
  const cold=picker('2026-12-23','2026-12-29',true);
  await selectReportDates({start:'2026-02-26',end:'2026-03-27'},cold.ui);
  assert.deepEqual(cold.values,['2026-02-26','2026-03-27']);
});

test('overlapping pages are re-read as disjoint halves and acknowledged as one window',async()=>{
  const range={start:'2026-03-28',end:'2026-04-26'},calls=[];
  const sample=async r=>{
    calls.push(r);
    if(r===range)throw Error('重复的日期和对象 ID');
    return {...r,backfill:true,account:'12345',today:'2026-12-29',metric:'转化数',
      project:[{day:r.start,objectId:'33333'}],video:[{day:r.end,objectId:'44444'}]};
  };
  const whole=await readCheckedRange(range,sample);
  assert.deepEqual(calls,[range,{start:range.start,end:'2026-04-11'},{start:'2026-04-12',end:range.end}]);
  assert.equal(whole.start,range.start);
  assert.equal(whole.end,range.end);
  assert.deepEqual(whole.project.map(v=>v.day),[range.start,'2026-04-12']);
  assert.deepEqual(whole.video.map(v=>v.day),['2026-04-11',range.end]);
  for(const field of ['account','today','start','end','metric','backfill']){
    await assert.rejects(readCheckedRange(range,async r=>{
      const v=await sample(r);
      return r.start===range.start?v:{...v,[field]:field==='backfill'?false:'unexpected'};
    }),/分段报表/);
  }
  let attempts=0;
  await assert.rejects(readCheckedRange(range,()=>{attempts++;throw Error('重复的日期和对象 ID')}),/重复/);
  assert.equal(attempts,3);
  await assert.rejects(readCheckedRange(range,()=>{attempts++;throw Error('登录失败')}),/登录失败/);
  assert.equal(attempts,4);
});

test('retry a dense month down to disjoint single days and reject any remaining duplicate or metric drift',async()=>{
  const range={start:'2025-12-31',end:'2026-01-29'};
  const dates=Array.from({length:30},(_,i)=>shift(range.start,i));
  const load=async r=>{
    assert(r.end<=shift(r.start,4));
    if(r.start!==r.end)throw Error('重复的日期和对象 ID');
    return {...r,backfill:true,account:'12345',today:'2026-12-29',metric:'转化数',
      project:[{day:r.start,objectId:'55555'}],video:[]};
  };
  const whole=await readCheckedRange(range,load,true);
  assert.deepEqual(whole.project.map(r=>r.day),dates);
  assert.equal(whole.end,range.end);
  await assert.rejects(readCheckedRange(range,async r=>{
    if(r.start===range.end)throw Error('重复的日期和对象 ID');
    return load(r);
  },true),/重复/);
  await assert.rejects(readCheckedRange(range,async r=>{
    const row=await load(r);
    return r.start===range.end?{...row,metric:'线索留资数(计费时间)'}:row;
  },true),/分段报表/);
});

test('historical hour lookups never request 30 days even while bridging old calendar ranges',async()=>{
  const p=picker('2026-12-23','2026-12-29',true);
  const target={start:'2024-12-10',end:'2024-12-16'};
  await selectReportDates(target,{...p.ui,maxDays:7});
  assert.deepEqual(p.values,[target.start,target.end]);
  assert(p.visited.length>1);
  for(const [start,end] of p.visited)assert(Date.parse(end)-Date.parse(start)<=6*86400000);
});

test('local finance matches the outer and embedded account, and counts non-overlapping expense columns',()=>{
  const script=readFileSync(new URL('../runner/financial-history.js',import.meta.url),'utf8');
  const [scope,notice,expense]=runInNewContext(script+'\n[financialScope,financialNotice,localExpense]');
  const origin='https://localads.chengzijianzhan.cn',id='12345';
  const url=new URL(origin+'/cg_trade/finance/flow/list?aadvid=12345&advid=12345&aavid=12345&account_id=12345');
  assert.ok(scope(url,id,origin,true));assert.ok(!scope(url,id,'https://ad.oceanengine.com',true));
  for(const k of ['aadvid','advid','aavid','account_id']){
    const a=new URL(url);a.searchParams.delete(k);assert.ok(!scope(a,id,origin,true));
    a.searchParams.set(k,'12346');assert.ok(!scope(a,id,origin,true));
    a.searchParams.set(k,id);a.searchParams.append(k,id);assert.ok(!scope(a,id,origin,true));
  }
  const msg='挂接代理商的账户不显示代理商充值记录，请移步财务流水总转入/总转出页面查阅代理商加款/减款记录';
  assert.ok(notice(msg,true,true));assert.ok(!notice(msg,true,false));assert.ok(!notice(msg,false,true));
  assert.ok(!notice('对账公式加载失败',true,false));assert.ok(!notice('账户异常',true,true));
  const names=['余额总消耗(元)','非赠款消耗(元)','赠款消耗(元)','共享钱包消耗(元)','消返红包消耗(元)','立减红包消耗(元)','共享赠款消耗(元)'];
  const at=i=>['1,020.15','1000','20.15','0.35','1','2','3'][i];
  assert.equal(expense(names,at),102650);assert.equal(expense(names.slice(0,-1),at),102350);
  assert.throws(()=>expense(names.slice(1),at));assert.throws(()=>expense([...names,names[0]],at));
  assert.throws(()=>expense(names,()=>'-'));assert.throws(()=>expense(names,()=>'-1.27'));
});

test('mobile spend uses raw order IDs locally and rejects duplicate pages or wrong totals',()=>{
  const script=readFileSync(new URL('../runner/local-channels.js',import.meta.url),'utf8');
  const [money,dates]=runInNewContext(script+'\n[placementMoney,placementDates]');
  const rows=[{day:'2026-01-02',id:'12345',cents:72},{day:'2026-01-02',id:'12346',cents:13},{day:'2026-01-01',id:'12345',cents:3}];
  assert.equal(money('1,232.20'),123220);assert.throws(()=>money('-'));assert.throws(()=>money('1.378'));
  assert.deepEqual(JSON.parse(JSON.stringify(dates(rows,88,3))),[{day:'2026-01-01',cents:3},{day:'2026-01-02',cents:85}]);
  assert.throws(()=>dates(rows,88,2));assert.throws(()=>dates(rows,87,3));
  assert.throws(()=>dates([...rows,rows[0]],160,4));
});
test('preview pagination fallback keeps the entire closed history and a separately verified preview',async()=>{
  const {recentPreview}=await import('../runner/local-report.cjs');
  const range={start:'2026-12-26',end:'2027-01-01'},yesterday='2026-12-31';
  const fixture={account:'12345',today:range.end,metric:'转化数',end:yesterday,empty:false};
  const run=async changes=>recentPreview(range,yesterday,async p=>{
    if(p===range)throw Error('重复的日期和对象 ID');
    if(p.start===yesterday)return {...fixture,start:p.start,preview:{project:{cents:47}},project:[],...changes};
    return {...fixture,start:p.start,project:[{day:range.start,cents:58}]};
  });
  const r=await run({});assert.equal(r.project[0].cents,58);assert.equal(r.preview.project.cents,47);
  for(const change of [{account:'12347'},{metric:'其他'},{end:range.end},{preview:null}])await assert.rejects(run(change));
  await assert.rejects(recentPreview(range,yesterday,async()=>{throw Error('账户')}),/账户/);
  let reads=0;
  await assert.rejects(recentPreview(range,yesterday,async()=>{reads++;throw Error('翻页期间汇总有变化')}),/汇总有变化/);
  assert.equal(reads,1);
});

test('channel pagination discards repeated orders, checks disjoint subranges and reconciles the original total',async()=>{
  const code=readFileSync(new URL('../runner/local-channels.js',import.meta.url),'utf8');
  const read=runInNewContext(code+'\nplacementWindow');
  const range={start:'2024-02-28',end:'2024-03-01'};
  const collect=async v=>{
    if(v.start!==v.end)throw Error('重复的日期和对象 ID');
    return [{day:v.start,cents:31}];
  };
  const result=await read(range,93,async v=>v.start===v.end?31:62,collect);
  assert.equal(result.map(r=>r.day).join(),'2024-02-28,2024-02-29,2024-03-01');
  await assert.rejects(read(range,97,async v=>v.start===v.end?31:62,collect),/合计/);
  await assert.rejects(read(range,93,async()=>31,async()=>{throw Error('身份')}),/身份/);
});

test('one-day mobile summary requires the selected day, row count, table sum and independent card amount',()=>{
  const code=readFileSync(new URL('../runner/local-channels.js',import.meta.url),'utf8');
  const dates=runInNewContext(code+'\nplacementDates'),day='2026-05-16';
  const rows=[{day,id:'12345',cents:42},{day,id:'12345',cents:11}];
  assert.throws(()=>dates(rows,53,2),/重复/);
  assert.throws(()=>dates(rows,53,1,day),/合计/);
  assert.throws(()=>dates(rows,55,2,day),/合计/);
  assert.throws(()=>dates(rows,53,2,'2026-05-15'),/日期/);
  assert.deepEqual(JSON.parse(JSON.stringify(dates(rows,53,2,day))),[{day,cents:53}]);
});
