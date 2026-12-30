package main

import (
	"runtime"
	"strings"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

type rect struct{ Left, Top, Right, Bottom int32 }
type message struct {
	Hwnd           uintptr
	Code           uint32
	WParam, LParam uintptr
	Time           uint32
	X, Y           int32
	Private        uint32
}

var gdi = windows.NewLazySystemDLL("gdi32.dll")
var selectObject = gdi.NewProc("SelectObject")
var deleteObject = gdi.NewProc("DeleteObject")
var fillRect = ui.NewProc("FillRect")
var createBrush = gdi.NewProc("CreateSolidBrush")
var metrics = ui.NewProc("GetSystemMetrics")
var monitors = ui.NewProc("EnumDisplayMonitors")
var peekMessage = ui.NewProc("PeekMessageW")
var dispatchMessage = ui.NewProc("DispatchMessageW")

// 每个显示器单独排版，包含主屏左边或上方的负坐标屏幕。
func monitorList() []rect {
	list := make([]rect, 0, 4)
	monitors.Call(0, 0, monitorCallback, uintptr(unsafe.Pointer(&list)))
	return list
}

var monitorCallback = windows.NewCallback(func(_ uintptr, _ uintptr, r *rect, list *[]rect) uintptr {
	*list = append(*list, *r)
	return 1
})

func metric(i uintptr) int32 { v, _, _ := metrics.Call(i); return int32(v) }
func fill(dc uintptr, r rect, color uintptr) {
	b, _, _ := createBrush.Call(color)
	fillRect.Call(dc, uintptr(unsafe.Pointer(&r)), b)
	deleteObject.Call(b)
}

func label(dc uintptr, text string, r rect, size, weight int32, color uintptr) {
	text = strings.Join(strings.Fields(text), " ")
	if text == "" {
		return
	}
	family, _ := windows.UTF16PtrFromString("Microsoft YaHei UI")
	font, _, _ := gdi.NewProc("CreateFontW").Call(uintptr(-size), 0, 0, 0, uintptr(weight), 0, 0, 0, 1, 0, 0, 5, 0, uintptr(unsafe.Pointer(family)))
	if font == 0 {
		return
	}
	old, _, _ := selectObject.Call(dc, font)
	gdi.NewProc("SetTextColor").Call(dc, color)
	gdi.NewProc("SetBkMode").Call(dc, 1)
	s, err := windows.UTF16PtrFromString(text)
	if err == nil {
		ui.NewProc("DrawTextW").Call(dc, uintptr(unsafe.Pointer(s)), ^uintptr(0), uintptr(unsafe.Pointer(&r)), 0x800|0x8000|0x20|4)
	}
	selectObject.Call(dc, old)
	deleteObject.Call(font)
}

// 固定色和文字由本地绘制。没有网络页面、输入框、通用口令或可点击的管理员入口。
func paintScreen(dc uintptr, area rect, cmd instruction, clock string) {
	const ink = 0x382f16
	const cream = 0xeef5f8
	w, h := area.Right-area.Left, area.Bottom-area.Top
	if w < 1 || h < 1 {
		return
	}
	at := func(x1, y1, x2, y2 int32) rect {
		return rect{area.Left + w*x1/1000, area.Top + h*y1/1000, area.Left + w*x2/1000, area.Top + h*y2/1000}
	}
	size := max(int32(10), min(w/72, h/42))
	fill(dc, at(0, 0, 610, 1000), cream)
	fill(dc, at(610, 0, 1000, 1000), 0x534432)
	for i := int32(0); i < 15; i++ {
		x, y := int32(626)+(i%3)*117, 220+i*33
		fill(dc, at(x, y, min(x+145, 1000), y+4), 0x786d63)
	}
	label(dc, "汤崎    |    电竞休闲区", at(50, 45, 565, 126), size*5/4, 650, ink)
	label(dc, clock, at(820, 40, 993, 135), size*2, 600, cream)
	code := cmd.Code
	if code == "" {
		code = "汤崎"
	}
	label(dc, code, at(46, 260, 585, 546), size*6, 700, ink)
	label(dc, cmd.Message, at(50, 550, 589, 663), size*3/2, 700, ink)
	label(dc, "开台后自动进入 Windows 桌面", at(50, 660, 585, 748), size, 400, 0x63554a)
	fill(dc, at(50, 862, 555, 864), 0xcbcec3)
	label(dc, cmd.Tariff, at(50, 880, 585, 971), size, 400, 0x63554a)
}
func render(win uintptr, cmd instruction, clock string) bool {
	x, y, w, h := metric(76), metric(77), metric(78), metric(79)
	if w <= 0 || h <= 0 {
		return false
	}
	ui.NewProc("SetWindowPos").Call(win, 0, uintptr(x), uintptr(y), uintptr(w), uintptr(h), 0x40)
	dc, _, _ := ui.NewProc("GetDC").Call(win)
	if dc == 0 {
		return false
	}
	defer ui.NewProc("ReleaseDC").Call(win, dc)
	mem, _, _ := gdi.NewProc("CreateCompatibleDC").Call(dc)
	if mem == 0 {
		return false
	}
	defer gdi.NewProc("DeleteDC").Call(mem)
	bmp, _, _ := gdi.NewProc("CreateCompatibleBitmap").Call(dc, uintptr(w), uintptr(h))
	if bmp == 0 {
		return false
	}
	defer deleteObject.Call(bmp)
	old, _, _ := selectObject.Call(mem, bmp)
	defer selectObject.Call(mem, old)
	fill(mem, rect{0, 0, w, h}, 0x534432)
	screens := monitorList()
	if len(screens) == 0 {
		return false
	}
	for _, r := range screens {
		paintScreen(mem, rect{r.Left - x, r.Top - y, r.Right - x, r.Bottom - y}, cmd, clock)
	}
	ok, _, _ := gdi.NewProc("BitBlt").Call(dc, 0, 0, uintptr(w), uintptr(h), mem, 0, 0, 0x00CC0020)
	return ok != 0
}
func paintLobby(d uintptr, ready chan<- bool, updates <-chan instruction, done chan<- struct{}) {
	runtime.LockOSThread()
	// 创建窗口的线程和桌面绑定至其退出，不能交还 Go 线程池。
	defer close(done)
	if ok, _, _ := ui.NewProc("SetThreadDesktop").Call(d); ok == 0 {
		ready <- false
		return
	}
	class, _ := windows.UTF16PtrFromString("STATIC")
	win, _, _ := ui.NewProc("CreateWindowExW").Call(0x80, uintptr(unsafe.Pointer(class)), 0, 0x80000000, 0, 0, 1, 1, 0, 0, 0, 0)
	if win == 0 {
		ready <- false
		return
	}
	defer ui.NewProc("DestroyWindow").Call(win)
	cmd := instruction{Message: "正在连接前台"}
	clock := time.Now().Format("15:04")
	if !render(win, cmd, clock) {
		ready <- false
		return
	}
	ready <- true
	ticker := time.NewTicker(80 * time.Millisecond)
	defer ticker.Stop()
	prev := cmd
	for range ticker.C {
		draw := false
		var m message
		for {
			got, _, _ := peekMessage.Call(uintptr(unsafe.Pointer(&m)), 0, 0, 0, 1)
			if got == 0 {
				break
			}
			if m.Code == 0x12 || m.Code == 0x10 {
				return
			}
			if m.Code == 0x0f || m.Code == 0x7e {
				draw = true
			}
			dispatchMessage.Call(uintptr(unsafe.Pointer(&m)))
		}
		select {
		case cmd = <-updates:
		default:
		}
		next := time.Now().Format("15:04")
		if draw || cmd != prev || next != clock {
			if !render(win, cmd, next) {
				return
			}
			prev, clock = cmd, next
		}
	}
}
