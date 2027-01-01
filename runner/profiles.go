package main

import (
 "context"
 "crypto/rand"
 "encoding/hex"
 "errors"
 "fmt"
 "path/filepath"
 "regexp"
 "strings"
 "time"
 "os"
)

// The empty ID keeps the pre-0.6.5 Chrome directory. Labels are never paths.
type Profile struct{ID,Name,Remark string; ShareID string `json:",omitempty"`}
var profileID=regexp.MustCompile("^[0-9a-f]{32}$")
func profileDir(id string)(string,error){
 if id==""{return filepath.Join(dir,"Chrome"),nil}
 if !profileID.MatchString(id){return "",errors.New("登录账号标识无效")}
 return filepath.Join(dir,"Profiles",id),nil
}
func (a Account) key()string{
 if a.Profile==""{return a.ID}
 return a.Profile+":"+a.ID
}
func (cfg *Config) prepare()error{
 if len(cfg.Profiles)==0{cfg.Profiles=[]Profile{{Name:"默认账号"}}}
 if cfg.Catalog==nil{
  cfg.Catalog=append([]Account(nil),cfg.Items...)
  for i:=range cfg.Catalog{cfg.Catalog[i].Active=true}
 }
 known:=map[string]bool{}
 for i,p:=range cfg.Profiles{
  if _,e:=profileDir(p.ID);e!=nil||known[p.ID]{return errors.New("登录账号配置异常")}
  if p.Name==""{cfg.Profiles[i].Name=fallbackLogin(i)}
  if p.Name!=""&&p.Name!=fallbackLogin(i)&&p.Remark==""{cfg.Profiles[i].Remark=p.Name}
  known[p.ID]=true
 }
 if !known[""]{return errors.New("默认账号配置缺失")}
 seen,active:=map[string]bool{},map[string]bool{}
 for _,a:=range cfg.Catalog{
  if !known[a.Profile]||seen[a.key()]||!a.confirmed()||a.Active&&active[a.ID]{return errors.New("请检查账号和广告账户配置")}
  seen[a.key()]=true
  if a.Active{active[a.ID]=true}
 }
 return nil
}
func accounts(items []Account,id string,activeOnly bool)[]Account{
 var rows []Account
 for _,a:=range items{
  if a.Profile==id&&(!activeOnly||a.Active){rows=append(rows,a)}
 }
 return rows
}
func (cfg *Config) mark(ids []string)error{
 targets:=selected(cfg.Catalog,ids)
 if len(targets)!=len(ids){return errors.New("同一广告账户只可选择一次，请重新选择")}
 picked:=map[string]bool{}
 for _,a:=range targets{picked[a.key()]=true}
 for i,a:=range cfg.Catalog{cfg.Catalog[i].Active=picked[a.key()]}
 return nil
}
func (cfg *Config) replaceProfile(p Profile,rows []Account){
 if len(rows)==0{return}
 notes:=map[string]string{}
 for _,old:=range cfg.Catalog{if old.Profile==p.ID{notes[old.ID+"/"+old.Merchant]=old.Remark}}
 seen:=map[string]bool{}
 var catalog []Account
 for _,a:=range rows{
  a.Profile=p.ID
  a.Remark=notes[a.ID+"/"+a.Merchant]
  seen[a.ID]=true
  catalog=append(catalog,a)
 }
 // Keep previously saved rows when the platform temporarily omits them.
 // syncOne still verifies merchant membership immediately before every read.
 for _,a:=range cfg.Catalog{
  if a.Profile!=p.ID||!seen[a.ID]{catalog=append(catalog,a)}
 }
 cfg.Catalog=catalog
 for _,old:=range cfg.Profiles{if old.ID==p.ID{return}}
 cfg.Profiles=append(cfg.Profiles,p)
}
// Every data read, including the default account, gets its own headless
// browser. The controller has no login data and is never a collection tab.
var startProfile=launchBrowser
func withProfile(parent context.Context,p Profile,hidden bool,fn func(context.Context)error)error{
 path,err:=profileDir(p.ID);if err!=nil{return err}
 if parent.Err()!=nil{return parent.Err()}
 release,err:=acquire("profile-"+p.ID)
 if err!=nil{return errors.New("当前登录正在查看或整理，请等该窗口关闭后重试")}
 defer release()
 return startProfile(parent,path,hidden,fn)
}
var needLogin=errors.New("登录已过期，请点击「重新登录」")
func visibleLogin(parent context.Context,p Profile)error{
 return withProfile(parent,p,false,func(tab context.Context)error{
  if seed(tab,true)==""{return errors.New("登录未完成，请点「重新登录」再试")}
  // Allow the official login redirect to settle before closing the window.
  select{case <-time.After(time.Second):return nil;case <-tab.Done():return tab.Err()}
 })
}
func scanProfile(parent context.Context,p Profile,loginFirst bool,read func(context.Context)error)error{
 if !loginFirst{
  err:=withProfile(parent,p,true,read)
  if !errors.Is(err,needLogin)||parent.Err()!=nil{return err}
 }
 // Close the hidden process before opening this same Chrome directory.
 if err:=visibleLogin(parent,p);err!=nil{return err}
 return withProfile(parent,p,true,read)
}
func (cfg *Config) discover(ctx context.Context,c Choice)(string,error){
 var p Profile
 if c.Op=="recover"{
  for _,item:=range cfg.recoverable(){if c.Profile==item.ID{p=Profile{ID:item.ID,Name:fallbackLogin(len(cfg.Profiles))}}}
  if p.ID==""{return "",errors.New("该登录目录已恢复或不可用")}
 }else if c.Op=="add"{
  note,err:=checkedNote(c.Name);if err!=nil{return "",err}
  label:=note
  if label==""{label=fallbackLogin(len(cfg.Profiles))}
  for _,old:=range cfg.Profiles{if note!=""&&old.Remark==note{return "",errors.New("请使用不同的账号备注")}}
  key:=make([]byte,16)
  if _,err:=rand.Read(key);err!=nil{return "",err}
  p=Profile{ID:hex.EncodeToString(key),Name:label,Remark:note}
 }else{
  for _,old:=range cfg.Profiles{if old.ID==c.Profile{p=old}}
  if p.Name==""{return "",errors.New("未找到登录账号")}
 }
 if c.Op=="view"||c.Op=="portal"{
  var target Account
  if c.Op=="view"{
   var err error
   target,err=cfg.viewTarget(p,c.Source)
   if err!=nil{return "",err}
  }
  err:=viewPage(ctx,p,target)
  if ctx.Err()!=nil{return "",nil}
  return "",err
 }
 if c.Op=="identify"{
  err:=withProfile(ctx,p,true,func(tab context.Context)error{return p.identify(tab,accounts(cfg.Catalog,p.ID,false))})
  if ctx.Err()!=nil{return "",errors.New("已停止识别，保留原有设置")}
  return "",err
 }
 if c.Op=="localResume"{
  pending:=cfg.pendingLocal[p.ID]
  if len(pending)==0{return "",errors.New("当前登录没有待核对的本地推账户")}
  if err:=withProfile(ctx,p,false,func(tab context.Context)error{return waitLocalEntry(tab,pending)});err!=nil{
   return "",err
  }
 }
 var warning string
 var rows,unresolved []Account
 id:=sourceID(c.Source)
 if c.Op=="source"&&id==""{return "",errors.New("请粘贴本地推或巨量广告账户页链接，也可以直接填本地推广告账户 ID")}
 path,e:=profileDir(p.ID);if e!=nil{return "",e}
 _,statErr:=os.Stat(filepath.Join(path,"Default"))
 loginFirst:=c.Op=="add"||c.Op=="login"||os.IsNotExist(statErr)
 err:=scanProfile(ctx,p,loginFirst,func(tab context.Context)error{
  saved:=accounts(cfg.Catalog,p.ID,false)
  if c.Op=="source"{
   if strings.HasPrefix(id,"ad:"){
    a:=lookup(tab,id)
    if !a.confirmed(){return errors.New("未确认广告账户主体，请先登录并重试")}
    rows=[]Account{a}
   }else{rows,warning=scanLocal(tab,id,nil)}
   for i,a:=range rows{
    for _,old:=range saved{if old.ID==a.ID&&old.Merchant==a.Merchant{rows[i].Active=old.Active}}
   }
  }else{
   first:=seed(tab,false)
   if first==""{
    var expired bool
    if evaluate(tab,"location.origin==='https://business.oceanengine.com' && location.pathname==='/login' && /登录|验证码/.test(document.body.innerText)",&expired,3*time.Second)==nil&&expired{return needLogin}
    return errors.New("工作台加载失败，登录状态未确认。请重试或点击「重新登录」。")
   }
   identity:=workbenchIdentity(tab,first)
   rows,warning=scan(tab,saved,first,&unresolved)
   if tab.Err()==nil{_=identifyProfile(tab,p.ID,first,rows,identity)}
  }
  return nil
 })
 if ctx.Err()!=nil{return "",errors.New("已停止扫描，保留原有勾选")}
 if err!=nil{return "",err}
 if c.Op!="source"{
  if cfg.pendingLocal==nil{cfg.pendingLocal=map[string][]Account{}}
  cfg.pendingLocal[p.ID]=unresolved
 }
 if len(rows)==0{
  if warning==""{warning="账户列表未加载，请重试。"}
  if c.Op=="add"||c.Op=="recover"{cfg.Profiles=append(cfg.Profiles,p)}
  return warning,nil
 }
 cfg.replaceProfile(p,rows)
 return warning,nil
}

var readAndSync=syncOne
var identifySaved=func(tab context.Context,p Profile,rows []Account)error{return p.identify(tab,rows)}
func collectProfiles(cfg Config)error{
 receipt:=reportReceipt{Running:true}
 for _,a:=range cfg.Catalog{if a.Active{receipt.Total++}}
 if receipt.Total==0{return nil}
 receipt.save()
 logLine(fmt.Sprintf("后台整理开始 · %d 户",receipt.Total))
 if cfg.ShareLogins{
  if n:=cfg.shareLoginNotes(sendLogin);n>0{logLine(fmt.Sprintf("%d 户登录账号备注未同步，请核对工作台版本及配对",n))}
 }
 for _,p:=range cfg.Profiles{
  rows:=accounts(cfg.Catalog,p.ID,true)
  if len(rows)==0{continue}
  processed:=0
  hint:=loginHints()[p.ID]
  err:=withProfile(context.Background(),p,true,func(tab context.Context)error{
   if hint==(loginIdentity{}){
    if identifySaved(tab,p,rows)==nil{hint=loginHints()[p.ID]}
   }
   for _,a:=range rows{
    if tab.Err()!=nil{return errors.New("整理中断")}
    status,e:=readAndSync(tab,a,cfg.Preview)
    var pending *pendingHistory
    var settings pendingSettings
    if e!=nil{
     status=e.Error()
     if errors.As(e,&pending){receipt.Partial++}else if errors.As(e,&settings){receipt.SettingsOnly++}
    }else{receipt.Success++}
    product:="本地推";if a.isAd(){product="巨量广告"}
    logLine(p.label(hint)+" · "+product+" · "+a.Title+" / "+a.label()+" ("+strings.TrimPrefix(a.ID,"ad:")+") · "+status)
    processed++
    receipt.Finished++
    receipt.save()
   }
   return nil
  })
  if err!=nil{
   logLine(p.label(hint)+" · "+err.Error())
   receipt.Finished+=len(rows)-processed
   receipt.save()
  }
 }
 receipt.Running=false
 receipt.save()
 logLine("后台整理结束 · "+receipt.summary())
 return nil
}
