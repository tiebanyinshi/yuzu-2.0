package main

import (
	"testing"
	"time"
)

type testDesktop struct {
	view              surface
	ready, failSwitch bool
	starts            int
}

func (d *testDesktop) current() surface    { return d.view }
func (d *testDesktop) explorerReady() bool { return d.ready }
func (d *testDesktop) openExplorer() bool  { d.starts++; return true }
func (d *testDesktop) show(v surface) bool {
	if d.view == unknown {
		panic("cannot take over system screen")
	}
	if d.failSwitch && v == native {
		return false
	}
	d.view = v
	return true
}

func TestFrontDeskOnly(t *testing.T) {
	now := time.Now()
	var c desktopController
	var g gate
	d := &testDesktop{view: native}
	path := t.TempDir() + "/session.local.json"
	ask := func(v surface) instruction { return g.command(now, v, path, 5) }
	step := func(want surface) {
		t.Helper()
		c.advance(d, ask, now)
		if d.view != want {
			t.Fatalf("got %v expected %v", d.view, want)
		}
	}
	step(lobby)
	g.accept([]byte(active), "demo", now)
	step(lobby)
	step(lobby)
	if d.starts != 1 {
		t.Fatal("duplicate Explorer")
	}
	d.ready = true
	d.failSwitch = true
	step(lobby)
	d.failSwitch = false
	step(native)
	now = now.Add(maxAge)
	step(lobby)
	g.accept([]byte(active), "demo", now)
	step(native)
	d.view = unknown
	step(unknown)
	d.view = native
	g.accept([]byte(idle), "demo", now)
	step(lobby)
	if !g.needsSignOut || d.starts != 1 {
		t.Fatal("must retire on confirmation")
	}
}

func TestNoDesktopTakeover(t *testing.T) {
	now := time.Now()
	var c desktopController
	d := &testDesktop{view: lobby, ready: true}
	c.advance(d, func(surface) instruction {
		d.view = unknown
		return instruction{Play: true}
	}, now)
	if c.opened || d.view != unknown || d.starts != 0 {
		t.Fatal("system desktop")
	}
	d.view = lobby
	d.ready = false
	ask := func(surface) instruction { return instruction{Play: true} }
	c.advance(d, ask, now)
	r := c.advance(d, ask, now.Add(16*time.Second))
	if r.Message != "桌面未就绪，请联系前台核对计时" || d.starts != 1 || c.opened {
		t.Fatal("failed startup")
	}
}
