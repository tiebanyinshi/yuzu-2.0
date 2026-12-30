package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const active = `{"instance":"demo","bindingVersion":1,"seat":{"status":"active","usageId":3,"spaceCode":"NB01"}}`

const idle = `{"instance":"demo","bindingVersion":1,"tariff":"39 元/小时","seat":{"status":"locked","spaceCode":"NB01"}}`
const transfer = `{"instance":"demo","bindingVersion":1,"transferHold":"source","handoff":7,"seat":{"status":"maintenance","spaceCode":"NB01"}}`

func TestAutomaticDesktop(t *testing.T) {
	now := time.Now()
	var g gate
	if g.decide(now).Play {
		t.Fatal("cold start")
	}
	g.accept([]byte(idle), "demo", now)
	if c := g.decide(now); c.Play || c.Code != "NB01" || c.Tariff != "39 元/小时" {
		t.Fatal(c)
	}
	g.accept([]byte(active), "demo", now)
	if !g.decide(now).Play {
		t.Fatal("opening should not need any local action")
	}
	if state, _ := g.report(native, now); state != "active" {
		t.Fatal(state)
	}
	g.accept([]byte(active), "demo", now.Add(4*time.Second))
	if !g.decide(now.Add(15*time.Second)).Play || g.decide(now.Add(16*time.Second)).Play || g.needsSignOut {
		t.Fatal("outage must suspend, not sign out")
	}
	now = now.Add(17 * time.Second)
	g.accept([]byte(active), "demo", now)
	if !g.decide(now).Play {
		t.Fatal("same ticket recovery")
	}
	g.accept([]byte(idle), "demo", now)
	if g.decide(now).Play || !g.needsSignOut {
		t.Fatal("must retire at end")
	}
	next := strings.Replace(active, ":3", ":4", 1)
	g.accept([]byte(next), "demo", now)
	if g.decide(now).Play {
		t.Fatal("next player must not see old session")
	}
	g.signedOut()
	if g.decide(now).Play {
		t.Fatal("fresh poll required")
	}
	g.accept([]byte(next), "demo", now)
	if !g.decide(now).Play {
		t.Fatal("second ticket")
	}
}

func TestServiceRecovery(t *testing.T) {
	now := time.Now()
	path := filepath.Join(t.TempDir(), "session.local.json")
	var first gate
	first.accept([]byte(active), "demo", now)
	if first.command(now, unknown, path, 5).Play || first.command(now, native, path, 5).Play ||
		first.command(now, lobby, path+"/missing", 5).Play || first.occupied.UsageID != 0 {
		t.Fatal("unsafe first grant")
	}
	if !first.command(now, lobby, path, 5).Play {
		t.Fatal("first grant")
	}
	for _, response := range []string{active, idle, strings.Replace(active, ":3", ":4", 1), transfer} {
		var next gate
		if next.restore(path, 5) != nil || next.command(now, lobby, path, 5).Play {
			t.Fatal("granted before refresh")
		}
		next.accept([]byte(response), "demo", now)
		if next.command(now, lobby, path, 5).Play != (response == active) || next.needsSignOut != (response != active) {
			t.Fatal(response)
		}
	}
	var fresh gate
	if fresh.restore(path, 6) != nil || fresh.occupied.UsageID != 0 {
		t.Fatal("new login")
	}
	fresh.accept([]byte(strings.Replace(active, ":3", ":4", 1)), "demo", now)
	if !fresh.command(now, lobby, path, 6).Play {
		t.Fatal("new desktop")
	}
	if os.WriteFile(path, []byte("{}"), 0600) != nil || fresh.restore(path, 6) == nil {
		t.Fatal("corrupt lease")
	}
}

func TestIsolation(t *testing.T) {
	now := time.Now()
	for _, data := range []string{
		strings.Replace(active, "demo", "other", 1),
		strings.Replace(active, "active", "unbound", 1),
		strings.Replace(active, "active", "maintenance", 1),
		strings.Replace(active, "NB01", "", 1),
		strings.Replace(active, ":3", ":0", 1),
		strings.Replace(active, "{", `{"transferHold":"destination",`, 1),
		"null", "{}", "",
	} {
		var g gate
		g.accept([]byte(active), "demo", now)
		g.decide(now)
		g.accept([]byte(data), "demo", now)
		if g.decide(now).Play || g.handoff != 0 || g.needsSignOut {
			t.Fatalf("invalid response %q", data)
		}
	}
	for _, data := range []string{strings.Replace(active, ":3", ":4", 1), strings.Replace(active, ":1", ":2", 1)} {
		var g gate
		g.accept([]byte(active), "demo", now)
		g.decide(now)
		g.accept([]byte(data), "demo", now.Add(time.Minute))
		if g.decide(now.Add(time.Minute)).Play || !g.needsSignOut {
			t.Fatal("unsafe fast reopen")
		}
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
	now := time.Now()
	var g gate
	g.accept([]byte(active), "demo", now)
	g.decide(now)
	g.accept([]byte(transfer), "demo", now)
	if g.decide(now).Play || !g.needsSignOut {
		t.Fatal("handoff")
	}
	for _, v := range []surface{native, unknown, lobby} {
		if state, ack := g.report(v, now); state != "restarting" || ack != 0 {
			t.Fatal("must sign out first", state, ack)
		}
	}
	g.signedOut()
	if _, ack := g.report(unknown, now); ack != 0 {
		t.Fatal("unknown screen")
	}
	if state, ack := g.report(lobby, now); state != "locked" || ack != 7 {
		t.Fatal("fresh clean lobby", state, ack)
	}
	if _, ack := g.report(lobby, now.Add(maxAge)); ack != 0 {
		t.Fatal("expired")
	}
	g.accept([]byte(active), "demo", now)
	if _, ack := g.report(lobby, now); ack != 0 {
		t.Fatal("stale handoff")
	}
}
