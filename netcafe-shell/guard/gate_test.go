package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

const active = `{"instance":"demo","bindingVersion":1,"seat":{"status":"active","usageId":3,"spaceCode":"NB01"}}`

func TestLogin(t *testing.T) {
	now := time.Now()
	var g gate
	if g.observe(false, false, now) {
		t.Fatal("no player")
	}
	g.accept([]byte(active), "demo", now)
	if g.observe(true, false, now) || !g.observe(true, true, now) {
		t.Fatal("only physical console")
	}
	g.accept([]byte(active), "demo", now.Add(4*time.Second))
	if !g.observe(true, true, now.Add(15*time.Second)) || g.observe(true, true, now.Add(16*time.Second)) {
		t.Fatal("heartbeat expiry")
	}
	g.accept([]byte(active), "demo", now.Add(17*time.Second))
	if g.observe(true, true, now.Add(17*time.Second)) {
		t.Fatal("network recovery must not expose prior session")
	}
	g.observe(false, false, now.Add(18*time.Second))
	if !g.observe(true, true, now.Add(19*time.Second)) {
		t.Fatal("new login")
	}
}

func TestIsolation(t *testing.T) {
	now := time.Now()
	cases := []string{
		strings.Replace(active, "demo", "other", 1),
		strings.Replace(active, ":3", ":4", 1),
		strings.Replace(active, ":1", ":2", 1),
		strings.Replace(active, "active", "locked", 1),
		strings.Replace(active, "active", "maintenance", 1),
		strings.Replace(active, "active", "unbound", 1),
		strings.Replace(active, "NB01", "", 1),
		strings.Replace(active, ":3", ":0", 1),
		strings.Replace(active, "{", `{"transferHold":"destination",`, 1),
		"null", "{}", "",
	}
	for _, data := range cases {
		var g gate
		g.accept([]byte(active), "demo", now)
		if !g.observe(true, true, now) {
			t.Fatal("setup")
		}
		g.accept([]byte(data), "demo", now)
		if g.observe(true, true, now) || !g.needsSignOut || g.handoff != 0 {
			t.Fatalf("unexpected access: %s", data)
		}
	}
	var g gate
	if g.observe(true, true, now) {
		t.Fatal("service restart")
	}
	g.accept([]byte(active), "demo", now)
	if g.observe(true, true, now) {
		t.Fatal("inherited login")
	}
	g.observe(false, false, now)
	g.observe(true, true, now)
	g.accept([]byte(active), "demo", now.Add(13*time.Second))
	if g.observe(true, true, now.Add(13*time.Second)) {
		t.Fatal("late renewal")
	}
	g.accept([]byte(`{"instance":"demo","bindingVersion":1,"transferHold":"source","handoff":8,"seat":{"status":"maintenance"}}`), "demo", now)
	if g.observe(true, true, now) || g.handoff != 8 {
		t.Fatal("handoff")
	}
}

func TestLibraryScope(t *testing.T) {
	current := grant{3, 1}
	for _, path := range []string{"request", "options", "end", "end-result", "games", "permit", "launched", "poll", "check", "inventory", "shutdown", "../admin", "lock", "open"} {
		for _, raw := range []string{`{"usageId":3,"bindingVersion":1}`, `{"usageId":2,"bindingVersion":1}`, `{"usageId":3,"bindingVersion":2}`, "{}", "bad"} {
			if allowed(request{path, []byte(raw)}, current) != (raw == `{"usageId":3,"bindingVersion":1}` && strings.Contains("|request|options|end|end-result|games|permit|launched|", "|"+path+"|")) {
				t.Fatal(path, raw)
			}
		}
	}
}

func TestCheck(t *testing.T) {
	for _, mode := range []string{"ok", "wrong-instance", "redirect", "wrong-store", "unbound"} {
		t.Run(mode, func(t *testing.T) {
			s := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch r.URL.Path {
				case "/api/ping":
					if r.Header.Get("Authorization") != "" || r.Header.Get("X-Netcafe-Device") != "" {
						t.Error("private headers on ping")
					}
					if mode == "redirect" {
						http.Redirect(w, r, "/bad", 302)
						return
					}
					if mode == "wrong-instance" {
						fmt.Fprint(w, `{"ok":true,"instance":"other"}`)
						return
					}
					fmt.Fprint(w, `{"ok":true,"instance":"demo"}`)
				case "/api/netcafe/seat/check":
					var body struct {
						StoreID       int
						Hostname, MAC string
					}
					if mode == "wrong-instance" || mode == "redirect" || r.Method != "POST" || r.Header.Get("Authorization") == "" || len(r.Header.Get("X-Netcafe-Boot")) != 64 || json.NewDecoder(r.Body).Decode(&body) != nil || body.StoreID != 1 || body.Hostname != "NB01" || body.MAC == "" {
						t.Error("unexpected check")
					}
					if mode == "wrong-store" {
						w.WriteHeader(403)
						return
					}
					if mode == "unbound" {
						fmt.Fprint(w, `{"instance":"demo","registered":true,"spaceCode":null}`)
						return
					}
					fmt.Fprint(w, `{"instance":"demo","registered":true,"spaceCode":"NB01"}`)
				default:
					t.Error("unexpected request")
				}
			}))
			defer s.Close()
			config := config{s.URL, "demo", strings.Repeat("a", 64), strings.Repeat("b", 64), "02:00:00:00:00:01", 1}
			srv, err := openServer(config, "NB01")
			if err != nil {
				t.Fatal(err)
			}
			srv.client.Transport = s.Client().Transport
			if srv.check(context.Background()) != (mode == "ok") {
				t.Fatal("binding check")
			}
			config.Instance = "other"
			if _, err := openServer(config, "NB01"); err == nil {
				t.Fatal("instance accepted")
			}
		})
	}
}

func TestHandoffRequiresWindowsConfirmation(t *testing.T) {
	var g gate
	now := time.Now()
	g.accept([]byte(active), "demo", now)
	if state, ack := g.report(true, true, false, now); state != "active" || ack != 0 {
		t.Fatal(state, ack)
	}
	g.accept([]byte(`{"instance":"demo","bindingVersion":1,"transferHold":"source","handoff":7,"seat":{"status":"maintenance"}}`), "demo", now)
	for _, interactive := range []bool{true, false} {
		if state, ack := g.report(true, interactive, false, now); state != "" || ack != 0 {
			t.Fatal("unconfirmed", state, ack)
		}
	}
	if state, ack := g.report(true, false, true, now); state != "restarting" || ack != 7 {
		t.Fatal("confirmed, prior player present", state, ack)
	}
	if state, ack := g.report(false, false, false, now); state != "locked" || ack != 7 {
		t.Fatal("signed out", state, ack)
	}
	g.accept([]byte(active), "demo", now)
	if state, ack := g.report(false, false, false, now); state != "locked" || ack != 0 {
		t.Fatal("stale handoff", state, ack)
	}
}
