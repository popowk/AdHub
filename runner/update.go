package main

import (
 "archive/zip"
 "bytes"
 "context"
 "crypto/sha256"
 "encoding/json"
 "errors"
 "fmt"
 "io"
 "net/http"
 "os"
 "os/exec"
 "path/filepath"
 "regexp"
 "runtime"
 "strconv"
 "strings"
 "time"
)

var version="0.0.0"
var launcher string
const latest="https://api.github.com/repos/popowk/AdHub/releases/latest"
const releases="https://github.com/popowk/AdHub/releases/download/"
const maxSize=40<<20
var semver=regexp.MustCompile(`^(0|[1-9][0-9]{0,7})\.(0|[1-9][0-9]{0,7})\.(0|[1-9][0-9]{0,7})$`)
var hexDigest=regexp.MustCompile("^[a-f0-9]{64}$")
type build struct{Version,Hash string}
type versions struct{Current,Previous build}
type release struct{
 Tag string `json:"tag_name"`
 Draft,Prerelease bool
 Assets []struct{Name,Digest,State string;Size int64; URL string `json:"browser_download_url"`}
}
func newer(a,b string)bool{
 if !semver.MatchString(a)||!semver.MatchString(b){return false}
 av,bv:=strings.Split(a,"."),strings.Split(b,".")
 for i:=range av{
  x,_:=strconv.Atoi(av[i]);y,_:=strconv.Atoi(bv[i])
  if x!=y{return x>y}
 }
 return false
}
func hash(data []byte)string{return fmt.Sprintf("%x",sha256.Sum256(data))}
func binaryPath(b build)string{
 ext:=""
 if runtime.GOOS=="windows"{ext=".exe"}
 return filepath.Join(dir,"updates",b.Hash+ext)
}
func statePath()string{return filepath.Join(dir,"updates","versions.json")}
func readState()(s versions){
 data,e:=os.ReadFile(statePath())
 if e!=nil||json.Unmarshal(data,&s)!=nil{return versions{}}
 return
}
func validBuild(b build)bool{
 if !semver.MatchString(b.Version)||!hexDigest.MatchString(b.Hash){return false}
 f,e:=os.Open(binaryPath(b));if e!=nil{return false}
 defer f.Close()
 h:=sha256.New()
 n,e:=io.Copy(h,io.LimitReader(f,maxSize+1))
 return e==nil&&n>0&&n<=maxSize&&fmt.Sprintf("%x",h.Sum(nil))==b.Hash
}
func saveState(s versions)error{
 p:=statePath()
 if os.WriteFile(p+".tmp",[]byte(quote(s)),0600)!=nil||os.Rename(p+".tmp",p)!=nil{return errors.New("更新状态保存失败")}
 return nil
}
func canRollback()bool{return launcher!=""&&readState().Current.Version==version}
func rollback()(string,error){
 s:=readState()
 if !canRollback(){return "",errors.New("没有可回退的版本")}
 if !validBuild(s.Previous){s.Previous=build{}}
 s.Current,s.Previous=s.Previous,build{}
 return "已回退，下次启动生效",saveState(s)
}

// Keep the task and shortcut pointing to the original launcher. Never start
// an arbitrary path from the state file, or retry a failed collection twice.
func dispatch(daily bool)bool{
 if len(os.Args)>=4&&os.Args[2]=="--managed"{launcher=os.Args[3];return false}
 s:=readState()
 if !newer(s.Current.Version,version){return false}
 path,e:=os.Executable();if e!=nil{return false}
 mode:="--interactive";if daily{mode="--daily"}
 for _,b:=range []build{s.Current,s.Previous}{
  if !newer(b.Version,version)||!validBuild(b){continue}
  cmd:=exec.Command(binaryPath(b),mode,"--managed",path)
  if cmd.Start()!=nil{continue}
  if cmd.Wait()!=nil{os.Exit(1)}
  return true
 }
 logLine("更新文件损坏或无法启动，使用内置版本")
 return false
}
func download(url string,limit int64)([]byte,error){
 c:=http.Client{Timeout:60*time.Second,CheckRedirect:func(r *http.Request,via []*http.Request)error{
  host:=r.URL.Host
  if url!=latest&&len(via)<=3&&r.URL.Scheme=="https"&&r.URL.User==nil&&(host=="release-assets.githubusercontent.com"||host=="objects.githubusercontent.com"){return nil}
  return http.ErrUseLastResponse
 }}
 r,e:=c.Get(url);if e!=nil{return nil,errors.New("无法连接 GitHub，请检查网络")}
 defer r.Body.Close()
 if r.StatusCode!=200{return nil,fmt.Errorf("GitHub HTTP %d，请稍后重试",r.StatusCode)}
 data,e:=io.ReadAll(io.LimitReader(r.Body,limit+1))
 if e!=nil||int64(len(data))>limit{return nil,errors.New("更新下载不完整或过大")}
 return data,nil
}
func unpack(data []byte)([]byte,error){
 z,e:=zip.NewReader(bytes.NewReader(data),int64(len(data)))
 if e==nil{
  for _,f:=range z.File{
   if f.Name!="AdHub Runner.app/Contents/MacOS/AdHubRunner"||!f.Mode().IsRegular()||f.UncompressedSize64>maxSize{continue}
   r,e:=f.Open();if e!=nil{break}
   defer r.Close()
   raw,e:=io.ReadAll(io.LimitReader(r,maxSize+1))
   if e==nil&&len(raw)>0&&len(raw)<=maxSize{return raw,nil}
   break
  }
 }
 return nil,errors.New("Mac 更新包格式不正确")
}
type fetchRelease func(string,int64)([]byte,error)
func available(get fetchRelease)(release,error){
 metadata,e:=get(latest,1<<20);if e!=nil{return release{},e}
 var rel release
 if json.Unmarshal(metadata,&rel)!=nil||rel.Draft||rel.Prerelease||!strings.HasPrefix(rel.Tag,"v")||!semver.MatchString(rel.Tag[1:]){return release{},errors.New("无法确认正式版本")}
 return rel,nil
}
func checkUpdate(get fetchRelease)(string,error){
 rel,e:=available(get);if e!=nil{return "",e}
 v:=rel.Tag[1:]
 if !newer(v,version){return "已是最新版 v"+version,nil}
 suffix:="win32-x64.exe"
 if runtime.GOOS=="darwin"{suffix="darwin-arm64.zip"}
 name:="AdHub-Runner-"+v+"-"+suffix
 for _,a:=range rel.Assets{
  if a.State!="uploaded"||a.Name!=name||a.URL!=releases+rel.Tag+"/"+name||a.Size<=0||a.Size>maxSize||!strings.HasPrefix(a.Digest,"sha256:")||!hexDigest.MatchString(a.Digest[7:]){continue}
  raw,e:=get(a.URL,a.Size);if e!=nil{return "",e}
  if int64(len(raw))!=a.Size||hash(raw)!=a.Digest[7:]{return "",errors.New("更新文件校验失败，保留原版本")}
  if runtime.GOOS=="darwin"{raw,e=unpack(raw);if e!=nil{return "",e}}
  b:=build{v,hash(raw)}
  p:=binaryPath(b)
  if os.MkdirAll(filepath.Dir(p),0700)!=nil{return "",errors.New("无法创建更新目录")}
  if !validBuild(b){
   defer os.Remove(p+".tmp")
   if os.WriteFile(p+".tmp",raw,0700)!=nil||os.Rename(p+".tmp",p)!=nil||!validBuild(b){return "",errors.New("无法写入更新文件")}
  }
  ctx,cancel:=context.WithTimeout(context.Background(),15*time.Second);defer cancel()
  if exec.CommandContext(ctx,p,"--self-test",v).Run()!=nil{return "",errors.New("新版本自检失败，保留原版本")}
  s:=readState()
  previous:=build{}
  if launcher!=""&&s.Current.Version==version{previous=s.Current}
  if e=saveState(versions{Current:b,Previous:previous});e!=nil{return "",e}
  if hexDigest.MatchString(s.Previous.Hash)&&s.Previous!=b&&s.Previous!=previous{_=os.Remove(binaryPath(s.Previous))}
  return "已安装 v"+v,nil
 }
 return "",errors.New("没有匹配当前系统并提供校验值的正式版")
}

// Start the verified child only after the browser and job lock have been released.
// The original launcher remains the entry point for shortcuts and scheduled jobs.
func restartCommand(b build)(*exec.Cmd,error){
 if !newer(b.Version,version)||!validBuild(b){return nil,errors.New("更新文件校验失败，请重新检查更新")}
 original:=launcher
 if original==""{
  path,err:=os.Executable();if err!=nil{return nil,err}
  original=path
 }
 return exec.Command(binaryPath(b),"--updated","--managed",original),nil
}
func restartUpdated()error{
 cmd,e:=restartCommand(readState().Current)
 if e!=nil{return e}
 if e=cmd.Start();e!=nil{return errors.New("更新已保存，请重新打开 AdHub Runner")}
 return cmd.Process.Release()
}
