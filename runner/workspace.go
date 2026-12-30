package main

import (
 "context"
 _ "embed"
 "encoding/json"
 "errors"
 "fmt"
 "strings"
 "time"
 "net/url"

 "github.com/chromedp/chromedp"
 "github.com/chromedp/cdproto/target"
 "github.com/chromedp/cdproto/page"
)

//go:embed workspace.js
var workspaceScript string
//go:embed advertising.js
var advertisingScript string

const adOrigin="https://ad.oceanengine.com"
const localAccountsPath="/ebp/account-manage/bentham/standard/all/account?ebpid="
const portalOrigin="https://business.oceanengine.com"
const adAccountsPath="/ebp/account-manage/smart/ad/bidding/all?tab=account&ebpid="
func (a Account) isAd()bool{return strings.HasPrefix(a.ID,"ad:")}
func (a Account) confirmed()bool{
 if a.isAd(){return valid.MatchString(a.ID[3:])&&a.Title!=""&&a.Merchant=="ad:"+a.Title}
 return valid.MatchString(a.ID)&&valid.MatchString(a.Merchant)
}

type directoryResult struct{Orgs []string; Rows []Account; Partial bool}
func readWorkbench(ctx context.Context,mode,id string,out any)error{
 code:="(async()=>{"+workspaceScript+"\nreturn workspace("+quote(mode)+","+quote(id)+")})()"
 return evaluate(ctx,code,out,100*time.Second)
}
// Only a new product tab for the expected advertiser can complete a handoff.
func matchesProduct(raw,kind,id string)bool{
 u,e:=url.Parse(raw)
 if e!=nil||u.Scheme!="https"||u.User!=nil||!valid.MatchString(id){return false}
 key:="advid"
 if kind=="ad"{
  if u.Host!="ad.oceanengine.com"{return false}
  key="aadvid"
 }else if kind!="local"||u.Host!="localads.chengzijianzhan.cn"||!strings.HasPrefix(u.Path,"/lamp/pc/"){return false}
 values:=u.Query()[key]
 return len(values)==1&&values[0]==id
}
type entrance struct{path,org,kind,id string; assigned bool}
func workEntry(org,id string,assigned bool)entrance{
 path,kind:=localAccountsPath,"local"
 if strings.HasPrefix(id,"ad:"){path,kind=adAccountsPath,"ad"}
 return entrance{portalOrigin+path+org,org,kind,strings.TrimPrefix(id,"ad:"),assigned}
}
type entrancePoint struct{
 X float64 `json:"x"`
 Y float64 `json:"y"`
 Title string `json:"title"`
 Assigned bool `json:"assigned"`
}
func (entry entrance)click(ctx context.Context)string{
 mode:="locate"
 if entry.assigned{mode="assigned"}
 key:=entry.org+":"+entry.kind+":"+entry.id
 var pos *entrancePoint
 if readWorkbench(ctx,mode,key,&pos)!=nil{return "账户目录读取中断"}
 if pos==nil||pos.X<=0||pos.Y<=0||pos.Title==""||pos.Assigned!=entry.assigned{return "未定位到可点击的账户名称"}
 // Check the visible text, product, organization, ID and hit target once
 // more. A portal rerender must never turn a name click into a row action.
 var allowed bool
 check:="(async()=>{"+workspaceScript+"\nreturn workspace('check',"+quote(key)+","+quote(pos)+")})()"
 if evaluate(ctx,check,&allowed,2*time.Second)!=nil||!allowed{return "账户入口已变化，取消点击"}
 if chromedp.Run(ctx,chromedp.MouseClickXY(pos.X,pos.Y))!=nil{return "账户名称点击未完成"}
 return ""
}
func (entry entrance)open(ctx context.Context)bool{
 if !valid.MatchString(entry.id)||!valid.MatchString(entry.org){return false}
 label:="本地推";if entry.kind=="ad"{label="巨量广告"}
 route:="账户表";if entry.assigned{route="分配列表"}
 result:=func(stage string,ok bool)bool{
  logLine(fmt.Sprintf("工作台账户跳转 · %s · 尾号 %s · %s · %s",label,entry.id[len(entry.id)-4:],route,stage))
  return ok
 }
 if nav(ctx,entry.path)!=nil{return result("目录未打开",false)}
 previous,e:=chromedp.Targets(ctx);if e!=nil{return result("无法核对工作台窗口",false)}
 known:=map[target.ID]bool{}
 for _,t:=range previous{known[t.TargetID]=true}
 if reason:=entry.click(ctx);reason!=""{return result(reason,false)}
 current:=chromedp.FromContext(ctx).Target.TargetID
 for i:=0;i<60&&ctx.Err()==nil;i++{
  targets,e:=chromedp.Targets(ctx);if e!=nil{return result("跳转中断",false)}
  for _,t:=range targets{
   if t.Type!="page"||!matchesProduct(t.URL,entry.kind,entry.id){continue}
   if t.TargetID!=current&&known[t.TargetID]{continue}
   tab:=ctx
   if t.TargetID!=current{
    var closeTab context.CancelFunc
    tab,closeTab=chromedp.NewContext(ctx,chromedp.WithTargetID(t.TargetID))
    defer closeTab()
   }
   if entry.kind=="local"{
    if !localReady(tab,entry.id){return result("已跳转，未确认本地推页头账户",false)}
   }else{
    check,stop:=context.WithTimeout(tab,12*time.Second);defer stop()
    if chromedp.Run(check,chromedp.WaitReady("body",chromedp.ByQuery))!=nil{return result("广告平台未就绪",false)}
    time.Sleep(600*time.Millisecond)
   }
   return result("已进入投放平台",true)
  }
  time.Sleep(250*time.Millisecond)
 }
 return result("未等到匹配账户的投放页",false)
}

// A new tab can get its final-looking URL before the cross-site login is
// finished. Keep that tab open until the actual advertiser header is ready.
// A navigation during a probe destroys its isolated world. Retry on the
// new document without ever accepting a different account.
func localReady(parent context.Context,id string)bool{
 if !valid.MatchString(id){return false}
 ctx,stop:=context.WithTimeout(parent,16*time.Second);defer stop()
 for ctx.Err()==nil{
  var ok bool
  if inspect(ctx,"landing",id,&ok)==nil&&ok{return true}
  select{case <-ctx.Done():return false;case <-time.After(250*time.Millisecond):}
 }
 return false
}
func lookup(ctx context.Context,id string)Account{
 if !strings.HasPrefix(id,"ad:"){return detail(ctx,id)}
 raw:=id[3:]
 var a Account
 if !valid.MatchString(raw)||nav(ctx,adOrigin+"/ac_info/?aadvid="+raw)!=nil{return Account{}}
 if readWorkbench(ctx,"subject",raw,&a)!=nil||!a.confirmed()||a.ID!=id{return Account{}}
 return a
}
// Reuse the normal workbench sign-in only for the selected advertiser.
// An explicit merchant mismatch is final and must never trigger a switch.
func reenterProduct(ctx context.Context,a Account)Account{
 if !a.confirmed(){return Account{}}
 window,cancel:=context.WithTimeout(ctx,90*time.Second);defer cancel()
 if seed(window,false)!="workbench"{return Account{}}
 var d directoryResult
 if readWorkbench(window,"organizations","",&d)!=nil{return Account{}}
 for _,org:=range d.Orgs{
  if window.Err()!=nil{break}
  if !valid.MatchString(org){continue}
  for _,assigned:=range []bool{false,true}{
   if workEntry(org,a.ID,assigned).open(window){
    if found:=lookup(window,a.ID);found.ID!=""{return found}
   }
  }
 }
 if !a.isAd()&&window.Err()==nil{return localProjectLookup(window,a.ID)}
 return Account{}
}
func verifyForSync(ctx context.Context,a,current Account,reenter func(context.Context,Account)Account)error{
 if current.ID==""&&a.isAd()&&a.confirmed()&&ctx.Err()==nil{current=reenter(ctx,a)}
 if !current.confirmed()||current.ID!=a.ID{return errors.New("未能核对登录和账户信息，已跳过。请重新扫描，仍失败时重新登录")}
 if current.Merchant!=a.Merchant{return errors.New("账户主体与保存时不一致，已跳过，请重新扫描后核对主体")}
 return nil
}
func workbench(ctx context.Context,saved []Account,unresolved *[]Account)([]Account,string){
 var d directoryResult
 if readWorkbench(ctx,"portal","",&d)!=nil||len(d.Orgs)==0{return nil,"升级版组织目录未加载"}
 logLine(fmt.Sprintf("组织扫描 · %d 个组织 · %d 个初始账户 · 分配列表完整 %t",len(d.Orgs),len(d.Rows),!d.Partial))
 pending:=d.Rows
 // Store every organization route per product and advertiser. A failed
 // first account must not disable sign-in for the rest of that product.
 entries:=map[string][]entrance{}
 if valid.MatchString(d.Orgs[0]){
  for _,r:=range d.Rows{entries[r.ID]=append(entries[r.ID],workEntry(d.Orgs[0],r.ID,true))}
 }
 notices:=[]string{}
 if d.Partial{notices=append(notices,"部分分配账户尚未加载")}
 for _,org:=range d.Orgs{
  if !valid.MatchString(org){continue}
  for _,view:=range []struct{kind,label,path string}{
   {"ad","巨量广告",adAccountsPath},
   {"local","本地推",localAccountsPath},
  }{
   var page directoryResult
   path:=portalOrigin+view.path+org
   for attempt:=1;attempt<=2;attempt++{
    if ctx.Err()!=nil{return nil,"扫描已取消"}
    if nav(ctx,path)==nil&&readWorkbench(ctx,view.kind,org,&page)==nil&&page.Rows!=nil{
     logLine(fmt.Sprintf("%s · 第 %d 次读取 · %d 个账户",view.label,attempt,len(page.Rows)))
     if len(page.Rows)>0{break}
    }else{
     logLine(fmt.Sprintf("%s · 第 %d 次读取未完成",view.label,attempt))
    }
    if view.kind=="local"{path=portalOrigin+"/ebp/account-manage/bentham/standard/superior/account?ebpid="+org}
   }
   if page.Rows==nil{
    notices=append(notices,view.label+"组织账户目录未能完整读取")
    continue
   }
   for _,r:=range page.Rows{
    entry:=workEntry(org,r.ID,false)
    entry.path=path
    entries[r.ID]=append([]entrance{entry},entries[r.ID]...)
   }
   pending=append(pending,page.Rows...)
  }
 }
 seen:=map[string]bool{}
 var rows []Account
 directoryLoaded:=false
 missing:=[]Account{}
 accept:=func(r,a Account){
  if !a.isAd(){a.Name=r.Name}
  for _,old:=range saved{if old.ID==a.ID&&old.Merchant==a.Merchant{a.Active=old.Active}}
  rows=append(rows,a)
 }
 for i:=0;i<len(pending)&&ctx.Err()==nil;i++{
  r:=pending[i]
  if seen[r.ID]||!valid.MatchString(strings.TrimPrefix(r.ID,"ad:")){continue}
  seen[r.ID]=true
  a:=lookup(ctx,r.ID)
  if a.ID==""{
   for _,entry:=range entries[r.ID]{
    if ctx.Err()!=nil{break}
    if entry.open(ctx){
     a=lookup(ctx,r.ID)
     if a.ID!=""{break}
     logLine(fmt.Sprintf("已进入投放平台 · 尾号 %s · 商家信息未返回",entry.id[len(entry.id)-4:]))
    }
   }
  }
  // Some workbenches route first-time account access via the standard
  // project page. Use only our fixed official path and a directory ID.
  if a.ID==""&&!r.isAd()&&len(entries[r.ID])>0&&ctx.Err()==nil{
   a=localProjectLookup(ctx,r.ID)
  }
  if !a.confirmed(){missing=append(missing,r);continue}
  accept(r,a)
  if !a.isAd()&&!directoryLoaded{
   var more []Account
   if nav(ctx,ads+"account/?advid="+a.ID+"&from=%2Flamp%2Fpc%2Fhome")==nil&&inspect(ctx,"directory",a.ID,&more)==nil&&len(more)>0{
    pending=append(pending,more...);directoryLoaded=true
   }
  }
 }
 // Another successful handoff can restore a delegated local account.
 failed:=[]string{}
 for _,r:=range missing{
  if ctx.Err()!=nil{break}
  if a:=lookup(ctx,r.ID);a.confirmed(){accept(r,a);continue}
  label:="本地推";if r.isAd(){label="巨量营销"}else{*unresolved=append(*unresolved,Account{ID:r.ID,Name:r.Name})}
  failed=append(failed,label+" "+r.ID[len(r.ID)-4:])
 }
 logLine(fmt.Sprintf("主体核对 · 发现 %d 户 · 通过 %d 户",len(seen),len(rows)))
 if len(failed)>0{
  logLine("待核对账户尾号 · "+strings.Join(failed,"、"))
  if len(*unresolved)>0{notices=append(notices,fmt.Sprintf("本地推有 %d 户待核对。点击「进入本地推并续扫」，在工作台打开一个待核对账户，助手将自动继续。",len(*unresolved)))}
  if count:=len(failed)-len(*unresolved);count>0{notices=append(notices,fmt.Sprintf("巨量营销有 %d 户待核对，请检查工作台权限后重新扫描。",count))}
 }
 if len(rows)==0{notices=append(notices,"没有读到可核对主体的账户。请重试，或使用投放后台的账户链接继续识别。")}
 return rows,strings.Join(notices," · ")
}

type projectRow struct{
 Settings map[string]string `json:"settings,omitempty"`
 ObjectID string `json:"objectId"`
 Name string `json:"name"`
 Day string `json:"day"`
 Cents int64 `json:"cents"`
 Impressions int64 `json:"impressions"`
 Clicks int64 `json:"clicks"`
 Conversions int64 `json:"conversions"`
}
// A campaign page can display a complete report while an unrelated image
// is still loading. Wait for the new main document, not window.onload.
// The isolated collector then checks the account header, tab, dates and totals.
func openAdReport(parent context.Context,origin,id,suffix string)error{
 if !valid.MatchString(id)||(suffix!=""&&suffix!="/search"){return errors.New("广告报表范围无效")}
 dest:=origin+"/promotion/promote-manage/project"+suffix+"?aadvid="+id
 label:="通投";if suffix!=""{label="搜索"}
 return openReportDocument(parent,dest,"巨量广告"+label+"项目页")
}
func openReportDocument(parent context.Context,dest,label string)error{
 ready:="(()=>{const expected=new URL("+quote(dest)+"),actual=new URL(location.href),key=expected.searchParams.has('aadvid')?'aadvid':'advid';return actual.origin===expected.origin&&actual.pathname===expected.pathname&&actual.searchParams.getAll(key).length===1&&actual.searchParams.get(key)===expected.searchParams.get(key)&&!!document.body&&document.readyState!=='loading'})()"
 attempt:=func()bool{
  ctx,cancel:=context.WithTimeout(parent,25*time.Second);defer cancel()
  return chromedp.Run(ctx,chromedp.ActionFunc(func(x context.Context)error{
   _,loader,problem,download,e:=page.Navigate(dest).Do(x)
   if e!=nil||loader==""||problem!=""||download{return errors.New("项目页导航未完成")}
   for ctx.Err()==nil{
    tree,err:=page.GetFrameTree().Do(x)
    if err==nil&&tree!=nil&&tree.Frame!=nil&&tree.Frame.LoaderID==loader{
     var ok bool
     if evaluate(ctx,ready,&ok,2*time.Second)==nil&&ok{return nil}
    }
    select{case <-ctx.Done():return ctx.Err();case <-time.After(200*time.Millisecond):}
   }
   return ctx.Err()
  }))==nil
 }
 for retry:=0;retry<2&&parent.Err()==nil;retry++{if attempt(){return nil}}
 return fmt.Errorf("%s未就绪，未写入报表，下次重试",label)
}
func collectAdvertising(ctx context.Context,a Account,today string,preview bool)(json.RawMessage,error){
 when,e:=time.Parse("2006-01-02",today)
 if e!=nil||!a.isAd()||!a.confirmed(){return nil,errors.New("巨量广告身份不完整")}
 id:=a.ID[3:]
 yesterday:=when.AddDate(0,0,-1).Format("2006-01-02")
 rows:=[]projectRow{}
 seen:=map[string]bool{}
 totals:=map[string]int64{"cents":0,"impressions":0,"clicks":0,"conversions":0}
 for _,suffix:=range []string{"","/search"}{
  if err:=openAdReport(ctx,adOrigin,id,suffix);err!=nil{return nil,err}
  args:=[]string{quote(id),quote(today),quote(yesterday),quote(suffix!=""),quote(preview)}
  code:="(async()=>{"+advertisingScript+"\nreturn advertising("+strings.Join(args,",")+")})()"
  var part struct{Rows,Live []projectRow;Error string}
  if evaluate(ctx,code,&part,180*time.Second)!=nil{return nil,errors.New("广告报表读取中断")}
  if part.Error!=""{
   label:="通投报表";if suffix!=""{label="搜索报表"}
   return nil,errors.New(label+" · "+part.Error)
  }
  if part.Rows==nil||part.Live==nil{return nil,errors.New("广告项目数据不完整")}
  for _,r:=range append(part.Rows,part.Live...){
   key:=r.Day+"/"+r.ObjectID
   if !valid.MatchString(r.ObjectID)||seen[key]{return nil,errors.New("通投与搜索项目 ID 冲突")}
   seen[key]=true
  }
  for _,r:=range part.Live{
   if r.Day!=today{return nil,errors.New("今日预览日期不符")}
   totals["cents"]+=r.Cents;totals["impressions"]+=r.Impressions
   totals["clicks"]+=r.Clicks;totals["conversions"]+=r.Conversions
  }
  rows=append(rows,part.Rows...)
 }
 data:=map[string]any{"account":a.ID,"today":today,"start":yesterday,"metric":"转化数","project":rows,"video":[]projectRow{}}
 if preview{
  var current any
  if len(seen)>len(rows){current=totals}
  data["preview"]=map[string]any{"project":current,"video":nil}
 }
 return json.Marshal(data)
}
