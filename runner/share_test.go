package main

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
)

func TestLoginNotesOptIn(t *testing.T) {
	other := strings.Repeat("d", 32)
	cfg := Config{Profiles: []Profile{{Name: "本机", Remark: "主账号"}, {ID: other, Name: "本地昵称"}}, Catalog: []Account{
		{ID: "12345", Active: true, Remark: "广告备注"},
		{ID: "12346", Active: true}, {ID: "12347"},
		{ID: "ad:12345", Profile: other, Active: true},
	}}
	var rows []map[string]string
	send := func(_ context.Context, id string, data []byte) bool {
		var row map[string]string
		if json.Unmarshal(data, &row) != nil || len(row) != 3 || row["account"] != id || id == "12347" ||
			!profileID.MatchString(row["loginId"]) || strings.Contains(string(data), other) || strings.Contains(string(data), "广告备注") {
			t.Fatal("unexpected field or scope")
		}
		rows = append(rows, row)
		return id != "12345"
	}
	if cfg.prepareSharing() != nil || cfg.shareLoginNotes(send) != 0 || len(rows) != 0 || cfg.Profiles[0].ShareID != "" {
		t.Fatal("sharing must be opt-in")
	}
	cfg.ShareLogins = true
	if cfg.prepareSharing() != nil || cfg.shareLoginNotes(send) != 1 || len(rows) != 3 ||
		rows[0]["remark"] != "主账号" || rows[2]["remark"] != "登录账号 2" ||
		rows[0]["loginId"] != rows[1]["loginId"] || rows[0]["loginId"] == rows[2]["loginId"] {
		t.Fatal("profile mapping")
	}
	if cfg.prepareSharing() != nil || cfg.shareLoginNotes(send) != 1 || rows[3]["loginId"] != rows[0]["loginId"] {
		t.Fatal("unstable mapping")
	}
}
