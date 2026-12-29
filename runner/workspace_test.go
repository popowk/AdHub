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
   <div class="ovui-table__body-wrapper"><table class="ovui-table"><tr><td>广告项目<br>ID: 9999999999999999991</td><td>5.31</td><td>100</td><td>12</td><td>3</td></tr></table></div>`)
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
