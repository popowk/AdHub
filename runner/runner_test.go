package main
import (
 "context"
 "net/http"
 "net/http/httptest"
 "os"
 "path/filepath"
 "strings"
 "testing"
 "github.com/chromedp/chromedp"
)
func TestSelection(t *testing.T){
 r:=selected([]Account{{ID:"12345",Merchant:"55555"},{ID:"12346",Merchant:"55555"},{ID:"12345",Merchant:"88888"},{ID:"12347",Merchant:"77777"}},[]string{"12345","12346","12345"})
 if len(r)!=2||r[0].Merchant!=r[1].Merchant{t.Fatal("duplicate or wrong merchant")}
}
func TestRunner(t *testing.T){
 page,err:=os.ReadFile("../test/runner.html");if err!=nil{t.Fatal(err)}
 srv:=httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter,r *http.Request){
  w.Header().Set("Content-Type","text/html;charset=utf-8")
  if r.URL.Path=="/lamp/pc/account/"{
   w.Write([]byte(`<button class="ovui-dropdown-button" onmouseover="document.querySelector('.current-account-info').hidden=false">总户 ID：9000000012345678</button>
   <div class="account-info"><div class="login-info">
   <div class="info-item"><span class="name">登录 ID</span><span class="value">123456780001</span></div>
   <div class="info-item"><span class="name">手机号</span><span class="value">13000000002</span></div></div></div>
   <div class="current-account-info" hidden><button onclick="document.querySelector('.ovui-infinite-scroll').hidden=false">切换</button></div>
   <div hidden class="ovui-infinite-scroll ovui-infinite-scroll--nomore">
   <div class="navigator-account"><div class="oc-item-group-content-title">A</div>ID：9000000012345678</div>
   <div class="navigator-account"><div class="oc-item-group-content-title">B</div>ID：9000000012345679</div></div>
   <button onclick="document.querySelector('.merchants-account-box').hidden=false">商家账户信息</button>
   <div class="merchants-account-box" hidden><div class="oc-key-value"><span>开户商家账户ID</span><span>12345678</span></div>
   <div class="oc-key-value"><span>开户商家账户名称</span><span>样例店</span></div></div>`));return
  }
  w.Write(page)
 }));defer srv.Close()
 previousDirectory:=directory;defer func(){directory=previousDirectory}()
 directory=strings.ReplaceAll(directory,"https://localads.chengzijianzhan.cn",srv.URL)
 collector=strings.ReplaceAll(collector,"https://localads.chengzijianzhan.cn",srv.URL)
 profile:=filepath.Join(t.TempDir(),"test-profile")
 var pid int
 const id="9000000012345678"
 err=browser(profile,true,func(ctx context.Context)error{
  pid=chromedp.FromContext(ctx).Browser.Process().Pid
  if e:=nav(ctx,srv.URL+"/lamp/pc/account/?advid="+id);e!=nil{return e}
  var hint loginIdentity
  if e:=inspect(ctx,"identity",id,&hint);e!=nil||hint.Mobile!="130****0002"||hint.Tail!="0001"{t.Fatal("masked login",e,hint)}
  var rows []Account
  if e:=inspect(ctx,"directory",id,&rows);e!=nil||len(rows)!=2||rows[0].Name!="A"{t.Fatalf("directory %v %v",rows,e)}
  var a Account
  if e:=inspect(ctx,"merchant",id,&a);e!=nil||a.Merchant!="12345678"{t.Fatalf("merchant %v %v",a,e)}
  if e:=nav(ctx,srv.URL+"/lamp/pc/data2/standard?advid="+id);e!=nil{return e}
  var r struct{Project,Video []any;Error string;Preview struct{Project,Video struct{Cents int}}}
  if e:=evaluate(ctx,"(async()=>{"+collector+"\nreturn collect('"+id+"','2026-10-07',true)})()",&r,50000000000);e!=nil||len(r.Project)!=2||len(r.Video)!=2||r.Preview.Project.Cents!=441||r.Preview.Video.Cents!=441{t.Fatalf("read %v %v",e,r)}
  var prior struct{Account,Start,End,Error string; Empty,Backfill bool; Project,Video []any}
  if e:=evaluate(ctx,"(async()=>{"+collector+"\nreturn collect('"+id+"','2026-10-07',false,{start:'2026-09-01',end:'2026-09-30'})})()",&prior,30000000000);e!=nil||!prior.Empty||!prior.Backfill||prior.Start!="2026-09-01"||prior.End!="2026-09-30"||prior.Account!=id||prior.Project==nil||prior.Video==nil||len(prior.Project)+len(prior.Video)!=0{t.Fatalf("history %v %v",e,prior)}
  if e:=nav(ctx,srv.URL+"/lamp/pc/data2/standard?large=1&duplicate=1&advid="+id);e!=nil{return e}
  var big struct{Project,Video []projectRow;Error string}
  if e:=evaluate(ctx,"(async()=>{"+collector+"\nreturn collect('"+id+"','2026-10-07',true)})()",&big,20000000000);e!=nil||big.Error!=""||len(big.Project)!=117||len(big.Video)!=99||big.Project[116].ObjectID!="900116"{t.Fatalf("large report %v %s %d/%d",e,big.Error,len(big.Project),len(big.Video))}
  var pageSize string
  if e:=evaluate(ctx,"document.querySelector('.oc-pagination input').value",&pageSize,2000000000);e!=nil||pageSize!="100条/页"{t.Fatal("large pages",e,pageSize)}
  if e:=evaluate(ctx,"document.body.dataset.sorted",&pageSize,2000000000);e!=nil||pageSize!="0"{t.Fatal("sort restore",e,pageSize)}
  for _,bad:=range []string{"0","1"}{
   if e:=nav(ctx,srv.URL+"/lamp/pc/data2/standard?columns=1&bad="+bad+"&advid="+id);e!=nil{return e}
   var custom struct{Error,Metric string;Project []struct{Conversions int}}
   if e:=evaluate(ctx,"(async()=>{"+collector+"\nreturn collect('"+id+"','2026-10-07',true)})()",&custom,20000000000);e!=nil{t.Fatal(e)}
   if bad=="0" && (custom.Error!=""||len(custom.Project)!=1||custom.Project[0].Conversions!=1||custom.Metric!="线索留资数(计费时间)") ||
     bad=="1" && !strings.Contains(custom.Error,"汇总有变化"){t.Fatal("custom column check",custom)}
   var restored bool
   if e:=evaluate(ctx,"(()=>{const d=document.body.dataset;return !d.wrong&&d.changes==='51'&&d.saved==='私信留资数'})()",&restored,2000000000);e!=nil||!restored{t.Fatal("column restore",bad,e)}
  }
  for _,kind:=range []string{"hours","pairs"}{
   if e:=nav(ctx,srv.URL+"/lamp/pc/data2/standard?detail=1&advid="+id);e!=nil{return e}
   var r struct{Verified bool;Error string;Rows []struct{PlanID,MaterialID,Bucket string}}
   options:=map[string]any{"start":"2026-10-01","end":"2026-10-06","mode":kind,"asBatch":true,"includeVideos":true}
   if kind=="pairs"{options["planId"]="9000000000000000002"}
   code:="(async()=>{"+collector+"\nreturn collect("+quote(id)+",'2026-12-07',false,null,"+quote(options)+")})()"
   if e:=evaluate(ctx,code,&r,20000000000);e!=nil||!r.Verified||r.Error!=""||len(r.Rows)!=2{t.Fatalf("detail %s %v %+v",kind,e,r)}
   if kind=="hours"&&r.Rows[1].Bucket!="09"||kind=="pairs"&&(r.Rows[0].MaterialID!="9000000000000000003"||r.Rows[0].PlanID!="9000000000000000002"){t.Fatal("detail scope",r)}
  }
  for _,kind:=range []string{"hours","joined"}{
   mode,extra,count,cents:="hours","",2,int64(201)
   if kind=="joined"{mode,extra,count,cents="pairs","&split=1&slowRestore=1",52,5200}
   if e:=nav(ctx,srv.URL+"/lamp/pc/data2/standard?detail=1&export=1"+extra+"&advid="+id);e!=nil{return e}
   opts:=map[string]any{"start":"2026-10-01","end":"2026-10-06","mode":mode,"exportKind":kind}
   code:="(async()=>{"+collector+"\nreturn collect("+quote(id)+",'2026-12-07',false,null,"+quote(opts)+")})()"
   var m detailSheet
   if e:=evaluate(ctx,code,&m,20000000000);e!=nil||m.Error!=""||m.Kind!=kind||m.Account!=id||m.Count!=count||len(m.Totals)!=4||m.Totals[0]!=cents{t.Fatalf("export %s %v %+v",kind,e,m)}
   var clicked string
   if e:=evaluate(ctx,"document.body.dataset.download",&clicked,2000000000);e!=nil||clicked!="数据明细"{t.Fatal("wrong download",e,clicked)}
   if kind=="joined"{
    var fields string
    if e:=evaluate(ctx,"document.body.dataset.saved",&fields,2000000000);e!=nil||fields!="消耗(元),展示次数,点击次数,转化数"{t.Fatal("export restore",e,fields)}
   }
  }
  for _,fixture:=range []string{"hidden","split"}{
   if e:=nav(ctx,srv.URL+"/lamp/pc/data2/standard?detail=1&"+fixture+"=1&advid="+id);e!=nil{return e}
   var r struct{Verified bool;Error,Dimension string;Videos []struct{ObjectID string};Rows []struct{PlanID,MaterialID,Bucket string}}
   opts:=map[string]any{"start":"2026-10-01","end":"2026-10-06","mode":"hours","asBatch":true,"includeVideos":true}
   restored:="私信留资数,核销到店人数"
   if fixture=="split"{
    opts["mode"]="pairs";opts["planId"]="";opts["projectIds"]=[]string{"9000000000000000002","9000000000000000004"}
    restored="消耗(元),展示次数,点击次数,转化数"
   }
   code:="(async()=>{"+collector+"\nreturn collect("+quote(id)+",'2026-12-07',false,null,"+quote(opts)+")})()"
   if e:=evaluate(ctx,code,&r,20000000000);e!=nil||!r.Verified||r.Error!=""{t.Fatalf("%s %v %+v",fixture,e,r)}
   if fixture=="hidden"&&(len(r.Rows)!=2||r.Rows[1].Bucket!="09"){t.Fatal(r)}
   if fixture=="split"&&(r.Dimension!="项目ID"||len(r.Videos)!=26||len(r.Rows)!=52||r.Rows[0].PlanID==r.Rows[1].PlanID||r.Rows[0].MaterialID!="99999"){t.Fatal(r)}
   var seen string
   if e:=evaluate(ctx,"document.body.dataset.saved",&seen,2000000000);e!=nil||seen!=restored{t.Fatal("restored columns",e,seen)}
  }
  if e:=nav(ctx,srv.URL+"/lamp/pc/cdp_promotion/promote-manage/project?isOC=1&advid="+id);e!=nil{return e}
  var conf []configuration
  settings:="(async()=>{"+strings.ReplaceAll(settingScript,"https://localads.chengzijianzhan.cn",srv.URL)+"\nreturn readSettings("+quote(id)+",['9000000000000000002'],true)})()"
  if e:=evaluate(ctx,settings,&conf,20000000000);e!=nil||len(conf)!=1||conf[0].Fields["地域"]!="测试城市"||conf[0].Fields["预算类型"]!="按日预算"||conf[0].Fields["出价"]!="2.50元/线索"{t.Fatal("settings",conf,e)}
  if e:=nav(ctx,srv.URL+"/lamp/pc/cdp_promotion/promote-manage/project/search?isOC=0&advid="+id);e!=nil{return e}
  legacy:="(async()=>{"+strings.ReplaceAll(settingScript,"https://localads.chengzijianzhan.cn",srv.URL)+"\nconst rows=await readSettings("+quote(id)+",['9000000000000000002'],false,false,null,{},true);return window.edited?[]:rows})()"
  conf=nil
  if e:=evaluate(ctx,legacy,&conf,20000000000);e!=nil||len(conf)!=1||conf[0].Fields["项目预算"]!="58.00 元"||conf[0].Fields["预算类型"]!="按日预算"||conf[0].Fields["付费方式"]!="oCPM"||conf[0].Fields["项目出价"]!=""{t.Fatal("legacy search list",e,conf)}
  if e:=nav(ctx,srv.URL+"/lamp/pc/cdp_promotion/promote-manage/project?isOC=0&marketingGoal=2&advid="+id);e!=nil{return e}
  live:=strings.Replace(legacy,"null,{},true)","null,{},false,true)",1)
  conf=nil
  if e:=evaluate(ctx,live,&conf,20000000000);e!=nil||len(conf)!=1||conf[0].Fields["项目预算"]!="58.00 元"{t.Fatal("live list",e,conf)}
  a.Active=true
  choice,err:=choose(ctx,[]Account{a},"",Config{},true,true)
  if err!=nil||choice.Op!="run"||len(choice.IDs)!=1||choice.IDs[0]!=id{t.Fatalf("account selection %v %v",choice,err)}
  original:=setup
  defer func(){setup=original}()
  setup=strings.Replace(setup,"</script>",`q('#rate').value='60';q('#clock').value='08:15';q('#preview').checked=true;q('#save').click();</script>`,1)
  choice,err=choose(ctx,[]Account{a},"",Config{},false,true)
  if err!=nil||choice.Op!="save"||!choice.Auto||!choice.Preview||choice.Minutes!=60||choice.Clock!="08:15"{t.Fatalf("hourly save %v %v",choice,err)}
  setup=strings.Replace(original,"</script>",`try{
    if(!q('.login .edit').textContent.includes('登录账号备注')||!q('.account .edit').textContent.includes('广告账户备注'))throw Error('备注入口不明确');
    if(q('#shareLogins').checked)throw Error('默认不传备注');
    q('#shareLogins').click();
    q('.login .edit').click();q('#noteValue').value='登录备注';q('#applyNote').click();
    q('.account .edit').click();q('#noteValue').value='户备注';q('#applyNote').click();
    if(q('.identity b').textContent==='登录备注'&&q('.original').textContent===data.items[0].name&&boxes[0].checked&&q('#run').textContent.includes('保存设置'))q('#run').click();
  }finally{if(!window.result)finish('cancel')}</script>`,1)
  choice,err=choose(ctx,[]Account{a},"",Config{},false,true)
  if err!=nil||choice.Op!="run"||!choice.ShareLogins||len(choice.IDs)!=1||len(choice.Notes)!=2||choice.Notes[0]!=(noteEdit{"login:","登录备注"})||choice.Notes[1]!=(noteEdit{"account:"+id,"户备注"}){t.Fatalf("edit choices %v %v",choice,err)}
  setup=strings.Replace(original,"</script>",`try{
    q('.login .edit').click();q('#clearNote').click();q('#applyNote').click();
    if(q('.identity b').textContent==='默认账号')q('.identify').click();
  }finally{if(!window.result)finish('cancel')}</script>`,1)
  choice,err=choose(ctx,[]Account{a},"",Config{Profiles:[]Profile{{Name:"原备注",Remark:"原备注"}}},false,true)
  if err!=nil||choice.Op!="identify"||len(choice.IDs)!=1||len(choice.Notes)!=1||choice.Notes[0]!=(noteEdit{"login:",""}){t.Fatalf("clear login %v %v",choice,err)}
  // An empty first scan must expose retry, updates and the fallback even
  // after the first-run countdown would otherwise have expired.
  setup=strings.Replace(original,"</script>",`setTimeout(()=>{
    if(!q('#update').hidden&&q('#run').hidden&&q('.source').open&&q('#warning').textContent)q('.scan').click();
    else finish('cancel');
  },8200);</script>`,1)
  choice,err=choose(ctx,nil,"请重新扫描",Config{},true,false)
  if err!=nil||choice.Op!="scan"||len(choice.IDs)!=0{t.Fatalf("empty retry %v %v",choice,err)}
  setup=strings.Replace(original,"</script>",`q('.source input').value='9000000012345678';q('.source button').click();</script>`,1)
  choice,err=choose(ctx,nil,"未加载",Config{},false,false)
  if err!=nil||choice.Op!="source"||choice.Source!=id{t.Fatalf("source recovery %v %v",choice,err)}
  setup=strings.Replace(original,"</script>",`try{
    if(!boxes.length&&q('.pending').textContent.includes('待核对账户')&&q('#run').hidden)q('.pending button').click();
  }finally{if(!window.result)finish('cancel')}</script>`,1)
  choice,err=choose(ctx,nil,"本地推待核对",Config{pendingLocal:map[string][]Account{"":{{ID:id,Name:"待核对账户"}}}},false,false)
  if err!=nil||choice.Op!="localResume"||len(choice.IDs)!=0{t.Fatal("unconfirmed accounts must never be selected",choice,err)}
  originalFetch:=updateFetch
  defer func(){updateFetch=originalFetch}()
  updateFetch=func(string,int64)([]byte,error){return []byte(`{"tag_name":"v0.0.0"}`),nil}
  setup=strings.Replace(original,"</script>",`offerUpdate('0.1.0');q('#update').click();
  const inspectUpdate=setInterval(()=>{
    if(window.result)return;
    clearInterval(inspectUpdate);
    if(q('#updateState').textContent.includes('已是最新版')&&!q('#controls').inert&&!q('#update').disabled)q('.scan').click();
    else finish('cancel');
  },100);</script>`,1)
  choice,err=choose(ctx,nil,"",Config{},true,false)
  if err!=nil||choice.Op!="scan"{t.Fatalf("early update %v %v",choice,err)}
  updateFetch=func(string,int64)([]byte,error){return nil,os.ErrDeadlineExceeded}
  setup=strings.Replace(original,"</script>",`q('#update').click();
  const retryUpdate=setInterval(()=>{
    if(window.result)return;
    clearInterval(retryUpdate);
    if(!q('#update').disabled&&q('#warning').textContent==='请重新扫描'&&q('#updateState').textContent)q('#save').click();
    else finish('cancel');
  },100);</script>`,1)
  choice,err=choose(ctx,[]Account{a},"请重新扫描",Config{},false,true)
  if err!=nil||choice.Op!="save"||len(choice.IDs)!=1||choice.IDs[0]!=id{t.Fatalf("update failure lost selection %v %v",choice,err)}
  second:=strings.Repeat("a",32)
  shared:=a;shared.Profile=second;shared.Active=false
  other:=shared;other.ID="9000000012345679"
  multi:=Config{Profiles:[]Profile{{Name:"登录一"},{ID:second,Name:"登录二"}}}
  setup=strings.Replace(original,"</script>",`document.querySelectorAll('.view')[2].click();</script>`,1)
  choice,err=choose(ctx,[]Account{a,shared,other},"",multi,false,true)
  if err!=nil||choice.Op!="view"||choice.Profile!=second||choice.Source!=other.key()||len(choice.IDs)!=1||choice.IDs[0]!=id{t.Fatal("view changed selection",choice,err)}
  setup=strings.Replace(original,"</script>",`if(boxes.length===3&&boxes[1].disabled){groups[1].all.click();q('#save').click()}else finish('cancel');</script>`,1)
  choice,err=choose(ctx,[]Account{a,shared,other},"",multi,false,true)
  if err!=nil||choice.Op!="save"||len(choice.IDs)!=2||choice.IDs[0]!=id||choice.IDs[1]!=other.key(){t.Fatalf("shared selection %v %v",choice,err)}
  setup=strings.Replace(original,"</script>",`q('#name').value='独立登录';q('#add').click();</script>`,1)
  choice,err=choose(ctx,[]Account{a},"",Config{},false,true)
  if err!=nil||choice.Op!="add"||choice.Name!="独立登录"||len(choice.IDs)!=1{t.Fatalf("add login %v %v",choice,err)}
  return nil
 })
 if err!=nil||pid<=0{t.Fatalf("browser %d %v",pid,err)}
 t.Log("Chrome exited after reading directory, merchant and paginated reports")
}

func TestMultiProfile(t *testing.T){
 first:=Account{ID:"12345",Merchant:"55555"}
 cfg:=Config{Items:[]Account{first},Auto:true,Timing:Timing{Clock:"08:15",Minutes:60}}
 if e:=cfg.prepare();e!=nil||!cfg.Catalog[0].Active{t.Fatal("migration",e)}
 id:=strings.Repeat("b",32)
 p:=Profile{ID:id,Name:"另一个账号"}
 second:=Account{ID:"12346",Merchant:"55555"}
 cfg.replaceProfile(p,[]Account{first,second})
 if e:=cfg.mark([]string{first.ID,id+":"+first.ID});e==nil{t.Fatal("duplicate account allowed")}
 if e:=cfg.mark([]string{first.ID,id+":"+second.ID});e!=nil{t.Fatal(e)}
 cfg.replaceProfile(p,nil)
 if len(accounts(cfg.Catalog,id,true))!=1||len(accounts(cfg.Catalog,"",true))!=1||len(cfg.Profiles)!=2||cfg.Minutes!=60{t.Fatal("lost previous selection")}
 if e:=cfg.prepare();e!=nil{t.Fatal(e)}
 if _,e:=profileDir("../Chrome");e==nil{t.Fatal("untrusted profile path")}
 a,_:=profileDir("");b,_:=profileDir(id)
 if a==b||filepath.Base(a)!="Chrome"{t.Fatal("profile isolation")}
}

func TestSourceID(t *testing.T){
 for input,want:=range map[string]string{
  " 123456789 ": "123456789",
  "https://localads.chengzijianzhan.cn/lamp/pc/home?advid=9999912345678901234&x=1":"9999912345678901234",
  "https://ad.oceanengine.com/promotion/promote-manage/project?aadvid=9999912345678901234":"ad:9999912345678901234",
  "https://localads.chengzijianzhan.cn/lamp/pc/home?advid=12345&advid=12346":"",
  "https://ad.oceanengine.com.example.org/?aadvid=12345":"",
  "http://ad.oceanengine.com/?aadvid=12345":"",
  "https://business.oceanengine.com/ebp/?ebpid=12345":"",
 }{if got:=sourceID(input);got!=want{t.Fatal(input,got)}}
}
