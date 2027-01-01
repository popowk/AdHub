package main

import (
    "context"
    "encoding/json"
    "errors"
    "fmt"
    "strings"
    "time"
)

// Only structured, bounded metadata is sent with the existing receipt.
// Never upload the page, exception, login hints or the device's log file.
type readTrace struct {
    Version string `json:"version"`
    Attempts int `json:"attempts"`
    First string `json:"first,omitempty"`
    Stage string `json:"stage,omitempty"`
    Skipped bool `json:"skipped,omitempty"`
    From string `json:"from,omitempty"`
    Through string `json:"through,omitempty"`
    Alternate bool `json:"alternate,omitempty"`
}

func withTrace(data []byte, trace readTrace) []byte {
    var payload map[string]json.RawMessage
    if json.Unmarshal(data,&payload)!=nil || payload==nil{return data}
    payload["diagnostic"],_=json.Marshal(trace)
    result,err:=json.Marshal(payload)
    if err!=nil{return data}
    return result
}

func sourceStage(err error) string {
    if err==nil{return ""}
    for _,v:=range []struct{match,stage string}{
        {"素材报表","video"},{"项目报表","project"},{"通投报表","general"},{"搜索报表","search"},
    }{
        if strings.Contains(err.Error(),v.match){return v.stage}
    }
    return ""
}

func waitRetry(ctx context.Context,attempt int) bool {
    timer:=time.NewTimer(time.Duration(attempt)*time.Second)
    defer timer.Stop()
    select{
    case <-ctx.Done():return false
    case <-timer.C:return ctx.Err()==nil
    }
}

type reportReader func(context.Context,bool)(json.RawMessage,error)
type freshHistory struct{}
type narrowHistory struct{}

// Retry reads only. The preview is the first thing to drop when today's
// moving figures or a half-rendered table prevent a verified report.
func readVerified(ctx context.Context,preview bool,period *reportRange,read reportReader,delay func(context.Context,int)bool)(json.RawMessage,readTrace,error){
    tr:=readTrace{Version:version}
    if period!=nil{tr.From=period.Start;tr.Through=period.End}
    var data json.RawMessage
    var err error
    for tr.Attempts<3 {
        if ctx.Err()!=nil{return nil,tr,ctx.Err()}
        tr.Attempts++
        current:=ctx
        if period!=nil&&tr.Attempts>1{
            current=context.WithValue(ctx,freshHistory{},true)
            if tr.First=="pages"||tr.First=="totals"||tr.First=="timeout"{
                current=context.WithValue(current,narrowHistory{},true)
            }
        }
        data,err=read(current,preview)
        if err==nil{return data,tr,nil}
        if tr.Attempts==1{tr.First=reportCode(err);tr.Stage=sourceStage(err)}
        if !retrySettled(err)||ctx.Err()!=nil||tr.Attempts==3{break}
        if preview{preview=false;tr.Skipped=true}
        if !delay(ctx,tr.Attempts){break}
    }
    return nil,tr,err
}

func readNote(tr readTrace) string {
    note:=""
    if tr.Skipped{note=" · 今日预览未通过核对，仅整理已结束日期"}
    if tr.Attempts>1{note+=fmt.Sprintf(" · 第 %d 次读取通过",tr.Attempts)}
    if tr.Alternate{note+=" · 已用数据中心核对昨日项目"}
    return note
}

// The ad management list may show dashes for yesterday. An independent,
// one-day data-center report is acceptable only after its totals, dimensions,
// account and date have been verified. Never turn a missing cell into zero.
func alternateDaily(raw json.RawMessage,a Account,today,yesterday string)(json.RawMessage,error){
    date,e:=time.Parse(time.DateOnly,today)
    if e!=nil||yesterday!=date.AddDate(0,0,-1).Format(time.DateOnly){return nil,errors.New("数据中心昨日日期不符")}
    rows,e:=verifiedDay(raw,a,"days",yesterday)
    if e!=nil{return nil,e}
    return json.Marshal(map[string]any{"account":a.ID,"today":today,"start":yesterday,"metric":"转化数","project":rows,"video":[]projectRow{}})
}

func verifiedDay(raw json.RawMessage,a Account,kind,day string)([]projectRow,error){
    var r struct{
        Account,Kind,Start,End,Metric string
        Verified,Empty bool
        Rows []struct{
            PlanID,Day,Name string
            Cents,Impressions,Clicks,Conversions *int64
        }
    }
    invalid:=errors.New("数据中心项目核对失败")
    if !a.isAd()||json.Unmarshal(raw,&r)!=nil||!r.Verified||"ad:"+r.Account!=a.ID||r.Start!=day||r.End!=day||
        r.Kind!=kind||r.Metric!="转化数"||r.Rows==nil||r.Empty!=(len(r.Rows)==0)||len(r.Rows)>30000{return nil,invalid}
    rows:=[]projectRow{}
    seen:=map[string]bool{}
    for _,p:=range r.Rows{
        if p.Day!=day||!valid.MatchString(p.PlanID)||seen[p.PlanID]{return nil,invalid}
        for _,n:=range []*int64{p.Cents,p.Impressions,p.Clicks,p.Conversions}{if n==nil||*n<0{return nil,invalid}}
        seen[p.PlanID]=true
        rows=append(rows,projectRow{ObjectID:p.PlanID,Name:p.Name,Day:p.Day,Cents:*p.Cents,Impressions:*p.Impressions,Clicks:*p.Clicks,Conversions:*p.Conversions})
    }
    return rows,nil
}

func attachPreview(raw json.RawMessage,a Account,today string,daily json.RawMessage)(json.RawMessage,bool){
    rows,e:=verifiedDay(raw,a,"preview",today)
    var body map[string]json.RawMessage
    if e!=nil||json.Unmarshal(daily,&body)!=nil||body==nil||string(body["account"])!=quote(a.ID)||string(body["today"])!=quote(today){return nil,false}
    var project map[string]int64
    if len(rows)>0{
        project=map[string]int64{}
        for _,r:=range rows{
            for k,v:=range map[string]int64{"cents":r.Cents,"impressions":r.Impressions,"clicks":r.Clicks,"conversions":r.Conversions}{
                if v>9007199254740991-project[k]{return nil,false}
                project[k]+=v
            }
        }
    }
    body["preview"],_=json.Marshal(map[string]any{"project":project,"video":nil})
    out,e:=json.Marshal(body)
    return out,e==nil
}

// Today's table may change during pagination. An unavailable preview must
// never enter settled history or block an independently verified yesterday.
func verifiedPreview(parent context.Context,a Account,today string,daily json.RawMessage)(json.RawMessage,bool){
    ctx,cancel:=context.WithTimeout(parent,45*time.Second);defer cancel()
    id:=strings.TrimPrefix(a.ID,"ad:")
    if !a.isAd()||!valid.MatchString(id)||openReportDocument(ctx,dataPage(a),"数据中心")!=nil{return nil,false}
    code:="(async()=>{"+collector+"\n"+adReportScript+"\nreturn adReport("+quote(id)+","+quote(today)+",{kind:'preview',start:"+quote(today)+",end:"+quote(today)+"})})()"
    var raw json.RawMessage
    if evaluate(ctx,code,&raw,35*time.Second)!=nil{return nil,false}
    return attachPreview(raw,a,today,daily)
}
