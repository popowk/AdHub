package main

import (
	"context"
	"encoding/json"
	cdpbrowser "github.com/chromedp/cdproto/browser"
	"github.com/chromedp/cdproto/cdp"
	"github.com/chromedp/chromedp"
	"os"
	"path/filepath"
	"strings"
	"time"
)

func detailDownloads(ctx context.Context, dir string) error {
	return chromedp.Run(ctx, chromedp.ActionFunc(func(x context.Context) error {
		mode := cdpbrowser.SetDownloadBehavior(cdpbrowser.SetDownloadBehaviorBehaviorDefault)
		if dir != "" {
			mode = cdpbrowser.SetDownloadBehavior(cdpbrowser.SetDownloadBehaviorBehaviorAllow).WithDownloadPath(dir)
		}
		return mode.Do(cdp.WithExecutor(x, chromedp.FromContext(x).Browser))
	}))
}

// This runs under the existing exclusive job and login locks, only in
// the dedicated hidden browser. Never scan the user's Downloads folder.
func downloadDetailSheet(ctx context.Context, id, today string, t detailTask, kind string) (detailSheet, string) {
	var m detailSheet
	tmp, e := os.MkdirTemp("", "adhub-report-")
	if e != nil {
		return m, "report"
	}
	defer os.RemoveAll(tmp)
	if detailDownloads(ctx, tmp) != nil {
		return m, "report"
	}
	defer detailDownloads(ctx, "")
	q := map[string]string{"mode": t.Kind, "start": t.Start, "end": t.End, "exportKind": kind}
	code := "(async()=>{" + collector + "\nreturn collect(" + quote(id) + "," + quote(today) + ",false,null," + quote(q) + ")})()"
	if evaluate(ctx, code, &m, 75*time.Second) != nil {
		return m, "timeout"
	}
	if m.Error != "" {
		return m, detailProblem(m.Error)
	}
	if m.Account != id || m.Kind != kind || m.Start != t.Start || m.End != t.End {
		return m, "identity"
	}
	timeout, done := context.WithTimeout(ctx, 12*time.Second)
	defer done()
	for {
		files, e := os.ReadDir(tmp)
		if e != nil || len(files) > 1 {
			return m, "report"
		}
		if len(files) == 1 && strings.EqualFold(filepath.Ext(files[0].Name()), ".xlsx") {
			info, e := files[0].Info()
			if e != nil || !info.Mode().IsRegular() || info.Size() > 16<<20 {
				return m, "report"
			}
			m.Rows, e = readDetailSheet(filepath.Join(tmp, files[0].Name()), m)
			if e != nil {
				return m, "pages"
			}
			return m, ""
		}
		select {
		case <-time.After(160 * time.Millisecond):
		case <-timeout.Done():
			return m, "timeout"
		}
	}
}

// Independent video dailies are the only allowed basis for missing materials.
// Check the entire split file first, then retain only the requested plans.
func exportPayload(t detailTask, id string, sheet, basis detailSheet) (json.RawMessage, string) {
	matches := func(s detailSheet, kind string) bool {
		return s.Account == id && s.Kind == kind && s.Start == t.Start && s.End == t.End && len(s.Rows) == s.Count && s.Count > 0
	}
	report := map[string]any{"account": id, "start": t.Start, "end": t.End, "kind": t.Kind, "planId": t.PlanID, "metric": sheet.Metric, "verified": true}
	if t.Kind == "hours" {
		if !matches(sheet, "hours") {
			return nil, "identity"
		}
		report["rows"] = sheet.Rows
	} else {
		if t.Kind != "pairs" || !matches(sheet, "joined") || !matches(basis, "video") || basis.Metric != sheet.Metric {
			return nil, "identity"
		}
		wanted := map[string]bool{}
		if t.PlanID != "" {
			wanted[t.PlanID] = true
		} else {
			for _, p := range t.ProjectIDs {
				wanted[p] = true
			}
			report["dimension"] = "项目ID"
		}
		daily := map[string]detailLine{}
		for _, r := range basis.Rows {
			daily[r.Day+"/"+r.ObjectID] = r
		}
		counts := map[string]int64{}
		var rows []detailLine
		for _, r := range sheet.Rows {
			key := r.Day + "/" + r.MaterialID
			b, ok := daily[key]
			if !ok {
				return nil, "daily"
			}
			b.Cents -= r.Cents
			b.Clicks -= r.Clicks
			b.Impressions -= r.Impressions
			b.Conversions -= r.Conversions
			counts[key]++
			daily[key] = b
			if wanted[r.PlanID] {
				rows = append(rows, r)
			}
		}
		for key, n := range counts {
			b := daily[key]
			if b.Cents < -(n+1)/2 || b.Impressions < 0 || b.Clicks < 0 || b.Conversions < 0 {
				return nil, "totals"
			}
		}
		if len(rows) == 0 {
			return nil, "empty"
		}
		report["rows"] = rows
		report["videos"] = basis.Rows
	}
	raw, e := json.Marshal(report)
	if e != nil || len(raw) > 15<<20 {
		return nil, "report"
	}
	return raw, ""
}

func readLocalExport(ctx context.Context, a Account, today string, t detailTask) (json.RawMessage, string) {
	if !a.confirmed() || a.isAd() || !valid.MatchString(a.ID) || !t.validFor(false, today) || (t.Kind != "hours" && t.Kind != "pairs") {
		return nil, "identity"
	}
	if openReportDocument(ctx, dataPage(a), "本地推报表") != nil {
		return nil, "loading"
	}
	var basis detailSheet
	var problem string
	kind := "hours"
	if t.Kind == "pairs" {
		basis, problem = downloadDetailSheet(ctx, a.ID, today, t, "video")
		if problem != "" {
			return nil, problem
		}
		kind = "joined"
	}
	sheet, problem := downloadDetailSheet(ctx, a.ID, today, t, kind)
	if problem != "" {
		return nil, problem
	}
	return exportPayload(t, a.ID, sheet, basis)
}
