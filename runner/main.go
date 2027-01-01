package main

import (
 "bytes"
 "context"
 "crypto/rand"
 "crypto/sha256"
 "encoding/hex"
 "encoding/json"
 "errors"
 "fmt"
 "io"
 "net/http"
 "os"
 "path/filepath"
 "slices"
 "strings"
 "time"

 "github.com/zalando/go-keyring"
)

const service="AdHub Runner · ad.tmd.pet"
type Config struct{Timing; Items,Catalog []Account; Profiles []Profile; Auto,ShareLogins bool; Path string
 // Transient controller state is never persisted in accounts.json.
 pendingLocal map[string][]Account
 newAccounts map[string]bool
 unsaved bool
 noteDirty,repairDraft bool
 notice string
}
// Compare against the saved catalog, not the last redraw of the controller.
// Returning from a second scan, an account view or login identification
// must not clear the warning about unsaved selections.
func (draft *Config) compareSaved(saved Config){
 draft.unsaved=draft.repairDraft||draft.Timing!=saved.Timing||draft.Auto!=saved.Auto||draft.ShareLogins!=saved.ShareLogins||
  !slices.Equal(draft.Catalog,saved.Catalog)||!slices.Equal(draft.Profiles,saved.Profiles)
 for _,rows:=range draft.pendingLocal{if len(rows)>0{draft.unsaved=true}}
 known:=map[string]bool{}
 for _,a:=range saved.Catalog{known[a.key()+"/"+a.Merchant]=true}
 draft.newAccounts=map[string]bool{}
 for _,a:=range draft.Catalog{
  if a.confirmed()&&!known[a.key()+"/"+a.Merchant]{draft.newAccounts[a.key()]=true}
 }
}
var dir string
func logLine(msg string){
 path:=filepath.Join(dir,"sync.log")
 if st,e:=os.Stat(path);e==nil&&st.Size()>512000{os.Rename(path,path+".old")}
 f,e:=os.OpenFile(path,os.O_CREATE|os.O_APPEND|os.O_WRONLY,0600);if e!=nil{return}
 defer f.Close()
 fmt.Fprintln(f,time.Now().Format(time.RFC3339),strings.Join(strings.Fields(msg)," "))
}
func store(cfg Config)error{
 path:=filepath.Join(dir,"accounts.json")
 if os.WriteFile(path+".tmp",[]byte(quote(cfg)),0600)!=nil||os.Rename(path+".tmp",path)!=nil{return errors.New("无法保存本机任务配置")}
 return nil
}
func pair(ctx context.Context,a Account,interactive bool)error{
 raw:=make([]byte,32)
 if _,err:=rand.Read(raw);err!=nil{return errors.New("配对初始化失败")}
 key:=hex.EncodeToString(raw)
 digest:=sha256.Sum256([]byte(key))
 body:=map[string]string{"account":a.ID,"op":"pair","fingerprint":hex.EncodeToString(digest[:]),"merchant":a.Merchant,"merchantName":a.Title,"accountName":a.Name}
 code:="(async()=>{if(location.origin!=="+quote(site)+")return 403;const r=await fetch('/api/desktop/link',{method:'POST',redirect:'error',headers:{'Content-Type':'application/json'},body:JSON.stringify("+quote(body)+")});if(!r.ok)return r.status;return (await r.json()).account==="+quote(a.ID)+"?200:400})()"
 for end:=time.Now().Add(10*time.Minute);time.Now().Before(end)&&ctx.Err()==nil;{
  var status int
  if evaluate(ctx,code,&status,25*time.Second)!=nil{return errors.New("无法连接工作台，请重新配对")}
  if status==200{
   if keyring.Set(service,a.ID,key)!=nil{return errors.New("系统凭据存储不可用，请重新配对")}
   return nil
  }
  if status==401&&!interactive{return needLogin}
  if status==400&&a.isAd(){return errors.New("请先升级工作台到 0.6.5 或检查原主体配对")}
  if status!=401{return fmt.Errorf("工作台拒绝配对，HTTP %d",status)}
  time.Sleep(2*time.Second)
 }
 return errors.New("登录工作台超时")
}

var client=&http.Client{Timeout:30*time.Second,CheckRedirect:func(*http.Request,[]*http.Request)error{return http.ErrUseLastResponse}}
type dailyResult struct{OK,SettingsQueue,SettingsOnly bool; Status,Error string; Details []string; History *historyProgress; Task *detailTask; Pending int}
func post(key string,data []byte)(dailyResult,error){
 return postReport(key,data,"daily")
}
func postReport(key string,data []byte,endpoint string)(dailyResult,error){
 return submitReport(key,data,endpoint,0)
}
func submitReport(key string,data []byte,endpoint string,retries int)(dailyResult,error){
 req,_:=http.NewRequest("POST",site+"/api/desktop/"+endpoint,bytes.NewReader(data))
 req.Header.Set("Content-Type","application/json")
 req.Header.Set("Authorization","Bearer "+key)
 res,err:=client.Do(req);if err!=nil{return dailyResult{},errors.New("无法连接工作台")}
 defer res.Body.Close()
 var r dailyResult
 _=json.NewDecoder(io.LimitReader(res.Body,65536)).Decode(&r)
 // Retry only an explicit refusal issued before the workbench started
 // writing. A lost response does not prove that the write failed.
 if res.StatusCode==400&&r.Error=="工作台正在同步，请稍后重试"&&retries<2{
  res.Body.Close()
  time.Sleep(time.Duration(1+retries)*time.Second)
  return submitReport(key,data,endpoint,retries+1)
 }
 if res.StatusCode==401{return dailyResult{},errors.New("配对已失效，请在重新扫描后勾选重新配对")}
 if res.StatusCode==400&&(strings.Contains(r.Error,"发现别的来源或人工更正")||r.Error=="转化口径无效"&&bytes.Contains(data,[]byte(`"empty":true`))){
  return dailyResult{},errors.New("请先将网页工作台更新至 0.6.9 或更高版本，再重新整理")
 }
 if res.StatusCode!=200||!r.OK||r.Status==""{return dailyResult{},fmt.Errorf("工作台 HTTP %d %s",res.StatusCode,r.Error)}
 for _,d:=range r.Details{logLine(d)}
 return r,nil
}
func syncOne(ctx context.Context,a Account,preview bool)(string,error){
 key,e:=keyring.Get(service,a.ID)
 if e!=nil||len(key)!=64{return "",errors.New("请重新配对当前账户")}
 if err:=verifiedLookup(ctx,a);err!=nil{
  _,_=post(key,[]byte(quote(map[string]string{"account":a.ID,"failure":"login"})))
  return "",err
 }
 today:=time.Now().UTC().Add(8*time.Hour).Format("2006-01-02")
 if !a.isAd(){
  var recent []byte
  status,err:=syncLocal(ctx,a,today,preview,func(data []byte)(dailyResult,error){
   receipt,e:=post(key,data)
   if e==nil&&!receipt.SettingsQueue&&receipt.History!=nil&&recent==nil{recent=data}
   return receipt,e
  },collectLocal)
  if recent!=nil&&ctx.Err()==nil{syncSettings(ctx,a,today,key,recent)}
  return finishReports(ctx,a,today,key,status,err)
 }
 data,tr,err:=readVerified(ctx,preview,nil,func(parent context.Context,includeToday bool)(json.RawMessage,error){
  return collectAdvertising(parent,a,today,includeToday)
 },waitRetry)
 if err!=nil&&ctx.Err()==nil&&(retrySettled(err)||reportCode(err)=="example"){
  now,_:=time.Parse(time.DateOnly,today)
  day:=now.AddDate(0,0,-1).Format(time.DateOnly)
  task:=detailTask{Kind:"days",Start:day,End:day}
  raw,reason:=readRange(ctx,a,today,task)
  if reason==""{
   if daily,e:=alternateDaily(raw,a,today,day);e==nil{
    data=daily;tr.Alternate=true;tr.Skipped=preview;err=nil
    if preview{
     if live,ok:=verifiedPreview(ctx,a,today,daily);ok{data=live;tr.Skipped=false}
    }
   }
  }
 }
 if err!=nil{
  _,_=post(key,withTrace(reportProblem(a.ID,"report",err),tr))
  return finishReports(ctx,a,today,key,"",err)
 }
 result,err:=post(key,withTrace(data,tr))
 if err==nil&&!result.SettingsQueue{syncSettings(ctx,a,today,key,data)}
 return finishReports(ctx,a,today,key,result.Status+readNote(tr),err)
}
func selected(items []Account,ids []string)[]Account{
 wanted:=map[string]bool{}
 for _,id:=range ids{wanted[id]=true}
 used:=map[string]bool{}
 var result []Account
 for _,a:=range items{
  if a.confirmed()&&wanted[a.key()]&&!used[a.ID]{
   a.Active=true
   result=append(result,a)
   used[a.ID]=true
  }
 }
 return result
}
var restartRequested bool
func run(daily bool)error{
 var release func()
 defer func(){if release!=nil{release()}}()
 if daily{
  unlock,e:=acquire("job");if e!=nil{return e}
  release=unlock
 }
 var cfg Config
 data,err:=os.ReadFile(filepath.Join(dir,"accounts.json"))
 if err==nil&&json.Unmarshal(data,&cfg)!=nil{return errors.New("任务配置损坏")}
 if err!=nil&&!os.IsNotExist(err){return errors.New("无法读取本机配置")}
 if err=cfg.prepare();err!=nil{return err}
 var summary []string
 if daily{
  if !cfg.Auto{return nil}
  return collectProfiles(cfg)
 }
 var background *Config
 err=controller(func(ctx context.Context)error{
   draft:=cfg
   draft.Catalog=append([]Account(nil),cfg.Catalog...)
   draft.Profiles=append([]Profile(nil),cfg.Profiles...)
   var warning string
   // Render the controls before discovery, including on the first launch.
   quick:=len(os.Args)<2||os.Args[1]!="--updated"
   var choice Choice
   for {
    draft.compareSaved(cfg)
    choice,err=choose(ctx,draft.Catalog,warning,draft,quick,len(cfg.Catalog)>0)
    if err!=nil{return err}
    draft.notice=""
    if choice.Op!="update"&&choice.Op!="rollback"&&choice.Op!="cancel"{draft.ShareLogins=choice.ShareLogins}
    if e:=draft.editNotes(choice.Notes);e!=nil{warning=e.Error();quick=false;continue}
    if choice.Op=="scan"||choice.Op=="localResume"||choice.Op=="add"||choice.Op=="source"||choice.Op=="login"||choice.Op=="identify"||choice.Op=="view"||choice.Op=="portal"||choice.Op=="recover"{
     if e:=draft.mark(choice.IDs);e!=nil{return e}
     draft.Auto=choice.Auto;draft.Timing=choice.Timing
     quick=false
     draft.noteDirty=draft.noteDirty||len(choice.Notes)>0
     draft.repairDraft=choice.Repair
     warning,err=discoverInBackground(ctx,&draft,choice)
     if err!=nil{warning=err.Error()}else if choice.Op=="identify"{draft.notice="已识别登录账号，保留原有备注和勾选。"}
     if err==nil&&(choice.Op=="view"||choice.Op=="portal"){draft.notice="已返回助手，保留勾选和定时设置。"}
     if err==nil&&(choice.Op=="add"||choice.Op=="recover"||choice.Op=="scan"||choice.Op=="localResume"){
      draft.notice="扫描完成。请勾选要同步的账户，点击「保存设置并开始整理」。未保存的选择不会加入定时任务。"
     }
     if warning!=""{logLine(warning)}
     if ctx.Err()!=nil{return errors.New("已取消扫描")}
     continue
    }
    if choice.Op=="update"||choice.Op=="rollback"{
     if choice.Op=="update"{
      restartRequested=true
      return nil
     }
     message,e:=rollback()
     if e!=nil{warning=e.Error();logLine(warning);quick=false;continue}
     summary=append(summary,message)
     return nil
    }
    if choice.Op!="run"&&choice.Op!="save"{return nil}
    if _,e:=choice.slots(time.Now());e!=nil{return e}
    if e:=draft.mark(choice.IDs);e!=nil{return e}
    draft.Auto=choice.Auto;draft.Timing=choice.Timing
    unlock,e:=acquire("job")
    if e!=nil{quick=false;warning=e.Error();continue}
    release=unlock
    break
   }
   previous:=map[string]string{}
   for _,a:=range cfg.Catalog{if a.Active{previous[a.ID]=a.Merchant}}
   count,e:=pairAccounts(&draft,previous,choice.Repair,&summary)
   if e!=nil{return e}
   if len(choice.IDs)>0&&count==0{return errors.New(strings.Join(summary,"\n"))}
   // A rollback to 0.6.4 must never run secondary accounts in the default session.
   draft.Items=nil
   for _,a:=range accounts(draft.Catalog,"",true){if !a.isAd(){draft.Items=append(draft.Items,a)}}
   draft.Auto=choice.Auto&&count>0
   draft.Timing=choice.Timing
   if e:=draft.prepareSharing();e!=nil{return e}
   if e:=applyConfig(cfg,draft);e!=nil{return e}
   if choice.Op=="save"&&draft.ShareLogins{
    if n:=draft.shareLoginNotes(sendLogin);n>0{summary=append(summary,fmt.Sprintf("%d 户备注未同步，请检查工作台版本和配对，报表任务已保留",n))}
   }
   if choice.Op=="save"||count==0{
    label:="仅手动"
    if draft.Auto{label=draft.label()}
    summary=append(summary,fmt.Sprintf("设置已保存 · %d 个登录账号 · %d 个广告账户 · %s",len(draft.Profiles),count,label))
    return nil
   }
   background=&draft
   return nil
 })
 if background!=nil&&err==nil{
  for _,msg:=range summary{logLine(msg)}
  // The controller and visible Chrome have already exited. Manual and
  // scheduled collections now share the exact same non-interactive path.
  if release==nil{return errors.New("后台任务未启动")}
  if e:=collectProfiles(*background);e!=nil{return e}
 }
 if err==nil&&len(summary)>0{
  if len(summary)>8{summary=append(summary[:8],"其余记录请查看工作台同步日志")}
  notify(strings.Join(summary,"\n"))
 }
 return err
}
func main(){
 if len(os.Args)>1&&os.Args[1]=="--self-test"{
  if len(os.Args)!=3||version!=os.Args[2]||!semver.MatchString(version)||!strings.Contains(setup,"__CONFIG__")||collector==""||directory==""||advertisingScript==""||workspaceScript==""{os.Exit(2)}
  return
 }
 base,err:=os.UserConfigDir();if err!=nil{return}
 dir=filepath.Join(base,"AdHub Runner")
 if os.MkdirAll(dir,0700)!=nil{notify("无法创建助手目录");return}
 daily:=len(os.Args)>1&&os.Args[1]=="--daily"
 if dispatch(daily){return}
 if err:=run(daily);err!=nil{
  logLine(err.Error())
  if !daily{notify(err.Error())}
  os.Exit(1)
 }
 if restartRequested{
  if e:=restartUpdated();e!=nil{logLine(e.Error());notify(e.Error())}
 }
}
