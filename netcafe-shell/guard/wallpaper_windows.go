package main

import (
	"os"
	"path/filepath"
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"
)

// 只在专业版专用用户获准打开原生桌面后调用一次。壁纸失败不占用值守循环。
// 不写用户配置文件、不更改设备策略，保留 Windows 自己的缩放方式。
func applyGuestWallpaper() {
	exe, err := os.Executable()
	if err != nil || !guestOnly() {
		return
	}
	dir := filepath.Dir(exe)
	raw, err := os.ReadFile(filepath.Join(dir, "guard.user"))
	if err != nil || !strings.HasPrefix(strings.TrimSpace(string(raw)), "S-1-5-21-") {
		return
	}
	path := filepath.Join(dir, "TangqiMoon.bmp")
	fi, err := os.Lstat(path)
	if err != nil || !fi.Mode().IsRegular() || fi.Size() != 54+2560*1440*3 {
		return
	}
	name, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return
	}
	const spiSetDesktopWallpaper = 0x0014
	ui.NewProc("SystemParametersInfoW").Call(spiSetDesktopWallpaper, 0, uintptr(unsafe.Pointer(name)), 0)
}
