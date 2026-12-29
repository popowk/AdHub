package main

import (
 "context"
 "errors"
 "os"
 "path/filepath"
 "reflect"
 "strings"
 "testing"
 "time"

 "github.com/chromedp/chromedp"
)

func workerFixtures(t *testing.T){
 oldDir,oldStart,oldSync,oldIdentify:=dir,startProfile,readAndSync,identifySaved
 identifySaved=func(context.Context,Profile,[]Account)error{return nil}
 dir=t.TempDir()
 t.Cleanup(func(){dir=oldDir;startProfile=oldStart;readAndSync=oldSync;identifySaved=oldIdentify})
}

func TestBackgroundScanTransitions(t *testing.T){
 workerFixtures(t)
 for _,tc:=range []struct{first bool; failure error; want []bool}{
  {false,nil,[]bool{true}},
  {true,nil,[]bool{false,true}},
  {false,needLogin,[]bool{true,false,true}},
  {false,os.ErrDeadlineExceeded,[]bool{true}},
 }{
  modes:=[]bool{}
  startProfile=func(ctx context.Context,path string,hidden bool,read func(context.Context)error)error{
   if path!=filepath.Join(dir,"Chrome"){t.Fatal("lost existing session")}
   modes=append(modes,hidden)
   if !hidden{return nil} // simulate interactive login only
   if len(modes)==1&&tc.failure!=nil{return tc.failure}
   return read(ctx)
  }
  e:=scanProfile(context.Background(),Profile{},tc.first,func(context.Context)error{return nil})
  if (e!=nil)!=(tc.failure==os.ErrDeadlineExceeded)||!reflect.DeepEqual(modes,tc.want){t.Fatal(tc,e,modes)}
 }
}

func TestBackgroundReports(t *testing.T){
 workerFixtures(t)
 other:=strings.Repeat("b",32)
 cfg:=Config{Auto:true,Profiles:[]Profile{{Name:"默认"},{ID:other,Name:"第二个"}},Catalog:[]Account{
  {ID:"12345",Merchant:"12346",Active:true},
  {ID:"22345",Merchant:"12346"},
  {ID:"ad:12345",Merchant:"ad:样例",Title:"样例",Profile:other,Active:true},
 }}
 var paths []string
 startProfile=func(ctx context.Context,path string,hidden bool,work func(context.Context)error)error{
  if !hidden{t.Fatal("report opened a window")}
  paths=append(paths,path)
  return work(ctx)
 }
 var ids []string
 readAndSync=func(ctx context.Context,a Account,preview bool)(string,error){
  if !strings.Contains(lastReport(),"后台整理中"){t.Fatal(lastReport())}
  ids=append(ids,a.ID)
  if a.ID=="12345"{return "",needLogin}
  return "ok",nil
 }
 if e:=store(cfg);e!=nil{t.Fatal(e)}
 // An idle settings window must not occupy the scheduled worker's lock.
 closeUI,e:=acquire("control");if e!=nil{t.Fatal(e)}
 defer closeUI()
 if e:=run(true);e!=nil{t.Fatal(e)}
 if !reflect.DeepEqual(ids,[]string{"12345","ad:12345"})||!reflect.DeepEqual(paths,[]string{filepath.Join(dir,"Chrome"),filepath.Join(dir,"Profiles",other)}){t.Fatal(paths,ids)}
 if !strings.Contains(lastReport(),"成功 1 户 · 未完成 1 户"){t.Fatal(lastReport())}
 lock,e:=acquire("job");if e!=nil{t.Fatal(e)}
 if e:=run(true);!errors.Is(e,busyJob){t.Fatal("duplicate collection",e)}
 lock()
 if len(ids)!=2{t.Fatal("duplicate upload")}
 reportReceipt{Total:2,Running:true}.save()
 if !strings.Contains(lastReport(),"中断"){t.Fatal("stale activity")}
}

func TestStopScan(t *testing.T){
 workerFixtures(t)
 if e:=os.MkdirAll(filepath.Join(dir,"Chrome","Default"),0700);e!=nil{t.Fatal(e)}
 startProfile=func(ctx context.Context,path string,hidden bool,work func(context.Context)error)error{
  if !hidden{t.Fatal("scan opened a login window")}
  select{case <-ctx.Done():return ctx.Err();case <-time.After(6*time.Second):t.Fatal("scan did not stop")}
  return nil
 }
 err:=browser(filepath.Join(dir,"controller"),true,func(ui context.Context)error{
  cfg:=Config{Catalog:[]Account{{ID:"12345",Merchant:"12346",Active:true}}}
  if e:=cfg.prepare();e!=nil{return e}
  original:=setup
  defer func(){setup=original}()
  setup=strings.Replace(original,"</script>","q('.scan').click();</script>",1)
  c,e:=choose(ui,cfg.Catalog,"",cfg,false,true)
  if e!=nil||c.Op!="scan"{t.Fatal(c,e)}
  var shown bool
  if e:=chromedp.Run(ui,chromedp.Evaluate("window.scanning&&!q('#scanBox').hidden&&!q('#stop').hidden",&shown));e!=nil||!shown{t.Fatal("progress hidden",e)}
  if e:=chromedp.Run(ui,chromedp.Evaluate("q('#stop').click()",nil));e!=nil{return e}
  _,e=discoverInBackground(ui,&cfg,c)
  if e==nil||!strings.Contains(e.Error(),"停止扫描")||!cfg.Catalog[0].Active{t.Fatal("cancel",e,cfg)}
  release,e:=acquire("job");if e!=nil{return e}
  release()
  return nil
 })
 if err!=nil{t.Fatal(err)}
}
