package main

import (
 "encoding/xml"
 "errors"
 "fmt"
 "os"
 "os/exec"
 "path/filepath"
 "strings"
 "time"
)

func notify(msg string){
 const script=`on run argv
 display dialog (item 1 of argv) with title "AdHub · 本地推" buttons {"完成"} default button "完成" giving up after 18
end run`
 _=exec.Command("/usr/bin/osascript","-e",script,msg).Run()
}
func schedule(enable bool)error{
 home,err:=os.UserHomeDir();if err!=nil{return err}
 label:="pet.tmd.ad.runner"
 agents:=filepath.Join(home,"Library","LaunchAgents")
 file:=filepath.Join(agents,label+".plist")
 domain:=fmt.Sprintf("gui/%d",os.Getuid())
 if !enable{
  _=exec.Command("/bin/launchctl","bootout",domain+"/"+label).Run()
  e:=os.Remove(file);if os.IsNotExist(e){return nil};return e
 }
 path,err:=os.Executable();if err!=nil{return err}
 if strings.Contains(path,"/AppTranslocation/"){return errors.New("请将应用移入应用程序文件夹")}
 if err=os.MkdirAll(agents,0700);err!=nil{return err}
 var buf strings.Builder
 if err=xml.EscapeText(&buf,[]byte(path));err!=nil{return err}
 run:=time.Now().UTC().Truncate(24*time.Hour).Local()
 content:=fmt.Sprintf(`<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>Label</key><string>%s</string>
<key>ProgramArguments</key><array><string>%s</string><string>--daily</string></array>
<key>StartCalendarInterval</key><dict><key>Hour</key><integer>%d</integer><key>Minute</key><integer>%d</integer></dict></dict></plist>`,label,buf.String(),run.Hour(),run.Minute())
 if err=os.WriteFile(file,[]byte(content),0600);err!=nil{return err}
 _=exec.Command("/bin/launchctl","bootout",domain+"/"+label).Run()
 return exec.Command("/bin/launchctl","bootstrap",domain,file).Run()
}
