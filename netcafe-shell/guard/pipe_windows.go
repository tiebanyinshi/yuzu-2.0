package main

import (
	"context"
	"encoding/json"
	"io"
	"net"
	"os"
	"strings"
	"time"

	"golang.org/x/sys/windows"
)

// 只给原安装目录的值守程序下达桌面指令，且限本地控制台的专用普通账号。
// 指令只有前台授权状态及锁屏用的非敏感信息，不能从管道指定程序或开台。
func (g *guard) exchange(c net.Conn, body json.RawMessage) (int, json.RawMessage) {
	var msg struct{ View surface }
	if json.Unmarshal(body, &msg) != nil || (msg.View != lobby && msg.View != native && msg.View != unknown) {
		return 400, nil
	}
	f, ok := c.(interface{ Fd() uintptr })
	var pid, id uint32
	if !ok || windows.GetNamedPipeClientProcessId(windows.Handle(f.Fd()), &pid) != nil || windows.ProcessIdToSessionId(pid, &id) != nil || id == 0 || id != windows.WTSGetActiveConsoleSessionId() {
		return 403, nil
	}
	proc, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
	if err != nil {
		return 403, nil
	}
	defer windows.CloseHandle(proc)
	buf := make([]uint16, 32768)
	n := uint32(len(buf))
	exe, err := os.Executable()
	if err != nil || windows.QueryFullProcessImageName(proc, 0, &buf[0], &n) != nil || !strings.EqualFold(windows.UTF16ToString(buf[:n]), exe) {
		return 403, nil
	}
	var token windows.Token
	if windows.OpenProcessToken(proc, windows.TOKEN_QUERY, &token) != nil {
		return 403, nil
	}
	defer token.Close()
	u, err := token.GetTokenUser()
	if err != nil || u.User.Sid.String() != g.sid {
		return 403, nil
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.stopping || g.console != id || g.login != loginID(token) {
		return 403, nil
	}
	now := time.Now()
	g.shellSeen, g.view = now, msg.View
	if msg.View != native {
		g.desktop = 0
	}
	cmd := g.access.command(now, msg.View, leasePath(), number(g.login))
	data, _ := json.Marshal(cmd)
	return 200, data
}

func (g *guard) authorize(c net.Conn) (grant, json.RawMessage) {
	f, ok := c.(interface{ Fd() uintptr })
	if !ok {
		return grant{}, nil
	}
	var pid, sid uint32
	if windows.GetNamedPipeClientProcessId(windows.Handle(f.Fd()), &pid) != nil || windows.ProcessIdToSessionId(pid, &sid) != nil || sid == 0 || sid != windows.WTSGetActiveConsoleSessionId() {
		return grant{}, nil
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	if sid != g.desktop || !g.access.fresh(time.Now()) || g.access.needsSignOut || g.access.grant != g.access.occupied {
		return grant{}, nil
	}
	return g.access.grant, g.access.body
}

func (g *guard) relay(ctx context.Context, c net.Conn, r request) (int, json.RawMessage) {
	if r.Path == "desktop" {
		return g.exchange(c, r.Body)
	}
	active, body := g.authorize(c)
	if active.UsageID == 0 {
		return 403, nil
	}
	if r.Path == "poll" {
		// 客机只能补充已安装游戏编号，状态、MAC 和锁屏回执一律来自服务。
		var reported struct{ Installed []int64 }
		if json.Unmarshal(r.Body, &reported) == nil && reported.Installed != nil && len(reported.Installed) <= 2000 {
			for _, id := range reported.Installed {
				if id <= 0 {
					return 400, nil
				}
			}
			g.mu.Lock()
			g.installed = reported.Installed
			g.mu.Unlock()
		}
		return 200, body
	}
	if !allowed(r, active) {
		return 403, nil
	}
	status, result := g.server.post(ctx, r.Path, r.Body)
	if status == 200 && (r.Path == "end" || r.Path == "end-result") {
		var end struct{ Ended bool }
		if json.Unmarshal(result, &end) == nil && end.Ended {
			g.mu.Lock()
			if g.access.grant == active {
				g.access.needsSignOut = true
				g.desktop = 0
			}
			g.mu.Unlock()
		}
	}
	if r.Path != "end" && r.Path != "end-result" {
		if current, _ := g.authorize(c); current != active {
			return 403, nil
		}
	}
	return status, result
}
func (g *guard) listen(ctx context.Context, ln net.Listener) {
	slots := make(chan struct{}, 8)
	for {
		c, err := ln.Accept()
		if err != nil {
			return
		}
		select {
		case slots <- struct{}{}:
		default:
			c.Close()
			continue
		}
		go func() {
			defer func() { <-slots; c.Close() }()
			c.SetDeadline(time.Now().Add(5 * time.Second))
			var r request
			if json.NewDecoder(io.LimitReader(c, 40<<10)).Decode(&r) != nil || len(r.Body) > 32768 {
				return
			}
			status, result := g.relay(ctx, c, r)
			json.NewEncoder(c).Encode(map[string]any{"status": status, "data": result})
		}()
	}
}
