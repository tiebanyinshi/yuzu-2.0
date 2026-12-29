// 独立于游戏库的门店授权。只允许当前机位、同一张使用单使用专用标准账号。
// Windows 自行验证登录，不保存、生成或代填 Windows 密码。
package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"time"
)

const version = "0.4.0"
const maxAge = 12 * time.Second

type config struct {
	Origin, Instance, SiteKey, DeviceKey, MAC string
	StoreID                                   int64
}
type grant struct{ UsageID, BindingVersion int64 }
type reply struct {
	Instance       string
	BindingVersion int64
	Handoff        int64
	TransferHold   string
	Seat           struct {
		Status    string
		UsageID   int64
		SpaceCode string
	}
}
type gate struct {
	validUntil time.Time
	grant      grant
	body       json.RawMessage
	handoff    int64
	// 授权与 Windows 登录期绑定。换单或超时后必须退出上一位客人的会话。
	occupied     grant
	needsSignOut bool
}

func (g *gate) accept(raw json.RawMessage, instance string, now time.Time) {
	var r reply
	if g.occupied.UsageID > 0 && !g.fresh(now) {
		g.needsSignOut = true
	}
	g.body, g.grant, g.handoff = nil, grant{}, 0
	if json.Unmarshal(raw, &r) != nil || r.Instance != instance || r.BindingVersion < 1 {
		return
	}
	if r.Seat.Status == "maintenance" && r.TransferHold == "source" && r.Handoff > 0 {
		g.handoff = r.Handoff
	}
	if r.Seat.Status != "active" || r.Seat.UsageID < 1 || r.Seat.SpaceCode == "" || r.TransferHold != "" || r.Handoff != 0 {
		return
	}
	g.body = raw
	g.validUntil = now.Add(maxAge)
	g.grant = grant{r.Seat.UsageID, r.BindingVersion}
}
func (g *gate) fresh(now time.Time) bool {
	return g.grant.UsageID > 0 && now.Before(g.validUntil)
}

// 在线桌面只能跟随同一张单。重启服务不能把遗留的 Windows 会话当成新登录。
func (g *gate) observe(present, console bool, now time.Time) bool {
	if !present {
		g.occupied = grant{}
		g.needsSignOut = false
		return false
	}
	if !g.fresh(now) || (g.occupied.UsageID != 0 && g.occupied != g.grant) {
		g.needsSignOut = true
	}
	if g.needsSignOut || !console {
		return false
	}
	g.occupied = g.grant
	return true
}

// 请求了系统锁屏并不等于已经锁屏。无法确认时停止报到，绝不发送交接回执。
func (g *gate) report(present, interactive, secured bool, now time.Time) (string, int64) {
	if g.observe(present, interactive, now) {
		return "active", 0
	}
	if present && !secured {
		return "", 0
	}
	if present && g.needsSignOut {
		return "restarting", g.handoff
	}
	return "locked", g.handoff
}

type server struct {
	config
	boot, hostname string
	client         *http.Client
}

func openServer(c config, host string) (*server, error) {
	u, err := url.Parse(c.Origin)
	key := regexp.MustCompile("^[0-9a-f]{64}$")
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || c.Origin != "https://"+u.Host || c.Instance != "demo" || c.StoreID < 1 ||
		!key.MatchString(c.DeviceKey) || !key.MatchString(c.SiteKey) || c.SiteKey == c.DeviceKey || host == "" {
		return nil, errors.New("invalid demo configuration")
	}
	var boot [32]byte
	if _, err := rand.Read(boot[:]); err != nil {
		return nil, err
	}
	return &server{c, hex.EncodeToString(boot[:]), host, &http.Client{Timeout: 3500 * time.Millisecond, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}, nil
}

// 与装机工具相同，先匿名核对实例，再验证门店、电脑、设备、网卡和已绑定台位。
func (s *server) check(ctx context.Context) bool {
	req, err := http.NewRequestWithContext(ctx, "GET", s.Origin+"/api/ping", nil)
	if err != nil {
		return false
	}
	resp, err := s.client.Do(req)
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	var ping struct {
		OK       bool
		Instance string
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, 16385))
	if err != nil || resp.StatusCode != 200 || len(data) > 16384 || json.Unmarshal(data, &ping) != nil || !ping.OK || ping.Instance != s.Instance {
		return false
	}
	payload, _ := json.Marshal(map[string]any{"mac": s.MAC, "hostname": s.hostname, "storeId": s.StoreID})
	code, result := s.post(ctx, "check", payload)
	var probe struct {
		Registered          bool
		Instance, SpaceCode string
	}
	return code == 200 && json.Unmarshal(result, &probe) == nil && probe.Instance == s.Instance && probe.Registered && probe.SpaceCode != ""
}

func (s *server) post(ctx context.Context, path string, body json.RawMessage) (int, json.RawMessage) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, s.Origin+"/api/netcafe/seat/"+path, bytes.NewReader(body))
	if err != nil {
		return 503, nil
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+s.SiteKey)
	req.Header.Set("X-Netcafe-Device", s.DeviceKey)
	req.Header.Set("X-Netcafe-Boot", s.boot)
	req.Header.Set("X-Netcafe-Instance", s.Instance)
	resp, err := s.client.Do(req)
	if err != nil {
		return 503, nil
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return resp.StatusCode, nil
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20+1))
	if err != nil || len(data) > 8<<20 || !json.Valid(data) {
		return 503, nil
	}
	return 200, data
}

type request struct {
	Path string
	Body json.RawMessage
}

func allowed(r request, active grant) bool {
	// 游戏库不提供任意 URL 代理，也不能代发报到、换机锁屏回执、开台或电源操作。
	switch r.Path {
	case "request", "options", "end", "end-result", "permit", "launched", "games":
		var target grant
		return active.UsageID > 0 && json.Unmarshal(r.Body, &target) == nil && target == active
	}
	return false
}
