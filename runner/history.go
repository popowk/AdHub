package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
)

type reportRange struct {
	Start string `json:"start"`
	End   string `json:"end"`
}
type historyProgress struct {
	From, Through, First string
	Days, Checked        int
	Next                 *reportRange
}

func (h *historyProgress) validate(today string, previous int) error {
	if h == nil {
		return errors.New("近期已提交，请将网页工作台更新至 0.6.9 或更高版本以启用历史补采")
	}
	d, err := time.Parse(time.DateOnly, today)
	invalid := errors.New("工作台历史进度或日期异常，已停止补采")
	if err != nil || h.Days != 749 || h.Checked <= previous || h.Checked > h.Days ||
		h.From != d.AddDate(0, 0, -h.Days).Format(time.DateOnly) || h.Through != d.AddDate(0, 0, -1).Format(time.DateOnly) ||
		(h.Next == nil) != (h.Checked == h.Days) {
		return invalid
	}
	if r := h.Next; r != nil {
		s, e1 := time.Parse(time.DateOnly, r.Start)
		e, e2 := time.Parse(time.DateOnly, r.End)
		if e1 != nil || e2 != nil || s.After(e) || e.Sub(s) > 29*24*time.Hour || r.Start < h.From || r.End > h.Through {
			return invalid
		}
	}
	return nil
}

type readReport func(context.Context, Account, string, bool, *reportRange) (json.RawMessage, error)
type deliverReport func([]byte) (dailyResult, error)

// Once a batch is acknowledged the account may still have a history gap.
// Keep this distinct from a failure to deliver any recent data.
type pendingHistory struct{ message string }

func (p *pendingHistory) Error() string { return p.message }

// Only a positive acknowledgement from a history-aware workbench can start
// a backfill. Never send older ranges to legacy servers that assume yesterday.
func syncLocal(ctx context.Context, a Account, today string, preview bool, send deliverReport, read readReport) (status string, failure error) {
	fail := func(kind string) { _, _ = send([]byte(quote(map[string]string{"account": a.ID, "failure": kind}))) }
	data, err := read(ctx, a, today, preview, nil)
	note := ""
	if preview && err != nil && (strings.Contains(err.Error(), "汇总有变化") || strings.Contains(err.Error(), "翻页时变化")) {
		// Today's counters can move while paging. Never lose yesterday to a preview.
		note = " · 今日预览有波动，已仅整理已结束日期"
		data, err = read(ctx, a, today, false, nil)
	}
	if err != nil {
		fail("report")
		return "", err
	}
	receipt, err := send(data)
	if err != nil {
		return "", err
	}
	recent := receipt.Status + note
	h := receipt.History
	if err = h.validate(today, 0); err != nil {
		return "", err
	}
	defer func() {
		if failure != nil {
			failure = &pendingHistory{fmt.Sprintf("%s · 已核对 %d / %d 天", failure.Error(), h.Checked, h.Days)}
		} else if h.Next != nil {
			failure = &pendingHistory{status}
		}
	}()
	deadline := time.Now().Add(4 * time.Minute)
	for i := 0; h.Next != nil && i < 26 && time.Now().Before(deadline); i++ {
		if ctx.Err() != nil {
			return "", errors.New("历史补采已中断，下次继续")
		}
		r := h.Next
		data, err = read(ctx, a, today, false, r)
		if err != nil {
			fail("history")
			return "", fmt.Errorf("%s · 补采 %s 至 %s 中断，下次继续 · %w", recent, r.Start, r.End, err)
		}
		part, e := send(data)
		if e != nil {
			return "", fmt.Errorf("%s · 补采 %s 至 %s 未确认，下次继续 · %w", recent, r.Start, r.End, e)
		}
		if err = part.History.validate(today, h.Checked); err != nil {
			return "", err
		}
		h = part.History
		logLine(fmt.Sprintf("本地推 · %s · %s · 已核对 %d / %d 天", a.label(), part.Status, h.Checked, h.Days))
	}
	label := "未见正消耗"
	if h.First != "" {
		label = "最早消耗 " + h.First
	}
	if h.Next != nil {
		label += " · 下次继续"
	}
	return fmt.Sprintf("%s · 历史已核对 %d / %d 天 · %s", recent, h.Checked, h.Days, label), nil
}
