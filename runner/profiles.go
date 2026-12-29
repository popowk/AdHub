package main

import (
 "context"
 "crypto/rand"
 "encoding/hex"
 "errors"
 "fmt"
 "path/filepath"
 "regexp"
 "strings"
)

// The empty ID keeps the pre-0.6.5 Chrome directory. Labels are never paths.
type Profile struct{ID,Name string}
var profileID=regexp.MustCompile("^[0-9a-f]{32}$")
func profileDir(id string)(string,error){
 if id==""{return filepath.Join(dir,"Chrome"),nil}
 if !profileID.MatchString(id){return "",errors.New("登录账号标识无效")}
 return filepath.Join(dir,"Profiles",id),nil
}
func (a Account) key()string{
 if a.Profile==""{return a.ID}
 return a.Profile+":"+a.ID
}
func (cfg *Config) prepare()error{
 if len(cfg.Profiles)==0{cfg.Profiles=[]Profile{{Name:"默认账号"}}}
 if cfg.Catalog==nil{
  cfg.Catalog=append([]Account(nil),cfg.Items...)
  for i:=range cfg.Catalog{cfg.Catalog[i].Active=true}
 }
 known:=map[string]bool{}
 for _,p:=range cfg.Profiles{
  if _,e:=profileDir(p.ID);e!=nil||known[p.ID]{return errors.New("登录账号配置异常")}
  known[p.ID]=true
 }
 if !known[""]{return errors.New("默认账号配置缺失")}
 seen,active:=map[string]bool{},map[string]bool{}
 for _,a:=range cfg.Catalog{
  if !known[a.Profile]||seen[a.key()]||!a.confirmed()||a.Active&&active[a.ID]{return errors.New("请检查账号和广告账户配置")}
  seen[a.key()]=true
  if a.Active{active[a.ID]=true}
 }
 return nil
}
func accounts(items []Account,id string,activeOnly bool)[]Account{
 var rows []Account
 for _,a:=range items{
  if a.Profile==id&&(!activeOnly||a.Active){rows=append(rows,a)}
 }
 return rows
}
func (cfg *Config) mark(ids []string)error{
 targets:=selected(cfg.Catalog,ids)
 if len(targets)!=len(ids){return errors.New("同一广告账户只可选择一次，请重新选择")}
 picked:=map[string]bool{}
 for _,a:=range targets{picked[a.key()]=true}
 for i,a:=range cfg.Catalog{cfg.Catalog[i].Active=picked[a.key()]}
 return nil
}
func (cfg *Config) replaceProfile(p Profile,rows []Account){
 if len(rows)==0{return}
 seen:=map[string]bool{}
 var catalog []Account
 for _,a:=range rows{
  a.Profile=p.ID
  seen[a.ID]=true
  catalog=append(catalog,a)
 }
 // Keep previously saved rows when the platform temporarily omits them.
 // syncOne still verifies merchant membership immediately before every read.
 for _,a:=range cfg.Catalog{
  if a.Profile!=p.ID||!seen[a.ID]{catalog=append(catalog,a)}
 }
 cfg.Catalog=catalog
 for _,old:=range cfg.Profiles{if old.ID==p.ID{return}}
 cfg.Profiles=append(cfg.Profiles,p)
}
func withProfile(ctx context.Context,p Profile,hidden bool,fn func(context.Context)error)error{
 if p.ID==""&&ctx!=nil{return fn(ctx)}
 path,err:=profileDir(p.ID);if err!=nil{return err}
 return browser(path,hidden,fn)
}
func (cfg *Config) discover(ctx context.Context,c Choice)(string,error){
 var p Profile
 if c.Op=="add"{
  label:=strings.TrimSpace(c.Name)
  if label==""{label=fmt.Sprintf("登录账号 %d",len(cfg.Profiles)+1)}
  if len([]rune(label))>40{return "",errors.New("账号备注过长")}
  for _,old:=range cfg.Profiles{if old.Name==label{return "",errors.New("请使用不同的账号备注")}}
  key:=make([]byte,16)
  if _,err:=rand.Read(key);err!=nil{return "",err}
  p=Profile{ID:hex.EncodeToString(key),Name:label}
 }else{
  for _,old:=range cfg.Profiles{if old.ID==c.Profile{p=old}}
  if p.Name==""{return "",errors.New("未找到登录账号")}
 }
 var warning string
 var rows []Account
 err:=withProfile(ctx,p,false,func(tab context.Context)error{
  saved:=accounts(cfg.Catalog,p.ID,false)
  if c.Op=="source"{
   id:=sourceID(c.Source)
   if id==""{return errors.New("请粘贴本地推或巨量广告账户页链接，也可以直接填本地推广告账户 ID")}
   if strings.HasPrefix(id,"ad:"){
    a:=lookup(tab,id)
    if !a.confirmed(){return errors.New("未确认广告账户主体，请先登录并重试")}
    rows=[]Account{a}
   }else{rows,warning=scanLocal(tab,id,nil)}
   for i,a:=range rows{
    for _,old:=range saved{if old.ID==a.ID&&old.Merchant==a.Merchant{rows[i].Active=old.Active}}
   }
  }else{rows,warning=scan(tab,saved,true)}
  return nil
 })
 if err!=nil{return "",err}
 if len(rows)==0{
  if warning==""{warning="账户列表未加载，请重试。"}
  if c.Op=="add"{cfg.Profiles=append(cfg.Profiles,p)}
  return warning,nil
 }
 cfg.replaceProfile(p,rows)
 return warning,nil
}

func collectProfiles(ctx context.Context,cfg Config,summary *[]string)error{
 for _,p:=range cfg.Profiles{
  rows:=accounts(cfg.Catalog,p.ID,true)
  if len(rows)==0{continue}
  err:=withProfile(ctx,p,true,func(tab context.Context)error{
   for _,a:=range rows{
    if tab.Err()!=nil{return errors.New("整理中断")}
    status,e:=syncOne(tab,a,cfg.Preview)
    if e!=nil{status=e.Error()}
    product:="本地推";if a.isAd(){product="巨量广告"}
    line:=p.Name+" · "+product+" · "+a.Title+" / "+a.Name+" ("+strings.TrimPrefix(a.ID,"ad:")+") · "+status
    logLine(line);*summary=append(*summary,line)
   }
   return nil
  })
  if err!=nil{
   line:=p.Name+" · "+err.Error()
   logLine(line);*summary=append(*summary,line)
  }
 }
 return nil
}
