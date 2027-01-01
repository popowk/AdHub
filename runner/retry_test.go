package main

import (
    "context"
    "encoding/json"
    "errors"
    "io"
    "net/http"
    "strings"
    "testing"
)

func TestHistoryAndFallbackScope(t *testing.T) {
    today:="2027-01-01"
    v:=detailTask{Kind:"pairs",Start:"2024-12-21",End:"2024-12-27",FallbackDays:[]string{"2024-12-22"}}
    if !v.validRange(true,today)||v.validRange(false,today){t.Fatal("product scope")}
    v.FallbackDays=append(v.FallbackDays,v.FallbackDays[0])
    if v.validRange(true,today){t.Fatal("duplicate day")}
    v.FallbackDays=[]string{"2024-12-28"}
    if v.validRange(true,today){t.Fatal("out of range")}
    v=detailTask{Kind:"ledger",Start:"2021-01-01",End:"2021-12-31"}
    if !v.validRange(true,today)||v.validRange(false,today){t.Fatal("ledger scope")}
    v.LocalFinance=true
    if v.validRange(true,today)||!v.validRange(false,today){t.Fatal("local ledger scope")}
    v.End="2022-01-01"
    if v.validRange(false,today){t.Fatal("over a year")}
    v.LocalFinance=false
    if v.validRange(true,today){t.Fatal("over a year")}
    v=detailTask{Kind:"origin",Start:"2017-01-02",End:"2026-12-31"}
    if !v.validRange(true,today)||v.validRange(false,today){t.Fatal("history scope")}
    v.LocalFinance=true
    if v.validRange(true,today)||!v.validRange(false,today){t.Fatal("local history scope")}
    v.Kind="supplement"
    if v.validRange(false,today){t.Fatal("finance cannot extend local project dates")}
    v.Start="2026-12-02"
    if !v.validRange(false,today)||v.validRange(true,today){t.Fatal("local supplement")}
    v.Start="2026-12-01"
    if v.validRange(false,today){t.Fatal("supplement over 30 days")}
}

func TestBoundedRetryAndRedactedReceipt(t *testing.T) {
    for _,tc:=range []struct{
        message,reason string
        preview bool
        failures,attempts int
    }{
        {"素材报表 · 转化列未加载","conversion",true,1,2},
        {"报表缺少唯一的转化数列","conversion",false,2,3},
        {"项目报表 · 转化列重复","ambiguous",true,4,3},
        {"巨量广告指标缺失","values",false,3,3},
        {"通投报表 · 项目列表显示示例","example",true,1,1},
        {"账户与任务不符","identity",true,3,1},
        {"报表与指定日期不符","calendar",false,3,1},
    }{
        count:=0
        read:=func(ctx context.Context,preview bool)(json.RawMessage,error){
            count++
            if preview!=(tc.preview&&count==1){t.Fatal("preview should be dropped on retry")}
            if count<=tc.failures{return nil,errors.New(tc.message+" local-only-secret")}
            return json.RawMessage(`{"account":"12345","project":[{"objectId":"9007199254740993210"}]}`),nil
        }
        delay:=func(_ context.Context,n int)bool{return n<3}
        data,tr,err:=readVerified(context.Background(),tc.preview,nil,read,delay)
        if count!=tc.attempts||tr.Attempts!=count||tr.First!=tc.reason||tr.Skipped!=(tc.preview&&count>1)||(err!=nil)!=(tc.failures>=count){t.Fatal(tc,tr,err)}
        if err!=nil{data=reportProblem("12345","report",err)}
        msg:=string(withTrace(data,tr))
        if strings.Contains(msg,"secret")||!strings.Contains(msg,tc.reason)||err==nil&&!strings.Contains(msg,"9007199254740993210"){t.Fatal(msg)}
    }
    if retryDetail("identity")||retryDetail("calendar")||!retryDetail("conversion")||!retryDetail("project")||detailProblem("未匹配唯一项目")!="project"{t.Fatal("detail retry")}
}
func TestNarrowOnlyAfterHistoryPageFailure(t *testing.T) {
    for _,tc:=range []struct{message string; history,narrow bool}{
        {"项目报表 · 重复的日期和对象 ID",true,true},
        {"报表读取中断或超时",true,true},
        {"报表指标值未加载",true,false},
        {"项目报表 · 重复的日期和对象 ID",false,false},
    }{
        var period *reportRange
        if tc.history{period=&reportRange{Start:"2025-12-31",End:"2026-01-29"}}
        calls:=0
        _,trace,err:=readVerified(context.Background(),false,period,func(ctx context.Context,_ bool)(json.RawMessage,error){
            calls++
            if (ctx.Value(narrowHistory{})==true)!=(calls==2&&tc.narrow){t.Fatal(tc,calls)}
            if calls==1{return nil,errors.New(tc.message)}
            return json.RawMessage("{}"),nil
        },func(context.Context,int)bool{return true})
        if err!=nil||calls!=2||trace.Attempts!=2{t.Fatal(err,calls,trace)}
    }
}
func TestRecheckTaskAndAlternateAdDaily(t *testing.T) {
    const day="2026-10-08"
    const today="2026-10-09"
    task:=detailTask{Kind:"recheck",Start:day,End:day,Token:"t"}
    if !task.validFor(false,today)||task.validFor(true,today){t.Fatal("recheck scope")}
    task.Start="2026-10-07"
    if task.validFor(false,today){t.Fatal("multi-day recheck")}
    a:=Account{ID:"ad:123456"}
    data:=`{"kind":"days","verified":true,"account":"123456","start":"2026-10-08","end":"2026-10-08","metric":"转化数","empty":false,"rows":[{"day":"2026-10-08","planId":"900000001","cents":10,"impressions":50,"clicks":5,"conversions":0}]}`
    got,e:=alternateDaily([]byte(data),a,today,day)
    if e!=nil||strings.Contains(string(got),"preview")||!strings.Contains(string(got),`"objectId":"900000001"`){t.Fatal(string(got),e)}
    live:=strings.NewReplacer(day,today,`"days"`,`"preview"`).Replace(data)
    merged,ok:=attachPreview([]byte(live),a,today,got)
    if !ok||!strings.Contains(string(merged),`"preview":{"project":{"cents":10`)||!strings.Contains(string(merged),`"start":"2026-10-08"`){t.Fatal(string(merged))}
    for _,bad:=range []string{data,strings.ReplaceAll(live,today,day),strings.ReplaceAll(live,"123456","123457"),strings.ReplaceAll(live,"true","false")}{
        if _,ok:=attachPreview([]byte(bad),a,today,got);ok{t.Fatal("invalid preview")}
    }
    for _,pair:=range [][2]string{{"123456","123457"},{"true","false"},{"转化数","点击数"},{"10-08","10-07"},{`"conversions":0`,`"conversions":null`}}{
        if _,e:=alternateDaily([]byte(strings.ReplaceAll(data,pair[0],pair[1])),a,today,day);e==nil{t.Fatal(pair)}
    }
}

type receiptTransport func(*http.Request)(*http.Response,error)
func (f receiptTransport) RoundTrip(r *http.Request)(*http.Response,error){return f(r)}

func TestBusyReceiptRetriesOnlyBeforeWrites(t *testing.T){
    old:=client
    defer func(){client=old}()
    for _,mode:=range []string{"busy","lost","bad"}{
        calls:=0
        client=&http.Client{Transport:receiptTransport(func(req *http.Request)(*http.Response,error){
            calls++
            if mode=="lost"{return nil,errors.New("offline")}
            status,body:=400,`{"error":"工作台正在同步，请稍后重试"}`
            if mode=="bad"{body=`{"error":"请核对账户"}`}
            if calls>1{status,body=200,`{"ok":true,"status":"已同步"}`}
            return &http.Response{StatusCode:status,Body:io.NopCloser(strings.NewReader(body))},nil
        })}
        _,err:=post("test",[]byte("{}"))
        if mode=="busy"{
            if err!=nil||calls!=2{t.Fatal(mode,calls,err)}
        }else if err==nil||calls!=1{t.Fatal(mode,calls,err)}
    }
}

func TestChannelTaskRange(t *testing.T){
 d:="2027-01-01"
 task:=detailTask{Kind:"channels",LocalFinance:true,Token:"t",Start:"2026-12-02",End:"2026-12-31",Gaps:map[string]int64{"2026-12-02":21,"2026-12-31":1}}
 if !task.validFor(false,d)||task.validFor(true,d){t.Fatal("product")}
 task.Gaps[task.End]=0
 if task.validFor(false,d){t.Fatal("empty")}
 task.Gaps[task.End]=2;task.Gaps["2026-11-04"]=22
 if task.validFor(false,d){t.Fatal("range")}
}

func TestLocalChannelDetails(t *testing.T){
 d:="2027-01-01"
 task:=detailTask{Kind:"channelDetails",Channel:"直播全域投放",LocalFinance:true,Token:"t",Start:"2026-12-25",End:"2026-12-31",Gaps:map[string]int64{"2026-12-25":55,"2026-12-31":11}}
 if !task.validFor(false,d)||task.validFor(true,d){t.Fatal("product")}
 for _,key:=range []string{"","unknown","计划"}{
    bad:=task;bad.Channel=key
    if bad.validFor(false,d){t.Fatal("channel")}
 }
 task.Start="2026-12-24";task.Gaps[task.Start]=30
 if task.validFor(false,d){t.Fatal("range")}
}

func TestVideoReviewScope(t *testing.T){
 d:="2027-01-01"
 task:=detailTask{Kind:"channelVideos",LocalFinance:true,Token:"t",Start:"2026-12-25",End:"2026-12-31",Gaps:map[string]int64{"2026-12-25":55,"2026-12-31":11}}
 if !task.validFor(false,d)||task.validFor(true,d){t.Fatal("scope")}
 task.Channel="移动端门店投放"
 if task.validFor(false,d){t.Fatal("account videos cannot have a channel")}
 task.Channel="";task.Gaps[task.Start]=0
 if task.validFor(false,d){t.Fatal("invalid ledger")}
}
