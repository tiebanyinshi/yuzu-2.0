// 只管理管理员已配置的本机专用标准账号。系统登录、注销和管理员入口均由 Windows 管理。
package main

import (
	"context"
	"encoding/json"
	"errors"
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

var query = windows.NewLazySystemDLL("wtsapi32.dll").NewProc("WTSQuerySessionInformationW")
var logoff = windows.NewLazySystemDLL("wtsapi32.dll").NewProc("WTSLogoffSession")

type guard struct {
	mu                                      sync.Mutex
	server                                  *server
	sid                                     string
	account                                 string
	login                                   windows.LUID
	console                                 uint32
	view                                    surface
	shellSeen, started, requested, retiring time.Time
	stopping                                bool
	access                                  gate
	desktop                                 uint32
	installed                               []int64
	checked                                 bool // 只由串行报到协程读写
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
		if !strings.EqualFold(username, g.account) {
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

// 同一控制台号可能被重新使用。以 Windows 登录标识区分前后两位顾客。
func loginID(t windows.Token) windows.LUID {
	var stats struct {
		Token, Login windows.LUID
		Tail         [128]byte
	}
	var n uint32
	if windows.GetTokenInformation(t, windows.TokenStatistics, (*byte)(unsafe.Pointer(&stats)), uint32(unsafe.Sizeof(stats)), &n) != nil || n < 16 {
		return windows.LUID{}
	}
	return stats.Login
}
func leasePath() string {
	return filepath.Join(os.Getenv("ProgramData"), "TangqiSeat", "session.local.json")
}
func number(id windows.LUID) uint64 { return uint64(uint32(id.HighPart))<<32 | uint64(id.LowPart) }

func (g *guard) reconcile() (string, int64) {
	g.mu.Lock()
	defer g.mu.Unlock()
	id, state, ok := g.session()
	g.desktop, g.console = 0, 0
	now := time.Now()
	if !ok {
		return "restarting", 0
	}
	if id == 0 {
		g.login = windows.LUID{}
		g.access.signedOut()
		g.view = unknown
		return "restarting", 0
	}
	var login windows.LUID
	if !g.player(id, func(t windows.Token) { login = loginID(t) }) || login == (windows.LUID{}) {
		return "restarting", 0
	}
	if g.login != login {
		g.access.signedOut()
		if g.access.restore(leasePath(), number(login)) != nil {
			g.login = windows.LUID{}
			return "restarting", 0
		}
		g.login, g.view, g.started = login, unknown, now
		g.requested, g.retiring, g.shellSeen = time.Time{}, time.Time{}, time.Time{}
	}
	if state != windows.WTSActive || id != windows.WTSGetActiveConsoleSessionId() {
		return "restarting", 0
	}
	systemLocked, known := locked(id)
	if !known || systemLocked {
		return "restarting", 0
	}
	g.console = id
	if now.Sub(g.shellSeen) > 3*time.Second {
		g.view = unknown
	}
	status, ack := g.access.report(g.view, now)
	if g.stopping || (g.view == unknown && now.Sub(g.started) > 12*time.Second) || (g.view == native && status != "active") {
		// 常规待机只切回汤崎。仅在值守进程失效或管理员停服务时请求 Windows 应急锁定。
		if g.requested.IsZero() {
			g.requested = now
		}
		if g.stopping || now.Sub(g.requested) > 3*time.Second {
			g.player(id, lockConsole)
			g.requested = now
		}
		return "restarting", 0
	}
	g.requested = time.Time{}
	if status == "active" {
		g.desktop = id
	}
	if g.access.needsSignOut && g.view == lobby {
		if g.retiring.IsZero() {
			g.retiring = now
		}
		if now.Sub(g.retiring) >= 2*time.Second {
			// 只注销确认过下机/换单的专用会话，不结束员工账号或在断网时销毁应用。
			g.player(id, func(t windows.Token) {
				if loginID(t) == login && windows.WTSGetActiveConsoleSessionId() == id {
					logoff.Call(0, uintptr(id), 0)
				}
			})
			g.retiring = now.Add(8 * time.Second)
		}
	}
	return status, ack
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

var accountPending = errors.New("waiting for local kiosk")

type stationConfig struct {
	config
	GamesRoot, Mode string
}

func localStation(host string) (*server, stationConfig, error) {
	// 管理员安装时限定原配置文件及其父目录只可由管理员和 SYSTEM 访问，不复制钥匙。
	data, err := os.ReadFile(filepath.Join(os.Getenv("ProgramData"), "TangqiSeat", "station.local.json"))
	if err != nil {
		return nil, stationConfig{}, err
	}
	var c stationConfig
	if err = json.Unmarshal(data, &c); err != nil {
		return nil, stationConfig{}, err
	}
	match := false
	cards, err := net.Interfaces()
	if err != nil {
		return nil, stationConfig{}, err
	}
	for _, card := range cards {
		if strings.EqualFold(card.HardwareAddr.String(), c.MAC) && len(card.HardwareAddr) == 6 && card.Flags&net.FlagLoopback == 0 {
			match = true
		}
	}
	if !match {
		return nil, stationConfig{}, errors.New("network adapter mismatch")
	}
	srv, err := openServer(c.config, strings.ToUpper(host))
	if err != nil {
		return nil, stationConfig{}, err
	}
	return srv, c, nil
}

func startGuard() (*guard, net.Listener, error) {
	host, err := os.Hostname()
	if err != nil {
		return nil, nil, err
	}
	account, err := configuredAccount()
	if err != nil {
		return nil, nil, err
	}
	sid, domain, kind, err := windows.LookupSID("", host+"\\"+account)
	if err != nil && account == "Kiosk" && errors.Is(err, windows.ERROR_NONE_MAPPED) {
		return nil, nil, accountPending
	}
	if err != nil || kind != windows.SidTypeUser || !strings.EqualFold(domain, host) {
		return nil, nil, errors.New("local player account required")
	}
	srv, _, err := localStation(host)
	if err != nil {
		return nil, nil, err
	}
	// 只接受本机指定标准账号。没有远程管理端口或任意进程启动接口。
	ln, err := winio.ListenPipe(pipe, &winio.PipeConfig{SecurityDescriptor: "D:P(A;;GA;;;SY)(A;;GRGW;;;" + sid.String() + ")", InputBufferSize: 40960, OutputBufferSize: 65536})
	return &guard{server: srv, sid: sid.String(), account: account}, ln, err
}

type monitor struct{}

func (monitor) Execute(_ []string, events <-chan svc.ChangeRequest, changes chan<- svc.Status) (bool, uint32) {
	changes <- svc.Status{State: svc.StartPending}
	g, ln, err := startGuard()
	// 设备策略第一次应用可能晚于自动服务启动。账号尚未生成时不接受连接。
	for n := uint32(1); errors.Is(err, accountPending) && n <= 30; n++ {
		changes <- svc.Status{State: svc.StartPending, CheckPoint: n, WaitHint: 10000}
		time.Sleep(2 * time.Second)
		g, ln, err = startGuard()
	}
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
				g.stopping = true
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
	if len(os.Args) == 2 && os.Args[1] == "--check-pro" {
		host, err := os.Hostname()
		if err != nil {
			os.Exit(3)
		}
		srv, c, err := localStation(host)
		if err != nil || c.Mode != "simulate" {
			os.Exit(3)
		}
		os.Exit(srv.installPlan(context.Background(), c.GamesRoot, os.Stdout))
	}
	if len(os.Args) == 2 && os.Args[1] == "--shell" {
		if !runShell() {
			os.Exit(2)
		}
		return
	}
	if len(os.Args) == 2 && os.Args[1] == "--lock-workstation" {
		windows.NewLazySystemDLL("user32.dll").NewProc("LockWorkStation").Call()
		return
	}
	if err := svc.Run(name, monitor{}); err != nil {
		os.Exit(1)
	}
}
