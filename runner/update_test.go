package main

import (
 "os"
 "os/exec"
 "path/filepath"
 "testing"
 "time"
)

func TestClock(t *testing.T){
 now:=time.Date(2026,12,29,9,0,0,0,time.UTC)
 for _,test:=range []struct{timing Timing; n,first int}{
  {Timing{},1,0},
  {Timing{"00:01",0,false},1,16*60+1},
  {Timing{"08:15",60,true},24,15},
  {Timing{"18:35",30,false},48,5},
  {Timing{"22:11",15,false},96,11},
  {Timing{"10:01",240,false},6,121},
 }{
  got,e:=test.timing.slots(now)
  if e!=nil||len(got)!=test.n||got[0]!=test.first{t.Fatal(test,got,e)}
  for i:=1;i<len(got);i++{if got[i]-got[i-1]!=test.timing.Minutes{t.Fatal("uneven slots")}}
 }
 for _,bad:=range []Timing{{"24:00",60,false},{"2:01",60,false},{"08:00",1,false}}{
  if _,e:=bad.slots(now);e==nil{t.Fatal("accepted invalid time")}
 }
 if !newer("0.10.0","0.9.9")||newer("0.9.10","1.0.0")||newer("0.10.0-beta","0.9.9"){t.Fatal("release order")}
}

func TestPackageUpdate(t *testing.T){
 file,v:=os.Getenv("ADHUB_PACKAGE"),os.Getenv("ADHUB_VERSION")
 if file==""{t.Skip("post-build only")}
 raw,e:=os.ReadFile(file);if e!=nil{t.Fatal(e)}
 dir=t.TempDir()
 name:=filepath.Base(file)
 url:=releases+"v"+v+"/"+name
 digest:=hash(raw)
 get:=func(u string,limit int64)([]byte,error){
  switch u{
  case latest:return []byte(quote(map[string]any{"tag_name":"v"+v,"assets":[]any{map[string]any{
    "state":"uploaded","name":name,"size":len(raw),"browser_download_url":url,"digest":"sha256:"+digest,
  }}})),nil
  case url:return raw,nil
  default:t.Fatal("unexpected URL");return nil,nil
  }
 }
 if _,e=checkUpdate(get);e!=nil{t.Fatal(e)}
 s:=readState()
 if !validBuild(s.Current)||s.Current.Version!=v{t.Fatal("not staged")}
 cmd,e:=restartCommand(s.Current)
 if e!=nil||cmd.Path!=binaryPath(s.Current)||cmd.Args[1]!="--updated"||cmd.Args[2]!="--managed"{t.Fatal("restart command",e)}
 if _,e=restartCommand(build{v,"../bad"});e==nil{t.Fatal("unverified restart")}
 if e=exec.Command(cmd.Path,"--self-test",v).Run();e!=nil{t.Fatal("staged executable failed",e)}
 digest=hash([]byte("invalid"))
 if _,e=checkUpdate(get);e==nil||readState()!=s{t.Fatal("bad digest accepted")}
 launcher="test"
 version=v
 if _,e=rollback();e!=nil||readState().Current.Version!=""{t.Fatal("rollback",e)}
}
