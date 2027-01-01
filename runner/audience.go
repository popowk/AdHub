package main

import (
	"archive/zip"
	"context"
	_ "embed"
	"encoding/json"
	"encoding/xml"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"
)

//go:embed audience-ad.js
var adAudienceJS string

type audienceRow struct {
	Bucket string           `json:"bucket"`
	Cents  int64            `json:"cents"`
	Values map[string]int64 `json:"values"`
}
type audienceAxis struct {
	Scope string        `json:"scope,omitempty"`
	Key   string        `json:"key"`
	Empty bool          `json:"empty,omitempty"`
	Rows  []audienceRow `json:"rows"`
}
type audienceDay struct {
	Sources map[string]int64 `json:"sources,omitempty"`
	Day     string           `json:"day"`
	Cents   int64            `json:"cents"`
	Empty   bool             `json:"empty,omitempty"`
	Axes    []audienceAxis   `json:"axes"`
}
type audiencePage struct {
	Account, Day, Error, First, Previous string
	Cents                                int64
	Empty                                bool
}

func adAudienceView(ctx context.Context, id, day, mode string) (audiencePage, string) {
	var p audiencePage
	source := "(async()=>{" + collector + "\n" + adAudienceJS + "\nreturn audienceAd(" + quote(id) + "," + quote(day) + "," + quote(mode) + ")})()"
	if evaluate(ctx, source, &p, 48*time.Second) != nil {
		return p, "loading"
	}
	if p.Error != "" {
		return p, p.Error
	}
	if p.Account != id || p.Day != day {
		return p, "identity"
	}
	return p, ""
}

// Exports have no advertiser or date columns. Only parse the raw numeric
// cells of a single bounded worksheet, never formulas, links or cached IDs.
func readAdAudienceAxis(file string) (audienceAxis, error) {
	var a audienceAxis
	bad := errDetailFile
	z, e := zip.OpenReader(file)
	if e != nil {
		return a, bad
	}
	defer z.Close()
	var sheet *zip.File
	for _, f := range z.File {
		if strings.HasPrefix(f.Name, "xl/worksheets/") && strings.HasSuffix(f.Name, ".xml") {
			if sheet != nil || f.Name != "xl/worksheets/sheet1.xml" || f.UncompressedSize64 > 8<<20 {
				return a, bad
			}
			sheet = f
		}
	}
	if sheet == nil {
		return a, bad
	}
	rd, e := sheet.Open()
	if e != nil {
		return a, bad
	}
	defer rd.Close()
	var book struct {
		Rows []struct {
			Cells []sheetCell `xml:"c"`
		} `xml:"sheetData>row"`
	}
	if xml.NewDecoder(io.LimitReader(rd, (8<<20)+1)).Decode(&book) != nil || len(book.Rows) < 2 || len(book.Rows) > 3001 {
		return a, bad
	}
	seen := map[string]bool{}
	for i, r := range book.Rows {
		c := r.Cells
		if len(c) < 8 {
			return a, bad
		}
		for j, v := range c {
			if v.Formula != nil || v.Ref != labelForColumn(j)+strconv.Itoa(i+1) {
				return a, bad
			}
		}
		if i == 0 {
			a.Key = strings.ReplaceAll(c[0].Value, "年龄（细分）", "年龄细分")
			switch a.Key {
			case "年龄", "年龄细分", "性别", "城市", "省份", "平台", "网络", "首选位置":
			default:
				return a, bad
			}
			if c[1].Value != "消耗" || c[2].Value != "展示数" || c[3].Value != "点击数" || c[7].Value != "转化数" {
				return a, bad
			}
			continue
		}
		r := audienceRow{Bucket: strings.TrimSpace(c[0].Value), Values: map[string]int64{}}
		if r.Bucket == "" || seen[r.Bucket] || len(r.Bucket) > 240 || c[0].Type != "str" {
			return a, bad
		}
		seen[r.Bucket] = true
		for j, k := range map[int]string{1: "消耗", 2: "展示次数", 3: "点击次数", 7: "转化数"} {
			v, ok := detailNumber(c[j].Value, j == 1)
			if !ok || c[j].Type != "" && c[j].Type != "n" {
				return a, bad
			}
			if j == 1 {
				r.Cents = v
			} else {
				r.Values[k] = v
			}
		}
		a.Rows = append(a.Rows, r)
	}
	return a, nil
}

func adAudienceDay(ctx context.Context, id, day string, zero bool) (audienceDay, string) {
	result := audienceDay{Day: day, Axes: []audienceAxis{}}
	tmp, e := os.MkdirTemp("", "adhub-audience-")
	if e != nil {
		return result, "report"
	}
	defer os.RemoveAll(tmp)
	if detailDownloads(ctx, tmp) != nil {
		return result, "report"
	}
	defer detailDownloads(ctx, "")
	mode := "download"
	if zero {
		mode = "downloadZero"
	}
	p, reason := adAudienceView(ctx, id, day, mode)
	if reason != "" {
		return result, reason
	}
	result.Cents = p.Cents
	if p.Empty && !zero {
		result.Empty = true
		return result, ""
	}
	end := time.Now().Add(28 * time.Second)
	var entries []os.DirEntry
	for {
		entries, e = os.ReadDir(tmp)
		if e != nil || len(entries) > 16 {
			return result, "report"
		}
		ready := len(entries) == 8
		for _, v := range entries {
			if !strings.HasSuffix(v.Name(), ".xlsx") {
				ready = false
			}
		}
		if ready {
			break
		}
		if time.Now().After(end) {
			return result, "pages"
		}
		select {
		case <-ctx.Done():
			return result, "timeout"
		case <-time.After(130 * time.Millisecond):
		}
	}
	check, reason := adAudienceView(ctx, id, day, "check")
	if reason != "" || check != p {
		return result, "identity"
	}
	keys := map[string]bool{}
	for _, v := range entries {
		info, e := v.Info()
		if e != nil || !info.Mode().IsRegular() || info.Size() > 8<<20 || !strings.HasPrefix(v.Name(), "受众分析_") {
			return result, "report"
		}
		axis, e := readAdAudienceAxis(filepath.Join(tmp, v.Name()))
		if e != nil || keys[axis.Key] {
			return result, "columns"
		}
		var sum int64
		for _, row := range axis.Rows {
			if row.Cents < 0 || row.Cents > result.Cents-sum {
				return result, "totals"
			}
			sum += row.Cents
		}
		if sum != result.Cents {
			return result, "totals"
		}
		keys[axis.Key] = true
		result.Axes = append(result.Axes, axis)
	}
	sort.Slice(result.Axes, func(i, j int) bool { return result.Axes[i].Key < result.Axes[j].Key })
	return result, ""
}

//go:embed audience-local.js
var localAudienceJS string

func hasGap(t detailTask, d string) bool { _, ok := t.Gaps[d]; return ok }
func validAudience(t detailTask, ad bool, today time.Time) bool {
	if t.PlanID != "" || t.Search || len(t.PlanIDs) > 0 || len(t.ProjectIDs) > 0 || len(t.FallbackDays) > 0 || len(t.ReportDays) > 0 ||
		len(t.Gaps) < 1 || len(t.Gaps) > 4 || !hasGap(t, t.Start) || !hasGap(t, t.End) {
		return false
	}
	if ad {
		if t.Channel != "巨量广告" || len(t.Gaps) > 3 {
			return false
		}
	} else {
		switch t.Channel {
		case "标准投放", "移动端门店投放", "移动端直播投放", "移动端线索获取", "移动端内容加热", "门店全域投放", "直播全域投放":
		default:
			return false
		}
	}
	if t.Scopes != nil {
		if ad || len(t.Scopes) != len(t.Gaps) || t.Channel != "移动端直播投放" && t.Channel != "直播全域投放" {
			return false
		}
		for day, group := range t.Scopes {
			if len(group) == 0 || len(group) > 40 || t.Gaps[day] < 1 {
				return false
			}
			var sum int64
			for k, v := range group {
				if t.Channel == "移动端直播投放" {
					if len(group) != 2 || v != 0 || k != "非直播全域商品购买" && k != "直播全域商品购买" {
						return false
					}
				} else {
					if !valid.MatchString(k) || v < 1 || v > t.Gaps[day] {
						return false
					}
					sum += v
				}
			}
			if t.Channel == "直播全域投放" && sum != t.Gaps[day] {
				return false
			}
		}
	}
	for day, cents := range t.Gaps {
		d, e := time.Parse(time.DateOnly, day)
		if e != nil || !d.Before(today) || d.Before(today.AddDate(0, 0, -3651)) || day < t.Start || day > t.End || cents < 0 || (cents == 0) != t.Zero || t.Zero && t.Channel != "标准投放" && !ad || cents > 100000000000 {
			return false
		}
	}
	return true
}

func readAudience(ctx context.Context, a Account, t detailTask) (json.RawMessage, string) {
	if !a.confirmed() {
		return nil, "identity"
	}
	if openReportDocument(ctx, dataPage(a), "受众分析") != nil {
		return nil, "loading"
	}
	id := strings.TrimPrefix(a.ID, "ad:")
	if a.isAd() {
		if _, reason := adAudienceView(ctx, id, t.End, "open"); reason != "" {
			return nil, reason
		}
		var dates []string
		for day := range t.Gaps {
			dates = append(dates, day)
		}
		sort.Sort(sort.Reverse(sort.StringSlice(dates)))
		var days []audienceDay
		for _, day := range dates {
			data, reason := adAudienceDay(ctx, id, day, t.Zero)
			if t.Compact && reason == "calendar" {
				if p, issue := adAudienceView(ctx, id, day, "boundary"); issue == "" && p.First > day && p.Previous != "" {
					return json.RawMessage(quote(map[string]any{"kind": "audience", "platform": "ad", "account": id, "channel": t.Channel, "verified": true,
						"boundary": map[string]string{"day": day, "first": p.First, "previous": p.Previous}})), ""
				}
			}
			if reason != "" {
				return nil, reason
			}
			if !data.Empty && data.Cents != t.Gaps[day] {
				return nil, "totals"
			}
			days = append(days, data)
		}
		return json.RawMessage(quote(map[string]any{"kind": "audience", "platform": "ad", "account": id, "channel": t.Channel, "verified": true, "days": days})), ""
	}
	args := map[string]any{"channel": t.Channel, "gaps": t.Gaps, "scopes": t.Scopes}
	code := "(async()=>{" + collector + "\n" + localAudienceJS + "\nreturn localAudience(" + quote(id) + "," + quote(args) + ")})()"
	var raw json.RawMessage
	if evaluate(ctx, code, &raw, 144*time.Second) != nil {
		return nil, "timeout"
	}
	var out struct {
		Account, Platform, Channel, Kind, Error string
		Verified                                bool
		Days                                    []audienceDay
	}
	if len(raw) > 14<<20 || json.Unmarshal(raw, &out) != nil {
		return nil, "report"
	}
	if out.Error != "" {
		return nil, out.Error
	}
	if !out.Verified || out.Platform != "local" || out.Account != id || out.Channel != t.Channel || out.Kind != "audience" || len(out.Days) != len(t.Gaps) {
		return nil, "identity"
	}
	for _, d := range out.Days {
		if t.Scopes != nil {
			want := t.Scopes[d.Day]
			if len(want) == 0 || len(d.Sources) != len(want) || !d.Empty && d.Cents != t.Gaps[d.Day] || d.Empty && (d.Cents != 0 || len(d.Axes) != 0) {
				return nil, "totals"
			}
			var sum int64
			for scope, amount := range d.Sources {
				v, ok := want[scope]
				if !ok || amount < 0 || amount > d.Cents || !d.Empty && v > 0 && v != amount {
					return nil, "totals"
				}
				sum += amount
			}
			if sum != d.Cents {
				return nil, "totals"
			}
			for _, axis := range d.Axes {
				if d.Sources[axis.Scope] <= 0 {
					return nil, "filter"
				}
			}
		}
		// A local channel's audience can cover just part of the spend.
		// The server checks it against the plan report on two separate reads.
		if !hasGap(t, d.Day) || !d.Empty && (d.Cents < 0 || !t.Zero && d.Cents == 0 || d.Cents > t.Gaps[d.Day] || t.Channel == "标准投放" && d.Cents != t.Gaps[d.Day]) {
			return nil, "totals"
		}
	}
	if t.Compact {
		return compactAudience(id, t.Channel, out.Days), ""
	}
	return raw, ""
}

// Keep each local metric label once per axis. Null means no measurement,
// while a numeric zero is an observed value. Never abbreviate bucket names.
func compactAudience(id, channel string, days []audienceDay) json.RawMessage {
	out := make([]any, 0, len(days))
	for _, v := range days {
		axes := make([]any, 0, len(v.Axes))
		for _, a := range v.Axes {
			if a.Empty {
				axes = append(axes, a)
				continue
			}
			exists := map[string]bool{}
			var fields []string
			for _, r := range a.Rows {
				for k := range r.Values {
					if !exists[k] {
						fields = append(fields, k)
						exists[k] = true
					}
				}
			}
			if fields == nil {
				fields = []string{}
			}
			sort.Strings(fields)
			rows := make([][]any, 0, len(a.Rows))
			for _, r := range a.Rows {
				line := make([]any, 2+len(fields))
				line[0], line[1] = r.Bucket, r.Cents
				for j, k := range fields {
					if n, ok := r.Values[k]; ok {
						line[j+2] = n
					}
				}
				rows = append(rows, line)
			}
			part := map[string]any{"key": a.Key, "fields": fields, "rows": rows}
			if a.Scope != "" {
				part["scope"] = a.Scope
			}
			axes = append(axes, part)
		}
		day := map[string]any{"day": v.Day, "empty": v.Empty, "cents": v.Cents, "axes": axes}
		if v.Sources != nil {
			day["sources"] = v.Sources
		}
		out = append(out, day)
	}
	return json.RawMessage(quote(map[string]any{"kind": "audience", "platform": "local", "account": id, "channel": channel, "verified": true, "days": out}))
}
