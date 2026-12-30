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
type entrance struct{path,org,kind,id string}
func (entry entrance)open(ctx context.Context)bool{
 if entry.id==""||nav(ctx,entry.path)!=nil{return false}
 previous,e:=chromedp.Targets(ctx);if e!=nil{return false}
 known:=map[target.ID]bool{}
 for _,t:=range previous{known[t.TargetID]=true}
 var clicked bool
 if readWorkbench(ctx,"enter",entry.org+":"+entry.kind+":"+entry.id,&clicked)!=nil||!clicked{return false}
 current:=chromedp.FromContext(ctx).Target.TargetID
 for i:=0;i<60&&ctx.Err()==nil;i++{
  targets,e:=chromedp.Targets(ctx);if e!=nil{return false}
  for _,t:=range targets{
   if t.Type!="page"||!matchesProduct(t.URL,entry.kind,entry.id){continue}
   if t.TargetID!=current&&known[t.TargetID]{continue}
   tab:=ctx
   if t.TargetID!=current{
    var closeTab context.CancelFunc
    tab,closeTab=chromedp.NewContext(ctx,chromedp.WithTargetID(t.TargetID))
    defer closeTab()
   }
   check,stop:=context.WithTimeout(tab,12*time.Second);defer stop()
   if chromedp.Run(check,chromedp.WaitReady("body",chromedp.ByQuery))!=nil{return false}
   time.Sleep(600*time.Millisecond)
   return true
  }
  time.Sleep(250*time.Millisecond)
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
func reenterAd(ctx context.Context,a Account)Account{
 if !a.isAd()||!a.confirmed(){return Account{}}
 window,cancel:=context.WithTimeout(ctx,90*time.Second);defer cancel()
 if seed(window,false)!="workbench"{return Account{}}
 var d directoryResult
 if readWorkbench(window,"organizations","",&d)!=nil{return Account{}}
 for _,org:=range d.Orgs{
  if window.Err()!=nil{break}
  if !valid.MatchString(org){continue}
  entry:=entrance{portalOrigin+adAccountsPath+org,org,"ad",a.ID[3:]}
  if entry.open(window){return lookup(window,a.ID)}
 }
 return Account{}
}
func verifyForSync(ctx context.Context,a,current Account,reenter func(context.Context,Account)Account)error{
 if current.ID==""&&a.isAd()&&a.confirmed()&&ctx.Err()==nil{current=reenter(ctx,a)}
 if !current.confirmed()||current.ID!=a.ID{return errors.New("未能核对登录和账户信息，已跳过。请重新扫描，仍失败时重新登录")}
 if current.Merchant!=a.Merchant{return errors.New("账户主体与保存时不一致，已跳过，请重新扫描后核对主体")}
 return nil
}
func workbench(ctx context.Context,saved []Account)([]Account,string){
 var d directoryResult
 if readWorkbench(ctx,"portal","",&d)!=nil||len(d.Orgs)==0{return nil,"升级版组织目录未加载"}
 logLine(fmt.Sprintf("组织扫描 · %d 个组织 · %d 个初始账户 · 分配列表完整 %t",len(d.Orgs),len(d.Rows),!d.Partial))
 pending:=d.Rows
 entries:=map[string]entrance{}
 recovered:=map[string]bool{}
 recoverLogin:=func(kind string)bool{
  if recovered[kind]||entries[kind].id==""{return false}
  recovered[kind]=true
  ok:=entries[kind].open(ctx)
  logLine(fmt.Sprintf("工作台账户跳转 · %s · 已进入投放平台 %t",kind,ok))
  return ok
 }
 notices:=[]string{}
 if d.Partial{notices=append(notices,"部分分配账户尚未加载")}
 for _,org:=range d.Orgs{
  if !valid.MatchString(org){continue}
  for _,view:=range []struct{kind,label,path string}{
   {"ad","巨量广告",adAccountsPath},
   {"local","本地推","/ebp/account-manage/bentham/standard/all/account?ebpid="},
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
   if len(page.Rows)>0&&entries[view.kind].id==""{
    entries[view.kind]=entrance{path,org,view.kind,strings.TrimPrefix(page.Rows[0].ID,"ad:")}
   }
   pending=append(pending,page.Rows...)
  }
 }
 // The single-account switcher can also include delegated local accounts.
 for _,a:=range pending{
  if a.isAd()||!valid.MatchString(a.ID){continue}
  read:=func()[]Account{
   var more []Account
   if nav(ctx,ads+"account/?advid="+a.ID+"&from=%2Flamp%2Fpc%2Fhome")==nil{
    _=inspect(ctx,"directory",a.ID,&more)
   }
   return more
  }
  more:=read()
  if len(more)==0&&recoverLogin("local"){more=read()}
  if len(more)>0{pending=append(pending,more...);break}
 }
 seen:=map[string]bool{}
 var rows []Account
 for _,r:=range pending{
  if seen[r.ID]{continue}
  seen[r.ID]=true
  a:=lookup(ctx,r.ID)
  if a.ID==""{
   kind:="local";if r.isAd(){kind="ad"}
   if recoverLogin(kind){a=lookup(ctx,r.ID)}
  }
  if a.ID==""{continue}
  if !a.isAd(){a.Name=r.Name}
  for _,old:=range saved{if old.ID==a.ID&&old.Merchant==a.Merchant{a.Active=old.Active}}
  rows=append(rows,a)
 }
 logLine(fmt.Sprintf("主体核对 · 发现 %d 户 · 通过 %d 户",len(seen),len(rows)))
 if n:=len(seen)-len(rows);n>0{notices=append(notices,fmt.Sprintf("%d 个账户未能确认主体，已跳过",n))}
 if recovered["local"]&&len(rows)<len(seen){notices=append(notices,"若缺少本地推账户，请从工作台点账户名称进入本地推，再重新扫描。")}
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
