import {createHmac,randomUUID} from 'node:crypto';
import {BadInput,check,pick} from './domain.mjs';
import {keyFile,pack,unpack} from './vault.mjs';
import {incidents} from './webhook-store.mjs';
import {dailyTiming,yesterday} from './daily-digest.mjs';

const providers={
  feishu:/^https:\/\/open\.feishu\.cn\/open-apis\/bot\/v2\/hook\/[A-Za-z0-9_-]{8,256}$/,
  dingtalk:/^https:\/\/oapi\.dingtalk\.com\/robot\/send\?access_token=[A-Za-z0-9_-]{8,256}$/,
  wecom:/^https:\/\/qyapi\.weixin\.qq\.com\/cgi-bin\/webhook\/send\?key=[A-Za-z0-9_-]{8,256}$/
};
const kinds=Object.keys(providers);
const minute=60000;
const retryAt=(now,n)=>now+minute*[1,5,15,60,360][Math.min(n-1,4)];
const bj=t=>new Date(t+480*minute).toISOString().slice(0,16).replace('T',' ');
const sign=(key,text)=>createHmac('sha256',key).update(text,'utf8').digest('base64');
function validate(kind,url,secret){
  check(typeof url==='string'&&providers[kind].test(url),'请粘贴该平台的完整 HTTPS 群机器人 Webhook 地址，不要附加签名参数');
  check(typeof secret==='string'&&(!secret||(kind!=='wecom'&&/^[^\s\p{Cc}]{1,512}$/u.test(secret))),'请核对机器人签名密钥');
  return {kind,url,secret};
}

export function webhookRequest({kind,url,secret=''},text,now){
  pick(kind,kinds,'通知渠道');
  validate(kind,url,secret);
  const dest=new URL(url);
  const payload=kind==='feishu'?{msg_type:'text',content:{text}}:{msgtype:'text',text:{content:text}};
  if(secret&&kind==='feishu'){
    payload.timestamp=String(Math.floor(now/1000));
    payload.sign=sign(payload.timestamp+'\n'+secret,'');
  }
  if(secret&&kind==='dingtalk'){
    dest.searchParams.set('timestamp',String(now));
    dest.searchParams.set('sign',sign(secret,now+'\n'+secret));
  }
  return {url:dest.href,payload};
}

async function deliver(connection,text,now,request){
  const {url,payload}=webhookRequest(connection,text,now);
  try{
    const response=await request(url,{method:'POST',redirect:'error',credentials:'omit',
      headers:{'Content-Type':'application/json; charset=utf-8'},body:JSON.stringify(payload),signal:AbortSignal.timeout(8000)});
    if(!response.ok){
      await response.body?.cancel();
      return 'HTTP '+response.status+'，请检查机器人权限和频率限制';
    }
    let size=0;
    const buffers=[];
    for await(const chunk of response.body){
      if((size+=chunk.length)>32768)return '机器人响应过大';
      buffers.push(chunk);
    }
    let data;
    try{data=JSON.parse(Buffer.concat(buffers).toString('utf8'))}
    catch{return '未收到有效的机器人回执'}
    const code=connection.kind==='feishu'?(data?.code??data?.StatusCode):data?.errcode;
    if(code===0||code==='0')return '';
    return '机器人未确认接收'+(Number.isInteger(code)?'（错误码 '+code+'）':'')+'，请检查地址、签名、关键词和 IP 白名单';
  }catch(e){
    return e?.name==='TimeoutError'?'发送超时，请检查网络':'连接失败，请检查服务器网络或机器人地址';
  }
}

// Rebuild from live problems on every retry. Only an acknowledged send marks
// an incident as announced. A failed test never changes automatic delivery.
function changes(snapshot,row,now){
  const {open,tracked}=incidents(snapshot,row,now);
  const before=row.delivery.sent||{},sent={},warnings=[],resolved=[];
  for(const [key,{source,title,problem,advice,ready}] of open){
    const prior=before[key];
    if(!ready){if(prior)sent[key]=prior;continue}
    sent[key]={source,title,problem};
    if(prior?.problem!==problem)warnings.push(title+' · '+problem+(advice?'（'+advice+'）':''));
  }
  for(const [key,old] of Object.entries(before)){
    if(open.has(key))continue;
    // Exclude removed pairings and disabled tasks. An official report
    // recovers when all of its open issues have been reconciled.
    if(row.recovery&&(tracked.has(key)||old.source==='api'))resolved.push(old.title+' · 已恢复');
  }
  const total=warnings.length+resolved.length;
  if(!total)return {sent};
  const parts=[];
  if(warnings.length)parts.push('异常 '+warnings.length+' 项');
  if(resolved.length)parts.push('恢复 '+resolved.length+' 项');
  const lines=[...warnings,...resolved].slice(0,9);
  if(total>lines.length)lines.push('其余 '+(total-lines.length)+' 项请在工作台查看');
  const text=['【AdHub】'+parts.join(' · '),...lines,'北京时间 '+bj(now),'查看「数据来源」或「账户管理」'].join('\n');
  return {sent,text};
}

export function createWebhooks(store,{dbPath=':memory:',clock=Date.now,request=fetch}={}){
  const vault=keyFile(dbPath,'.webhook-key'),busy=new Set();
  let timer,stopped=false;
  const read=row=>{
    try{
      const value=unpack(vault(false),row.encrypted);
      if(value.kind!==row.kind)throw Error();
      return validate(row.kind,value.url,value.secret);
    }catch{throw new BadInput('无法解锁通知配置，请恢复 .webhook-key 文件或重新填写机器人地址')}
  };
  function status(){
    const rows=store.list();
    return kinds.map(kind=>{
      const row=rows.find(r=>r.kind===kind);
      if(!row)return {kind,configured:false,enabled:false};
      const {rev,enabled,signed,idle,recovery,delivery:d}=row;
      const schedule=dailyTiming(row.daily,d.report,clock());
      return {kind,rev,configured:true,enabled,signed,idle,recovery,last:d.last,test:d.test,next:d.next,
        daily:row.daily,report:d.report,nextReport:schedule?.next};
    });
  }
  async function action(input){
    const kind=pick(input.kind,kinds,'通知渠道'),op=pick(input.op,['save','remove','test','preview','daily'],'操作');
    const row=store.list().find(r=>r.kind===kind),now=clock();
    check(!busy.has(kind),'正在发送，请稍后再试');
    check((input.rev??null)===(row?.rev??null),'通知设置已变化，请刷新后重试');
    if(op==='preview'){
      const cfg=store.reports.config({...input.daily,enabled:true},now);
      return {ok:true,preview:store.reports.build(cfg,yesterday(now))};
    }
    if(op==='daily'){
      check(row,'请先保存机器人地址');
      const daily=store.reports.config(input.daily,now);
      const {encrypted,signed,enabled,recovery,idle,since,delivery}=row;
      if(daily.enabled&&row.daily?.enabled&&daily.time===row.daily.time)daily.from=row.daily.from;
      // Editing a schedule must not send a second copy of a confirmed day.
      if(!daily.enabled||daily.from!==row.daily?.from){
        if(delivery.report?.problem||delivery.report?.waiting)delete delivery.report;
      }
      store.save(kind,randomUUID(),{encrypted,signed,enabled,recovery,idle,since,daily},delivery);
      return {ok:true};
    }
    if(op==='save'){
      const {enabled,recovery,idle}=input;
      check(typeof enabled==='boolean'&&typeof recovery==='boolean','请确认通知设置');
      pick(idle,[0,2,4,8,12,26,48],'未同步提醒间隔');
      const fresh=typeof input.url==='string'&&!!input.url.trim();
      check(fresh||row,'请先填写机器人地址');
      const prior=fresh?null:read(row);
      check(input.secret==null||typeof input.secret==='string','签名密钥格式无效');
      const provided=input.secret?.trim()||'';
      check(!provided||!input.clearSecret,'请勿同时移除和填写密钥');
      const conn=validate(kind,fresh?input.url.trim():prior.url,provided||(input.clearSecret?'':prior?.secret||''));
      let encrypted;
      try{encrypted=pack(vault(true),conn)}catch{throw new BadInput('保存失败，请检查数据目录及通知密钥文件权限')}
      const delivery=fresh?{}:{...row.delivery};
      if(!enabled||!row?.enabled||fresh||provided||input.clearSecret){
        delete delivery.next;delete delivery.tries;
      }
      if(!enabled||!row?.enabled)delete delivery.sent;
      if(!idle&&delivery.sent)for(const [key,state] of Object.entries(delivery.sent))if(state.source==='idle')delete delivery.sent[key];
      // A different destination must opt in separately before receiving any spend.
      store.save(kind,randomUUID(),{encrypted,signed:!!conn.secret,enabled,recovery,idle,daily:fresh?undefined:row.daily,
        since:enabled&&row?.enabled&&!fresh?row.since:now},delivery);
      return {ok:true};
    }
    check(row,'请先保存通知设置');
    if(op==='remove'){store.remove(kind,row.rev);return {ok:true}}
    const d=row.delivery;
    check(!d.test||now-d.test.at>=30000,'测试过于频繁，请在 30 秒后再试');
    busy.add(kind);
    try{
      const problem=await deliver(read(row),'【AdHub】报错通知测试\n机器人连接正常。这是测试消息。\n北京时间 '+bj(now),now,request);
      if(!stopped)store.receipt(kind,row.rev,{...d,test:{at:now,problem}});
      return {ok:!problem,problem};
    }finally{busy.delete(kind)}
  }
  async function transmit(row,text,now){
    try{return await deliver(read(row),text,now,request)}
    catch{return '无法读取通知配置，请重新保存机器人地址'}
  }
  async function sendAlert(row,snapshot,now){
    const {kind,rev,delivery:d}=row;
    const {text,sent}=changes(snapshot,row,now);
    if(!text){
      if(d.next||JSON.stringify(d.sent||{})!==JSON.stringify(sent))
        store.receipt(kind,rev,{...d,sent,next:null,tries:0});
      return;
    }
    const problem=await transmit(row,text,now);
    if(stopped)return;
    const tries=problem?(d.tries||0)+1:0;
    store.receipt(kind,rev,{...d,sent:problem?d.sent:sent,tries,next:problem?retryAt(now,tries):null,last:{at:now,problem}});
  }
  async function sendReport(row,timing,now){
    const {day,last,until}=timing,{kind,rev,delivery:d}=row;
    const report=store.reports.build(row.daily,day);
    const {missing,count}=report;
    if(missing&&now<until){
      if(!last?.waiting||last.missing!==missing){
        d.report={day,waiting:true,until,missing,count};
        store.receipt(kind,rev,d);
      }
      return;
    }
    const problem=await transmit(row,report.text,now);
    if(stopped)return;
    const tries=problem?(last?.tries||0)+1:0;
    d.report={day,at:now,missing,count,problem,tries,next:problem?retryAt(now,tries):null};
    store.receipt(kind,rev,d);
  }
  async function tick(){
    if(stopped)return;
    const now=clock();
    let snapshot;
    // Serialize both deliveries within a channel so neither receipt can
    // overwrite the other. Independent clocks keep alarm backoff local.
    await Promise.all(store.list().map(async row=>{
      const {kind,delivery:d}=row;
      const alert=row.enabled&&!(d.next>now);
      const timing=dailyTiming(row.daily,d.report,now);
      if(busy.has(kind)||(!alert&&!timing?.due))return;
      busy.add(kind);
      try{
        if(timing?.due)await sendReport(row,timing,now);
      }finally{
        try{
          if(!stopped&&alert)await sendAlert(row,snapshot??=store.snapshot(),now);
        }finally{busy.delete(kind)}
      }
    }));
  }
  function start(){
    if(timer||stopped)return;
    const run=()=>tick().catch(()=>console.error('AdHub notification check failed'));
    timer=setInterval(run,minute);timer.unref();setImmediate(run);
  }
  return {status,action,start,tick,busy:()=>busy.size>0,close(){stopped=true;clearInterval(timer)}};
}
