// 只管理店员预先创建的本机 TangqiPlayer 标准账号。系统登录、注销和管理员入口均由 Windows 管理。
package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
	"unsafe"

	"github.com/Microsoft/go-winio"
	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/svc"
)

const name = "TangqiSeatGuard"
const pipe = "\\\\.\\pipe\\TangqiSeatGuard.v1"
const account = "TangqiPlayer"

var query = windows.NewLazySystemDLL("wtsapi32.dll").NewProc("WTSQuerySessionInformationW")
var disconnect = windows.NewLazySystemDLL("wtsapi32.dll").NewProc("WTSDisconnectSession")

type guard struct {
	mu        sync.Mutex
	server    *server
	sid       string
	access    gate
	desktop   uint32
	installed []int64
	checked   bool // 只由串行报到协程读写
}

// 只核对指定本地账号，其他账号（包括维护员）从不作为锁定对象。
func (g *guard) player(id uint32, run func(windows.Token)) bool {
	if id == 0 || id == ^uint32(0) {
		return false
	}
	var t windows.Token
	if windows.WTSQueryUserToken(id, &t) != nil {
		return false
	}
	defer t.Close()
	u, err := t.GetTokenUser()
	if err != nil || u.User.Sid.String() != g.sid {
		return false
	}
	groups, err := t.GetTokenGroups()
	if err != nil {
		return false
	}
	for _, v := range groups.AllGroups() {
		if v.Sid.IsWellKnown(windows.WinBuiltinAdministratorsSid) {
			return false
		}
	}
	if run != nil {
		run(t)
	}
	return true
}

// WTSINFOEXW 在 64 位系统上使用 8 字节对齐。只读第一级的会话编号、状态和锁定标记。
func info(id, field uint32, read func(unsafe.Pointer, uint32)) bool {
	var p *byte
	var size uint32
	ok, _, _ := query.Call(0, uintptr(id), uintptr(field), uintptr(unsafe.Pointer(&p)), uintptr(unsafe.Pointer(&size)))
	if ok == 0 || p == nil {
		return false
	}
	defer windows.WTSFreeMemory(uintptr(unsafe.Pointer(p)))
	read(unsafe.Pointer(p), size)
	return true
}
func locked(id uint32) (bool, bool) {
	var known, lock bool
	info(id, 25, func(p unsafe.Pointer, n uint32) {
		if n < 20 {
			return
		}
		header := (*[5]uint32)(p)
		known = header[0] == 1 && header[2] == id && header[4] <= 1
		lock = known && header[4] == 0
	})
	return lock, known
}

func (g *guard) session() (uint32, uint32, bool) {
	var list *windows.WTS_SESSION_INFO
	var count uint32
	if windows.WTSEnumerateSessions(0, 0, 1, &list, &count) != nil {
		return 0, 0, false
	}
	defer windows.WTSFreeMemory(uintptr(unsafe.Pointer(list)))
	var id, state uint32
	for _, s := range unsafe.Slice(list, count) {
		if s.SessionID == 0 || s.State == windows.WTSListen {
			continue
		}
		var username string
		if !info(s.SessionID, 5, func(p unsafe.Pointer, n uint32) {
			if n > 1 {
				username = windows.UTF16ToString(unsafe.Slice((*uint16)(p), n/2))
			}
		}) {
			return 0, 0, false
		}
		if !strings.EqualFold(username, account) {
			continue
		}
		if id != 0 || !g.player(s.SessionID, nil) {
			return 0, 0, false
		}
		id, state = s.SessionID, s.State
	}
	return id, state, true
}

// Session 0 无法直接锁住控制台。仅以本机普通账号在其交互桌面运行本程序固定的系统锁屏入口。
// 启动路径和动作都不接收网页、网络、命名管道或配置文件传参。
func lockConsole(token windows.Token) {
	exe, err := os.Executable()
	if err != nil {
		return
	}
	app, err := windows.UTF16PtrFromString(exe)
	if err != nil {
		return
	}
	cmd, err := windows.UTF16PtrFromString("\"" + exe + "\" --lock-workstation")
	if err != nil {
		return
	}
	desktop, _ := windows.UTF16PtrFromString("winsta0\\default")
	dir, _ := windows.UTF16PtrFromString(filepath.Dir(exe))
	var proc windows.ProcessInformation
	var startup windows.StartupInfo
	startup.Cb = uint32(unsafe.Sizeof(startup))
	startup.Desktop = desktop
	var environment *uint16
	if windows.CreateEnvironmentBlock(&environment, token, false) != nil {
		return
	}
	defer windows.DestroyEnvironmentBlock(environment)
	if windows.CreateProcessAsUser(token, app, cmd, nil, nil, false, windows.CREATE_NO_WINDOW|windows.CREATE_UNICODE_ENVIRONMENT, environment, dir, &startup, &proc) == nil {
		windows.CloseHandle(proc.Thread)
		windows.CloseHandle(proc.Process)
	}
}

// 只有确认为无客机登录、系统已锁定或已断开后才回锁屏。系统调用的返回值不代替下次系统状态核对。
func (g *guard) reconcile() (string, int64) {
	g.mu.Lock()
	defer g.mu.Unlock()
	id, state, ok := g.session()
	g.desktop = 0
	if !ok {
		return "", 0
	}
	now := time.Now()
	console := id != 0 && state == windows.WTSActive && id == windows.WTSGetActiveConsoleSessionId()
	isLocked, known := false, true
	if console {
		isLocked, known = locked(id)
	}
	reported, ack := g.access.report(id != 0, console && known && !isLocked, state == windows.WTSDisconnected || isLocked, now)
	switch reported {
	case "active":
		g.desktop = id
	case "":
		if console {
			g.player(id, lockConsole)
		} else if g.player(id, nil) {
			disconnect.Call(0, uintptr(id), 0)
		}
	}
	return reported, ack
}

func (g *guard) poll(ctx context.Context) {
	if !g.checked {
		g.checked = g.server.check(ctx)
		if !g.checked {
			return
		}
	}
	state, ack := g.reconcile()
	if state == "" {
		return
	}
	g.mu.Lock()
	body := map[string]any{"hostname": g.server.hostname, "mac": g.server.MAC, "state": state, "shellVersion": version}
	if ack > 0 {
		body["lockedTransfer"] = ack
	}
	if g.installed != nil {
		body["installed"] = g.installed
		g.installed = nil
	}
	g.mu.Unlock()
	payload, _ := json.Marshal(body)
	code, reply := g.server.post(ctx, "poll", payload)
	g.mu.Lock()
	if code >= 400 && code < 500 && code != 429 {
		g.checked = false
	}
	if code < 500 && code != 429 {
		g.access.accept(reply, g.server.Instance, time.Now())
	}
	g.mu.Unlock()
	g.reconcile()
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

func startGuard() (*guard, net.Listener, error) {
	host, err := os.Hostname()
	if err != nil {
		return nil, nil, err
	}
	sid, domain, kind, err := windows.LookupSID("", host+"\\"+account)
	if err != nil || kind != windows.SidTypeUser || !strings.EqualFold(domain, host) {
		return nil, nil, errors.New("local player account required")
	}
	// 管理员安装时限定原配置文件及其父目录只可由管理员和 SYSTEM 访问，不复制钥匙。
	data, err := os.ReadFile(filepath.Join(os.Getenv("ProgramData"), "TangqiSeat", "station.local.json"))
	if err != nil {
		return nil, nil, err
	}
	var c config
	if err = json.Unmarshal(data, &c); err != nil {
		return nil, nil, err
	}
	match := false
	cards, err := net.Interfaces()
	if err != nil {
		return nil, nil, err
	}
	for _, card := range cards {
		if strings.EqualFold(card.HardwareAddr.String(), c.MAC) && len(card.HardwareAddr) == 6 && card.Flags&net.FlagLoopback == 0 {
			match = true
		}
	}
	if !match {
		return nil, nil, errors.New("network adapter mismatch")
	}
	srv, err := openServer(c, strings.ToUpper(host))
	if err != nil {
		return nil, nil, err
	}
	// 只接受本机指定标准账号。没有远程管理端口或任意进程启动接口。
	ln, err := winio.ListenPipe(pipe, &winio.PipeConfig{SecurityDescriptor: "D:P(A;;GA;;;SY)(A;;GRGW;;;" + sid.String() + ")", InputBufferSize: 40960, OutputBufferSize: 65536})
	return &guard{server: srv, sid: sid.String()}, ln, err
}

type monitor struct{}

func (monitor) Execute(_ []string, events <-chan svc.ChangeRequest, changes chan<- svc.Status) (bool, uint32) {
	changes <- svc.Status{State: svc.StartPending}
	g, ln, err := startGuard()
	if err != nil {
		return true, 1
	}
	defer ln.Close()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	g.reconcile()
	go g.listen(ctx, ln)
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	next := time.Now()
	running := svc.Status{State: svc.Running, Accepts: svc.AcceptStop | svc.AcceptShutdown | svc.AcceptSessionChange}
	changes <- running
	busy := make(chan struct{}, 1)
	for {
		select {
		case r := <-events:
			switch r.Cmd {
			case svc.Stop, svc.Shutdown:
				changes <- svc.Status{State: svc.StopPending}
				cancel()
				g.mu.Lock()
				g.access.needsSignOut = true
				g.mu.Unlock()
				g.reconcile()
				return false, 0
			case svc.Interrogate:
				changes <- running
			case svc.SessionChange:
				g.reconcile()
			}
		case now := <-tick.C:
			g.reconcile()
			if !now.Before(next) {
				select {
				case busy <- struct{}{}:
					next = now.Add(4 * time.Second)
					go func() { defer func() { <-busy }(); g.poll(ctx) }()
				default:
				}
			}
		}
	}
}
func main() {
	if len(os.Args) == 2 && os.Args[1] == "--lock-workstation" {
		windows.NewLazySystemDLL("user32.dll").NewProc("LockWorkStation").Call()
		return
	}
	if err := svc.Run(name, monitor{}); err != nil {
		os.Exit(1)
	}
}
