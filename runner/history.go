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

// Only a fixed reason code may leave the device. Browser text, account
// labels, URLs and raw exceptions are never included in a diagnostic.
func reportCode(err error) string {
	if err == nil {
		return ""
	}
	for _, rule := range []struct{ match, code string }{
        {"项目列表显示示例","example"},
		{"登录", "identity"}, {"权限", "identity"}, {"账户", "identity"},
		{"转化列重复", "ambiguous"}, {"转化列未加载", "conversion"}, {"缺少唯一的转化数列","conversion"},
        {"缺少唯一的线索留资数", "conversion"}, {"指标值未加载","values"}, {"指标缺失","values"},
        {"未匹配唯一项目","filter"}, {"项目选择","filter"}, {"项目筛选","filter"},
        {"通投项目页", "general"}, {"搜索项目页", "search"},
		{"重复的日期和对象 ID", "pages"}, {"日期", "calendar"}, {"日历", "calendar"},
		{"翻页", "pages"}, {"分页", "pages"}, {"项目 ID 重复", "pages"},
		{"报表金额", "columns"}, {"明细总数", "totals"}, {"项目数量", "loading"}, {"报表页面未打开", "loading"},
		{"翻页期间", "totals"}, {"明细数量", "totals"}, {"明细与合计", "totals"},
		{"转化口径", "columns"}, {"指标", "columns"}, {"缺少广告列", "columns"},
		{"报表缺少", "columns"}, {"超时", "timeout"}, {"中断", "timeout"},
		{"未完整加载", "loading"}, {"未就绪", "loading"},
	} {
		if strings.Contains(err.Error(), rule.match) {
			return rule.code
		}
	}
	return ""
}

func retrySettled(err error) bool {
	switch reportCode(err) {
	case "pages", "totals", "loading", "timeout", "columns", "conversion", "values", "ambiguous":
		return true
	}
	return false
}

func reportProblem(account, kind string, err error) []byte {
	return []byte(quote(map[string]string{"account": account, "failure": kind, "reason": reportCode(err)}))
}

// Only a positive acknowledgement from a history-aware workbench can start
// a backfill. Never send older ranges to legacy servers that assume yesterday.
func syncLocal(ctx context.Context, a Account, today string, preview bool, send deliverReport, read readReport) (status string, failure error) {
    load:=func(current bool,r *reportRange)(json.RawMessage,readTrace,error){
        return readVerified(ctx,current,r,func(c context.Context,p bool)(json.RawMessage,error){
            return read(c,a,today,p,r)
        },waitRetry)
    }
    fail:=func(kind string,err error,tr readTrace){_,_=send(withTrace(reportProblem(a.ID,kind,err),tr))}
    data,tr,err:=load(preview,nil)
	if err != nil {
		fail("report",err,tr)
		return "", err
	}
	receipt, err := send(withTrace(data,tr))
	if err != nil {
		return "", err
	}
	recent := receipt.Status + readNote(tr)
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
		data,tr,err=load(false,r)
		if err != nil {
			fail("history",err,tr)
			return "", fmt.Errorf("%s · 补采 %s 至 %s 中断，下次继续 · %w", recent, r.Start, r.End, err)
		}
		part, e := send(withTrace(data,tr))
		if e != nil {
			return "", fmt.Errorf("%s · 补采 %s 至 %s 未确认，下次继续 · %w", recent, r.Start, r.End, e)
		}
		if err = part.History.validate(today, h.Checked); err != nil {
			return "", err
		}
		h = part.History
		logLine(fmt.Sprintf("本地推 · %s · %s · 已核对 %d / %d 天", a.label(), part.Status, h.Checked, h.Days))
	}
	label := "标准投放未见正消耗"
	if h.First != "" {
		label = "标准投放最早消耗 " + h.First
	}
	if h.Next != nil {
		label += " · 下次继续"
	}
	return fmt.Sprintf("%s · 历史已核对 %d / %d 天 · %s", recent, h.Checked, h.Days, label), nil
}
