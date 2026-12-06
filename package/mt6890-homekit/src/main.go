// mt6890-homekit: HomeKit bridge for the D-Link DWR-2000M (fork addition).
//
// Accessories (config /var/run/mt6890-homekit.json, written by the init
// script from /etc/config/mt6890-homekit):
//   - one occupancy sensor per chosen device (phone at home = on Wi-Fi/LAN)
//   - "Anyone home" occupancy sensor
//   - "Internet" contact sensor (closed = the router is online)
// Pairings live in the store directory (flash), so they survive reboots.
package main

import (
	"context"
	"encoding/json"
	"log"
	"os"
	"os/exec"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/brutella/hap"
	"github.com/brutella/hap/accessory"
	"github.com/brutella/hap/service"
)

type Device struct {
	Name string `json:"name"`
	MAC  string `json:"mac"`
}

type Config struct {
	Name     string   `json:"name"`
	Pin      string   `json:"pin"`
	Store    string   `json:"store"`
	Iface    string   `json:"iface"`
	Port     string   `json:"port"`
	Devices  []Device `json:"devices"`
	Anyone   bool     `json:"anyone"`
	Internet bool     `json:"internet"`
	AwaySecs int      `json:"away_seconds"`
}

type presence struct {
	acc      *accessory.A
	svc      *service.OccupancySensor
	mac      string
	lastSeen time.Time
}

func run(name string, args ...string) string {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	out, _ := exec.CommandContext(ctx, name, args...).Output()
	return string(out)
}

// MACs present now: Wi-Fi associations plus LAN neighbours that answer.
func presentMACs(iface string) map[string]bool {
	m := map[string]bool{}
	for _, l := range strings.Split(run("ip", "-4", "neigh", "show", "dev", iface), "\n") {
		f := strings.Fields(l)
		if len(f) >= 4 && f[1] == "lladdr" {
			st := f[len(f)-1]
			if st == "REACHABLE" || st == "DELAY" || st == "PROBE" {
				m[strings.ToUpper(f[2])] = true
			}
		}
	}
	var devs struct {
		Devices []string `json:"devices"`
	}
	json.Unmarshal([]byte(run("ubus", "call", "iwinfo", "devices")), &devs)
	for _, d := range devs.Devices {
		if strings.HasPrefix(d, "apcli") {
			continue
		}
		var a struct {
			Results []struct {
				MAC string `json:"mac"`
			} `json:"results"`
		}
		json.Unmarshal([]byte(run("ubus", "call", "iwinfo", "assoclist", `{"device":"`+d+`"}`)), &a)
		for _, r := range a.Results {
			m[strings.ToUpper(r.MAC)] = true
		}
	}
	return m
}

func internetUp() bool {
	for _, n := range []string{"wan", "ethwan"} {
		var s struct {
			Up bool `json:"up"`
		}
		if json.Unmarshal([]byte(run("ubus", "call", "network.interface."+n, "status")), &s) == nil && s.Up {
			return true
		}
	}
	return false
}

func main() {
	path := "/var/run/mt6890-homekit.json"
	if len(os.Args) > 1 {
		path = os.Args[1]
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		log.Fatal(err)
	}
	var c Config
	if err := json.Unmarshal(raw, &c); err != nil {
		log.Fatal(err)
	}
	if c.AwaySecs <= 0 {
		c.AwaySecs = 600
	}

	bridge := accessory.NewBridge(accessory.Info{Name: c.Name, Manufacturer: "D-Link (fork)", Model: "DWR-2000M", Firmware: "1.0"})
	var accs []*accessory.A
	var people []*presence
	for _, d := range c.Devices {
		a := accessory.New(accessory.Info{Name: d.Name, Manufacturer: "DWR-2000M", Model: "Presence", SerialNumber: d.MAC}, accessory.TypeSensor)
		s := service.NewOccupancySensor()
		a.AddS(s.S)
		accs = append(accs, a)
		people = append(people, &presence{acc: a, svc: s, mac: strings.ToUpper(d.MAC)})
	}
	var anyone *service.OccupancySensor
	if c.Anyone && len(people) > 0 {
		a := accessory.New(accessory.Info{Name: "Anyone home", Manufacturer: "DWR-2000M", Model: "Presence", SerialNumber: "anyone"}, accessory.TypeSensor)
		anyone = service.NewOccupancySensor()
		a.AddS(anyone.S)
		accs = append(accs, a)
	}
	var inet *service.ContactSensor
	if c.Internet {
		a := accessory.New(accessory.Info{Name: "Internet", Manufacturer: "DWR-2000M", Model: "Uplink", SerialNumber: "internet"}, accessory.TypeSensor)
		inet = service.NewContactSensor()
		a.AddS(inet.S)
		accs = append(accs, a)
	}

	fs := hap.NewFsStore(c.Store)
	server, err := hap.NewServer(fs, bridge.A, accs...)
	if err != nil {
		log.Fatal(err)
	}
	server.Pin = c.Pin
	if c.Iface != "" {
		server.Ifaces = []string{c.Iface}
	}
	if c.Port != "" {
		server.Addr = ":" + c.Port
	}

	ctx, cancel := context.WithCancel(context.Background())
	sig := make(chan os.Signal, 1)
	signal.Notify(sig, os.Interrupt, syscall.SIGTERM)
	go func() { <-sig; cancel() }()

	update := func() {
		now := time.Now()
		here := presentMACs(c.Iface)
		any := false
		for _, p := range people {
			if here[p.mac] {
				p.lastSeen = now
			}
			home := !p.lastSeen.IsZero() && now.Sub(p.lastSeen) < time.Duration(c.AwaySecs)*time.Second
			v := 0
			if home {
				v = 1
				any = true
			}
			if p.svc.OccupancyDetected.Value() != v {
				p.svc.OccupancyDetected.SetValue(v)
			}
		}
		if anyone != nil {
			v := 0
			if any {
				v = 1
			}
			if anyone.OccupancyDetected.Value() != v {
				anyone.OccupancyDetected.SetValue(v)
			}
		}
		if inet != nil {
			v := 1 // contact not detected = open = offline
			if internetUp() {
				v = 0
			}
			if inet.ContactSensorState.Value() != v {
				inet.ContactSensorState.SetValue(v)
			}
		}
	}
	update()
	go func() {
		t := time.NewTicker(15 * time.Second)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				update()
			}
		}
	}()
	log.Printf("homekit bridge %q: %d accessories", c.Name, len(accs))
	if err := server.ListenAndServe(ctx); err != nil && ctx.Err() == nil {
		log.Fatal(err)
	}
}
