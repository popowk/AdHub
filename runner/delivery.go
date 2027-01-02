package main

import (
	"context"
	_ "embed"
	"encoding/json"
	"sort"
	"errors"
	"fmt"
	"strings"
	"time"
)

//go:embed settings.js
var settingScript string

type configuration struct {
	PlanID string            `json:"planId"`
	Fields map[string]string `json:"fields"`
}

type deliveryReport struct {
	Account, Today, Start, End, Metric string
	Project, Video                     []projectRow
}

// A supplemental failure must not undo or retry an acknowledged daily batch.
// Each report starts in a fresh document so a previous selection cannot leak.
func syncSettings(parent context.Context, a Account, today, key string, raw []byte) {
	var d deliveryReport
	if json.Unmarshal(raw,&d)!=nil || d.Account!=a.ID || d.Today!=today || len(d.Project)==0 {
		return
	}
	ctx,stop:=context.WithTimeout(parent, 3*time.Minute)
	defer stop()
	platform,id:="local",a.ID
	if a.isAd(){platform,id="ad",a.ID[3:]}
	send:=func(kind string, items any) {
		body,err:=json.Marshal(map[string]any{"account":id,"platform":platform,kind:items})
		if err!=nil || len(body)>16<<20{return}
		result,e:=postReport(key,body,"delivery")
		if e!=nil{logLine("投放明细未写入，保留日报 · "+kind);return}
		logLine(result.Status)
	}
	var settings []configuration
	if a.isAd(){
		for _,p:=range d.Project {
			if len(p.Settings)>0{settings=append(settings,configuration{p.ObjectID,p.Settings})}
		}
		if len(settings)>0 && len(settings)<=500 {send("settings",settings)}
		return
	}
	costs:=map[string]int64{}
	for _,p:=range d.Project{
		if valid.MatchString(p.ObjectID){costs[p.ObjectID]+=p.Cents}
	}
	var ids []string
	for plan,cost:=range costs{if cost>0{ids=append(ids,plan)}}
	if len(ids)==0{return}
	sort.Slice(ids,func(i,j int)bool{
		if costs[ids[i]]==costs[ids[j]]{return ids[i]<ids[j]}
		return costs[ids[i]]>costs[ids[j]]
	})
	// Keep small batches for accounts with many simultaneous campaigns.
	if len(ids)>8{
		offset:=int(time.Now().Unix()/3600*8%int64(len(ids)))
		ids=append(ids[offset:],ids[:offset]...)[:8]
	}
	remaining:=append([]string(nil),ids...)
	for _,modern:=range []bool{true,false}{
		if len(remaining)==0 || ctx.Err()!=nil{break}
		target:=managementPage(a,modern)
		if openReportDocument(ctx,target,"本地推设置")!=nil{continue}
		code:="(async()=>{"+settingScript+"\nreturn readSettings("+quote(id)+","+quote(remaining)+","+quote(modern)+")})()"
		var part []configuration
		if evaluate(ctx,code,&part,45*time.Second)!=nil{continue}
		for _,p:=range part{
			for i,plan:=range remaining{
				if p.PlanID==plan && len(p.Fields)>0{
					settings=append(settings,p)
					remaining=append(remaining[:i],remaining[i+1:]...)
					break
				}
			}
		}
	}
	if len(settings)>0{send("settings",settings)}
	if len(remaining)>0{logLine("部分项目未读到投放设置，已保留上次快照")}
}

//go:embed ad-report.js
var adReportScript string

//go:embed financial-history.js
var financialScript string

//go:embed local-channels.js
var channelScript string

//go:embed local-placement.js
var placementScript string

//go:embed local-videos.js
var placementVideoScript string

type detailTask struct {
	Kind, Start, End, PlanID, Token string
    PlanIDs []string
    FieldItems []fieldItem
    ProjectIDs []string
    FallbackDays []string
    ReportDays map[string]string
    Search bool
    LocalFinance bool
    Channel string
    LiveMedia bool
    Scopes map[string]map[string]int64
    Compact bool
    Zero bool
    Refs map[string]audienceRow
    Gaps map[string]int64
}

func (t detailTask) validFor(ad bool,today string) bool {
    return t.Token!="" && t.validRange(ad,today)
}
func (t detailTask) validRange(ad bool,today string) bool {
	start,e1:=time.Parse(time.DateOnly,t.Start)
	end,e2:=time.Parse(time.DateOnly,t.End)
	when,e3:=time.Parse(time.DateOnly,today)
	if e1!=nil || e2!=nil || e3!=nil || end.Before(start) || !end.Before(when) {return false}
	if t.Kind=="reportFields"{return t.validDatedFields(ad,when)}
    if len(t.FieldItems)>0{return false}
    if t.Search&&(t.Kind!="settings"||ad){return false}
	if len(t.FallbackDays)>0{
		if !ad||t.Kind!="pairs"||len(t.FallbackDays)>7{return false}
		seen:=map[string]bool{}
		for _,d:=range t.FallbackDays{
			if _,err:=time.Parse(time.DateOnly,d);err!=nil||d<t.Start||d>t.End||seen[d]{return false}
			seen[d]=true
		}
	}
	if len(t.ProjectIDs)>0{
		if ad||t.Kind!="pairs"||t.PlanID!=""||len(t.PlanIDs)>0||!validPlanIDs(t.ProjectIDs){return false}
	}
	if t.Kind=="settings"{return t.validPlans() && end.Sub(start)<=29*24*time.Hour}
    if len(t.PlanIDs)!=0{return false}
    if t.LiveMedia&&(t.Kind!="channelDetails"||t.Channel!="直播全域投放"){return false}
    if t.Kind!="audience"&&len(t.Scopes)>0{return false}
    if t.Kind=="insights"||t.Kind=="chart"{return validExtra(t,ad,when)}
    if t.Kind!="audience"&&t.Zero||t.Refs!=nil{return false}
    if t.Kind=="audience"{return end.Sub(start)<=30*24*time.Hour&&validAudience(t,ad,when)}
    if t.Kind!="channelDetails"&&t.Channel!=""{return false}
    if t.Kind=="channels"||t.Kind=="channelDetails"||t.Kind=="channelVideos"{
        if t.Kind=="channelVideos"&&end.Sub(start)>6*24*time.Hour{return false}
        if t.Kind=="channelDetails"{
            switch t.Channel{
            case "移动端门店投放","移动端直播投放","移动端内容加热","移动端线索获取","门店全域投放","直播全域投放":
            default:return false
            }
            if end.Sub(start)>6*24*time.Hour{return false}
        }
        if ad||!t.LocalFinance||t.PlanID!=""||start.Before(when.AddDate(0,0,-749))||end.Sub(start)>29*24*time.Hour||len(t.Gaps)<1||len(t.Gaps)>30{return false}
        for d,cents:=range t.Gaps{
            if _,err:=time.Parse(time.DateOnly,d);err!=nil||d<t.Start||d>t.End||cents<1||cents>100000000000{return false}
        }
        return t.Gaps[t.Start]>0&&t.Gaps[t.End]>0
    }
    if t.Kind=="origin"||t.Kind=="ledger"{
        if t.LocalFinance==ad||t.PlanID!=""||start.Before(when.AddDate(0,0,-3651)){return false}
        if t.Kind=="origin"{return end.Sub(start)==3650*24*time.Hour}
        return end.Sub(start)<=364*24*time.Hour
    }
    if t.Kind=="supplement"{return !ad&&t.LocalFinance&&t.PlanID==""&&!start.Before(when.AddDate(0,0,-749))&&end.Sub(start)<=29*24*time.Hour}
    if t.Kind=="days"{return ad && t.PlanID=="" && end.Sub(start)<=29*24*time.Hour}
	if !ad && start.Before(when.AddDate(0,0,-749)) || end.Sub(start)>6*24*time.Hour{return false}
	if t.Kind=="recheck"{return !ad && t.PlanID=="" && t.Start==t.End}
	if t.Kind=="pairs" && !ad{return len(t.ProjectIDs)>0||valid.MatchString(t.PlanID)}
	return (t.Kind=="hours" || t.Kind=="pairs") && t.PlanID==""
}

func detailProblem(msg string) string {
    if msg=="分日查询跨度受限"{return "range"}
    if msg=="广告报表加载异常"{return "platform"}
    if strings.Contains(msg,"未匹配唯一项目"){return "project"}
    if strings.Contains(msg,"登录")||strings.Contains(msg,"账户")||strings.Contains(msg,"权限"){return "identity"}
	if strings.Contains(msg,"筛选") || strings.Contains(msg,"选中") {return "filter"}
	if strings.Contains(msg,"没有对应明细"){return "empty"}
	if strings.Contains(msg,"维度"){return "columns"}
	if strings.Contains(msg,"合计"){return "totals"}
	if reason:=reportCode(errors.New(msg));reason!="" {return reason}
	return "report"
}

// Always start a fresh read-only document. A plan filter, dimension or page
// left over from another report must never determine the next report.
func readDetail(ctx context.Context,a Account,today string,t detailTask)(json.RawMessage,string){
    if !t.validFor(a.isAd(),today){return nil,"calendar"}
    if t.Kind=="reportFields"{return readDatedFields(ctx,a,today,t)}
    if t.Kind=="insights"||t.Kind=="chart"{return readExtra(ctx,a,t)}
    if t.Kind=="audience"{return readAudience(ctx,a,t)}
    if t.Kind=="origin"||t.Kind=="ledger"{return readFunding(ctx,a,t)}
    if t.Kind=="channels"||t.Kind=="channelDetails"||t.Kind=="channelVideos"{return readChannels(ctx,a,t)}
    if t.Kind=="settings"{
        page:=querySettings
        if t.Search{page=querySearchSettings}
        data,reason:=collectSettings(ctx,a,t,page)
        if len(t.ReportDays)==0||ctx.Err()!=nil||reason!=""&&reason!="settings"&&reason!="loading"{return data,reason}
        return addReportFields(ctx,a,today,t,data,reason)
    }
    return readRange(ctx,a,today,t)
}
func readChannels(ctx context.Context,a Account,t detailTask)(json.RawMessage,string){
    if a.isAd()||!a.confirmed(){return nil,"identity"}
    if openReportDocument(ctx,dataPage(a),"本地推报表")!=nil{return nil,"loading"}
    query:=map[string]any{"start":t.Start,"end":t.End,"gaps":t.Gaps,"kind":t.Kind,"channel":t.Channel,"liveMedia":t.LiveMedia}
    script:="(async()=>{"+collector+"\n"+channelScript+"\n"+placementScript+"\n"+placementVideoScript+"\nreturn placementReport("+quote(a.ID)+","+quote(query)+")})()"
    var raw json.RawMessage
    if evaluate(ctx,script,&raw,170*time.Second)!=nil{return nil,"timeout"}
    var r struct{Account,Platform,Start,End,Kind,Channel,Error string;Verified bool}
    limit:=65536
    if t.Kind=="channelDetails"||t.Kind=="channelVideos"{limit=4<<20}
    if len(raw)>limit||json.Unmarshal(raw,&r)!=nil{return nil,"report"}
    if r.Error!=""{return nil,detailProblem(r.Error)}
    if !r.Verified||r.Account!=a.ID||r.Platform!="local"||r.Kind!=t.Kind||r.Channel!=t.Channel||r.Start!=t.Start||r.End!=t.End{return nil,"identity"}
    return raw,""
}
func readFunding(ctx context.Context,a Account,t detailTask)(json.RawMessage,string){
    id:=strings.TrimPrefix(a.ID,"ad:")
    if !a.confirmed()||!valid.MatchString(id){return nil,"identity"}
    page,product:=managementPage(a,true),"ad"
    if !a.isAd(){page,product=dataPage(a),"local"}
    if openReportDocument(ctx,page,"投放账户")!=nil{return nil,"loading"}
    query:=map[string]string{"kind":t.Kind,"start":t.Start,"end":t.End,"platform":product}
    script:="(async()=>{"+financialScript+"\nreturn financialHistory("+quote(id)+","+quote(query)+","
    // The finance menu can replace the document during the click. Always
    // re-identify both the origin and the account in the new document.
    var entered json.RawMessage
    if evaluate(ctx,script+"true)})()",&entered,22*time.Second)==nil&&string(entered)!="true"{return nil,"identity"}
    select{case <-ctx.Done():return nil,"timeout";case <-time.After(2200*time.Millisecond):}
    var data json.RawMessage
    if evaluate(ctx,script+"false)})()",&data,145*time.Second)!=nil{return nil,"timeout"}
    var meta struct{Account,Kind,Start,End,Error,Platform,Scope string; Verified bool}
    if len(data)>65536||json.Unmarshal(data,&meta)!=nil{return nil,"report"}
    if meta.Error!=""{return nil,detailProblem(meta.Error)}
    if product=="local"&&(meta.Platform!="local"||meta.Scope!="account"){return nil,"identity"}
    if !meta.Verified||meta.Account!=id||meta.Kind!=t.Kind||meta.Start!=t.Start||meta.End!=t.End{return nil,"identity"}
    return data,""
}
func readRange(ctx context.Context,a Account,today string,t detailTask)(json.RawMessage,string){
    primary,reason:=readTable(ctx,a,today,t,false)
    if reason!=""||len(t.FallbackDays)==0{return primary,reason}
    var meta struct{ReportedDays []string}
    if json.Unmarshal(primary,&meta)!=nil||meta.ReportedDays==nil{return nil,"report"}
    dates:=map[string]bool{}
    for _,day:=range meta.ReportedDays{dates[day]=true}
    for _,day:=range t.FallbackDays{
        if dates[day]{continue}
        // A second independent document must pass the same validation.
        // Never translate a failed read into evidence of an empty day.
        extra,err:=readTable(ctx,a,today,t,true)
        if err!=""{return nil,err}
        var report map[string]json.RawMessage
        if json.Unmarshal(primary,&report)!=nil||report==nil{return nil,"report"}
        report["combination"]=extra
        data,e:=json.Marshal(report)
        if e!=nil||len(data)>15<<20{return nil,"report"}
        return data,""
    }
    return primary,""
}
func readTable(ctx context.Context,a Account,today string,t detailTask,combination bool)(json.RawMessage,string){
    id:=strings.TrimPrefix(a.ID,"ad:")
    if !t.validRange(a.isAd(),today)||!valid.MatchString(id){return nil,"calendar"}
    if t.Kind=="recheck"||t.Kind=="supplement"{
        data,e:=collectLocal(context.WithValue(ctx,freshHistory{},true),a,today,false,&reportRange{Start:t.Start,End:t.End})
        if e!=nil{return nil,detailProblem(e.Error())}
        var payload map[string]json.RawMessage
        if json.Unmarshal(data,&payload)!=nil||payload==nil{return nil,"report"}
        if t.Kind=="recheck"&&(string(payload["empty"])!="false"||string(payload["project"])=="[]"){return nil,"empty"}
        payload[t.Kind]=json.RawMessage(quote(t.Token))
        raw,e:=json.Marshal(payload);if e!=nil{return nil,"report"}
        return raw,""
    }
	dest:=ads+"data2/standard?advid="+id+"&from=%2Flamp%2Fpc%2Fhome"
	label:="本地推报表"
	query:=map[string]any{"mode":t.Kind,"start":t.Start,"end":t.End,"planId":t.PlanID,"includeVideos":true,"asBatch":true}
	if len(t.ProjectIDs)>0{query["projectIds"]=t.ProjectIDs}
	code:="(async()=>{"+collector+"\nreturn collect("+quote(id)+","+quote(today)+",false,null,"+quote(query)+")})()"
	if a.isAd(){
		dest=adOrigin+"/statistics_pages/ad_report/data-center/report?aadvid="+id
		label="巨量广告数据中心"
		args:=map[string]any{"kind":t.Kind,"start":t.Start,"end":t.End,"combination":combination}
		code="(async()=>{"+collector+"\n"+adReportScript+"\nreturn adReport("+quote(id)+","+quote(today)+","+quote(args)+")})()"
	}
	if openReportDocument(ctx,dest,label)!=nil{return nil,"loading"}
	var data json.RawMessage
	if evaluate(ctx,code,&data,95*time.Second)!=nil{return nil,"timeout"}
	var meta struct{Account,Kind,Start,End,Error,PlanID,Dimension string; Verified bool}
	if json.Unmarshal(data,&meta)!=nil || len(data)>15<<20{return nil,"report"}
	if meta.Error!=""{return nil,detailProblem(meta.Error)}
	if len(t.ProjectIDs)>0&&meta.Dimension!="项目ID"{return nil,"identity"}
	if !meta.Verified || meta.Account!=id || meta.Kind!=t.Kind || meta.Start!=t.Start || meta.End!=t.End || meta.PlanID!=t.PlanID{return nil,"identity"}
	return data,""
}

func retryDetail(reason string)bool{
    switch reason{
    case "platform","loading","timeout","columns","values","conversion","ambiguous","pages","filter","project","totals":return true
    }
    return false
}

// The server chooses gaps independently of the daily cursor. Bound work per
// account so an old archive cannot consume the next account's whole run.
func syncDetails(parent context.Context,a Account,today,key string)(note string,partial,settingsOnly bool){
	ctx,stop:=context.WithTimeout(parent,4*time.Minute)
	defer stop()
	send:=func(body map[string]any)(dailyResult,error){
		body["account"]=a.ID
		return postReport(key,[]byte(quote(body)),"detail-sync")
	}
	count,repairs,settingBatches,audienceBatches:=0,0,0,0
    extraBatches,fieldBatches:=0,0
	for i:=0;i<16 && ctx.Err()==nil;i++{
		// Leave time to restore the original sort and any temporary columns.
		end,_:=ctx.Deadline()
		remaining:=time.Until(end)
		if remaining<15*time.Second||!a.isAd()&&remaining<35*time.Second {break}
		var settings any="status"
        if settingBatches<2 {
            if end,ok:=ctx.Deadline();ok&&time.Until(end)>45*time.Second{settings=true}
        }
        var placements any="status"
        if !a.isAd()&&remaining>95*time.Second{placements=true}
        var channelDetails any="status"
        if !a.isAd()&&remaining>155*time.Second{channelDetails=true}
        var audience any="status"
        if remaining>185*time.Second&&audienceBatches<1{audience=true}
        var datedFields any="status"
        if fieldBatches<1&&remaining>170*time.Second{datedFields=true}
        r,e:=send(map[string]any{"op":"next","datedFields":datedFields,"extended":true,"zeroCharts":true,"extra":!a.isAd()&&remaining>170*time.Second&&extraBatches<2,"liveScopes":true,"audience":audience,"recheck":repairs<3,"settings":settings,"retryRanges":true,"retryDetail":i==2,"projectColumn":!a.isAd()&&remaining>50*time.Second,"combination":a.isAd(),"origin":remaining>155*time.Second,"earlyLedger":true,"localFinance":!a.isAd(),"channels":placements,"channelDetails":channelDetails,"channelVideos":channelDetails})
		if e!=nil{return "明细任务未获取，请核对工作台版本和网络",true,false}
		if r.Task==nil{return r.Status,r.Pending>0,r.Pending>0&&r.SettingsOnly}
        t:=*r.Task
        if t.Kind=="reportFields"{fieldBatches++}
        if t.Kind=="recheck"{repairs++}
        if t.Kind=="settings"{settingBatches++}
        if t.Kind=="audience"{audienceBatches++}
        if t.Kind=="chart"||t.Kind=="insights"{extraBatches++}
        data,reason:=readDetail(ctx,a,today,t)
        reread:=false
        retryWindow:=35*time.Second
        if t.Kind=="chart"||t.Kind=="insights"{retryWindow=170*time.Second}
        if t.Kind=="channels"{retryWindow=95*time.Second}
        if t.Kind=="channelDetails"||t.Kind=="channelVideos"{retryWindow=155*time.Second}
        if len(t.ProjectIDs)>0{retryWindow=50*time.Second}
        if time.Until(end)>retryWindow&&t.Kind!="settings"&&t.Kind!="audience"&&t.Kind!="reportFields"&&retryDetail(reason)&&waitRetry(ctx,1){
            logLine(fmt.Sprintf("重读 %s %s 至 %s · %s",t.Kind,t.Start,t.End,reason))
            if (reason=="pages"||reason=="columns"||reason=="totals")&&!a.isAd()&&(t.Kind=="hours"||t.Kind=="pairs")&&time.Until(end)>55*time.Second{
                logLine("页面明细未通过核对，改用本地推数据明细下载表复核")
                data,reason=readLocalExport(ctx,a,today,t)
            }else{
                data,reason=readDetail(ctx,a,today,t)
            }
            reread=true
        }
        if ctx.Err()!=nil{break}
        if reason==""{
            var result dailyResult
            var err error
            if t.Kind=="recheck"||t.Kind=="supplement"{
                attempts:=1
                if reread{attempts++}
                result,err=post(key,withTrace(data,readTrace{Version:version,Attempts:attempts,From:t.Start,Through:t.End}))
            }else{
                result,err=send(map[string]any{"op":"commit","token":t.Token,"report":data,"reread":reread})
            }
            if err==nil{logLine(result.Status);count++;continue}
            reason="network"
            if strings.Contains(err.Error(),"HTTP 400"){reason="rejected"}
        }
        result,err:=send(map[string]any{"op":"failed","token":t.Token,"reason":reason,"reread":reread})
		if err!=nil{return "工作台未确认明细，下次核对",true,false}
		logLine(result.Status)
		if reason=="identity"||reason=="network"{return result.Status,true,false}
	}
	return fmt.Sprintf("本轮提交 %d 批明细，下次继续核对",count),true,false
}

type pendingSettings string
func (p pendingSettings) Error() string {return string(p)}

func finishReports(ctx context.Context,a Account,today,key,status string,err error)(string,error){
	if ctx.Err()!=nil||reportCode(err)=="identity"{return status,err}
	note,partial,settingsOnly:=syncDetails(ctx,a,today,key)
	if err!=nil{
		logLine(note)
		return status,err
	}
	status+=" · "+note
	if settingsOnly{return status,pendingSettings(status)}
	if partial{return status,&pendingHistory{status}}
	return status,nil
}
