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

const version = "0.6.1"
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
	Tariff         string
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
	// 断网仅暂挂。只有明确的下机、换单或换机才清理上一位客人的 Windows 会话。
	code, tariff string
	maintenance  bool
	confirmed    time.Time
	occupied     grant
	needsSignOut bool
}

func (g *gate) accept(raw json.RawMessage, instance string, now time.Time) {
	var r reply
	g.body, g.grant, g.handoff = nil, grant{}, 0
	g.confirmed = time.Time{}
	g.tariff = ""
	g.maintenance = false
	if json.Unmarshal(raw, &r) != nil || r.Instance != instance || r.BindingVersion < 1 || r.Seat.SpaceCode == "" {
		return
	}
	g.code = r.Seat.SpaceCode
	g.confirmed = now.Add(maxAge)
	switch r.Seat.Status {
	case "locked":
		g.tariff = r.Tariff
		if g.occupied.UsageID > 0 {
			g.needsSignOut = true
		}
	case "maintenance":
		g.maintenance = true
		if r.TransferHold == "source" && r.Handoff > 0 {
			g.handoff = r.Handoff
			if g.occupied.UsageID > 0 {
				g.needsSignOut = true
			}
		}
	case "active":
		if r.Seat.UsageID < 1 || r.TransferHold != "" || r.Handoff != 0 {
			return
		}
		g.grant = grant{r.Seat.UsageID, r.BindingVersion}
		g.validUntil = g.confirmed
		g.body = raw
		if g.occupied.UsageID != 0 && g.occupied != g.grant {
			g.needsSignOut = true
		}
	}
}

func (g *gate) fresh(now time.Time) bool {
	return g.grant.UsageID > 0 && now.Before(g.validUntil)
}

type instruction struct {
	Play                  bool
	Code, Tariff, Message string
}

// 在允许切换前即绑定当前单，防止放行与下一次报到之间结单。普通游戏库不能调用。
func (g *gate) decide(now time.Time) instruction {
	result := instruction{Code: g.code}
	switch {
	case g.needsSignOut:
		result.Message = "已下机，请带好随身物品"
	case g.fresh(now):
		g.occupied = g.grant
		result.Play = true
	case !now.Before(g.confirmed):
		result.Message = "正在连接前台"
	case g.handoff != 0:
		result.Message = "换机中，请听从员工安排"
	case g.maintenance:
		result.Message = "暂不可用，请联系前台"
	default:
		result.Message = "请到前台刷手牌开台"
		result.Tariff = g.tariff
	}
	return result
}

func (g *gate) signedOut() {
	if g.occupied.UsageID != 0 || g.needsSignOut {
		// 注销后的第一轮必须重新从前台取单。
		g.grant = grant{}
		g.body = nil
	}
	g.needsSignOut = false
	g.occupied = grant{}
}

type surface string

const (
	lobby   surface = "lobby"
	native  surface = "desktop"
	unknown surface = ""
)

// 桌面实际切回且上一位已退出，才回复交接。没有桌面、系统锁定或通讯缺失均不报空闲。
func (g *gate) report(view surface, now time.Time) (string, int64) {
	if g.needsSignOut {
		return "restarting", 0
	}
	if view == lobby {
		if g.occupied.UsageID != 0 {
			return "restarting", 0
		}
		if now.Before(g.confirmed) {
			return "locked", g.handoff
		}
		return "locked", 0
	}
	if view == native && g.fresh(now) && g.grant == g.occupied {
		return "active", 0
	}
	return "restarting", 0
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
func (s *server) ping(ctx context.Context) bool {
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
	return true
}

func (s *server) check(ctx context.Context) bool {
	if !s.ping(ctx) {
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
