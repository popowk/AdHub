package main

import (
	"archive/zip"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestAudienceTicketScope(t *testing.T) {
	today := "2027-01-01"
	d := "2025-03-28"
	task := detailTask{Kind: "audience", Channel: "移动端直播投放", Token: "test", Start: d, End: d, Gaps: map[string]int64{d: 1}}
	if !task.validFor(false, today) || task.validFor(true, today) {
		t.Fatal("cross-platform")
	}
	task.Channel = "巨量广告"
	if !task.validFor(true, today) || task.validFor(false, today) {
		t.Fatal("ad scope")
	}
	for _, f := range []func(*detailTask){
		func(v *detailTask) { v.Gaps = nil },
		func(v *detailTask) { v.Start = "2024-01-01" },
		func(v *detailTask) { v.Gaps = map[string]int64{d: 0} },
		func(v *detailTask) { v.End = today },
		func(v *detailTask) { v.Channel = "未知渠道" },
		func(v *detailTask) { v.PlanID = "12345" },
	} {
		v := task
		f(&v)
		if v.validFor(true, today) {
			t.Fatal("invalid audience task")
		}
	}
}

func TestRawAudienceSheet(t *testing.T) {
	var b strings.Builder
	b.WriteString("<worksheet><sheetData>")
	for i, line := range [][]string{{"性别", "消耗", "展示数", "点击数", "千次", "单价", "点击率", "转化数"}, {"其他", "3.14", "12", "3", "0", "0", "0", "1"}} {
		b.WriteString("<row>")
		for j, v := range line {
			attr := ""
			if j == 0 || i == 0 {
				attr = " t=\"str\""
			}
			fmt.Fprintf(&b, "<c r=\"%s%d\"%s><v>%s</v></c>", labelForColumn(j), i+1, attr, v)
		}
		b.WriteString("</row>")
	}
	b.WriteString("</sheetData></worksheet>")
	check := func(src string) (audienceAxis, error) {
		f, e := os.Create(filepath.Join(t.TempDir(), "report.xlsx"))
		if e != nil {
			t.Fatal(e)
		}
		z := zip.NewWriter(f)
		w, e := z.Create("xl/worksheets/sheet1.xml")
		if e != nil {
			t.Fatal(e)
		}
		if _, e = w.Write([]byte(src)); e != nil {
			t.Fatal(e)
		}
		if z.Close() != nil || f.Close() != nil {
			t.Fatal("close")
		}
		return readAdAudienceAxis(f.Name())
	}
	a, e := check(b.String())
	if e != nil || a.Key != "性别" || len(a.Rows) != 1 || a.Rows[0].Cents != 314 || a.Rows[0].Values["转化数"] != 1 {
		t.Fatalf("bad sheet %v", e)
	}
	zero, err := check(strings.Replace(b.String(), "3.14", "0.00", 1))
	if err != nil || len(zero.Rows) != 1 || zero.Rows[0].Cents != 0 || zero.Rows[0].Values["展示次数"] != 12 {
		t.Fatal("lost export activity on a zero spend day")
	}
	for _, k := range [][2]string{{"性别", "名称"}, {"3.14", "3.149"}, {"<v>12", "<f>6+6</f><v>12"}, {"转化数", "点击数"}} {
		if _, e := check(strings.Replace(b.String(), k[0], k[1], 1)); e == nil {
			t.Fatal("accepted invalid sheet")
		}
	}
}

func TestCompactAudienceRows(t *testing.T) {
	d := audienceDay{Day: "2025-07-01", Cents: 8, Axes: []audienceAxis{
		{Key: "性别", Rows: []audienceRow{{Bucket: "A", Cents: 3, Values: map[string]int64{"转化数": 0}}, {Bucket: "B", Cents: 5, Values: map[string]int64{}}}},
		{Key: "区县", Empty: true, Rows: []audienceRow{}},
	}}
	data := string(compactAudience("123456", "标准投放", []audienceDay{d}))
	if !strings.Contains(data, `"fields":["转化数"]`) || !strings.Contains(data, `"rows":[["A",3,0],["B",5,null]]`) || !strings.Contains(data, `"empty":true`) {
		t.Fatal(data)
	}
}

func TestLiveReportScopes(t *testing.T) {
	day, today := "2026-01-04", "2027-01-01"
	q := detailTask{Kind: "audience", Token: "x", Start: day, End: day, Channel: "直播全域投放", Gaps: map[string]int64{day: 39}}
	set := func(m map[string]int64) bool {
		q.Scopes = map[string]map[string]int64{day: m}
		return q.validFor(false, today)
	}
	if !set(map[string]int64{"34567": 1, "45678": 38}) || set(map[string]int64{"34567": 39, "45678": 1}) ||
		set(map[string]int64{"name": 39}) || set(map[string]int64{}) || set(map[string]int64{"34567": 39, "45678": 0}) {
		t.Fatal("wrong author totals")
	}
	q.Channel = "移动端直播投放"
	if !set(map[string]int64{"直播全域商品购买": 0, "非直播全域商品购买": 0}) || set(map[string]int64{"直播全域商品购买": 0}) ||
		set(map[string]int64{"直播全域商品购买": 1, "非直播全域商品购买": 0}) {
		t.Fatal("targets")
	}
	q.Channel = "标准投放"
	if set(map[string]int64{"34567": 39}) {
		t.Fatal("wrong channel")
	}
	d := audienceDay{Day: day, Cents: 39, Sources: map[string]int64{"34567": 39}, Axes: []audienceAxis{
		{Key: "城市", Scope: "34567", Rows: []audienceRow{{Bucket: "A", Cents: 39, Values: map[string]int64{"全域成交订单数": 0}}}},
		{Key: "网络", Scope: "34567", Rows: []audienceRow{}, Empty: true},
	}}
	raw := string(compactAudience("123456", "直播全域投放", []audienceDay{d}))
	if strings.Count(raw, `"scope":"34567"`) != 2 || !strings.Contains(raw, `"sources":{"34567":39}`) {
		t.Fatal("missing scope")
	}
}

func TestExtraScopes(t *testing.T) {
	d, now := "2026-12-30", "2027-01-01"
	r := detailTask{Kind: "audience", Start: d, End: d, Token: "r", Gaps: map[string]int64{d: 0}, Channel: "标准投放", Zero: true}
	if !r.validFor(false, now) || r.validFor(true, now) {
		t.Fatal("zero")
	}
	r.Channel = "巨量广告"
	if !r.validFor(true, now) {
		t.Fatal("ad zero")
	}
	r.Channel = "移动端线索获取"
	if r.validFor(false, now) {
		t.Fatal("misplaced zero")
	}
	for _, ch := range []string{"投放单元", "门店分析", "关键词", "搜索词"} {
		a := detailTask{Kind: "insights", Start: d, End: d, Channel: ch, Token: "x"}
		if !a.validFor(false, now) || a.validFor(true, now) {
			t.Fatal(ch)
		}
		a.Start = "2026-11-30"
		if a.validFor(false, now) {
			t.Fatal("long report")
		}
	}
	a := detailTask{Kind: "chart", Channel: "标准投放", Start: d, End: d, Token: "x", Refs: map[string]audienceRow{d: {Cents: 9}}, Gaps: map[string]int64{d: 9}}
	if !a.validFor(false, now) || a.validFor(true, now) {
		t.Fatal("chart")
	}
	a.Gaps[d] = 10
	if a.validFor(false, now) {
		t.Fatal("mismatch")
	}
}

func TestZeroSpendChartTicket(t *testing.T) {
	const d = "2026-11-02"
	task := detailTask{Kind: "chart", Start: d, End: d, Channel: "标准投放", Token: "test",
		Gaps: map[string]int64{d: 0}, Refs: map[string]audienceRow{d: {Values: map[string]int64{"展示次数": 7}}}}
	valid := func() bool { return task.validFor(false, "2026-11-04") }
	if !valid() || task.validFor(true, "2026-11-04") {
		t.Fatal("chart scope")
	}
	task.Channel = "移动端线索获取"
	if valid() {
		t.Fatal("unverified channel")
	}
	task.Channel = "标准投放"
	task.Refs[d].Values["展示次数"] = 0
	if valid() {
		t.Fatal("inactive day")
	}
	task.Refs[d].Values["点击次数"] = 1
	task.Gaps = map[string]int64{"2026-11-01": 0}
	if valid() {
		t.Fatal("missing date accepted as zero")
	}
}
