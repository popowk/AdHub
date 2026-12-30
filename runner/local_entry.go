package main

import (
	"context"
	"errors"
	"time"

	"github.com/chromedp/chromedp"
)

func localProjectLookup(parent context.Context, id string) Account {
	if !valid.MatchString(id) {
		return Account{}
	}
	ctx, cancel := context.WithTimeout(parent, 25*time.Second)
	defer cancel()
	dest := ads + "cdp_promotion/promote-manage/project?isOC=0&from=%2Fcdp_promotion%2Fpromote-manage%2Fproject&advid=" + id
	if nav(ctx, dest) != nil {
		return Account{}
	}
	var current string
	if chromedp.Run(ctx, chromedp.Location(&current)) != nil || !matchesProduct(current, "local", id) || !localReady(ctx, id) {
		return Account{}
	}
	logLine("本地推 · 尾号 " + id[len(id)-4:] + " · 已核对标准投放页，继续读取商家")
	return detail(ctx, id)
}

// This fallback is only invoked by a user's explicit resume action.
// A matching product page is proof of entry, never proof of ownership.
// The subsequent full scan still verifies each merchant independently.
func pendingLanding(raw string, pending []Account) string {
	for _, a := range pending {
		if !a.isAd() && matchesProduct(raw, "local", a.ID) {
			return a.ID
		}
	}
	return ""
}

func waitLocalEntry(tab context.Context, pending []Account) error {
	if nav(tab, login) != nil {
		return errors.New("未能打开巨量工作台，请重试")
	}
	ctx, cancel := context.WithTimeout(tab, 5*time.Minute)
	defer cancel()
	current := chromedp.FromContext(tab).Target.TargetID
	for ctx.Err() == nil {
		targets, err := chromedp.Targets(ctx)
		if err != nil {
			break
		}
		for _, t := range targets {
			if t.Type != "page" {
				continue
			}
			id := pendingLanding(t.URL, pending)
			if id == "" {
				continue
			}
			landing := ctx
			if t.TargetID != current {
				var closeTab context.CancelFunc
				landing, closeTab = chromedp.NewContext(ctx, chromedp.WithTargetID(t.TargetID))
				defer closeTab()
			}
			if !localReady(landing, id) {
				return errors.New("本地推页头账户尚未匹配，请重新进入待核对的账户")
			}
			logLine("本地推 · 尾号 " + id[len(id)-4:] + " · 已确认手动进入，开始后台续扫")
			return nil
		}
		select {
		case <-ctx.Done():
		case <-time.After(400 * time.Millisecond):
		}
	}
	return errors.New("未确认本地推入口，保留已有账户和勾选")
}
