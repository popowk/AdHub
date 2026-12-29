package main

import (
 "os"
 "os/exec"
 "path/filepath"
 "syscall"
 "time"
 "unsafe"
)
func notify(msg string){
 title,_:=syscall.UTF16PtrFromString("AdHub · 本地推")
 body,_:=syscall.UTF16PtrFromString(msg)
 fn:=syscall.NewLazyDLL("user32.dll").NewProc("MessageBoxTimeoutW")
 if fn.Find()==nil{fn.Call(0,uintptr(unsafe.Pointer(body)),uintptr(unsafe.Pointer(title)),0x40000,0,18000)}
}
func schedule(enable bool)error{
 path,err:=os.Executable();if err!=nil{return err}
 name:="AdHub-LocalAds"
 args:=[]string{"/Delete","/TN",name,"/F"}
 if enable{
  run:=time.Now().UTC().Truncate(24*time.Hour).Local().Format("15:04")
  args=[]string{"/Create","/TN",name,"/TR","\""+path+"\" --daily","/SC","DAILY","/ST",run,"/IT","/F"}
 }
 cmd:=exec.Command(filepath.Join(os.Getenv("SystemRoot"),"System32","schtasks.exe"),args...)
 cmd.SysProcAttr=&syscall.SysProcAttr{HideWindow:true}
 return cmd.Run()
}
