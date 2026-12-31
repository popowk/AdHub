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
	if t.PlanID != "" || len(t.PlanIDs) < 1 || len(t.PlanIDs) > 8 {
		return false
	}
	seen := map[string]bool{}
	for _, id := range t.PlanIDs {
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
	if primary {
		return ads + "cdp_promotion/promote-manage/project?isOC=1&from=%2Fcdp_promotion%2Fpromote-manage%2Fproject&advid=" + id
	}
	return ads + "cdp_promotion/promote-manage/project?advid=" + id + "&from=%2Flamp%2Fpc%2Fhome"
}

type settingsPage func(context.Context, Account, bool, []string, *reportRange, map[string]string) ([]configuration, bool)

func querySettings(ctx context.Context, a Account, primary bool, ids []string, period *reportRange, issues map[string]string) ([]configuration, bool) {
	dest := managementPage(a, primary)
	if dest == "" || openReportDocument(ctx, dest, "投放设置") != nil {
		return nil, false
	}
	id := strings.TrimPrefix(a.ID, "ad:")
	args := []string{quote(id), quote(ids), quote(primary), quote(a.isAd()), quote(period)}
	code := "(async()=>{" + collector + "\n" + settingScript + "\nconst issues={};const rows=await readSettings(" + strings.Join(args, ",") + ",issues);return {rows,issues}})()"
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
