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
 "strings"
 "time"

 "github.com/gofrs/flock"
 "github.com/zalando/go-keyring"
)

const service="AdHub Runner · ad.tmd.pet"
type Config struct{Timing; Items []Account; Auto bool; Path string}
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
func pair(ctx context.Context,a Account)error{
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
  if status!=401{return fmt.Errorf("工作台拒绝配对，HTTP %d",status)}
  time.Sleep(2*time.Second)
 }
 return errors.New("登录工作台超时")
}

var client=&http.Client{Timeout:30*time.Second,CheckRedirect:func(*http.Request,[]*http.Request)error{return http.ErrUseLastResponse}}
func post(key string,data []byte)(string,error){
 req,_:=http.NewRequest("POST",site+"/api/desktop/daily",bytes.NewReader(data))
 req.Header.Set("Content-Type","application/json")
 req.Header.Set("Authorization","Bearer "+key)
 res,err:=client.Do(req);if err!=nil{return "",errors.New("无法连接工作台")}
 defer res.Body.Close()
 var r struct{OK bool;Status,Error string;Details []string}
 _=json.NewDecoder(io.LimitReader(res.Body,65536)).Decode(&r)
 if res.StatusCode==401{return "",errors.New("配对已失效，请在重新扫描后勾选重新配对")}
 if res.StatusCode!=200||!r.OK||r.Status==""{return "",fmt.Errorf("工作台 HTTP %d %s",res.StatusCode,r.Error)}
 for _,d:=range r.Details{logLine(d)}
 return r.Status,nil
}
func syncOne(ctx context.Context,a Account,preview bool)(string,error){
 key,e:=keyring.Get(service,a.ID)
 if e!=nil||len(key)!=64{return "",errors.New("请重新配对当前账户")}
 if m:=detail(ctx,a.ID);m.Merchant!=a.Merchant||m.ID!=a.ID{
  _,_=post(key,[]byte(quote(map[string]string{"account":a.ID,"failure":"login"})))
  return "",errors.New("登录失效或商家归属改变，已跳过，请重新扫描")
 }
 today:=time.Now().UTC().Add(8*time.Hour).Format("2006-01-02")
 data,err:=collect(ctx,a,today,preview)
 if err!=nil{
  _,_=post(key,[]byte(quote(map[string]string{"account":a.ID,"failure":"report"})))
  return "",err
 }
 return post(key,data)
}
func selected(items []Account,ids []string)[]Account{
 wanted:=map[string]bool{}
 for _,id:=range ids{wanted[id]=true}
 var result []Account
 for _,a:=range items{
  if valid.MatchString(a.ID)&&valid.MatchString(a.Merchant)&&wanted[a.ID]{
   a.Active=true
   result=append(result,a)
   delete(wanted,a.ID)
  }
 }
 return result
}
func run(daily bool)error{
 lock:=flock.New(filepath.Join(dir,"job.lock"))
 if ok,e:=lock.TryLock();e!=nil||!ok{return errors.New("已有整理任务运行或目录不可用")}
 defer lock.Unlock()
 var cfg Config
 data,err:=os.ReadFile(filepath.Join(dir,"accounts.json"))
 if err==nil&&json.Unmarshal(data,&cfg)!=nil{return errors.New("任务配置损坏")}
 if daily&&(!cfg.Auto||len(cfg.Items)==0){return nil}
 var summary []string
 err=browser(filepath.Join(dir,"Chrome"),daily,func(ctx context.Context)error{
  if !daily{
   items:=cfg.Items
   first:=len(items)==0
   var warning string
   var choice Choice
   for {
    if first{
     items,warning=scan(ctx,cfg.Items,true)
     if len(items)==0{return errors.New(warning)}
    }
    choice,err=choose(ctx,items,warning,cfg,!first,len(cfg.Items)>0)
    if err!=nil{return err}
    if choice.Op=="scan"{first=true;continue}
    if choice.Op=="update"||choice.Op=="rollback"{
     var message string
     if choice.Op=="update"{message,err=checkUpdate(download)}else{message,err=rollback()}
     if err!=nil{return err}
     summary=append(summary,message)
     return nil
    }
    if choice.Op!="run"&&choice.Op!="save"{return nil}
    if _,e:=choice.slots(time.Now());e!=nil{return e}
    break
   }
   targets:=selected(items,choice.IDs)
   if len(targets)!=len(choice.IDs){return errors.New("账户选择已变化，请重试")}
   hasWorkspace:=false
   var approved []Account
   for _,a:=range targets{
    paired:=false
    for _,old:=range cfg.Items{if old.ID==a.ID&&old.Merchant==a.Merchant{paired=true}}
    if choice.Repair||!paired{
     if !hasWorkspace{
      if nav(ctx,site+"/#data")!=nil{return errors.New("无法打开工作台")}
      hasWorkspace=true
     }
     if e:=pair(ctx,a);e!=nil{summary=append(summary,a.Name+" · "+e.Error());continue}
    }
    approved=append(approved,a)
   }
   if len(targets)>0&&len(approved)==0{return errors.New(strings.Join(summary,"\n"))}
   next:=Config{Items:approved,Auto:choice.Auto&&len(approved)>0,Timing:choice.Timing}
   if e:=applyConfig(cfg,next);e!=nil{return e}
   cfg=next
   if choice.Op=="save"{
    label:="仅手动"
    if cfg.Auto{label=cfg.label()}
    summary=append(summary,fmt.Sprintf("设置已保存 · %d 个账户 · %s",len(cfg.Items),label))
    return nil
   }
   if len(cfg.Items)==0{summary=append(summary,"已停止本机整理")}
  }
  for _,a:=range cfg.Items{
   if ctx.Err()!=nil{return errors.New("已中断")}
   status,err:=syncOne(ctx,a,cfg.Preview)
   if err!=nil{status=err.Error()}
   line:=a.Title+" / "+a.Name+" ("+a.ID+") · "+status
   logLine(line);summary=append(summary,line)
  }
  return nil
 })
 if err==nil&&!daily&&len(summary)>0{
  if len(summary)>8{summary=append(summary[:8],"其余记录请查看工作台同步日志")}
  notify(strings.Join(summary,"\n"))
 }
 return err
}
func main(){
 if len(os.Args)>1&&os.Args[1]=="--self-test"{
  if len(os.Args)!=3||version!=os.Args[2]||!semver.MatchString(version)||!strings.Contains(setup,"__CONFIG__")||collector==""||directory==""{os.Exit(2)}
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
}
