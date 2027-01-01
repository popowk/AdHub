package main

import (
	"context"
	_ "embed"
	"encoding/json"
	"time"
)

//go:embed local-insights.js
var localInsightsJS string

func validExtra(t detailTask, ad bool, when time.Time) bool {
	if ad || t.Search || t.Zero || t.PlanID != "" || len(t.PlanIDs)+len(t.ProjectIDs)+len(t.FallbackDays)+len(t.ReportDays)+len(t.Scopes) != 0 {
		return false
	}
	start, e := time.Parse(time.DateOnly, t.Start)
	end, f := time.Parse(time.DateOnly, t.End)
	if e != nil || f != nil || end.Before(start) || !end.Before(when) || start.Before(when.AddDate(0, 0, -749)) || end.Sub(start) > 29*24*time.Hour {
		return false
	}
	if t.Kind == "insights" {
		if len(t.Refs)+len(t.Gaps) != 0 {
			return false
		}
		switch t.Channel {
		case "投放单元", "门店分析", "关键词", "搜索词":
			return true
		}
		return false
	}
	switch t.Channel {
	case "标准投放", "移动端线索获取", "移动端内容加热", "移动端门店投放":
	case "移动端直播投放":
		if len(t.Refs) != 1 {
			return false
		}
	default:
		return false
	}
	_, first := t.Gaps[t.Start]
	_, last := t.Gaps[t.End]
	if t.Kind != "chart" || len(t.Refs) != len(t.Gaps) || len(t.Refs) > 10 || !first || !last {
		return false
	}
	for day, r := range t.Refs {
		amount, present := t.Gaps[day]
		if _, err := time.Parse(time.DateOnly, day); err != nil || day < t.Start || day > t.End || !present || r.Cents < 0 || r.Cents != amount {
			return false
		}
		if amount == 0 && (t.Channel != "标准投放" || (r.Values["展示次数"] <= 0 && r.Values["点击次数"] <= 0 && r.Values["转化数"] <= 0)) {
			return false
		}
		for k, v := range r.Values {
			if v < 0 || k != "展示次数" && k != "点击次数" && k != "转化数" && k != "私信留资数" && k != "短视频图文成交订单数" && k != "直播间成交订单数" && k != "全域成交订单数" {
				return false
			}
		}
	}
	return true
}

func readExtra(ctx context.Context, a Account, t detailTask) (json.RawMessage, string) {
	if a.isAd() || !a.confirmed() {
		return nil, "identity"
	}
	if openReportDocument(ctx, dataPage(a), "分析报表") != nil {
		return nil, "loading"
	}
	js, fn := localInsightsJS, "localInsights"
	args := map[string]any{"channel": t.Channel, "start": t.Start, "end": t.End}
	if t.Kind == "chart" {
		js, fn = localAudienceJS, "localAudience"
		args["chart"] = true
		if t.Channel == "移动端直播投放" {
			args["scope"] = "非直播全域商品购买"
			if _, ok := t.Refs[t.Start].Values["全域成交订单数"]; ok {
				args["scope"] = "直播全域商品购买"
			}
		}
		args["refs"] = t.Refs
		args["gaps"] = t.Gaps
	}
	code := "(async()=>{" + collector + "\n" + js + "\nreturn " + fn + "(" + quote(a.ID) + "," + quote(args) + ")})()"
	var data json.RawMessage
	if evaluate(ctx, code, &data, 140*time.Second) != nil {
		return nil, "loading"
	}
	var v struct {
		Kind, Channel, Account, Error, Platform string
		Verified                                bool
	}
	if json.Unmarshal(data, &v) != nil {
		return nil, "report"
	}
	if v.Error != "" {
		return nil, v.Error
	}
	if !v.Verified || v.Platform != "local" || v.Account != a.ID || v.Channel != t.Channel || v.Kind != t.Kind {
		return nil, "identity"
	}
	return data, ""
}
