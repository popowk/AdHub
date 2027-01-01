package main

import (
 "context"
 "encoding/json"
 "errors"
 "fmt"
 "os"
 "path/filepath"
 "time"

 "github.com/chromedp/chromedp"
 "github.com/gofrs/flock"
)

var busyJob=errors.New("后台正在查询，请稍后再试。当前勾选已保留。")

func acquire(name string)(func(),error){
 lock:=flock.New(filepath.Join(dir,name+".lock"))
 ok,e:=lock.TryLock()
 if e!=nil{return nil,errors.New("无法访问助手工作目录")}
 if !ok{
  if name=="control"{return nil,errors.New("助手已打开，请查看 Chrome 中的 AdHub 控制页")}
  return nil,busyJob
 }
 return func(){_=lock.Unlock()},nil
}

// The only visible long-lived window is an isolated settings page.
// It cannot hold a merchant's Chrome profile open or block scheduled jobs.
func controller(work func(context.Context)error)error{
 release,e:=acquire("control");if e!=nil{return e}
 defer release()
 path,e:=os.MkdirTemp(dir,"control-");if e!=nil{return errors.New("无法创建控制页")}
 defer os.RemoveAll(path)
 return browser(path,false,work)
}

func discoverInBackground(ui context.Context,cfg *Config,choice Choice)(string,error){
 // A manual view holds only the selected login's browser lock.
 if choice.Op!="view"&&choice.Op!="portal"{
  release,e:=acquire("job");if e!=nil{return "",e}
  defer release()
 }
 parent,cancel:=context.WithCancel(context.Background())
 defer cancel()
 // Keep the worker context independent of the controller's browser allocator.
 // Only closing this page or explicitly stopping a scan cancels discovery.
 done:=make(chan struct{})
 go func(){
  defer close(done)
  tick:=time.NewTicker(500*time.Millisecond);defer tick.Stop()
  for{
   select{
   case <-parent.Done():return
   case <-ui.Done():cancel();return
   case <-tick.C:
    var active bool
    check,stop:=context.WithTimeout(ui,3*time.Second)
    err:=chromedp.Run(check,chromedp.Evaluate("window.scanning===true",&active))
    stop()
    if err!=nil||!active{cancel();return}
   }
  }
 }()
 msg,err:=cfg.discover(parent,choice)
 cancel()
 <-done
 return msg,err
}

// Only pair newly selected accounts. Ask for an interactive login after an
// explicit 401, never replay a successful pairing or retry an ambiguous write.
func pairAccounts(draft *Config,previous map[string]string,repair bool,summary *[]string)(int,error){
 count:=0
 pending:=[]int{}
 for i,a:=range draft.Catalog{
  if !a.Active{continue}
  if !repair&&previous[a.ID]==a.Merchant{count++;continue}
  pending=append(pending,i)
 }
 for _,interactive:=range []bool{false,true}{
  if len(pending)==0{break}
  e:=withProfile(context.Background(),Profile{},!interactive,func(ctx context.Context)error{
   if nav(ctx,site+"/#data")!=nil{return errors.New("无法打开工作台")}
   for len(pending)>0{
    i:=pending[0]
    a:=draft.Catalog[i]
    e:=pair(ctx,a,interactive)
    if !interactive&&errors.Is(e,needLogin){return needLogin}
    pending=pending[1:]
    if e!=nil{
     *summary=append(*summary,a.label()+" · "+e.Error())
     if previous[a.ID]!=a.Merchant{draft.Catalog[i].Active=false;continue}
    }
    count++
   }
   return nil
  })
  if e!=nil&&(!errors.Is(e,needLogin)||interactive){return 0,e}
 }
 return count,nil
}

// This local receipt contains totals only. Detailed per-account results stay
// in the normal synchronization log, including reasons for skipped accounts.
type reportReceipt struct{At int64; Total,Finished,Success,Partial,SettingsOnly int; Running bool}
func (r reportReceipt)save(){
 if dir==""{return}
 p:=filepath.Join(dir,"last-report.json")
 r.At=time.Now().Unix()
 if os.WriteFile(p+".tmp",[]byte(quote(r)),0600)==nil{_=os.Rename(p+".tmp",p)}
}
func lastReport()string{
 if dir==""{return ""}
 data,e:=os.ReadFile(filepath.Join(dir,"last-report.json"))
 var r reportReceipt
 if e!=nil||json.Unmarshal(data,&r)!=nil||r.Total<=0{return ""}
 when:=time.Unix(r.At,0).In(time.FixedZone("UTC+8",8*3600)).Format("01-02 15:04")
 if r.Running{
  unlock,err:=acquire("job")
  if errors.Is(err,busyJob){return fmt.Sprintf("后台整理中 · 已处理 %d / %d 户",r.Finished,r.Total)}
  if err==nil{unlock()}
  return when+" · 上次后台整理中断，请重新整理"
 }
 return when+" · 上次"+r.summary()
}

func (r reportReceipt) summary()string{
 if r.SettingsOnly>0{
  return fmt.Sprintf("后台整理 %d 户 · 完成 %d 户 · 仅设置待补或刷新 %d 户 · 日报或明细待补 %d 户 · 失败 %d 户",r.Total,r.Success,r.SettingsOnly,r.Partial,r.Total-r.Success-r.SettingsOnly-r.Partial)
 }
 if r.Partial>0{
  return fmt.Sprintf("后台整理 %d 户 · 成功 %d 户 · 日报或明细待补 %d 户 · 失败 %d 户",r.Total,r.Success,r.Partial,r.Total-r.Success-r.Partial)
 }
 return fmt.Sprintf("后台整理 %d 户 · 成功 %d 户 · 未完成 %d 户",r.Total,r.Success,r.Total-r.Success)
}
