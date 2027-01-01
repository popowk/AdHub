package main

import (
 "context"
 "fmt"
 "net/http"
 "net/http/httptest"
 "path/filepath"
 "strings"
 "testing"
)

func TestUpgradedWorkbench(t *testing.T){
 const id="8123456789012345"
 const base="/ebp/account-manage/"
 const promo="/promotion/promote-manage/project"
 hold:=make(chan struct{})
 srv:=httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter,r *http.Request){
  w.Header().Set("Content-Type","text/html;charset=utf-8")
  switch r.URL.Path{
  case "/ebp/":
   fmt.Fprint(w,`<div class="ebp-header-account-info"><div class="bp-tree-container">这是组织名</div></div>
   <span class="contont-bottom-user-info-name">测试昵称</span>
   <div class="org-select-panel"><button class="org-select-panel__pill">升级版组织</button>
   <div class="org-card"><span class="org-card__id">ID：888881</span></div>
   <button class="org-select-panel__pill">非升级版组织分配的账户</button>
   <div class="org-select-panel__biz-tabs"><div class="ebp-main-tool-tabs__tab ebp-main-tool-tabs__tab--active">巨量本地推</div></div>
   <div class="org-select-panel__list org-select-panel__list--account">
   <div class="account-card"><div class="account-card__title">授权户</div><div class="account-card__id">ID：999991</div></div>没有更多了</div></div>`)
  case base+"smart/ad/bidding/all",base+"bentham/standard/all/account":
   fmt.Fprint(w,`<div class="ovui-table__head-wrapper"><table class="ovui-table"><tr><th>关注</th><th>账户信息</th></tr><tr><th id="count">合计（0项）</th></tr></table></div>
   <div class="ovui-table__body-wrapper"><span class="ovui-empty">暂无数据</span></div>
   <script>setTimeout(()=>{
     document.querySelector("#count").textContent="合计（1项）";
     document.querySelector(".ovui-table__body-wrapper").innerHTML='<table class="ovui-table"><tr><td></td><td><span onclick="document.title=12345">工作台账户</span><br>ID：`+id+`</td></tr></table>';
   },1200)</script>`)
  case "/ac_info/":
   fmt.Fprint(w,`<section class="ac_info_content_item"><div class="ac_info_content_item_header_label">账户名称</div><div class="ac_info_content_item_content_value">广告一</div></section>
   <section class="ac_info_content_item"><div class="ac_info_content_item_header_label">主体名称</div><div class="ac_info_content_item_content_value">测试企业</div><div>前往认证</div></section>`)
  case "/statistics_pages/ad_report/data-center/report":
   fmt.Fprint(w,`<button class="navigator-dropdown-button">ID：`+id+`</button>
    <div class="ovui-menu-item"><button class="oc-side-bar-item" onclick="openTable(false)">项目报表</button>
    <button class="oc-side-bar-item" onclick="openTable(true)">基础素材报表</button>
    <button class="oc-side-bar-item" onclick="reports.hidden=false">全部报表</button></div>
    <table id="reports" hidden><tr><td><span style="cursor:pointer" onclick="reports.hidden=true;openTable('combination')">素材组合报表</span></td></tr></table>
    <input placeholder="请选择开始日期" value="2026-03-29"><input placeholder="请选择结束日期" value="2026-03-29">
    <label class="ovui-checkbox"><input type="checkbox" id="hour" onchange="render()">时间-小时</label>
    <label class="ovui-checkbox"><input type="checkbox" id="proj" onchange="render()">项目ID</label>
    <label class="ovui-checkbox"><input type="checkbox" id="goal" onchange="render()">优化目标</label>
    <div class="ovui-table__head-wrapper"><table class="ovui-table" id="header"></table></div>
    <div class="ovui-table__body-wrapper"><table class="ovui-table" id="detail"></table></div>
    <script>
      let video=false;
      function openTable(flag){
        video=flag;
        history.replaceState(null,'','/statistics_pages/ad_report/customize/report/detail/88888'+location.search);
        render();
      }
      function render(){
        const d='2026-03-29',plan='9000000000000000001',material='9000000000000000002';
        const combo=video==='combination';
        const columns=['时间-天',...video?[...combo?['视频ID','标题ID']:['素材ID','素材类型'],...proj.checked?['项目ID']:[]]:['项目ID',...hour.checked?['时间-小时']:[],...goal.checked?['优化目标']:[]]];
        const row=(a,tag='td',cls='')=>'<tr class="'+cls+'">'+a.map(n=>'<'+tag+'>'+n+'</'+tag+'>').join('')+'</tr>';
        const count=video?2:1;
        header.innerHTML=row([...columns,'消耗(元)','展示数','点击数','转化数'],'th')+
          row(['总计共'+count+'条记录',...columns.slice(1).map(()=>'-'),video?'1.44':'0.72',count*30,count*4,0],'td','ovui-t-summary');
        const metrics=['0.72',30,4,0];
        detail.innerHTML=combo?['9000000000000000003','9000000000000000004'].map(t=>row([d,material,t,...proj.checked?[plan]:[],...metrics])).join(''):
          video?['标题','竖版视频'].map((v,i)=>row([d,i?material:'9000000000000000003',v,...proj.checked?[plan]:[],...metrics])).join(''):
          row([d,plan,...hour.checked?[d+' 08:00 - 08:59']:[],...goal.checked?['线索']:[],...metrics]);
      }
    </script>`)
  case "/settings":
   fmt.Fprint(w,`<button class="navigator-dropdown-button">广告 ID：`+id+`</button>
   <div class="overview-type-tabs ovui-tabs__tab--active">搜索</div>
   <div class="ovui-table__head-wrapper"><table class="ovui-table"><tr><th>项目名称</th><th>项目预算（元）</th><th>转化数</th><th>操作</th></tr></table></div>
   <div class="ovui-table__body-wrapper"><table class="ovui-table"><tr><td>项目<br>ID：9000000000000000001</td><td>--</td><td>--</td><td><button onclick="document.title='bad'">编辑</button></td></tr></table></div>
   <div class="oc-pagination"><button class="ovui-page-turner__item" onclick="document.querySelector('td').innerText='项目 ID：9000000000000000002';document.querySelectorAll('td')[1].innerText='88.50'">2</button></div>`)
  case "/slow-logo.png":
   select{case <-hold:case <-r.Context().Done():}
   return
  case promo,promo+"/search":
   fmt.Fprint(w,`<img alt="" src="/slow-logo.png">`)
   tab:="通投";if r.URL.Path!=promo{tab="搜索"}
   fmt.Fprint(w,`<button class="navigator-dropdown-button">广告一 ID：`+id+`</button>
   <div class="overview-type-tabs ovui-tabs__tab--active">`+tab+`</div>
   <div class="ovui-range-picker__input"><input value="2026-12-29"><input value="2026-12-29"></div>
   <button class="oc-range-picker-shortcut-item" onclick="document.querySelectorAll('input').forEach(x=>x.value='2026-12-28')">昨天</button>
   <div class="ovui-table__head-wrapper"><table class="ovui-table"><tr><th>项目名称</th><th>消耗(元)</th><th>展示数</th><th>点击数</th><th>转化数</th></tr>`)
   if tab=="搜索"{fmt.Fprint(w,`<tr class="ovui-t-summary"><td>总计 0 项</td></tr></table></div>暂无项目，点击上方按钮添加`);return}
   fmt.Fprint(w,`<tr class="ovui-t-summary"><td>总计 1 项</td><td>5.31</td><td>100</td><td>12</td><td>3</td></tr></table></div>
   <div class="ovui-table__body-wrapper"><table class="ovui-table"><tr><td>广告项目<br>ID: 9999999999999999991</td><td>5.31</td><td>100</td><td>12</td><td id="late">--</td></tr></table></div><script>setTimeout(()=>document.getElementById("late").innerText="3",1000)</script>`)
  }
 }));defer srv.Close();defer close(hold)
 old:=workspaceScript
 defer func(){workspaceScript=old}()
 workspaceScript=strings.NewReplacer(adOrigin,srv.URL,portalOrigin,srv.URL).Replace(old)
 script:=strings.ReplaceAll(advertisingScript,adOrigin,srv.URL)
 err:=browser(filepath.Join(t.TempDir(),"Chrome"),true,func(ctx context.Context)error{
  check:=func(path,mode,id string,out any){
   if e:=nav(ctx,srv.URL+path);e!=nil{t.Fatal(e)}
   if e:=readWorkbench(ctx,mode,id,out);e!=nil{t.Fatal(e)}
  }
  var hint loginIdentity
  check("/ebp/?ebpid=888880","identity","",&hint)
  if hint.Nickname!="测试昵称"{t.Fatal("login confused with organization",hint)}
  var portal directoryResult
  check("/ebp/?ebpid=888880","organizations","",&portal)
  if len(portal.Orgs)!=2||len(portal.Rows)!=0{t.Fatal("unexpected cross-product lookup",portal)}
  check("/ebp/?ebpid=888880","portal","",&portal)
  if len(portal.Orgs)!=2||len(portal.Rows)!=1||portal.Rows[0].ID!="999991"{t.Fatalf("portal %+v",portal)}
  for _,c:=range []struct{path,kind,key string}{{"smart/ad/bidding/all","ad","ad:"+id},{"bentham/standard/all/account","local",id}}{
   var page directoryResult
   check(base+c.path+"?ebpid=888880",c.kind,"888880",&page)
   if len(page.Rows)!=1||page.Rows[0].ID!=c.key{t.Fatal(c,page)}
   var clicked bool
   if e:=readWorkbench(ctx,"enter","888880:"+c.kind+":"+id,&clicked);e!=nil||!clicked{t.Fatal("account name not clicked",c,e)}
   var title string
   if e:=evaluate(ctx,"document.title",&title,2000000000);e!=nil||title!="12345"{t.Fatal("wrong account action",title,e)}
   if e:=readWorkbench(ctx,"enter","888881:"+c.kind+":"+id,&clicked);e!=nil||clicked{t.Fatal("wrong organization accepted")}
  }
  var a Account
  check("/ac_info/?aadvid="+id,"subject",id,&a)
  if !a.confirmed()||a.Title!="测试企业"||a.ID!="ad:"+id{t.Fatal(a)}
  var ambiguous Account
  check("/ac_info/?aadvid="+id+"&aadvid=88888","subject",id,&ambiguous)
  if ambiguous.confirmed(){t.Fatal("ambiguous URL")}
  for _,kind:=range []string{"days","hours","pairs"}{
   if e:=openReportDocument(ctx,srv.URL+"/statistics_pages/ad_report/data-center/report?aadvid="+id,"数据中心");e!=nil{return e}
   code:="(async()=>{"+collector+"\n"+strings.ReplaceAll(adReportScript,adOrigin,srv.URL)+"\nreturn adReport("+quote(id)+",'2026-12-29',{kind:"+quote(kind)+",start:'2026-03-29',end:'2026-03-29'})})()"
   var out struct{Verified bool;Error string;Rows []struct{PlanID,MaterialID,Bucket string; Cents int64}}
   if e:=evaluate(ctx,code,&out,30000000000);e!=nil||!out.Verified||len(out.Rows)!=1{t.Fatal(kind,e,out)}
   r:=out.Rows[0]
   if r.PlanID!="9000000000000000001"||r.Cents!=72||kind=="hours"&&r.Bucket!="08"||kind=="pairs"&&r.MaterialID!="9000000000000000002"{t.Fatal("advertiser, video or time scope",kind,r)}
  }
  if e:=openReportDocument(ctx,srv.URL+"/statistics_pages/ad_report/data-center/report?aadvid="+id,"项目报表");e!=nil{return e}
  enriched:="(async()=>{"+collector+"\n"+strings.ReplaceAll(adReportScript,adOrigin,srv.URL)+"\nconst r=await adReport("+quote(id)+",'2026-12-29',{kind:'days',fields:true,start:'2026-03-29',end:'2026-03-29'});return r.verified&&r.rows[0].reportFields.优化目标==='线索'&&!document.querySelector('#goal').checked})()"
  var verified bool
  if e:=evaluate(ctx,enriched,&verified,12000000000);e!=nil||!verified{t.Fatal("historical dimensions or restored selection",e)}
  if e:=openReportDocument(ctx,srv.URL+"/statistics_pages/ad_report/data-center/report?aadvid="+id,"素材组合报表");e!=nil{return e}
  combo:="(async()=>{"+collector+"\n"+strings.ReplaceAll(adReportScript,adOrigin,srv.URL)+"\nconst r=await adReport("+quote(id)+",'2026-12-29',{kind:'pairs',combination:true,start:'2026-03-29',end:'2026-03-29'});return !!(r.verified&&r.source==='素材组合报表'&&r.dimension==='视频ID'&&r.rows.length===1&&r.rows[0].cents===144&&r.rows[0].materialId==='9000000000000000002'&&r.reportedDays.length===1&&!document.querySelector('#proj').checked)})()"
  if e:=evaluate(ctx,combo,&verified,16000000000);e!=nil||!verified{t.Fatal("combination aggregation or restored selection",e)}
  // A stale range warning must trigger a new short query. A persistent
  // error, even over a table with correct-looking numbers, is still a failure.
  for _,mode:=range []string{"transient","other"}{
   if e:=openReportDocument(ctx,srv.URL+"/statistics_pages/ad_report/data-center/report?aadvid="+id,"数据中心");e!=nil{return e}
   code:="(async()=>{"+strings.ReplaceAll(adReportScript,adOrigin,srv.URL)+`
    let reads=0;
    async function selectReportDates({start,end}){
      reads++;
      const dates=document.querySelectorAll('input[placeholder]');
      dates[0].value=start;dates[1].value=end;
      if(reads!==1)return;
      const banner=document.body.appendChild(document.createElement('div'));
      banner.className='ovui-message';
      banner.innerText=`+quote(mode)+`==='transient'?'获取表格数据失败:分日查询，时间跨度不能超过「90」天':'获取报表失败，请重试';
      setTimeout(()=>banner.remove(),2200);
    }
    const result=await adReport(`+quote(id)+`,'2026-12-29',{kind:'days',start:'2026-03-29',end:'2026-03-29'});
    return {...result,reads};
   })()`
   var out struct{Verified bool;Error string;Reads int}
   if e:=evaluate(ctx,code,&out,14000000000);e!=nil{t.Fatal(e)}
   if mode=="transient"&&(!out.Verified||out.Reads!=3)||mode=="other"&&(out.Verified||detailProblem(out.Error)!="platform"||out.Reads!=1){t.Fatal(mode,out)}
  }
  if e:=nav(ctx,srv.URL+"/settings?aadvid="+id);e!=nil{return e}
  readScript:=strings.NewReplacer(adOrigin,srv.URL,"/promotion/promote-manage/project","/settings","'/search'","''").Replace(settingScript)
  var cfg []configuration
  code:="(async()=>{"+readScript+"\nreturn readSettings("+quote(id)+",['9000000000000000002'],false,true)})()"
  if e:=evaluate(ctx,code,&cfg,10000000000);e!=nil||len(cfg)!=1||cfg[0].Fields["项目预算"]!="88.50"{t.Fatal("archived search plan",cfg,e)}
  var edited bool
  if e:=evaluate(ctx,"document.title==='bad'",&edited,2000000000);e!=nil||edited{t.Fatal("edit action clicked")}
  for _,mode:=range []string{"search","ambiguous","mismatch","status"}{
   if e:=nav(ctx,srv.URL+"/settings?aadvid="+id);e!=nil{return e}
   code:="(async()=>{"+readScript+`
    async function selectReportDates(){}
    const mode=`+quote(mode)+`,plan='9000000000000000009';
    const group=document.body.appendChild(document.createElement('div'));
    group.className='oc-input-group';
    group.innerHTML='<input placeholder="输入项目ID或名称后回车搜索">';
    if(mode==='ambiguous')group.append(group.firstChild.cloneNode());
    group.onkeydown=event=>{
      if(event.key!=='Enter'||event.target.value!==plan)return;
      const cells=document.querySelectorAll('td');
      cells[0].innerText='项目 ID：'+plan;
      cells[1].innerText=mode==='status'?'--':'36.00';
      if(mode==='mismatch')document.querySelector('button.navigator-dropdown-button').innerText='ID：123456';
    };
    const dates=document.body.appendChild(document.createElement('div'));
    dates.className='ovui-range-picker__input';
    dates.innerHTML='<input value="2026-08-08"><input value="2026-08-08">';
    const issues={};
    const rows=await readSettings(`+quote(id)+`,[plan],false,true,{start:'2026-08-08',end:'2026-08-08'},issues);
    return {rows,reason:issues[plan],edit:document.title==='bad',typed:!!group.firstChild.value};
   })()`
   var got struct{Rows []configuration; Reason string; Edit,Typed bool}
   if e:=evaluate(ctx,code,&got,12000000000);e!=nil{t.Fatal(mode,e)}
   if got.Edit||mode=="search"&&(len(got.Rows)!=1||got.Rows[0].Fields["项目预算"]!="36.00")||
     mode!="search"&&len(got.Rows)!=0||mode=="ambiguous"&&got.Typed||mode=="status"&&got.Reason!="incomplete"{t.Fatal(mode,got)}
  }
  for _,suffix:=range []string{"","/search"}{
   if e:=openAdReport(ctx,srv.URL,id,suffix);e!=nil{return e}
   var loading bool
   if e:=evaluate(ctx,"document.readyState==='interactive'&&document.images.length===1&&!document.images[0].complete",&loading,2000000000);e!=nil||!loading{t.Fatal("expected report with pending image",e)}
   var result struct{Rows,Live []projectRow;Error string}
   code:="(async()=>{"+script+"\nreturn advertising("+quote(id)+",'2026-12-29','2026-12-28',"+quote(suffix!="")+",true)})()"
   if e:=evaluate(ctx,code,&result,30000000000);e!=nil||result.Error!=""||result.Rows==nil{t.Fatalf("ad report %v %+v",e,result)}
   if suffix==""&&(len(result.Rows)!=1||result.Rows[0].Cents!=531||result.Rows[0].ObjectID!="9999999999999999991"||result.Rows[0].Day!="2026-12-28"||len(result.Live)!=1){t.Fatal(result)}
   if suffix!=""&&len(result.Rows)!=0{t.Fatal("empty search",result)}
  }
  return nil
 })
 if err!=nil{t.Fatal(err)}
}

func TestProductHandoff(t *testing.T){
 id:="9876543210987654321"
 if !matchesProduct(ads+"home?advid="+id,"local",id)||!matchesProduct(adOrigin+"/home?aadvid="+id,"ad",id){t.Fatal("rejected valid landing")}
 for _,u:=range []string{ads+"home?advid="+id+"&advid="+id,ads+"home?advid=12345",adOrigin+"/home?advid="+id,"https://localads.chengzijianzhan.cn.example.org/lamp/pc/?advid="+id}{
  if matchesProduct(u,"local",id){t.Fatal("wrong handoff",u)}
 }
}
