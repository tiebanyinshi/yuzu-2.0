package main

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"time"
)

// 每次放行前，先在服务专用目录持久化登录标识和使用单。没有钥匙、手牌或 Windows 凭据。
// 服务崩溃后，同一个登录会话不能被误认为新桌面；损坏或不可写时停留在待机页。
type lease struct {
	Login  uint64
	Ticket grant
}

func (g *gate) restore(path string, login uint64) error {
	raw, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	var previous lease
	if json.Unmarshal(raw, &previous) != nil || previous.Login == 0 || previous.Ticket.UsageID < 1 || previous.Ticket.BindingVersion < 1 {
		return errors.New("invalid desktop lease")
	}
	if previous.Login == login {
		g.occupied = previous.Ticket
		g.grant = grant{}
		g.body = nil
		g.confirmed = time.Time{}
	}
	return nil
}

func saveLease(path string, l lease) error {
	f, err := os.CreateTemp(filepath.Dir(path), ".seat-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	err = json.NewEncoder(f).Encode(l)
	if err == nil {
		err = f.Sync()
	}
	closed := f.Close()
	if err != nil {
		return err
	}
	if closed != nil {
		return closed
	}
	return os.Rename(f.Name(), path)
}

func (g *gate) command(now time.Time, view surface, path string, login uint64) instruction {
	if view == unknown || login == 0 {
		return instruction{}
	}
	if !g.needsSignOut && g.fresh(now) && g.occupied.UsageID == 0 {
		if view != lobby || saveLease(path, lease{login, g.grant}) != nil {
			return instruction{Code: g.code, Message: "桌面未就绪，请联系前台"}
		}
	}
	return g.decide(now)
}
