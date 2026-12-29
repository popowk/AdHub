package main

import (
 "context"
 _ "embed"
 "encoding/json"
 "errors"
 "fmt"
 "strings"
 "time"
)

//go:embed workspace.js
var workspaceScript string
//go:embed advertising.js
var advertisingScript string

const adOrigin="https://ad.oceanengine.com"
const portalOrigin="https://business.oceanengine.com"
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
func lookup(ctx context.Context,id string)Account{
 if !strings.HasPrefix(id,"ad:"){return detail(ctx,id)}
 raw:=id[3:]
 var a Account
 if !valid.MatchString(raw)||nav(ctx,adOrigin+"/ac_info/?aadvid="+raw)!=nil{return Account{}}
 if readWorkbench(ctx,"subject",raw,&a)!=nil||!a.confirmed()||a.ID!=id{return Account{}}
 return a
}
func workbench(ctx context.Context,saved []Account)([]Account,string){
 var d directoryResult
 if readWorkbench(ctx,"portal","",&d)!=nil||len(d.Orgs)==0{return nil,"升级版组织目录未加载"}
 logLine(fmt.Sprintf("组织扫描 · %d 个组织 · %d 个初始账户 · 分配列表完整 %t",len(d.Orgs),len(d.Rows),!d.Partial))
 pending:=d.Rows
 notices:=[]string{}
 if d.Partial{notices=append(notices,"部分分配账户尚未加载")}
 for _,org:=range d.Orgs{
  if !valid.MatchString(org){continue}
  for _,view:=range []struct{kind,label,path string}{
   {"ad","巨量广告","/ebp/account-manage/smart/ad/bidding/all?tab=account&ebpid="},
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
   pending=append(pending,page.Rows...)
  }
 }
 // The single-account switcher can also include delegated local accounts.
 for _,a:=range pending{
  if a.isAd()||!valid.MatchString(a.ID){continue}
  if nav(ctx,ads+"account/?advid="+a.ID+"&from=%2Flamp%2Fpc%2Fhome")==nil{
   var more []Account
   if inspect(ctx,"directory",a.ID,&more)==nil&&len(more)>0{pending=append(pending,more...);break}
  }
 }
 seen:=map[string]bool{}
 var rows []Account
 for _,r:=range pending{
  if seen[r.ID]{continue}
  seen[r.ID]=true
  a:=lookup(ctx,r.ID)
  if a.ID==""{continue}
  if !a.isAd(){a.Name=r.Name}
  for _,old:=range saved{if old.ID==a.ID&&old.Merchant==a.Merchant{a.Active=old.Active}}
  rows=append(rows,a)
 }
 logLine(fmt.Sprintf("主体核对 · 发现 %d 户 · 通过 %d 户",len(seen),len(rows)))
 if n:=len(seen)-len(rows);n>0{notices=append(notices,fmt.Sprintf("%d 个账户未能确认主体，已跳过",n))}
 if len(rows)==0{notices=append(notices,"没有读到可核对主体的账户。请重试，或使用投放后台的账户链接继续识别。")}
 return rows,strings.Join(notices," · ")
}

type projectRow struct{
 ObjectID string `json:"objectId"`
 Name string `json:"name"`
 Day string `json:"day"`
 Cents int64 `json:"cents"`
 Impressions int64 `json:"impressions"`
 Clicks int64 `json:"clicks"`
 Conversions int64 `json:"conversions"`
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
  url:=adOrigin+"/promotion/promote-manage/project"+suffix+"?aadvid="+id
  if nav(ctx,url)!=nil{return nil,errors.New("无法打开广告项目")}
  args:=[]string{quote(id),quote(today),quote(yesterday),quote(suffix!=""),quote(preview)}
  code:="(async()=>{"+advertisingScript+"\nreturn advertising("+strings.Join(args,",")+")})()"
  var part struct{Rows,Live []projectRow;Error string}
  if evaluate(ctx,code,&part,180*time.Second)!=nil{return nil,errors.New("广告报表读取中断")}
  if part.Error!=""{return nil,errors.New(part.Error)}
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
