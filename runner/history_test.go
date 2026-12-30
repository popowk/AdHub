package main

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
)

func TestReportDiagnostics(t *testing.T) {
	if retrySettled(errors.New("账户日期不符")) || retrySettled(errors.New("请重新登录")) {
		t.Fatal("must stop on identity or date change")
	}
	payload := string(reportProblem("12345", "report", errors.New("缺少广告列 local-only-secret")))
	if strings.Contains(payload, "local-only-secret") || !strings.Contains(payload, "columns") {
		t.Fatal("unfiltered diagnostic")
	}
}

func TestBackfillProtocol(t *testing.T) {
	old := dir
	dir = t.TempDir()
	defer func() { dir = old }()
	const today = "2026-12-29"
	a := Account{ID: "9000000000000011", Name: "测试"}
	pending := historyProgress{From: "2024-12-10", Through: "2026-12-28", Checked: 719, Days: 749, Next: &reportRange{Start: "2024-12-10", End: "2025-01-08"}}
	done := pending
	done.Checked = 749
	done.Next = nil
	done.First = "2026-01-02"
	for _, tc := range []struct {
		mode          string
		reads, writes int
		want          string
	}{
		{"legacy", 1, 1, "更新"}, {"stale", 2, 2, "进度"}, {"date", 1, 1, "进度"}, {"interrupted", 4, 2, "下次继续"},
		{"finished", 1, 1, "749 / 749"}, {"last", 2, 2, "最早消耗 2026-01-02"}, {"moving", 3, 2, "今日预览未通过"}, {"missing", 3, 2, "今日预览未通过"},
	} {
		t.Run(tc.mode, func(t *testing.T) {
			reads, writes := 0, 0
			read := func(_ context.Context, acct Account, day string, preview bool, r *reportRange) (json.RawMessage, error) {
				reads++
				if acct != a || day != today || preview != (reads == 1) {
					t.Fatal("scope")
				}
				if tc.mode == "missing" && reads == 1 {
					return nil, errors.New("明细数量与汇总不符")
				}
				if tc.mode == "moving" && reads == 1 {
					return nil, errors.New("翻页期间汇总有变化")
				}
				if r != nil {
					if *r != *pending.Next || preview || writes != 1 {
						t.Fatal("range")
					}
					if tc.mode == "interrupted" {
						return nil, errors.New("读取中断")
					}
					return json.RawMessage(`{"backfill":true}`), nil
				}
				return json.RawMessage(`{"today":"2026-12-29"}`), nil
			}
			send := func(data []byte) (dailyResult, error) {
				writes++
				if writes > 2 {
					t.Fatal("unexpected retry")
				}
				if writes == 2 && tc.mode == "interrupted" && !strings.Contains(string(data), `"failure":"history"`) {
					t.Fatal("missing failure")
				}
				result := dailyResult{OK: true, Status: "ok", History: &pending}
				switch tc.mode {
				case "legacy":
					result.History = nil
				case "date":
					bad := pending
					bad.Next = &reportRange{Start: "2024-12-09", End: "2024-12-12"}
					result.History = &bad
				case "finished":
					result.History = &done
				case "last", "moving", "missing":
					if writes == 2 {
						result.History = &done
					}
				}
				return result, nil
			}
			msg, e := syncLocal(context.Background(), a, today, true, send, read)
			if e != nil {
				msg = e.Error()
			}
			var partial *pendingHistory
			if errors.As(e, &partial) != (tc.mode == "stale" || tc.mode == "interrupted") {
				t.Fatal("incorrect receipt category", e)
			}
			if !strings.Contains(msg, tc.want) || reads != tc.reads || writes != tc.writes {
				t.Fatal(msg, reads, writes)
			}
		})
	}
}
