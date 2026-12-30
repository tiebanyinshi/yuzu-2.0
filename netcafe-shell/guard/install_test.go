package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestInstallPlan(t *testing.T) {
	for _, mode := range []string{"ok", "busy", "unbound", "old", "redirect", "wrong-site", "wrong-reply"} {
		t.Run(mode, func(t *testing.T) {
			s := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch r.URL.Path {
				case "/api/ping":
					if r.Header.Get("Authorization") != "" {
						t.Error("leaked key")
					}
					if mode == "wrong-site" {
						fmt.Fprint(w, `{"ok":true,"instance":"prod"}`)
						return
					}
					if mode == "redirect" {
						http.Redirect(w, r, "/wrong", 302)
						return
					}
					fmt.Fprint(w, `{"ok":true,"instance":"demo"}`)
				case "/api/netcafe/seat/check":
					var req struct {
						Install  bool
						StoreID  int
						Hostname string
					}
					if mode == "wrong-site" || json.NewDecoder(r.Body).Decode(&req) != nil || !req.Install || req.StoreID != 1 || req.Hostname != "NB01" || r.Method != "POST" {
						t.Error("unexpected request")
					}
					if mode == "busy" {
						w.WriteHeader(409)
						return
					}
					if mode == "old" {
						fmt.Fprint(w, `{"instance":"demo","registered":true,"spaceCode":"NB01"}`)
						return
					}
					site := "demo"
					if mode == "wrong-reply" {
						site = "prod"
					}
					fmt.Fprintf(w, `{"instance":"%s","registered":%t,"spaceCode":"NB01","executables":["A/game.exe"],"unknown":"secret"}`, site, mode != "unbound")
				default:
					t.Error("no heartbeat during install")
				}
			}))
			defer s.Close()
			conf := config{s.URL, "demo", strings.Repeat("a", 64), strings.Repeat("b", 64), "02:00:00:00:00:01", 1}
			srv, _ := openServer(conf, "NB01")
			srv.client.Transport = s.Client().Transport
			var out strings.Builder
			want := planUnavailable
			if mode == "busy" {
				want = planBusy
			}
			if mode == "ok" {
				want = planOK
			}
			if srv.installPlan(context.Background(), `D:\Games`, &out) != want {
				t.Fatal(mode)
			}
			if mode != "ok" && out.Len() != 0 || strings.Contains(out.String(), conf.SiteKey) || strings.Contains(out.String(), conf.DeviceKey) || strings.Contains(out.String(), "secret") {
				t.Fatal("unexpected output")
			}
		})
	}
}
