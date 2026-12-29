package main

import (
 "os"
 "fmt"
 "strconv"
 "os/exec"
 "path/filepath"
 "syscall"
 "time"
 "unsafe"
)
func notify(msg string){
 title,_:=syscall.UTF16PtrFromString("AdHub · 投放助手")
 body,_:=syscall.UTF16PtrFromString(msg)
 fn:=syscall.NewLazyDLL("user32.dll").NewProc("MessageBoxTimeoutW")
 if fn.Find()==nil{fn.Call(0,uintptr(unsafe.Pointer(body)),uintptr(unsafe.Pointer(title)),0x40000,0,18000)}
}
func schedule(cfg Config)error{
 name:="AdHub-LocalAds"
 args:=[]string{"/Delete","/TN",name,"/F"}
 if cfg.Auto{
  slots,err:=cfg.slots(time.Now());if err!=nil{return err}
  run:=fmt.Sprintf("%02d:%02d",slots[0]/60,slots[0]%60)
  args=[]string{"/Create","/TN",name,"/TR","\""+cfg.Path+"\" --daily","/ST",run,"/IT","/F"}
  switch{
  case cfg.Minutes==0:args=append(args,"/SC","DAILY")
  case cfg.Minutes<60:args=append(args,"/SC","MINUTE","/MO",strconv.Itoa(cfg.Minutes))
  default:args=append(args,"/SC","HOURLY","/MO",strconv.Itoa(cfg.Minutes/60))
  }
 }
 cmd:=exec.Command(filepath.Join(os.Getenv("SystemRoot"),"System32","schtasks.exe"),args...)
 cmd.SysProcAttr=&syscall.SysProcAttr{HideWindow:true}
 return cmd.Run()
}
