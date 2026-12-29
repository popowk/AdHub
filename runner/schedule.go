package main

import (
 "errors"
 "fmt"
 "os"
 "sort"
 "time"
)

// A zero interval preserves the original once-a-day schedule.
type Timing struct {
 Clock string
 Minutes int
 Preview bool
}

func (t Timing) slots(now time.Time)([]int,error){
 if t.Clock==""{t.Clock="08:00"}
 clock,err:=time.Parse("15:04",t.Clock)
 if err!=nil||clock.Format("15:04")!=t.Clock{return nil,errors.New("北京时间无效")}
 interval:=t.Minutes
 switch interval{
 case 0:interval=1440
 case 15,30,60,120,180,240,360,480,720:
 default:return nil,errors.New("执行间隔无效")
 }
 bj:=time.FixedZone("UTC+8",8*3600)
 y,m,d:=now.In(bj).Date()
 local:=time.Date(y,m,d,clock.Hour(),clock.Minute(),0,0,bj).In(now.Location())
 slots:=[]int{}
 for i:=0;i<1440;i+=interval{slots=append(slots,(local.Hour()*60+local.Minute()+i)%1440)}
 sort.Ints(slots)
 return slots,nil
}

func (t Timing) label()string{
 if t.Minutes==0{return "每天 "+t.Clock+"（北京时间）"}
 return fmt.Sprintf("每 %d 分钟一次（北京时间 %s 对齐）",t.Minutes,t.Clock)
}

func applyConfig(old,next Config)error{
 path,e:=os.Executable();if e!=nil{return e}
 if launcher!=""{path=launcher}
 if next.Auto{next.Path=path}
 changed:=old.Auto!=next.Auto||next.Auto&&(old.Clock!=next.Clock||old.Minutes!=next.Minutes||old.Path!=path)
 old.Path=path
 restore:=func(){
  if changed&&schedule(old)!=nil{logLine("原定时任务恢复失败，请重新保存设置")}
 }
 if changed{
  if e:=schedule(next);e!=nil{
   restore()
   return errors.New("定时任务未保存，请检查系统权限并将助手放在固定位置")
  }
 }
 if e:=store(next);e!=nil{restore();return e}
 return nil
}
