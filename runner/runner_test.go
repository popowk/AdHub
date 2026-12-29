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
 page,err:=os.ReadFile("fixture.html");if err!=nil{t.Fatal(err)}
 srv:=httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter,r *http.Request){
  w.Header().Set("Content-Type","text/html;charset=utf-8")
  if r.URL.Path=="/lamp/pc/account/"{
   w.Write([]byte(`<button class="ovui-dropdown-button" onmouseover="document.querySelector('.current-account-info').hidden=false">总户 ID：9000000012345678</button>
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
 directory=strings.ReplaceAll(directory,"https://localads.chengzijianzhan.cn",srv.URL)
 collector=strings.ReplaceAll(collector,"https://localads.chengzijianzhan.cn",srv.URL)
 profile:=filepath.Join(t.TempDir(),"test-profile")
 var pid int
 const id="9000000012345678"
 err=browser(profile,true,func(ctx context.Context)error{
  pid=chromedp.FromContext(ctx).Browser.Process().Pid
  if e:=nav(ctx,srv.URL+"/lamp/pc/account/?advid="+id);e!=nil{return e}
  var rows []Account
  if e:=inspect(ctx,"directory",id,&rows);e!=nil||len(rows)!=2||rows[0].Name!="A"{t.Fatalf("directory %v %v",rows,e)}
  var a Account
  if e:=inspect(ctx,"merchant",id,&a);e!=nil||a.Merchant!="12345678"{t.Fatalf("merchant %v %v",a,e)}
  if e:=nav(ctx,srv.URL+"/lamp/pc/data2/standard?advid="+id);e!=nil{return e}
  var r struct{Project,Video []any;Error string;Preview struct{Project,Video struct{Cents int}}}
  if e:=evaluate(ctx,"(async()=>{"+collector+"\nreturn collect('"+id+"','2026-10-07',true)})()",&r,50000000000);e!=nil||len(r.Project)!=2||len(r.Video)!=2||r.Preview.Project.Cents!=441||r.Preview.Video.Cents!=441{t.Fatalf("read %v %v",e,r)}
  a.Active=true
  choice,err:=choose(ctx,[]Account{a},"",Config{},true,true)
  if err!=nil||choice.Op!="run"||len(choice.IDs)!=1||choice.IDs[0]!=id{t.Fatalf("account selection %v %v",choice,err)}
  setup=strings.Replace(setup,"</script>",`q('#rate').value='60';q('#clock').value='08:15';q('#preview').checked=true;q('#save').click();</script>`,1)
  choice,err=choose(ctx,[]Account{a},"",Config{},false,true)
  if err!=nil||choice.Op!="save"||!choice.Auto||!choice.Preview||choice.Minutes!=60||choice.Clock!="08:15"{t.Fatalf("hourly save %v %v",choice,err)}
  return nil
 })
 if err!=nil||pid<=0{t.Fatalf("browser %d %v",pid,err)}
 t.Log("Chrome exited after reading directory, merchant and paginated reports")
}
