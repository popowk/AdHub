package main

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLocalNames(t *testing.T) {
	id := strings.Repeat("b", 32)
	a := Account{ID: "12345", Name: "平台名", Merchant: "88888", Active: true}
	b := a
	b.Profile = id
	b.Active = false
	cfg := Config{Profiles: []Profile{{Name: "默认账号"}, {ID: id, Name: "之前的备注"}}, Catalog: []Account{a, b}, Timing: Timing{Clock: "07:05", Minutes: 60}, Auto: true}
	if err := cfg.prepare(); err != nil {
		t.Fatal(err)
	}
	hint := loginIdentity{Nickname: "昵称", Mobile: "130****0000", Tail: "5555"}
	if cfg.Profiles[0].label(hint) != "昵称" || cfg.Profiles[1].label(hint) != "之前的备注" {
		t.Fatal("legacy name precedence")
	}
	for _, edits := range [][]noteEdit{
		{{"login:", "之前的备注"}}, {{"login:", "第一行\n第二行"}}, {{"account:" + a.key(), strings.Repeat("字", 41)}},
		{{"account:" + a.key(), "临时"}, {"other", "错误"}}, {{"login:", "备注"}, {"login:", "重复"}},
	} {
		snapshot := quote(cfg)
		if cfg.editNotes(edits) == nil || quote(cfg) != snapshot {
			t.Fatal("invalid edit modified state", edits)
		}
	}
	if e := cfg.editNotes([]noteEdit{{"login:", "  工作  "}, {"account:" + a.key(), "测试项目"}}); e != nil {
		t.Fatal(e)
	}
	if cfg.Profiles[0].label(hint) != "工作" || cfg.Catalog[0].Name != "平台名" || cfg.Catalog[0].label() != "测试项目" || cfg.Catalog[1].label() != "平台名" {
		t.Fatal(cfg)
	}
	a.Name = "平台更新"
	cfg.replaceProfile(cfg.Profiles[0], []Account{a})
	if cfg.Catalog[0].label() != "测试项目" || cfg.Catalog[0].Name != "平台更新" || !cfg.Catalog[0].Active || cfg.Catalog[1] != b || cfg.Clock != "07:05" || !cfg.Auto {
		t.Fatal(cfg)
	}
	if e := cfg.editNotes([]noteEdit{{"login:", " "}, {"account:" + a.key(), ""}}); e != nil {
		t.Fatal(e)
	}
	if cfg.prepare() != nil || cfg.Profiles[0].label(hint) != "昵称" || cfg.Catalog[0].label() != "平台更新" {
		t.Fatal("clear", cfg)
	}
	cfg.Catalog[0].Remark = "旧主体"
	a.Merchant = "99999"
	cfg.replaceProfile(cfg.Profiles[0], []Account{a})
	if cfg.Catalog[0].Remark != "" {
		t.Fatal("note moved to another merchant")
	}
}

func TestLoginHints(t *testing.T) {
	workerFixtures(t)
	h := loginIdentity{Nickname: "操作员", Mobile: "130****0001", Tail: "0011"}
	if e := saveHint("", h); e != nil || loginHints()[""] != h {
		t.Fatal(e)
	}
	if e := saveHint("", loginIdentity{Nickname: "demo@example.org", Mobile: "13000000001", Tail: "1234567890"}); e == nil || loginHints()[""] != h {
		t.Fatal("unsafe identity")
	}
	if _, err := os.Stat(filepath.Join(dir, "accounts.json")); !os.IsNotExist(err) {
		t.Fatal("recognition changed the selection")
	}
	if (Profile{}).label(loginIdentity{Mobile: h.Mobile, Tail: h.Tail}) != h.Mobile || (Profile{}).label(loginIdentity{Tail: h.Tail}) != "登录 ID 尾号 0011" {
		t.Fatal("masked fallback")
	}
}

func TestHistoryReceiptAndLogin(t *testing.T) {
	workerFixtures(t)
	cfg := Config{Profiles: []Profile{{Name: "默认账号"}}, Catalog: []Account{
		{ID: "12345", Merchant: "55555", Active: true, Name: "原名", Remark: "本地备注"},
		{ID: "12346", Merchant: "55555", Active: true}, {ID: "12347", Merchant: "55555", Active: true},
	}}
	startProfile = func(ctx context.Context, path string, hidden bool, work func(context.Context) error) error {
		if !hidden {
			t.Fatal("background started an interactive session")
		}
		return work(ctx)
	}
	calls := 0
	identifySaved = func(_ context.Context, p Profile, rows []Account) error {
		calls++
		if len(rows) != 3 {
			t.Fatal(rows)
		}
		return saveHint(p.ID, loginIdentity{Nickname: "昵称"})
	}
	readAndSync = func(ctx context.Context, a Account, preview bool) (string, error) {
		if a.ID == "12345" {
			return "", &pendingHistory{"下次继续"}
		}
		if a.ID == "12346" {
			return "", needLogin
		}
		return "完成", nil
	}
	for i := 0; i < 2; i++ {
		if e := collectProfiles(cfg); e != nil {
			t.Fatal(e)
		}
		if !strings.Contains(lastReport(), "成功 1 户 · 已同步，历史待补 1 户 · 失败 1 户") {
			t.Fatal(lastReport())
		}
	}
	data, err := os.ReadFile(filepath.Join(dir, "sync.log"))
	if calls != 1 || err != nil || !strings.Contains(string(data), "昵称 · 本地推") || !strings.Contains(string(data), "本地备注") {
		t.Fatal("lost display name", calls, err)
	}
}

func TestVerifyAdvertiserOnRetry(t *testing.T) {
	ctx := context.Background()
	a := Account{ID: "ad:88888", Title: "测试", Merchant: "ad:测试"}
	changed := Account{ID: a.ID, Title: "其他", Merchant: "ad:其他"}
	calls := 0
	retry := func(_ context.Context, v Account) Account {
		calls++
		if v != a {
			t.Fatal("switched account")
		}
		return a
	}
	if verifyForSync(ctx, a, a, retry) != nil || calls != 0 {
		t.Fatal("valid identity triggered login")
	}
	if verifyForSync(ctx, a, changed, retry) == nil || calls != 0 {
		t.Fatal("should never switch merchant")
	}
	if verifyForSync(ctx, a, Account{}, retry) != nil || calls != 1 {
		t.Fatal("missing workbench handoff")
	}
	if verifyForSync(ctx, a, Account{}, func(context.Context, Account) Account { return changed }) == nil {
		t.Fatal("must verify recovered subject")
	}
	if verifyForSync(ctx, Account{ID: "88888", Merchant: "77777"}, Account{}, retry) == nil || calls != 1 {
		t.Fatal("unexpected product retry")
	}
}
