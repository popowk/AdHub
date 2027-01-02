package main

import (
	"context"
	"encoding/json"
	"strings"
	"time"
)

// The date is a filter on the management list, not a claim that the
// configuration was in effect then. Only the server timestamps snapshots.
func (t detailTask) validPlans() bool {
	return t.PlanID == "" && validPlanIDs(t.PlanIDs)
}
func validPlanIDs(ids []string) bool {
	if len(ids) < 1 || len(ids) > 8 {
		return false
	}
	seen := map[string]bool{}
	for _, id := range ids {
		if !valid.MatchString(id) || seen[id] {
			return false
		}
		seen[id] = true
	}
	return true
}
func managementPage(a Account, primary bool) string {
	id := strings.TrimPrefix(a.ID, "ad:")
	if !valid.MatchString(id) {
		return ""
	}
	if a.isAd() {
		suffix := ""
		if !primary {
			suffix = "/search"
		}
		return adOrigin + "/promotion/promote-manage/project" + suffix + "?aadvid=" + id
	}
	// Without isOC the platform can display 新版 twice, even for legacy
	// campaigns. Use the two explicit views and verify the page after loading.
	edition := "0"
	if primary {
		edition = "1"
	}
	return ads + "cdp_promotion/promote-manage/project?isOC=" + edition + "&from=%2Fcdp_promotion%2Fpromote-manage%2Fproject&advid=" + id
}

type settingsPage func(context.Context, Account, bool, []string, *reportRange, map[string]string) ([]configuration, bool)

type reportSetting struct {
	ObjectID string `json:"objectId"`
	Day string `json:"day"`
	Fields map[string]string `json:"reportFields,omitempty"`
}

// Only the exact plan and day requested by the server can contribute
// dimensions. Preserve the separate result of the management list query.
func matchingFields(t detailTask, rows []reportSetting, found []configuration) []reportSetting {
	want:=map[string]string{}
	for _,id:=range t.PlanIDs{
		if d:=t.ReportDays[id];d>=t.Start&&d<=t.End{want[id]=d}
	}
	for _,p:=range found{delete(want,p.PlanID)}
	var fields []reportSetting
	for _,r:=range rows{
		if day,ok:=want[r.ObjectID];!ok||day!=r.Day||len(r.Fields)==0{continue}
		fields=append(fields,r)
		delete(want,r.ObjectID)
	}
	return fields
}

func projectFields(ctx context.Context,a Account,today string,t detailTask)([]reportSetting,bool){
	if !a.isAd(){
		raw,err:=collectLocal(context.WithValue(ctx,freshHistory{},true),a,today,false,&reportRange{Start:t.Start,End:t.End})
		var report struct{Project []reportSetting}
		if err!=nil||json.Unmarshal(raw,&report)!=nil{return nil,false}
		return report.Project,true
	}
	if openReportDocument(ctx,dataPage(a),"项目报表")!=nil{return nil,false}
	id:=strings.TrimPrefix(a.ID,"ad:")
	args:=map[string]any{"kind":"days","start":t.Start,"end":t.End,"fields":true}
	code:="(async()=>{"+collector+"\n"+adReportScript+"\nreturn adReport("+quote(id)+","+quote(today)+","+quote(args)+")})()"
	var r struct{
		Account,Kind,Start,End,Metric string
		Verified bool
		Rows []struct{PlanID,Day string;ReportFields map[string]string}
	}
	if evaluate(ctx,code,&r,60*time.Second)!=nil||!r.Verified||r.Account!=id||r.Kind!="days"||
		r.Start!=t.Start||r.End!=t.End||r.Metric!="转化数"||r.Rows==nil||len(r.Rows)>30000{return nil,false}
	var rows []reportSetting
	for _,v:=range r.Rows{rows=append(rows,reportSetting{v.PlanID,v.Day,v.ReportFields})}
	return rows,true
}

func addReportFields(parent context.Context,a Account,today string,t detailTask,data json.RawMessage,reason string)(json.RawMessage,string){
	var result struct {
		Rows []configuration `json:"rows"`
		Issues map[string]string `json:"issues"`
	}
	if len(data)>0&&json.Unmarshal(data,&result)!=nil{return data,reason}
	if len(result.Rows)==len(t.PlanIDs){return data,reason}
	ctx,cancel:=context.WithTimeout(parent,65*time.Second);defer cancel()
	rows,verified:=projectFields(ctx,a,today,t)
	if !verified{return data,reason}
	observed:=matchingFields(t,rows,result.Rows)
	if len(observed)==0{return data,reason}
	if result.Rows==nil{result.Rows=[]configuration{}}
	platform:="local"
	if a.isAd(){platform="ad"}
	return json.RawMessage(quote(map[string]any{"kind":"settings","account":strings.TrimPrefix(a.ID,"ad:"),"platform":platform,"verified":true,
		"start":t.Start,"end":t.End,"rows":result.Rows,"issues":result.Issues,"reportRows":observed})),""
}

func querySettings(ctx context.Context, a Account, primary bool, ids []string, period *reportRange, issues map[string]string) ([]configuration, bool) {
	rows, ok := readSettingPage(ctx, a, primary, ids, period, issues, false)
	if a.isAd() || primary || period != nil || len(rows) >= len(ids) {
		return rows, ok
	}
	// Both normal lists have now been tried. A livestream has its own
	// management lists, independent of the short-video campaign state.
	for _, modern := range []bool{false, true} {
		remaining := make([]string, 0, len(ids))
		seen := make(map[string]bool)
		for _, row := range rows {
			seen[row.PlanID] = true
		}
		for _, id := range ids {
			if !seen[id] {
				remaining = append(remaining, id)
			}
		}
		if len(remaining) == 0 || ctx.Err() != nil {
			break
		}
		live, loaded := readSettingView(ctx, a, modern, remaining, nil, issues, false, true)
		if loaded {
			rows = append(rows, live...)
			ok = true
		}
	}
	return rows, ok
}
func querySearchSettings(ctx context.Context, a Account, primary bool, ids []string, period *reportRange, issues map[string]string) ([]configuration, bool) {
	if a.isAd(){return nil,false}
	return readSettingPage(ctx,a,primary,ids,period,issues,true)
}
func readSettingPage(ctx context.Context, a Account, primary bool, ids []string, period *reportRange, issues map[string]string, search bool) ([]configuration, bool) {
	return readSettingView(ctx, a, primary, ids, period, issues, search, false)
}
func readSettingView(ctx context.Context, a Account, primary bool, ids []string, period *reportRange, issues map[string]string, search, live bool) ([]configuration, bool) {
	dest := managementPage(a, primary)
	if live {
		if a.isAd() || search || dest == "" {
			return nil, false
		}
		dest = strings.Replace(dest, "&from=", "&marketingGoal=2&from=", 1)
	}
	if search { dest=strings.Replace(dest,"/project?","/project/search?",1) }
	if dest == "" || openReportDocument(ctx, dest, "投放设置") != nil {
		return nil, false
	}
	id := strings.TrimPrefix(a.ID, "ad:")
	args := []string{quote(id), quote(ids), quote(primary), quote(a.isAd()), quote(period)}
	code := "(async()=>{" + collector + "\n" + settingScript + "\nconst issues={};const rows=await readSettings(" + strings.Join(args, ",") + ",issues,"+quote(search)+","+quote(live)+");return {rows,issues}})()"
	var result struct {
		Rows   []configuration
		Issues map[string]string
	}
	if evaluate(ctx, code, &result, 42*time.Second) != nil || result.Rows == nil {
		return nil, false
	}
	// Keep only bounded reasons for requested IDs. No page text travels with a report.
	rank := map[string]int{"unavailable": 1, "settingsDate": 2, "incomplete": 3}
	for _, id := range ids {
		if reason := result.Issues[id]; rank[reason] > rank[issues[id]] {
			issues[id] = reason
		}
	}
	return result.Rows, true
}

func collectSettings(parent context.Context, a Account, t detailTask, read settingsPage) (json.RawMessage, string) {
	if !a.confirmed() || !t.validPlans() {
		return nil, "identity"
	}
	ctx, cancel := context.WithTimeout(parent, 95*time.Second)
	defer cancel()
	platform := "local"
	if a.isAd() {
		platform = "ad"
	}
	rows := []configuration{}
	issues := map[string]string{}
	remaining := append([]string(nil), t.PlanIDs...)
	loaded := false
	// Try both product views without a date filter first. Reopen the document
	// with the historical range only for plans that have not been found.
	for _, period := range []*reportRange{nil, {Start: t.Start, End: t.End}} {
		for _, primary := range []bool{true, false} {
			if len(remaining) == 0 || ctx.Err() != nil {
				break
			}
			scope, stop := context.WithTimeout(ctx, 44*time.Second)
			found, ok := read(scope, a, primary, remaining, period, issues)
			stop()
			if !ok {
				continue
			}
			loaded = true
			wanted := map[string]bool{}
			for _, id := range remaining {
				wanted[id] = true
			}
			for _, p := range found {
				if !wanted[p.PlanID] || len(p.Fields) == 0 {
					return nil, "project"
				}
				delete(wanted, p.PlanID)
				delete(issues, p.PlanID)
				rows = append(rows, p)
			}
			remaining = remaining[:0]
			for _, id := range t.PlanIDs {
				if wanted[id] {
					remaining = append(remaining, id)
				}
			}
		}
	}
	if !loaded {
		return nil, "loading"
	}
	if len(rows) == 0 && len(issues) == 0 {
		return nil, "settings"
	}
	return json.RawMessage(quote(map[string]any{"kind": "settings", "verified": true, "platform": platform,
		"account": strings.TrimPrefix(a.ID, "ad:"), "start": t.Start, "end": t.End, "rows": rows, "issues": issues})), ""
}
