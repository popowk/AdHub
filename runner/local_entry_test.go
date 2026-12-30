package main

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/chromedp/chromedp"
)

func TestLocalResumeScope(t *testing.T) {
	id := "9000000000000012345"
	dest := ads + "cdp_promotion/promote-manage/project?isOC=0&from=%2Fcdp_promotion%2Fpromote-manage%2Fproject&advid=" + id
	pending := []Account{{ID: id}, {ID: "ad:88888"}}
	if pendingLanding(dest, pending) != id {
		t.Fatal("standard project was not recognized")
	}
	for _, raw := range []string{dest + "&advid=" + id, ads + "home?advid=88888", ads + "home?advid=77777", adOrigin + "/home?aadvid=" + id, "https://example.org/lamp/pc/home?advid=" + id} {
		if pendingLanding(raw, pending) != "" {
			t.Fatal("unrelated or ambiguous account")
		}
	}
	cfg := Config{pendingLocal: map[string][]Account{"": pending}}
	if strings.Contains(quote(cfg), id) || len(selected(cfg.Catalog, []string{id})) != 0 {
		t.Fatal("a pending row was enrolled")
	}
}

func TestLocalEntryRealPointer(t *testing.T) {
	const id = "9000000012345678"
	const org = "888880"
	const path = "/ebp/account-manage/bentham/standard/all/account"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html;charset=utf-8")
		switch r.URL.Path {
		case path:
			fmt.Fprint(w, `<div class="ovui-table__head-wrapper"><table class="ovui-table"><tr><th>账户信息</th><th>操作</th></tr><tr><th>合计（1项）</th></tr></table></div>
        <div class="ovui-table__body-wrapper"><table class="ovui-table"><tr>
        <td><button type="button" onclick="if(event.isTrusted) document.title='confirmed'"><span>示例</span><b>门店</b></button><div class="id">ID：`+id+`</div></td>
        <td><button onclick="document.title='bad'">编辑</button></td></tr></table></div>
        <script>setTimeout(()=>history.replaceState(null,'',location.href+'&sort=recent'),160)</script>`)
		case "/ebp/":
			fmt.Fprint(w, `<div class="org-select-panel"><button class="org-select-panel__pill">升级版组织</button>
        <div class="org-card"><span class="org-card__id">ID：888880</span></div>
        <button class="org-select-panel__pill">非升级版组织分配的账户</button>
        <div class="org-select-panel__biz-tabs"><div class="ebp-main-tool-tabs__tab ebp-main-tool-tabs__tab--active">巨量本地推</div></div>
        <div class="org-select-panel__list org-select-panel__list--account">
        <div class="account-card" role="button" onclick="if(event.isTrusted) document.title='confirmed'"><div class="account-card__title">示例店</div><div class="account-card__id">ID：`+id+`</div></div>没有更多了</div></div>`)
		case "/lamp/pc/cdp_promotion/promote-manage/project":
			fmt.Fprint(w, `<button class="ovui-dropdown-button">总部账户 ID：888881</button>
        <script>setTimeout(()=>document.querySelector('button').textContent='总部账户 ID ：`+id+`',850)</script>`)
		}
	}))
	defer srv.Close()
	old, oldDirectory := workspaceScript, directory
	defer func() { workspaceScript, directory = old, oldDirectory }()
	workspaceScript = strings.ReplaceAll(old, portalOrigin, srv.URL)
	directory = strings.ReplaceAll(oldDirectory, "https://localads.chengzijianzhan.cn", srv.URL)
	err := browser(filepath.Join(t.TempDir(), "Chrome"), true, func(ctx context.Context) error {
		for _, assigned := range []bool{false, true} {
			route := path
			if assigned {
				route = "/ebp/"
			}
			if err := nav(ctx, srv.URL+route+"?ebpid="+org); err != nil {
				return err
			}
			entry := workEntry(org, id, assigned)
			if reason := entry.click(ctx); reason != "" {
				t.Fatal(assigned, reason)
			}
			var title string
			if err := chromedp.Run(ctx, chromedp.Title(&title)); err != nil || title != "confirmed" {
				t.Fatal("native click did not reach the account name", assigned, err, title)
			}
			if workEntry("888881", id, assigned).click(ctx) == "" {
				t.Fatal("cross-organization click")
			}
		}
		if err := nav(ctx, srv.URL+path+"?ebpid="+org); err != nil {
			return err
		}
		var pos entrancePoint
		if err := readWorkbench(ctx, "locate", org+":local:"+id, &pos); err != nil || pos.Title == "" {
			t.Fatal(err, pos)
		}
		var allowed bool
		code := "(async()=>{" + workspaceScript + "\n document.querySelector('.id').innerText='ID: 888882';return workspace('check','888880:local:" + id + "'," + quote(pos) + ")})()"
		if err := evaluate(ctx, code, &allowed, 2*time.Second); err != nil || allowed {
			t.Fatal("row was replaced after locating", err)
		}
		if err := nav(ctx, srv.URL+"/lamp/pc/cdp_promotion/promote-manage/project?isOC=0&advid="+id); err != nil {
			return err
		}
		if !localReady(ctx, id) {
			t.Fatal("missed late product header")
		}
		if err := inspect(ctx, "landing", "888881", &allowed); err != nil || allowed {
			t.Fatal("unexpected account accepted", err)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}
