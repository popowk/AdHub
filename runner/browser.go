package main

import (
 "context"
 _ "embed"
 "encoding/base64"
 "encoding/json"
 "errors"
 "fmt"
 "os"
 "net/url"
 "path/filepath"
 "regexp"
 "runtime"
 "strings"
 "time"

 "github.com/chromedp/cdproto/page"
 js "github.com/chromedp/cdproto/runtime"
 "github.com/chromedp/chromedp"
)

//go:embed local-report.js
var collector string
//go:embed discover.js
var directory string
//go:embed setup.html
var setup string

const ads="https://localads.chengzijianzhan.cn/lamp/pc/"
const login="https://business.oceanengine.com/login?appKey=10168"
const site="https://ad.tmd.pet"
var valid=regexp.MustCompile("^[1-9][0-9]{4,24}$")
type Account struct{
 Profile string `json:"profile"`
 ID string `json:"id"`
 Name string `json:"name"`
 Remark string `json:"remark,omitempty"`
 Merchant string `json:"merchant"`
 Title string `json:"title"`
 Kind string `json:"kind"`
 Parent string `json:"parent"`
 Active bool `json:"active"`
}
type Choice struct{Timing; Op,Profile,Name,Source string; IDs []string; Notes []noteEdit; Auto bool; Repair,ShareLogins bool}

func chromePath() string{
 home,_:=os.UserHomeDir()
 var paths []string
 if runtime.GOOS=="darwin"{
  for _,base:=range []string{"/Applications",filepath.Join(home,"Applications")}{
   paths=append(paths,filepath.Join(base,"Google Chrome.app/Contents/MacOS/Google Chrome"))
  }
 }else{
  for _,env:=range []string{"ProgramFiles","ProgramFiles(x86)","LOCALAPPDATA"}{
   if base:=os.Getenv(env);filepath.IsAbs(base){paths=append(paths,filepath.Join(base,"Google/Chrome/Application/chrome.exe"))}
  }
 }
 for _,p:=range paths{if st,e:=os.Stat(p);e==nil&&!st.IsDir(){return p}}
 return ""
}

// Never attach to an existing browser. Only the dedicated profile is opened and closed.
func browser(profile string,hidden bool,work func(context.Context)error)error{
 return launchBrowser(context.Background(),profile,hidden,work)
}
func launchBrowser(parent context.Context,profile string,hidden bool,work func(context.Context)error)error{
 path:=chromePath()
 if path==""{return errors.New("未找到 Google Chrome，请先安装到默认位置")}
 opts:=[]chromedp.ExecAllocatorOption{chromedp.ExecPath(path),chromedp.UserDataDir(profile),chromedp.NoFirstRun,chromedp.NoDefaultBrowserCheck,chromedp.WindowSize(1500,940),chromedp.Flag("disable-background-mode",true),chromedp.Flag("disable-session-crashed-bubble",true),chromedp.Flag("remote-debugging-address","127.0.0.1")}
 if hidden{
  // A profile can serve many accounts in a single run. Keep the report
  // timers responsive until temporary columns have been restored.
  opts=append(opts,chromedp.Flag("headless","new"),
   chromedp.Flag("disable-background-timer-throttling",true),
   chromedp.Flag("disable-backgrounding-occluded-windows",true),
   chromedp.Flag("disable-renderer-backgrounding",true))
 }
 alloc,release:=chromedp.NewExecAllocator(parent,opts...);defer release()
 ctx,cancel:=chromedp.NewContext(alloc,chromedp.WithErrorf(func(string,...any){}));defer cancel()
 if err:=chromedp.Run(ctx);err!=nil{return errors.New("无法启动助手专用 Chrome，请检查安装和目录权限")}
 defer func(){
  stop,done:=context.WithTimeout(ctx,6*time.Second);defer done()
  _=chromedp.Cancel(stop)
 }()
 return work(ctx)
}

func nav(ctx context.Context,url string)error{
 c,stop:=context.WithTimeout(ctx,45*time.Second);defer stop()
 return chromedp.Run(c,chromedp.Navigate(url))
}

func evaluate(ctx context.Context,code string,out any,limit time.Duration)error{
 c,stop:=context.WithTimeout(ctx,limit);defer stop()
 return chromedp.Run(c,chromedp.ActionFunc(func(x context.Context)error{
  tree,e:=page.GetFrameTree().Do(x);if e!=nil{return e}
  world,e:=page.CreateIsolatedWorld(tree.Frame.ID).WithWorldName("AdHub").Do(x);if e!=nil{return e}
  result,exc,e:=js.Evaluate(code).WithContextID(world).WithAwaitPromise(true).WithReturnByValue(true).Do(x)
  if e!=nil||exc!=nil||result==nil||len(result.Value)==0{return errors.New("页面已变化")}
  return json.Unmarshal(result.Value,out)
 }))
}
func quote(a any)string{b,_:=json.Marshal(a);return string(b)}
func inspect(ctx context.Context,mode,id string,out any)error{
 return evaluate(ctx,"(async()=>{"+directory+"\nreturn discover("+quote(mode)+","+quote(id)+")})()",out,50*time.Second)
}
func seed(ctx context.Context,interactive bool)string{
 if nav(ctx,login)!=nil{return ""}
 end:=time.Now().Add(10*time.Minute)
 if !interactive{end=time.Now().Add(16*time.Second)}
 for time.Now().Before(end)&&ctx.Err()==nil{
  var ids []string
  if inspect(ctx,"seed","",&ids)==nil&&len(ids)>0&&(ids[0]=="workbench"||valid.MatchString(ids[0])){return ids[0]}
  targets,e:=chromedp.Targets(ctx);if e!=nil{return ""}
  for _,t:=range targets{
   if t.Type!="page"||!strings.HasPrefix(t.URL,ads){continue}
   m:=regexp.MustCompile(`[?&]advid=([1-9]\d{4,24})(?:&|$)`).FindStringSubmatch(t.URL)
   if len(m)>0{return m[1]}
  }
  time.Sleep(time.Second)
 }
 return ""
}
func detail(ctx context.Context,id string)(a Account){
 if !valid.MatchString(id)||nav(ctx,ads+"account/?advid="+id+"&from=%2Flamp%2Fpc%2Fhome")!=nil{return}
 if inspect(ctx,"merchant",id,&a)!=nil||a.ID!=id||!valid.MatchString(a.Merchant)||a.Title==""{return Account{}}
 return
}
func scan(ctx context.Context,saved []Account,first string,unresolved *[]Account)([]Account,string){
 if first=="workbench"{return workbench(ctx,saved,unresolved)}
 return scanLocal(ctx,first,saved)
}

// Accept only a single verified advertiser identifier. Never navigate to a pasted URL.
func sourceID(value string)string{
 value=strings.TrimSpace(value)
 if valid.MatchString(value){return value}
 u,err:=url.Parse(value)
 if err!=nil||u.Scheme!="https"||u.User!=nil{return ""}
 key,prefix:="advid",""
 switch u.Host{
 case "localads.chengzijianzhan.cn":
  if !strings.HasPrefix(u.Path,"/lamp/pc/"){return ""}
 case "ad.oceanengine.com":
  key,prefix="aadvid","ad:"
 default:return ""
 }
 values:=u.Query()[key]
 if len(values)!=1||!valid.MatchString(values[0]){return ""}
 return prefix+values[0]
}
func scanLocal(ctx context.Context,first string,saved []Account)([]Account,string){
 for attempt:=0;attempt<2;attempt++{
  if first==""||attempt>0{
   for _,old:=range saved{if !old.isAd(){first=old.ID;break}}
  }
  if !valid.MatchString(first){break}
  if nav(ctx,ads+"account/?advid="+first+"&from=%2Flamp%2Fpc%2Fhome")!=nil{continue}
  var rows []Account
  if inspect(ctx,"directory",first,&rows)!=nil||len(rows)==0{
   if a:=detail(ctx,first);a.confirmed(){
    for _,old:=range saved{if old.ID==a.ID&&old.Merchant==a.Merchant{a.Active=old.Active}}
    return []Account{a},"已确认当前账户，其他账户列表暂未加载，可重新扫描。"
   }
   continue
  }
  var result []Account
  seen:=map[string]bool{}
  for _,r:=range rows{
   if !valid.MatchString(r.ID)||seen[r.ID]{continue}
   seen[r.ID]=true
   a:=detail(ctx,r.ID)
   if a.ID==""{continue}
   a.Name=r.Name
   for _,old:=range saved{if old.ID==a.ID&&old.Merchant==a.Merchant{a.Active=old.Active}}
   result=append(result,a)
  }
  warning:=""
  if len(result)!=len(seen){warning=fmt.Sprintf("有 %d 个账户无法确认商家归属，已排除。",len(seen)-len(result))}
  if len(result)>0{return result,warning}
 }
 return nil,"未能取得完整账户目录，请登录本地推并确认有可访问的广告账户。"
}
var updateFetch fetchRelease=download
func choose(ctx context.Context,items []Account,warning string,cfg Config,quick,saved bool)(Choice,error){
 var choice Choice
 if items==nil{items=[]Account{}}
 data:=map[string]any{"pendingLocal":cfg.pendingLocal,"newAccounts":cfg.newAccounts,"unsaved":cfg.unsaved,"recoverable":cfg.recoverable(),"last":lastReport(),"notice":cfg.notice,"noteDirty":cfg.noteDirty,"repairDraft":cfg.repairDraft,"profiles":cfg.Profiles,"identities":loginHints(),"items":items,"warning":warning,"auto":cfg.Auto,"shareLogins":cfg.ShareLogins,"timing":cfg.Timing,"version":version,"rollback":canRollback(),"quick":quick,"saved":saved}
 html:=strings.Replace(setup,"__CONFIG__",quote(data),1)
 if nav(ctx,"data:text/html;charset=utf-8;base64,"+base64.StdEncoding.EncodeToString([]byte(html)))!=nil{return choice,errors.New("账户选择页无法打开")}
 // A slow update server must not block login, scanning or the scheduled collector.
 var notice chan string
 if quick&&version!="0.0.0"{
  notice=make(chan string,1)
  go func(ch chan string,get fetchRelease,installed string){
   rel,e:=available(get)
   if e==nil&&newer(rel.Tag[1:],installed){ch<-rel.Tag[1:]}
  }(notice,updateFetch,version)
 }
 last:=lastReport()
 refresh:=time.Now().Add(2*time.Second)
 for ctx.Err()==nil{
  if time.Now().After(refresh){
   refresh=time.Now().Add(2*time.Second)
   if msg:=lastReport();msg!=last{
    _=chromedp.Run(ctx,chromedp.Evaluate("window.reportStatus?.("+quote(msg)+")",nil))
    last=msg
   }
  }
  select{
  case v:=<-notice:
   _=chromedp.Run(ctx,chromedp.Evaluate("window.offerUpdate?.("+quote(v)+")",nil))
   notice=nil
  default:
  }
  var done bool
  if err:=chromedp.Run(ctx,chromedp.Evaluate("!!window.result",&done));err!=nil{break}
  if done{
   err:=chromedp.Run(ctx,chromedp.Evaluate("window.result",&choice))
   if err!=nil||choice.Op!="update"{return choice,err}
   notice=nil
   msg,e:=checkUpdate(updateFetch)
   if e==nil&&strings.HasPrefix(msg,"已安装 v"){
    logLine(msg+"，准备重新启动")
    return choice,nil
   }
   if e!=nil{msg=e.Error();logLine(msg)}
   choice=Choice{}
   if chromedp.Run(ctx,chromedp.Evaluate("window.updateDone("+quote(msg)+")",nil))!=nil{break}
  }
  time.Sleep(300*time.Millisecond)
 }
 return choice,errors.New("已取消选择")
}
func collectLocal(ctx context.Context,a Account,today string,preview bool,period *reportRange)(json.RawMessage,error){
 if !valid.MatchString(a.ID){return nil,errors.New("本地推账户无效")}
 if (period==nil||ctx.Value(freshHistory{})==true)&&openReportDocument(ctx,ads+"data2/standard?advid="+a.ID+"&from=%2Flamp%2Fpc%2Fhome","本地推报表")!=nil{return nil,errors.New("报表页面未打开")}
 var data json.RawMessage
 narrow:=period!=nil&&ctx.Value(narrowHistory{})==true
 code:="(async()=>{"+collector+"\nreturn collect("+quote(a.ID)+","+quote(today)+","+quote(preview)+","+quote(period)+",null,"+quote(narrow)+")})()"
 limit:=180*time.Second
 if narrow{limit=300*time.Second}
 if evaluate(ctx,code,&data,limit)!=nil{return nil,errors.New("报表读取中断或超时")}
 var r struct{Account,Today,Error,Start,End string; HistoryVersion int; Backfill bool; Project,Video []json.RawMessage}
 if json.Unmarshal(data,&r)!=nil||len(data)>16<<20{return nil,errors.New("报表数据异常")}
 if r.Error!=""{return nil,errors.New(r.Error)}
 if r.Account!=a.ID||r.Today!=today||r.Project==nil||r.Video==nil{return nil,errors.New("报表账户或日期校验未通过")}
 if r.HistoryVersion!=1||r.Backfill!=(period!=nil)||period!=nil&&(r.Start!=period.Start||r.End!=period.End){return nil,errors.New("报表补采区间不匹配")}
 if period==nil{
  var payload map[string]json.RawMessage
  if json.Unmarshal(data,&payload)!=nil{return nil,errors.New("日报格式有误")}
  payload["merchant"]=json.RawMessage(quote(a.Merchant))
  payload["merchantName"]=json.RawMessage(quote(a.Title))
  payload["accountName"]=json.RawMessage(quote(a.Name))
  return json.Marshal(payload)
 }
 return data,nil
}
