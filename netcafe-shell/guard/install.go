package main

import (
	"context"
	"encoding/json"
	"io"
)

// 安装程序先核对匿名实例，再只读查询绑定和空闲状态。输出不含凭据和使用单。
const (
	planOK          = 0
	planUnavailable = 4
	planBusy        = 5
)

func (s *server) installPlan(ctx context.Context, games string, out io.Writer) int {
	if !s.ping(ctx) || games == "" {
		return planUnavailable
	}
	payload, _ := json.Marshal(map[string]any{"mac": s.MAC, "hostname": s.hostname, "storeId": s.StoreID, "install": true})
	code, data := s.post(ctx, "check", payload)
	if code == 409 {
		return planBusy
	}
	var probe struct {
		Instance, SpaceCode string
		Registered          bool
		Executables         []string
	}
	if code != 200 || json.Unmarshal(data, &probe) != nil || probe.Instance != s.Instance || probe.SpaceCode == "" || !probe.Registered || probe.Executables == nil || len(probe.Executables) > 2000 {
		return planUnavailable
	}
	if json.NewEncoder(out).Encode(map[string]any{
		"desktop":     map[string]any{"instance": s.Instance, "origin": s.Origin, "mac": s.MAC, "gamesRoot": games},
		"executables": probe.Executables, "spaceCode": probe.SpaceCode,
	}) != nil {
		return planUnavailable
	}
	return planOK
}
