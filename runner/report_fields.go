package main

import (
	"context"
	"encoding/json"
	"time"
)

type fieldItem struct {
	Day  string `json:"day"`
	Plan string `json:"plan"`
}

// Only the new workbench sends this optional task; no management search,
// edits or current settings are involved in a dated dimension read.
func (t detailTask) validDatedFields(ad bool, today time.Time) bool {
	if t.Kind != "reportFields" || t.Start > t.End || t.LocalFinance || t.Search || t.LiveMedia || t.Compact || t.Zero || t.Channel != "" || t.PlanID != "" ||
		len(t.Gaps)+len(t.Refs)+len(t.ReportDays)+len(t.Scopes)+len(t.FallbackDays)+len(t.PlanIDs)+len(t.ProjectIDs) != 0 ||
		len(t.FieldItems) == 0 || len(t.FieldItems) > 64 {
		return false
	}
	first, err := time.Parse(time.DateOnly, t.Start)
	last, err2 := time.Parse(time.DateOnly, t.End)
	limit := -749
	if ad {
		limit = -3651
	}
	if err != nil || err2 != nil || first.Before(today.AddDate(0, 0, limit)) || !last.Before(today) || last.Sub(first) > 6*24*time.Hour {
		return false
	}
	seen := make(map[fieldItem]bool)
	hasFirst, hasLast := false, false
	for _, item := range t.FieldItems {
		_, err := time.Parse(time.DateOnly, item.Day)
		if err != nil || item.Day < t.Start || item.Day > t.End || !valid.MatchString(item.Plan) || seen[item] {
			return false
		}
		seen[item] = true
		hasFirst = hasFirst || item.Day == t.Start
		hasLast = hasLast || item.Day == t.End
	}
	return hasFirst && hasLast
}

func selectDatedFields(t detailTask, source []reportSetting) ([]reportSetting, bool) {
	wanted := make(map[fieldItem]bool, len(t.FieldItems))
	for _, item := range t.FieldItems {
		wanted[item] = true
	}
	seen := make(map[fieldItem]bool)
	rows := []reportSetting{}
	for _, row := range source {
		key := fieldItem{Day: row.Day, Plan: row.ObjectID}
		if !wanted[key] {
			continue
		}
		if seen[key] {
			return nil, false
		}
		seen[key] = true
		rows = append(rows, row)
	}
	return rows, true
}

func readDatedFields(parent context.Context, a Account, today string, t detailTask) (json.RawMessage, string) {
	return readDatedFieldsWith(parent, a, today, t, projectFields)
}

func readDatedFieldsWith(parent context.Context, a Account, today string, t detailTask, load func(context.Context, Account, string, detailTask) ([]reportSetting, bool)) (json.RawMessage, string) {
	if !a.confirmed() {
		return nil, "identity"
	}
	if !t.validRange(a.isAd(), today) {
		return nil, "project"
	}
	ctx, cancel := context.WithTimeout(parent, 90*time.Second)
	defer cancel()
	source, verified := load(ctx, a, today, t)
	if !verified {
		return nil, "report"
	}
	rows, ok := selectDatedFields(t, source)
	if !ok {
		return nil, "project"
	}
	platform, id := "local", a.ID
	if a.isAd() {
		platform, id = "ad", a.ID[3:]
	}
	return json.RawMessage(quote(map[string]any{"account": id, "platform": platform, "kind": t.Kind, "start": t.Start, "end": t.End, "verified": true, "rows": rows})), ""
}
