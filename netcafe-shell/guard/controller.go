package main

import "time"

type desktopHost interface {
	current() surface
	show(surface) bool
	explorerReady() bool
	openExplorer() bool
}

type desktopController struct {
	opened                   bool
	nextLaunch, waitingSince time.Time
}

// 冷启动或外壳重启时先隐藏原桌面。只有取得授权且 Explorer 就绪，才能切入。
// 遇到系统安全桌面或管理员切换用户，不代登录、不抢焦点。
func (c *desktopController) advance(d desktopHost, ask func(surface) instruction, now time.Time) instruction {
	view := d.current()
	if !c.opened && view == native {
		d.show(lobby)
		view = d.current()
	}
	cmd := ask(view)
	if view == unknown || d.current() == unknown {
		c.opened = false
		return instruction{}
	}
	if !cmd.Play {
		c.opened = false
		c.waitingSince = time.Time{}
		d.show(lobby)
		return cmd
	}
	ready := d.explorerReady()
	c.opened = ready && d.show(native)
	if c.opened {
		c.waitingSince = time.Time{}
		return cmd
	}
	if c.waitingSince.IsZero() {
		c.waitingSince = now
	}
	cmd.Message = "正在进入 Windows 桌面"
	if !d.show(lobby) || now.Sub(c.waitingSince) >= 15*time.Second {
		cmd.Message = "桌面未就绪，请联系前台核对计时"
	} else if !ready && !now.Before(c.nextLaunch) {
		if !d.openExplorer() {
			cmd.Message = "无法启动桌面，请联系前台"
		}
		c.nextLaunch = now.Add(8 * time.Second)
	}
	return cmd
}
