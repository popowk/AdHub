package main

import (
	"context"
	_ "embed"
	"encoding/json"
	"sort"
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

type detailRow struct {
	Day         string `json:"day"`
	PlanID      string `json:"planId"`
	MaterialID  string `json:"materialId,omitempty"`
	Bucket      string `json:"bucket,omitempty"`
	Cents       int64  `json:"cents"`
	Impressions int64  `json:"impressions"`
	Clicks      int64  `json:"clicks"`
	Conversions int64  `json:"conversions"`
}

type detailResult struct {
	Account, Start, End, Metric, PlanID, Error string
	Rows []struct {
		projectRow
		Bucket string
	}
}

// Match detail rows to the same accepted date range and platform metric. A
// filtered video ID must occur in the unfiltered video report on that day.
func matchDelivery(d deliveryReport, r detailResult, plan string) []detailRow {
	if r.Error != "" || r.Metric != d.Metric || r.Account != d.Account || r.Start != d.Start || r.End != d.End || r.PlanID != plan {
		return nil
	}
	plans, videos := map[string]bool{}, map[string]bool{}
	for _, p := range d.Project {
		plans[p.Day+"/"+p.ObjectID] = true
	}
	for _, v := range d.Video {
		videos[v.Day+"/"+v.ObjectID] = true
	}
	var rows []detailRow
	for _, v := range r.Rows {
		if !valid.MatchString(v.ObjectID) || v.Day < d.Start || v.Day > d.End {
			return nil
		}
		row := detailRow{Day:v.Day, Cents:v.Cents, Impressions:v.Impressions, Clicks:v.Clicks, Conversions:v.Conversions}
		if plan == "" {
			if len(v.Bucket) != 2 || v.Bucket > "23" {
				return nil
			}
			row.PlanID, row.Bucket = v.ObjectID, v.Bucket
		} else {
			if !videos[v.Day+"/"+v.ObjectID] || v.Bucket != "" {
				return nil
			}
			row.PlanID, row.MaterialID = plan, v.ObjectID
		}
		if !plans[v.Day+"/"+row.PlanID] {
			return nil
		}
		rows = append(rows,row)
	}
	return rows
}

// A supplemental failure must not undo or retry an acknowledged daily batch.
// Each report starts in a fresh document so a previous selection cannot leak.
func syncDelivery(parent context.Context, a Account, today, key string, raw []byte) {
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
		target:=ads+"cdp_promotion/promote-manage/project?advid="+id+"&from=%2Flamp%2Fpc%2Fhome"
		if modern{target=ads+"cdp_promotion/promote-manage/project?isOC=1&from=%2Fcdp_promotion%2Fpromote-manage%2Fproject&advid="+id}
		if nav(ctx,target)!=nil{continue}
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
	read:=func(kind,plan string){
		if ctx.Err()!=nil{return}
		if nav(ctx,ads+"data2/standard?advid="+id+"&from=%2Flamp%2Fpc%2Fhome")!=nil{return}
		q:=map[string]string{"mode":kind,"planId":plan,"start":d.Start,"end":d.End}
		code:="(async()=>{"+collector+"\nreturn collect("+quote(id)+","+quote(today)+",false,null,"+quote(q)+")})()"
		var r detailResult
		if evaluate(ctx,code,&r,75*time.Second)==nil {
			if rows:=matchDelivery(d,r,plan);len(rows)>0{
				send(kind,rows)
				return
			}
		}
		logLine("投放明细为空或核对未通过，已保留日报 · "+kind)
	}
	read("hours","")
	if len(d.Video)>0{
		for _,plan:=range ids{read("pairs",plan)}
	}
}
