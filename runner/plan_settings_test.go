package main

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestDetailProjectIDs(t *testing.T) {
	task := detailTask{Kind:"pairs", Start:"2026-03-01", End:"2026-03-07", ProjectIDs:[]string{"12345","12346"}}
	today := "2026-03-08"
	if !task.validRange(false,today) || task.validRange(true,today) { t.Fatal("wrong platform") }
	for _, invalid := range []func(*detailTask){
		func(x *detailTask){ x.PlanID="12345" },
		func(x *detailTask){ x.PlanIDs=[]string{"12345"} },
		func(x *detailTask){ x.ProjectIDs=[]string{"12345","12345"} },
		func(x *detailTask){ x.ProjectIDs=[]string{"invalid"} },
		func(x *detailTask){ x.ProjectIDs=[]string{"10000","10001","10002","10003","10004","10005","10006","10007","10008"} },
		func(x *detailTask){ x.Kind="hours" },
		func(x *detailTask){ x.Start="2026-02-28" },
	} {
		x:=task
		invalid(&x)
		if x.validRange(false,today) { t.Fatal(x) }
	}
}
func TestReportFieldsMatchDayAndPlan(t *testing.T) {
	task:=detailTask{Start:"2026-03-01",End:"2026-03-12",PlanIDs:[]string{"12345","12346"},ReportDays:map[string]string{
		"12345":"2026-03-12","12346":"2026-03-12","99999":"2026-03-12"}}
	fields:=map[string]string{"营销场景":"线索"}
	rows:=[]reportSetting{{"12345","2026-03-01",fields},{"12346","2026-03-12",fields},{"99999","2026-03-12",fields},{"12345","2026-03-12",fields}}
	found:=matchingFields(task,rows,[]configuration{{"12346",map[string]string{"出价":"5"}}})
	if len(found)!=1||found[0].ObjectID!="12345"||found[0].Day!=task.End{t.Fatal(found)}
}
func TestLocalManagementEditions(t *testing.T) {
	a:=Account{ID:"12345"}
	for _,primary:=range []bool{true,false}{
		value:="0"
		if primary{value="1"}
		if got:=managementPage(a,primary);!strings.Contains(got,"?isOC="+value+"&")||!strings.HasSuffix(got,"&advid=12345"){t.Fatal(got)}
	}
	v:=detailTask{Kind:"settings",Start:"2026-06-01",End:"2026-06-02",PlanIDs:[]string{"12345"},Search:true,Token:"x"}
	if !v.validFor(false,"2026-06-03")||v.validFor(true,"2026-06-03"){t.Fatal(v)}
	r:=reportReceipt{Total:3,Finished:3,SettingsOnly:2,Partial:1}
	if !strings.Contains(r.summary(),"仅设置待补或刷新 2 户")||!strings.Contains(r.summary(),"失败 0 户"){t.Fatal(r.summary())}
}
func TestPlanSettingsQueue(t *testing.T) {
	const one, two = "900000000000000001", "900000000000000002"
	a := Account{ID: "ad:12345", Title: "测试", Merchant: "ad:测试"}
	var task detailTask
	if err := json.Unmarshal([]byte(`{"kind":"settings","start":"2025-01-02","end":"2025-01-05","token":"token","planIds":["900000000000000001","900000000000000002"]}`), &task); err != nil {
		t.Fatal(err)
	}
	for _, ad := range []bool{true, false} {
		if !task.validFor(ad, "2026-12-30") {
			t.Fatal(task)
		}
	}
	invalid := task
	invalid.PlanIDs = []string{one, one}
	if invalid.validFor(true, "2026-12-30") {
		t.Fatal("duplicate")
	}
	invalid.PlanIDs = []string{"12345&account=12346"}
	if invalid.validFor(false, "2026-12-30") {
		t.Fatal("invalid plan")
	}
	calls := 0
	raw, reason := collectSettings(context.Background(), a, task, func(_ context.Context, acct Account, primary bool, ids []string, period *reportRange, issues map[string]string) ([]configuration, bool) {
		calls++
		if acct != a || primary != (calls%2 == 1) {
			t.Fatal("wrong campaign view")
		}
		if calls == 1 {
			return []configuration{{one, map[string]string{"出价": "5 元"}}}, true
		}
		if len(ids) != 1 || ids[0] != two {
			t.Fatal("repeated verified ID", ids)
		}
		if calls == 4 {
			if period == nil || period.Start != task.Start || period.End != task.End {
				t.Fatal(period)
			}
			return []configuration{{two, map[string]string{"优化目标": "转化"}}}, true
		}
		return nil, true
	})
	var report struct {
		Account, Platform string
		Rows              []configuration
	}
	if reason != "" || json.Unmarshal(raw, &report) != nil || len(report.Rows) != 2 || report.Account != "12345" || report.Platform != "ad" || calls != 4 {
		t.Fatal(reason, report, calls)
	}
	if _, reason := collectSettings(context.Background(), a, task, func(context.Context, Account, bool, []string, *reportRange, map[string]string) ([]configuration, bool) {
		return []configuration{{"12345678", map[string]string{"出价": "99"}}}, true
	}); reason != "project" {
		t.Fatal("out of scope", reason)
	}
}
func TestUnsavedAccountsStaySeparate(t *testing.T) {
	p := strings.Repeat("b", 32)
	original := Account{ID: "12345", Merchant: "45678", Active: true}
	cfg := Config{Catalog: []Account{original}, Profiles: []Profile{{Name: "默认"}, {Name: "另一登录", ID: p}}}
	draft := cfg
	draft.compareSaved(cfg)
	if draft.unsaved || len(draft.newAccounts) > 0 {
		t.Fatal("unchanged config")
	}
	draft.replaceProfile(cfg.Profiles[1], []Account{{ID: "12345", Merchant: "45678"}, {ID: "98765", Merchant: "45679"}})
	draft.compareSaved(cfg)
	if len(draft.newAccounts) != 2 || !draft.newAccounts[p+":98765"] || !draft.unsaved {
		t.Fatal("new account tracking")
	}
	if len(accounts(draft.Catalog, p, true)) != 0 || len(cfg.Catalog) != 1 || !cfg.Catalog[0].Active {
		t.Fatal("silent selection")
	}
	draft.compareSaved(cfg)
	if !draft.unsaved {
		t.Fatal("lost warning after redraw")
	}
}

func TestViewScopeAndRecover(t *testing.T) {
	workerFixtures(t)
	id := strings.Repeat("d", 32)
	p := Profile{ID: id, Name: "测试"}
	a := Account{ID: "ad:12345", Profile: id, Title: "测试", Merchant: "ad:测试"}
	b := Account{ID: "12345", Merchant: "45678", Active: true}
	cfg := Config{Profiles: []Profile{{Name: "默认"}}, Catalog: []Account{b, a}}
	for _, v := range []string{id, strings.Repeat("c", 31), "other"} {
		if e := os.MkdirAll(filepath.Join(dir, "Profiles", v, "Default"), 0700); e != nil {
			t.Fatal(e)
		}
	}
	if got := cfg.recoverable(); len(got) != 1 || got[0].ID != id {
		t.Fatal(got)
	}
	cfg.Profiles = append(cfg.Profiles, p)
	if len(cfg.recoverable()) != 0 {
		t.Fatal("already enrolled")
	}
	if _, err := cfg.viewTarget(p, b.key()); err == nil {
		t.Fatal("cross login")
	}
	if _, err := cfg.viewTarget(p, "https://example.org"); err == nil {
		t.Fatal("untrusted url")
	}
	target, e := cfg.viewTarget(p, a.key())
	if e != nil || target != a || a.Active || !matchesProduct(dataPage(a), "ad", "12345") || !matchesProduct(dataPage(b), "local", "12345") {
		t.Fatal("wrong account target")
	}
	if dataPage(Account{ID: "12345"}) != "" {
		t.Fatal("unconfirmed")
	}
	if e := workEntry("12345", a.ID, false); e.kind != "ad" || e.id != "12345" {
		t.Fatal("wrong product", e)
	}
	if e := workEntry("12345", "98765", true); e.kind != "local" || e.id != "98765" || !e.assigned {
		t.Fatal("wrong assigned entry", e)
	}
}
