import {serverAnalysis} from './ai-server.mjs';
import {aiRoute} from './ai-route.mjs';
import { followupWorkbook } from './followup.mjs';
import { upload,serve,remove } from './media.mjs';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { openStore, spaceOf } from './store.mjs';
import { BadInput, check, version, dayNow } from './domain.mjs';
import { failure, rpc, protocolOf, supported, modern } from './protocol.mjs';
import { webPassword } from './password.mjs';
import { createAuth } from './auth.mjs';
import { automation } from './automation.mjs';
import {offlineBridge} from './offline.mjs';
import {createWebhooks} from './webhooks.mjs';

const localHost=h=>['localhost','127.0.0.1','::1','[::1]'].includes(h);
export function validateAccess({host,origin},env=process.env){
  const password=env.ADHUB_PASSWORD||'',token=env.ADHUB_MCP_TOKEN||'';
  const local=localHost(host)&&(!origin||localHost(new URL(origin).hostname));
  if(!local&&(!origin||password.length<12))throw Error('非本机部署须设置 ADHUB_ORIGIN 和至少 12 位 ADHUB_PASSWORD');
  if(token&&token.length<24)throw Error('ADHUB_MCP_TOKEN 至少 24 位');
  if(password&&token===password)throw Error('MCP 令牌和网页登录密码不能相同');
  return {local,password,token};
}

export function createWeb(shared,updates,{makeAnalysis=serverAnalysis}={}){
  const {host,port,dbPath,mcpPath,sessions,attempts,states}=shared;
  let {origin,address,bindOrigin}=shared;
  const offline=offlineBridge(shared,updates);
  const env=process.env;
  let {local,password,token}=validateAccess(shared,env);

  const types={html:'text/html',css:'text/css',js:'text/javascript',svg:'image/svg+xml'};
  const assets=new Map(['index.html','app.js','openai.js','ai-subscriptions.js','delivery.js','creative-review.js','cpa.js','sales.js','accounts.js','allocation.js','analysis.js','people.js','adjustments.js','feedback.js','reports.js','planning.js','studio.js','manage.js','connect.js','webhooks.js','insights.js','view.js','import.js','style.css','icons.svg','mark.svg'].map(f=>[
    f==='index.html'?'/':'/'+f,[types[f.split('.').pop()],readFileSync(new URL('../public/'+f,import.meta.url))]
  ]));
  // Keep every icon available synchronously, even with no-store responses.
  const symbols=assets.get('/icons.svg')[1].toString()
    .replace('<svg ','<svg aria-hidden="true" width="0" height="0" style="position:absolute" ')
    .replaceAll('<symbol id="','<symbol id="adhub-icon-');
  const page=assets.get('/');
  page[1]=Buffer.from(page[1].toString().replace('<!-- icon-sprite -->',()=>symbols));
  const same=(a,b)=>Buffer.byteLength(a)===Buffer.byteLength(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
  const keyOf=req=>req.headers.cookie?.match(/(?:^|; *)adhub=([a-f0-9]{64})(?:;|$)/)?.[1];
  function loginOK(req){return !credentials.enabled || (sessions.get(keyOf(req))??0)>Date.now()}
  function cookie(t,age){
    return 'adhub='+t+'; Path=/; HttpOnly; SameSite=Strict; Max-Age='+age+(origin.startsWith('https:')?'; Secure':'');
  }
  const store=openStore(dbPath);
  const proxy=aiRoute(store,dbPath);
  const ai=makeAnalysis(store.ai,proxy,dbPath);
  let auth,jobs,hooks,credentials,checkingPassword=false;
  function updateStatus(){
    const status=updates.status();
    // Old versions only understand the initial .env password.
    const blocked=credentials.changed&&status.previous&&(/^0\.([0-4]\.\d+|5\.[01])$/.test(status.previous)||
      status.previous==='0.5.2'&&credentials.requiresWideInput);
    return blocked?{...status,rollbackBlocked:true}:status;
  }
  function connect(){
    auth=createAuth(store,{address,states,dbPath});
    jobs=automation(store,auth);
    hooks=createWebhooks(store.webhooks,{dbPath});
  }
  try{
    credentials=webPassword(store,password,token);
    connect();
    store.review();
    check(rpc(store,{jsonrpc:'2.0',id:1,method:'tools/list'}).result.tools.length>=5,'MCP 自检失败');
  }catch(e){store.close();throw e}
  async function handle(req,res){
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy',"default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    const send=(status,value)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(value===undefined?undefined:JSON.stringify(value))};
    const ok=value=>send(200,value);
    try{
      let uri;
      try {uri=new URL(req.url,'http://localhost')}catch{return send(400,{error:'请求地址无效'})}
      const path=uri.pathname;
      // The panel may probe the upstream via loopback without the public Host.
      // This route discloses readiness only, even when accessed through the proxy.
      if((req.method==='GET'||req.method==='HEAD')&&path==='/healthz')return ok({ok:true});
      const allowed=origin?[origin]:['http://127.0.0.1:'+port,'http://localhost:'+port,'http://[::1]:'+port];
      // Before activation, serve only the sign-in screen and require a matching
      // browser Origin plus the generated password before binding an HTTPS host.
      const site=req.headers.origin;
      const onboarding=!!bindOrigin;
      if(onboarding){
        const external=req.headers.host&&URL.parse('https://'+req.headers.host);
        if(external&&external.host===req.headers.host&&external.origin==='https://'+req.headers.host)
          allowed.push(external.origin);
      }
      if(!allowed.some(s=>new URL(s).host===req.headers.host) || (site&&(!allowed.includes(site)||new URL(site).host!==req.headers.host)))
        return send(403,{error:'来源未获准，请使用配置的访问地址'});
      const get=req.method==='GET',post=req.method==='POST',mcp=path==='/mcp';
      if(onboarding&&!(get&&assets.has(path))&&!(post&&path==='/api/login'))
        return send(401,{error:'请先完成首次登录',setup:true});
      if(get&&path==='/oauth/ocean/callback'){
        const nonce=req.headers.cookie?.match(/(?:^|; *)adhub_oauth=([a-f0-9]{64})(?:;|$)/)?.[1];
        let outcome='ok';
        try{await auth.complete(Object.fromEntries(uri.searchParams),nonce)}catch{outcome='error'}
        res.setHeader('Set-Cookie',auth.cookie(''));
        res.writeHead(303,{Location:'/?oauth='+outcome+'#data'});return res.end();
      }
      const desktop=post&&['/api/desktop/ai','/api/desktop/daily','/api/desktop/login-profile','/api/desktop/detail-sync','/api/desktop/delivery'].includes(path);
      if(desktop){
        if(!credentials.enabled||!store.desktop.owner(req.headers.authorization))return send(401,{error:'请重新配对桌面助手'});
      }else if(mcp){
        if(!token)return send(404,{error:'未启用远程 MCP'});
        if(!same(req.headers.authorization||'','Bearer '+token)){
          res.setHeader('WWW-Authenticate','Bearer');return send(401,{error:'MCP 令牌无效'});
        }
        if(!post){res.setHeader('Allow','POST');return send(405,{error:'POST only'})}
      }else if(get&&assets.has(path)){
        const [type,data]=assets.get(path);
        res.writeHead(200,{'Content-Type':type+'; charset=utf-8'});return res.end(data);
      }else if(!loginOK(req)&&path!=='/api/login')return send(401,{error:'请登录'});
      const q=Object.fromEntries(uri.searchParams);
      if(path==='/api/studio/video'){
        if(get||req.method==='HEAD')return await serve(store.studio,dbPath,req,res,q);
        if(post){
          check(allowed.includes(req.headers.origin)&&new URL(req.headers.origin).host===req.headers.host,'请从工作台上传原片');
          return ok(await upload(store.studio,dbPath,req,q));
        }
      }
      if(get)return await store.scoped(q.subject,async()=>{
        const space=spaceOf(q.space);
        if(path==='/api/insights')return ok(store.detailSync.insights(q));
        if(path==='/api/audience')return ok(store.detailSync.audience(q));
        if(path==='/api/analysis')return ok(store.analysis.read(q,true));
        if(path==='/api/desktop/placement')return ok(store.detailSync.placement(q));
        if(path==='/api/desktop/differences')return ok(store.desktop.differences.list(q));
        if(path==='/api/adjustments/targets')return ok(store.adjustments.targets(space));
        if(path==='/api/adjustments')return ok(store.adjustments.list(q,true));
        if(path==='/api/effects')return ok(store.adjustments.effects(q,true));
        if(path==='/api/quality')return ok(store.quality.list(q));
        if(path==='/api/quality/followup.xlsx'){
          const file=await followupWorkbook(store.quality.exportRows({...q,mode:'feedback'}),space);
          res.writeHead(200,{'Content-Type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            'Content-Disposition':'attachment; filename="AdHub-'+space+'-CRM.xlsx"'});
          return res.end(file);
        }
        if(path==='/api/quality/export')return ok(store.quality.exportRows(q));
        if(path==='/api/reports')return ok(store.reports.read(q,true));
        if(path==='/api/goals')return ok(store.planning.list(q));
        if(path==='/api/strategies')return ok(store.knowledge.list(q,true));
        if(path==='/api/strategies/source')return ok(store.knowledge.candidate(q));
        if(path==='/api/studio/library')return ok(store.studio.library(q,true));
        if(path==='/api/studio/experiments')return ok(store.studio.studies(q,true));
        if(path==='/api/studio/targets')return ok(store.studio.listTargets(space));
        if(path==='/api/idea')return ok(store.idea(space,q.id));
        if(path==='/api/info')return ok({version,today:dayNow(),live:store.catalog('live'),subjects:store.subjects(),savedPages:store.savedPages(),
          runtime:{node:process.versions.node,port,local},
          hasPassword:credentials.enabled,remoteMcp:!!token,apiEnabled:{ad:auth.canUse('ad'),local:auth.canUse('local')},
          desktopLinks:store.desktop.list(),webhooks:hooks.status(),oauth:auth.status(),oceanMcp:auth.source(),updates:updateStatus(),
          localSetup:local?{node:process.execPath,path:mcpPath,db:env.ADHUB_DB||env.ADHUB_DATA_DIR?dbPath:null}:null});
        if(path==='/api/accounts')return ok(store.accounts.list());
        if(path==='/api/allocation')return ok(store.allocate(q));
        if(path==='/api/jobs')return ok({schedules:store.jobs.list(),pending:store.jobs.tasks(100),recent:store.jobs.tasks(10,0,true)});
        if(path==='/api/cpa')return ok(store.cpa.read(q));
        if(path==='/api/creative-review')return ok(store.creativeReview.read(q));
        if(path==='/api/sales')return ok(store.sales(q));
        if(path==='/api/review')return ok(store.review(q,true,q.pending==='1'));
        if(path==='/api/suggestions')return ok({...store.list(space,q.status,q.limit,q.offset),unread:store.list(space,'new',0).total,last:store.last(space),batch:store.batches(space)[0]?.id??0,revision:store.revision(),today:dayNow()});
        if(path==='/api/batches')return ok(store.batches(space));
        return send(404,{error:'地址不存在'});
      });
      if(!post)return send(404,{error:'地址不存在'});
      if(req.headers['content-type']?.split(';')[0].trim()!=='application/json')return send(415,{error:'请提交 JSON'});
      const changing=path==='/api/password';
      if(changing&&(!credentials.enabled||!site||!allowed.includes(site)))
        return send(403,{error:'请从已登录的工作台修改密码'});
      const chunks=[];let bytes=0;
      for await(const buf of req){
        bytes+=buf.length;
        if(bytes>(['/api/desktop/daily','/api/desktop/detail-sync','/api/desktop/delivery','/api/delivery/preview','/api/delivery/apply','/api/import','/api/import/preview','/api/breakdown/preview','/api/breakdown/apply','/api/feedback/preview','/api/feedback/apply'].includes(path)?16:1)*1024*1024)return send(413,{error:changing||path==='/api/login'?'请求体超过服务大小限制':'请求过大，请分批导入'});
        chunks.push(buf);
      }
      let body;
      try{body=JSON.parse(Buffer.concat(chunks).toString())}
      catch{return send(400,mcp?failure(null,-32700,'Parse error'):{error:'JSON 格式错误'})}
      if(mcp){
        const proto=req.headers['mcp-protocol-version'];
        if(proto&&!supported.includes(proto))return send(400,failure(body?.id??null,-32022,'Unsupported protocol version',{supported,requested:proto}));
        if((proto===modern||protocolOf(body)===modern)&&(proto!==protocolOf(body)||req.headers['mcp-method']!==body.method||
          (body.method==='tools/call'&&req.headers['mcp-name']!==body.params?.name)))
          return send(400,failure(body?.id??null,-32600,'MCP header mismatch'));
        const out=rpc(store,body,'http');
        return out===null?send(202):send(out.error?.code===-32600?400:200,out);
      }
      check(body&&typeof body==='object'&&!Array.isArray(body),'需要 JSON 对象');
      if(body.space!==undefined)spaceOf(body.space);
      if(body.query?.space!==undefined)spaceOf(body.query.space);
      if(desktop){
        if(path==='/api/desktop/ai'){
          const owner=store.desktop.owner(req.headers.authorization);
          check(owner,'请重新配对桌面助手');
          if(body.op==='tls')return ok(await proxy.exchange(owner,body));
          const result=store.ai.worker(owner,body,body.op==='poll'?proxy.version():null);
          if(body.op==='finish')proxy.close(body.id);
          return ok(result);
        }
        if(path==='/api/desktop/detail-sync')return ok(store.detailSync.call(store.desktop.owner(req.headers.authorization),body));
        if(path==='/api/desktop/delivery')return ok(store.delivery.apply(body,store.desktop.owner(req.headers.authorization)||null));
        if(path==='/api/desktop/login-profile')return ok(store.desktop.syncLogin(req.headers.authorization,body));
        try{
          check(!jobs.busy(),'工作台正在同步，请稍后重试');
          return ok(store.desktop.receive(req.headers.authorization,body));
        }catch(err){
          if(err instanceof BadInput&&body.recheck===undefined)store.desktop.failure(req.headers.authorization,err.message);
          throw err;
        }
      }
      // A password change may have revoked this session while the body streamed.
      if(path!=='/api/login'&&!loginOK(req))return send(401,{error:'请重新登录'});
      if(path==='/api/login'||changing){
        if(onboarding&&(!bindOrigin||!site||!allowed.includes(site)))return send(403,{error:'请从本机或 HTTPS 域名首次登录'});
        const addr=req.socket.remoteAddress,ts=Date.now();
        const hits=(attempts.get(addr)||[]).filter(t=>t>ts-60000);
        if(hits.length>=10)return send(429,{error:'尝试过于频繁，请稍候'});
        if(checkingPassword)return send(429,{error:'正在验证密码，请稍后再试'});
        checkingPassword=true;
        try{
          if(!await credentials.matches(changing?body.currentPassword:body.password)){
            attempts.set(addr,[...hits,ts]);
            return send(changing?400:401,{error:changing?'当前密码不正确':'密码错误'});
          }
          if(changing){
            await credentials.change(body,()=>loginOK(req));
            sessions.clear();attempts.clear();states.clear();
            res.setHeader('Set-Cookie',cookie('',0));
            return ok({ok:true});
          }
          credentials.loggedIn();
        }finally{checkingPassword=false}
        if(onboarding){
          bindOrigin(site);
          bindOrigin=null;
          origin=address=site;
          Object.assign(shared,{origin,address,bindOrigin:null});
          local=validateAccess(shared,env).local;
          jobs.close();hooks.close();connect();jobs.start();hooks.start();ai.start();
        }
        for(const [k,v] of sessions)if(v<=ts)sessions.delete(k);
        const s=randomBytes(32).toString('hex');
        sessions.set(s,ts+43200000);attempts.delete(addr);
        res.setHeader('Set-Cookie',cookie(s,43200));return ok({ok:true});
      }
      if(path==='/api/logout'){sessions.delete(keyOf(req));res.setHeader('Set-Cookie',cookie('',0));return ok({ok:true})}
      if(path==='/api/webhooks'){
        check(credentials.enabled&&site&&allowed.includes(site)&&auth.status().secure,'请从已登录的 HTTPS 工作台管理通知');
        const result=await hooks.action(body);
        return ok({...result,channels:hooks.status()});
      }
      if(path==='/api/ai-route'){
        check(credentials.enabled&&site&&allowed.includes(site)&&site.startsWith('https://'),'请从 HTTPS 工作台设置代理');
        return ok(await proxy.manage(body));
      }
      if(path==='/api/ai/subscriptions'){
        if(['save','run','preview'].includes(body.op))check(credentials.enabled&&site&&allowed.includes(site)&&site.startsWith('https://'),'请从已登录的 HTTPS 工作台管理分析费用');
        const result=store.scoped(body.subject,()=>store.ai.subscriptions(body));
        if(body.op==='run'&&result.state==='等待执行')ai.wake();
        return ok({...result,...ai.status()});
      }
      if(path==='/api/ai-server'||path==='/api/ai'&&body.executor==='server'){
        check(credentials.enabled&&site&&allowed.includes(site)&&site.startsWith('https://'),'请从 HTTPS 工作台管理服务端分析');
        if(path==='/api/ai-server')return ok(ai.manage(body));
      }
      if(path==='/api/ai'){
        const result=store.scoped(body.subject,()=>store.ai.control(body));
        if(body.executor==='server'&&body.op==='run')ai.wake();
        return ok({...result,...ai.status()});
      }
      if(path==='/api/desktop/login-note')return ok(store.desktop.saveLogin(body));
      if(path==='/api/desktop/differences'){
        check(!jobs.busy(),'工作台正在同步，请稍后重试');
        return ok(store.scoped(body.subject,()=>store.desktop.differences.decide(body)));
      }
      if(path==='/api/desktop/statistics')return ok(store.desktop.statistics(body));
      if(path==='/api/desktop/link'){
        check(credentials.enabled&&site&&allowed.includes(site)&&auth.status().secure,'请从已登录的 HTTPS 工作台配对');
        return ok(store.desktop.link(body));
      }
      if(path==='/api/delivery/preview')return ok(store.scoped(body.subject,()=>store.delivery.preview(body)));
      if(path==='/api/delivery/apply')return ok(store.scoped(body.subject,()=>store.delivery.apply(body)));
      if(path==='/api/breakdown/preview')return ok(store.analysis.preview(body));
      if(path==='/api/breakdown/apply')return ok(store.analysis.apply(body));
      if(path==='/api/adjustments')return ok(store.adjustments.change(body));
      if(path==='/api/feedback/preview')return ok(store.feedback.preview(body));
      if(path==='/api/feedback/apply')return ok(store.feedback.apply(body));
      if(path==='/api/import/preview')return ok(store.daily.preview(body));
      if(path==='/api/import')return ok(store.daily.apply(body));
      if(path==='/api/alerts/rules')return ok(store.saveRules(body));
      if(path==='/api/alerts/resolve')return ok(store.resolveAlert(body));
      if(path==='/api/goals')return ok(store.planning.change(body));
      if(path==='/api/strategies')return ok(store.knowledge.change(body));
      if(path==='/api/studio/asset')return ok(store.scoped(body.subject,()=>store.studio.assetAction(body)));
      if(path==='/api/studio/experiment')return ok(store.studio.studyAction(body));
      if(path==='/api/studio/remove-video')return ok(await remove(store.studio,dbPath,body));
      if(path==='/api/material/tags')return ok(store.setTags(body));
      if(path==='/api/decision')return ok(store.decide(body));
      if(path==='/api/accounts')return ok(await jobs.accounts(body));
      if(path==='/api/sync')return ok(await jobs.sync(body));
      if(path==='/api/ocean-mcp'){
        if(!site||!allowed.includes(site)||!credentials.enabled||!loginOK(req))
          return send(403,{error:'请从已登录的工作台管理巨量 MCP'});
        return ok(await auth.changeSource(body,()=>!jobs.busy()&&loginOK(req)));
      }
      if(path==='/api/oauth/begin'){
        const request=auth.begin();
        res.setHeader('Set-Cookie',auth.cookie(request.nonce));return ok({url:request.url});
      }
      if(path==='/api/oauth/unlink'){
        check(!jobs.busy(),'同步进行中，请稍候');
        auth.unlink();return ok({ok:true});
      }
      if(path==='/api/jobs')return ok(body.op==='run'?await jobs.run(body.id):jobs.change(body));
      if(path==='/api/updates'){
        check(allowed.includes(req.headers.origin)&&new URL(req.headers.origin).host===req.headers.host,'请从工作台的配置地址发起更新');
        if(body.op==='rollback'&&updateStatus().rollbackBlocked)
          return send(409,{error:'上一版本无法使用当前网页密码登录，已阻止回退'});
        if(String(body.op).startsWith('offline-'))
          check(credentials.enabled&&(local||auth.status().secure),'请从已登录的 HTTPS 工作台安装离线包');
        try{return ok(await offline.action(body.op,body.expected,keyOf(req)))}
        catch(e){return send(400,{error:e.message})}
      }
      send(404,{error:'地址不存在'});
    }catch(e){
      if(res.headersSent||res.destroyed){res.destroy();return}
      if(e instanceof BadInput)return send(400,{error:e.message});
      console.error('AdHub request failed',e.code??e.name);
      send(500,{error:'服务暂不可用，请检查数据库或服务配置'});
    }
  }
  return offline.wrap({version,handle,start(){if(!bindOrigin){jobs.start();if(credentials.enabled&&auth.status().secure){hooks.start();if(origin?.startsWith('https://'))ai.start()}}},
    busy:()=>ai.busy()||checkingPassword||jobs.busy()||auth.busy()||hooks.busy(),close(){ai.close();hooks.close();jobs.close();store.close()}});
}
