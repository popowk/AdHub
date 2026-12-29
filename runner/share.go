package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"time"

	"github.com/zalando/go-keyring"
)

// Browser directory IDs, login hints and advertiser aliases stay local.
// Generate an independent random ID even for the original empty profile ID.
func (cfg *Config) prepareSharing() error {
	if !cfg.ShareLogins {
		return nil
	}
	for i, p := range cfg.Profiles {
		if profileID.MatchString(p.ShareID) {
			continue
		}
		raw := make([]byte, 16)
		if _, err := rand.Read(raw); err != nil {
			return errors.New("无法准备登录账号备注")
		}
		cfg.Profiles[i].ShareID = hex.EncodeToString(raw)
	}
	return nil
}

func (cfg Config) shareLoginNotes(send func(context.Context, string, []byte) bool) int {
	if !cfg.ShareLogins {
		return 0
	}
	// Bound the entire optional operation. An older or unreachable workbench
	// must not prevent delivery of the actual reports.
	ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
	defer cancel()
	missed := 0
	for i, p := range cfg.Profiles {
		remark, err := checkedNote(p.Remark)
		if remark == "" {
			remark = fallbackLogin(i)
		}
		// Keep a partially delivered rename separate from the old label.
		sum := sha256.Sum256([]byte(p.ShareID + "/" + remark))
		group := hex.EncodeToString(sum[:16])
		for _, a := range accounts(cfg.Catalog, p.ID, true) {
			data := map[string]string{"account": a.ID, "loginId": group, "remark": remark}
			if err != nil || !profileID.MatchString(p.ShareID) || ctx.Err() != nil || !send(ctx, a.ID, []byte(quote(data))) {
				missed++
			}
		}
	}
	return missed
}

func sendLogin(ctx context.Context, account string, payload []byte) bool {
	key, err := keyring.Get(service, account)
	if err != nil || len(key) != 64 {
		return false
	}
	req, err := http.NewRequestWithContext(ctx, "POST", site+"/api/desktop/login-profile", bytes.NewReader(payload))
	if err != nil {
		return false
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+key)
	res, err := client.Do(req)
	if err != nil {
		return false
	}
	defer res.Body.Close()
	var result struct{ OK bool }
	return res.StatusCode == 200 && json.NewDecoder(io.LimitReader(res.Body, 4096)).Decode(&result) == nil && result.OK
}
