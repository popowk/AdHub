package main

import (
	"context"
	"encoding/json"
	"fmt"
	"testing"
	"time"
)

func datedTask() detailTask {
	return detailTask{Kind: "reportFields", Start: "2026-12-01", End: "2026-12-07", Token: "t", FieldItems: []fieldItem{{"2026-12-01", "11111"}, {"2026-12-07", "22222"}}}
}
func TestDatedFieldTaskBoundaries(t *testing.T) {
	const now = "2026-12-11"
	for _, ad := range []bool{false, true} {
		if !datedTask().validFor(ad, now) {
			t.Fatal("allowed window rejected", ad)
		}
		bad := []func(*detailTask){func(x *detailTask) { x.Start = "2026-11-30" }, func(x *detailTask) { x.End = "2026-12-11" }, func(x *detailTask) { x.Start = "2026-12-02" }, func(x *detailTask) { x.Kind = "settings"; x.PlanIDs = []string{"11111"} }, func(x *detailTask) { x.FieldItems[0].Day = "not-a-day" }, func(x *detailTask) { x.FieldItems[0].Plan = "../other" }, func(x *detailTask) { x.FieldItems = append(x.FieldItems, x.FieldItems[0]) }, func(x *detailTask) { x.Search = true }, func(x *detailTask) { x.FieldItems = nil }, func(x *detailTask) {
			for i := 0; i < 63; i++ {
				x.FieldItems = append(x.FieldItems, fieldItem{"2026-12-01", fmt.Sprint(32345 + i)})
			}
		}, func(x *detailTask) { x.Start = "2026-11-30"; x.FieldItems[0].Day = x.Start }}
		for i, fn := range bad {
			x := datedTask()
			fn(&x)
			if x.validFor(ad, now) {
				t.Fatalf("invalid %d allowed, ad=%v", i, ad)
			}
		}
	}
	nowDate, _ := time.Parse(time.DateOnly, now)
	for _, days := range []int{749, 750, 3651, 3652} {
		day := nowDate.AddDate(0, 0, -days).Format(time.DateOnly)
		x := detailTask{Kind: "reportFields", Token: "t", Start: day, End: day, FieldItems: []fieldItem{{day, "11111"}}}
		if x.validFor(false, now) != (days <= 749) || x.validFor(true, now) != (days <= 3651) {
			t.Fatal("bad history boundary", days)
		}
	}
}
func TestDatedFieldReadProof(t *testing.T) {
	x := datedTask()
	const today = "2026-12-11"
	one := reportSetting{"11111", x.Start, map[string]string{"优化目标": "表单"}}
	blank := reportSetting{"22222", x.End, nil}
	for _, a := range []Account{{ID: "44444", Merchant: "55555"}, {ID: "ad:44444", Merchant: "ad:example", Title: "example"}} {
		for _, tc := range []struct {
			verified bool
			input    []reportSetting
			reason   string
			n        int
		}{
			{false, []reportSetting{one}, "report", 0}, {true, nil, "", 0}, {true, []reportSetting{one, one}, "project", 0},
			{true, []reportSetting{one, blank, {"11111", x.End, nil}, {"33333", x.Start, nil}}, "", 2},
		} {
			raw, reason := readDatedFieldsWith(context.Background(), a, today, x, func(ctx context.Context, owner Account, d string, task detailTask) ([]reportSetting, bool) {
				if owner != a || d != today || task.Start != x.Start || task.End != x.End {
					t.Fatal("identity/period changed")
				}
				return tc.input, tc.verified
			})
			if reason != tc.reason {
				t.Fatalf("reason=%q, want %q", reason, tc.reason)
			}
			if reason != "" {
				if len(raw) > 0 {
					t.Fatal("unverified read returned data")
				}
				continue
			}
			var result struct {
				Account, Platform, Kind, Start, End string
				Verified                            bool
				Rows                                []map[string]json.RawMessage
			}
			if json.Unmarshal(raw, &result) != nil || !result.Verified || result.Kind != x.Kind || result.Account != "44444" || result.Start != x.Start || result.End != x.End || result.Rows == nil || len(result.Rows) != tc.n || a.isAd() != (result.Platform == "ad") {
				t.Fatalf("unexpected response: %s", raw)
			}
			if tc.n == 2 && (result.Rows[0]["reportFields"] == nil || result.Rows[1]["reportFields"] != nil) {
				t.Fatal("undisclosed fields conflated with valid dimensions")
			}
		}
	}
	bad := Account{ID: "44444"}
	if _, r := readDatedFieldsWith(context.Background(), bad, today, x, nil); r != "identity" {
		t.Fatal("accepted unverified account")
	}
}
