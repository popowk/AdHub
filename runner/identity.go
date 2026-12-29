package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

// The key for a login stays the original Chrome profile directory ID. Public
// advertiser names, user-provided local notes and login hints are independent.
type loginIdentity struct{ Nickname, Mobile, Tail string }
type noteEdit struct{ Key, Value string }

func fallbackLogin(i int) string {
	if i == 0 {
		return "默认账号"
	}
	return fmt.Sprintf("登录账号 %d", i+1)
}

func checkedNote(raw string) (string, error) {
	value := strings.TrimSpace(raw)
	if utf8.RuneCountInString(value) > 40 || strings.IndexFunc(value, unicode.IsControl) >= 0 {
		return "", errors.New("备注最多 40 个字，请勿使用换行或控制字符")
	}
	return value, nil
}

func (cfg *Config) editNotes(edits []noteEdit) error {
	if len(edits) == 0 {
		return nil
	}
	allowed := map[string]bool{}
	for _, p := range cfg.Profiles {
		allowed["login:"+p.ID] = true
	}
	for _, a := range cfg.Catalog {
		allowed["account:"+a.key()] = true
	}
	pending := map[string]string{}
	for _, e := range edits {
		if !allowed[e.Key] {
			return errors.New("账号已变化，请核对备注")
		}
		delete(allowed, e.Key)
		value, err := checkedNote(e.Value)
		if err != nil {
			return err
		}
		pending[e.Key] = value
	}
	names := map[string]bool{}
	profiles := append([]Profile(nil), cfg.Profiles...)
	for i, p := range profiles {
		if note, ok := pending["login:"+p.ID]; ok {
			p.Remark = note
			p.Name = note
			if note == "" {
				p.Name = fallbackLogin(i)
			}
			profiles[i] = p
		}
		if p.Remark != "" && names[p.Remark] {
			return errors.New("登录账号备注不能重复")
		}
		names[p.Remark] = true
	}
	cfg.Profiles = profiles
	for i, a := range cfg.Catalog {
		if note, ok := pending["account:"+a.key()]; ok {
			cfg.Catalog[i].Remark = note
		}
	}
	return nil
}
func (a Account) label() string {
	if a.Remark != "" {
		return a.Remark
	}
	return a.Name
}
func (p Profile) label(h loginIdentity) string {
	for _, v := range []string{p.Remark, h.Nickname, h.Mobile} {
		if v != "" {
			return v
		}
	}
	if h.Tail != "" {
		return "登录 ID 尾号 " + h.Tail
	}
	return p.Name
}

var maskedMobile = regexp.MustCompile(`^1[0-9]{2}\*{4}[0-9]{4}$`)
var loginTail = regexp.MustCompile(`^[0-9]{4}$`)
var contactLike = regexp.MustCompile(`@|[0-9]{7,}`)

func (h loginIdentity) clean() loginIdentity {
	h.Nickname = strings.TrimSpace(h.Nickname)
	if utf8.RuneCountInString(h.Nickname) > 80 || contactLike.MatchString(h.Nickname) || strings.IndexFunc(h.Nickname, unicode.IsControl) >= 0 {
		h.Nickname = ""
	}
	if !maskedMobile.MatchString(h.Mobile) {
		h.Mobile = ""
	}
	if !loginTail.MatchString(h.Tail) {
		h.Tail = ""
	}
	return h
}

// Kept separate from accounts.json: identifying an account must not save
// pending selection changes, recreate a schedule or change a keyring entry.
func loginHints() map[string]loginIdentity {
	values := map[string]loginIdentity{}
	data, e := os.ReadFile(filepath.Join(dir, "identities.json"))
	if e != nil || json.Unmarshal(data, &values) != nil || values == nil {
		return map[string]loginIdentity{}
	}
	for k, h := range values {
		values[k] = h.clean()
	}
	return values
}
func saveHint(id string, h loginIdentity) error {
	h = h.clean()
	if h == (loginIdentity{}) {
		return errors.New("没有识别到登录信息，请检查登录状态或重新扫描")
	}
	values := loginHints()
	if values[id] == h {
		return nil
	}
	values[id] = h
	path := filepath.Join(dir, "identities.json")
	if os.WriteFile(path+".tmp", []byte(quote(values)), 0600) != nil || os.Rename(path+".tmp", path) != nil {
		return errors.New("登录账号信息未保存")
	}
	return nil
}
func workbenchIdentity(tab context.Context, first string) loginIdentity {
	var h loginIdentity
	if first == "workbench" {
		_ = readWorkbench(tab, "identity", "", &h)
	}
	return h.clean()
}
func identifyProfile(tab context.Context, id, first string, rows []Account, h loginIdentity) error {
	localID := ""
	if valid.MatchString(first) {
		localID = first
	}
	for _, a := range rows {
		if localID == "" && !a.isAd() && a.confirmed() {
			localID = a.ID
		}
	}
	if localID != "" && nav(tab, ads+"account/?advid="+localID+"&from=%2Flamp%2Fpc%2Fhome") == nil {
		var detail loginIdentity
		if inspect(tab, "identity", localID, &detail) == nil {
			h.Mobile, h.Tail = detail.Mobile, detail.Tail
		}
	}
	if tab.Err() != nil {
		return tab.Err()
	}
	return saveHint(id, h)
}
func (p Profile) identify(tab context.Context, rows []Account) error {
	first := seed(tab, false)
	return identifyProfile(tab, p.ID, first, rows, workbenchIdentity(tab, first))
}
