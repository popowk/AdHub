package main

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/chromedp/chromedp"
)

type savedBrowser struct{ ID, Label string }

// Offer uncommitted logins without reading browser data or enrolling any
// accounts. Directory names are random IDs allocated by discover().
func (cfg Config) recoverable() []savedBrowser {
	if dir == "" {
		return nil
	}
	root := filepath.Join(dir, "Profiles")
	if stat, e := os.Lstat(root); e != nil || !stat.IsDir() {
		return nil
	}
	known := map[string]bool{}
	for _, p := range cfg.Profiles {
		known[p.ID] = true
	}
	var found []savedBrowser
	entries, _ := os.ReadDir(root)
	for _, entry := range entries {
		id := entry.Name()
		if !entry.IsDir() || known[id] || !profileID.MatchString(id) {
			continue
		}
		path := filepath.Join(root, id)
		if st, e := os.Lstat(filepath.Join(path, "Default")); e != nil || !st.IsDir() {
			continue
		}
		if st, e := entry.Info(); e == nil {
			found = append(found, savedBrowser{id, st.ModTime().Local().Format("2006-01-02 15:04")})
		}
	}
	sort.Slice(found, func(i, j int) bool { return found[i].Label > found[j].Label })
	return found
}

func (cfg Config) viewTarget(p Profile, key string) (Account, error) {
	for _, a := range cfg.Catalog {
		if a.Profile == p.ID && a.key() == key && a.confirmed() {
			return a, nil
		}
	}
	return Account{}, errors.New("未找到当前登录下的广告账户，请重新扫描")
}

func dataPage(a Account) string {
	if !a.confirmed() {
		return ""
	}
	if a.isAd() {
		return adOrigin + "/statistics_pages/ad_report/data-center/report?aadvid=" + a.ID[3:]
	}
	return ads + "data2/standard?advid=" + a.ID + "&from=%2Flamp%2Fpc%2Fhome"
}

func verifiedLookup(ctx context.Context, a Account) error {
	current := lookup(ctx, a.ID)
	if current.ID == "" && !a.isAd() && ctx.Err() == nil {
		current = reenterProduct(ctx, a)
	}
	return verifyForSync(ctx, a, current, reenterProduct)
}

func viewPage(parent context.Context, p Profile, a Account) error {
	return withProfile(parent, p, false, func(tab context.Context) error {
		if a.ID == "" {
			if nav(tab, login) != nil {
				return errors.New("工作台打开失败，请重新登录")
			}
		} else {
			if err := verifiedLookup(tab, a); err != nil {
				return err
			}
			if openReportDocument(tab, dataPage(a), "报表") != nil {
				return errors.New("报表未打开，请从「进入工作台」核对该账户权限")
			}
			kind := "local"
			if a.isAd() {
				kind = "ad"
			}
			id := strings.TrimPrefix(a.ID, "ad:")
			var actual string
			if chromedp.Run(tab, chromedp.Location(&actual)) != nil || !matchesProduct(actual, kind, id) {
				return errors.New("广告账户已切换，已停止打开")
			}
		}
		// Do not close the user's page when navigation finishes. No data
		// collection, pairing or uploads occur in this visible browsing session.
		tick := time.NewTicker(time.Second)
		defer tick.Stop()
		for {
			select {
			case <-tab.Done():
				return nil
			case <-tick.C:
				tabs, e := chromedp.Targets(tab)
				if e != nil {
					return nil
				}
				visible := false
				for _, t := range tabs {
					if t.Type == "page" {
						visible = true
						break
					}
				}
				if !visible {
					return nil
				}
			}
		}
	})
}
