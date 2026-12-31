// 在 Windows 为此设备预先登录的专用普通账号中运行。没有密码或系统解锁接口。
// Windows 的安全桌面、员工管理员、游戏库和顾客桌面各自独立。
package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
	"unsafe"

	"github.com/Microsoft/go-winio"
	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/svc/mgr"
)

var ui = windows.NewLazySystemDLL("user32.dll")
var switchDesktop = ui.NewProc("SwitchDesktop")
var closeDesktop = ui.NewProc("CloseDesktop")
var shellWindow = ui.NewProc("GetShellWindow")

func configuredAccount() (string, error) {
	exe, err := os.Executable()
	if err != nil {
		return "", err
	}
	raw, err := os.ReadFile(filepath.Join(filepath.Dir(exe), "guard.user"))
	if err != nil {
		return "", err
	}
	a := strings.TrimSpace(string(raw))
	if strings.HasPrefix(a, "S-1-5-21-") {
		// 专业版只绑定系统本次创建的本地标准账号 SID。重建同名账号不会被接受。
		sid, err := windows.StringToSid(a)
		if err != nil {
			return "", err
		}
		user, domain, kind, err := sid.LookupAccount("")
		host, e := os.Hostname()
		if e != nil || err != nil || !strings.EqualFold(host, domain) || kind != windows.SidTypeUser || user == "" {
			return "", errors.New("unknown assigned account")
		}
		verified, _, _, err := windows.LookupSID("", host+"\\"+user)
		if err != nil || !sid.Equals(verified) {
			return "", errors.New("assigned account replaced")
		}
		return user, nil
	}
	if a != "TangqiPlayer" && a != "Kiosk" {
		return "", errors.New("dedicated kiosk required")
	}
	return a, nil
}
func guestOnly() bool {
	a, err := configuredAccount()
	if err != nil {
		return false
	}
	host, err := os.Hostname()
	if err != nil {
		return false
	}
	sid, domain, kind, err := windows.LookupSID("", host+"\\"+a)
	if err != nil || kind != windows.SidTypeUser || !strings.EqualFold(host, domain) {
		return false
	}
	token := windows.GetCurrentProcessToken()
	u, err := token.GetTokenUser()
	if err != nil || !u.User.Sid.Equals(sid) {
		return false
	}
	groups, err := token.GetTokenGroups()
	if err != nil {
		return false
	}
	for _, v := range groups.AllGroups() {
		if v.Sid.IsWellKnown(windows.WinBuiltinAdministratorsSid) {
			return false
		}
	}
	return true
}

// 管道同名不能作为授权依据。核对提供者就是 Windows 服务控制管理器登记的进程。
func servicePeer(c any) bool {
	f, ok := c.(interface{ Fd() uintptr })
	var pid uint32
	if !ok || windows.GetNamedPipeServerProcessId(windows.Handle(f.Fd()), &pid) != nil || pid == 0 {
		return false
	}
	scm, err := windows.OpenSCManager(nil, nil, windows.SC_MANAGER_CONNECT)
	if err != nil {
		return false
	}
	defer windows.CloseServiceHandle(scm)
	n, _ := windows.UTF16PtrFromString(name)
	h, err := windows.OpenService(scm, n, windows.SERVICE_QUERY_STATUS)
	if err != nil {
		return false
	}
	defer windows.CloseServiceHandle(h)
	s := mgr.Service{Handle: h}
	state, err := s.Query()
	return err == nil && state.ProcessId == pid
}

func instructionFor(view surface) instruction {
	fallback := instruction{Message: "正在连接机位服务"}
	ctx, cancel := context.WithTimeout(context.Background(), 600*time.Millisecond)
	defer cancel()
	c, err := winio.DialPipeContext(ctx, pipe)
	if err != nil {
		return fallback
	}
	defer c.Close()
	if !servicePeer(c) {
		return fallback
	}
	c.SetDeadline(time.Now().Add(650 * time.Millisecond))
	if json.NewEncoder(c).Encode(map[string]any{"path": "desktop", "body": map[string]surface{"view": view}}) != nil {
		return fallback
	}
	var r struct {
		Status int
		Data   instruction
	}
	if json.NewDecoder(io.LimitReader(c, 8192)).Decode(&r) != nil || r.Status != 200 {
		return fallback
	}
	return r.Data
}

func inputName() string {
	d, _, _ := ui.NewProc("OpenInputDesktop").Call(0, 0, 1)
	if d == 0 {
		return ""
	}
	defer closeDesktop.Call(d)
	var name [128]uint16
	var used uint32
	ok, _, _ := ui.NewProc("GetUserObjectInformationW").Call(d, 2, uintptr(unsafe.Pointer(&name[0])), uintptr(unsafe.Sizeof(name)), uintptr(unsafe.Pointer(&used)))
	if ok == 0 {
		return ""
	}
	return windows.UTF16ToString(name[:])
}

type desktops struct {
	waiting, normal uintptr
	title           string
}

func (d desktops) current() surface {
	n := inputName()
	switch {
	case strings.EqualFold(n, d.title):
		return lobby
	case strings.EqualFold(n, "Default"):
		return native
	default:
		return unknown // Windows 安全桌面、UAC、切换用户时不抢焦点
	}
}
func (d desktops) show(target surface) bool {
	current := d.current()
	if current == target {
		return true
	}
	if current == unknown {
		return false
	}
	h := d.waiting
	if target == native {
		h = d.normal
	}
	ok, _, _ := switchDesktop.Call(h)
	return ok != 0 && d.current() == target
}

// 当前线程保留在登录时的 Windows 默认桌面。只启动系统 Explorer，不接收路径或启动参数。
func (desktops) openExplorer() bool {
	root, err := windows.GetSystemWindowsDirectory()
	if err != nil {
		return false
	}
	cmd := exec.Command(filepath.Join(root, "explorer.exe"))
	cmd.Dir = root
	if cmd.Start() != nil {
		return false
	}
	go cmd.Wait()
	return true
}

func (desktops) explorerReady() bool {
	win, _, _ := shellWindow.Call()
	return win != 0
}

func runShell() bool {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	if !guestOnly() {
		return false
	}
	var nonce [12]byte
	if _, err := rand.Read(nonce[:]); err != nil {
		return false
	}
	d := desktops{title: "Tangqi-" + hex.EncodeToString(nonce[:])}
	title, _ := windows.UTF16PtrFromString(d.title)
	d.normal, _, _ = ui.NewProc("GetThreadDesktop").Call(uintptr(windows.GetCurrentThreadId()))
	d.waiting, _, _ = ui.NewProc("CreateDesktopW").Call(uintptr(unsafe.Pointer(title)), 0, 0, 0, 0x1cf, 0)
	if d.normal == 0 || d.waiting == 0 {
		return false
	}
	defer closeDesktop.Call(d.waiting)
	ready := make(chan bool, 1)
	updates := make(chan instruction, 1)
	done := make(chan struct{})
	go paintLobby(d.waiting, ready, updates, done)
	if !<-ready {
		return false
	}
	var controller desktopController
	styled := false
	for {
		select {
		case <-done:
			return false
		default:
		}
		cmd := controller.advance(d, instructionFor, time.Now())
		if controller.opened && !styled {
			styled = true
			go applyGuestWallpaper()
		}
		select {
		case updates <- cmd:
		default:
		}
		time.Sleep(500 * time.Millisecond)
	}
}
