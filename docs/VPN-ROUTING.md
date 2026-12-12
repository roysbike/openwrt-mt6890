# VPN routing: chosen services through chosen VPNs

Network → **VPN routing** sends selected services through VPNs, each group
through its own VPN. Everything else keeps using 5G directly. Example from the
UAE:

| Group | Sent via | Why |
|---|---|---|
| All Russian IP addresses + Russian sites closed to foreign visitors | VPN "Russia" (server in RU) | Gosuslugi, banks, and RU sites that block foreign IPs |
| Telegram, WhatsApp (Meta) | VPN "Calls and messengers" (server where calls work) | voice calls are blocked in the UAE |
| everything else | direct over 5G | fastest |

## Ready-made groups and where they come from

| Group | Source (refreshed every Sunday 03:40) |
|---|---|
| All Russian IP addresses (~8.7k networks) | [ipverse/rir-ip](https://github.com/ipverse/rir-ip): RIR delegation data, updated daily |
| Russian sites closed to foreign visitors | [itdoginfo/allow-domains](https://github.com/itdoginfo/allow-domains) `Russia/outside-raw.lst` |
| Telegram | itdoginfo `Subnets/IPv4/telegram.lst` + ASNs AS62041 AS62014 AS59930 AS44907 AS211157 (RIPEstat, as on bgp.he.net) |
| WhatsApp / Instagram / Facebook | itdoginfo `Subnets/IPv4/meta.lst` + AS32934 |
| Discord, Google Meet, X | itdoginfo `Subnets/IPv4/*.lst` |
| Zoom, Google/YouTube | ASNs via RIPEstat |
| TikTok | itdoginfo `Services/tiktok.lst` (domain names) |
| RuTracker | `rutracker.org`, `.net`, `.cc` and the `t-ru.org` trackers; via the first VPN (EU) |
| My list | your own ASNs, networks and domain names |

Each group has a "via <VPN>" selector. VPNs are added with **Add VPN…**.

## How it works

- `/usr/sbin/mt6890-vpnroute update` downloads the lists to `/etc/mt6890-vpnroute/<service>.lst`
  (networks) and `.dom` (names), keeping the old list if a download fails.
  `apply` builds three ipsets per VPN:
  - `vr_n_<vpn>`: networks of specific services;
  - `vr_d_<vpn>`: addresses of listed names, re-resolved every 30 min, 2 h
    timeout;
  - `vr_b_<vpn>`: broad groups such as a whole country.
- VPN number *n* (config order) owns fwmark `n<<16` under mask `0xf0000`,
  routing table `200+n`, and `ip rule` priority `1500+n`.
  - LAN packets get the mark of the **first** matching set, in the order
    specific → names → broad, so Telegram keeps its own VPN even if a country
    list contains its networks.
  - Names also cover their subdomains: the DPI agent (netifyd) sees the
    TLS SNI / HTTP Host of each new connection and adds the address of any
    subdomain of a listed name to `vr_d_<vpn>` (from `/tmp/vpnroute.names`).
    The very first connection to a new subdomain may still go direct.
  - The router's own traffic is marked the same way (mangle OUTPUT), e.g.
    Asterisk registering with a SIP provider that only accepts Russian
    addresses, or the Telegram bot. sing-box marks its own connections to
    the VPN servers `0x100000`, and those are skipped, so a server whose
    address is on a list cannot loop into its own tunnel.
  - Each table has a default route via the VPN device, plus MASQUERADE and
    forward accept rules.
- If a VPN is down, its table is empty and its services go direct, or are
  `unreachable` with the kill switch on.
- It re-applies on VPN up/down (hotplug for tun*/wg*), on firewall reload
  (fw3 include), and at boot. Runs are serialised with flock.
- OpenVPN configs are pasted per VPN and become `/etc/openvpn/vr_<vpn>.ovpn`
  on that VPN's `tunNN` device.
  - Options that run scripts, write files or redirect all traffic are removed.
  - `route-nopull` is added, so a VPN never becomes the default route.
- WireGuard or any other tunnel works too: set the VPN's device to `wg0`, `tun0`,
  etc.

## Everything through a VPN, except chosen groups

Two options turn the routing around:

- **All other traffic** (in a VPN's *Settings*): every LAN destination that no
  enabled service matches goes through that VPN. LAN, carrier-grade NAT,
  link-local and multicast addresses never do. The router's own traffic
  (Asterisk, Telegram bot, updates) is not affected: only the services catch it.
- **direct (no VPN)** as a service's VPN: its networks and names always go
  straight out through the SIM / Ethernet WAN, even with a default VPN.

Order: specific services (Telegram, a domain list) -> direct services ->
broad services (a whole country) -> the default VPN. So "All Russian IP
addresses" set to *direct* plus an EU VLESS tunnel with *All other traffic*
sends Russian sites direct and everything else to Europe, while Gosuslugi and
banks (closed to foreign addresses) can still use a Russian VPN.

A VLESS tunnel's device is up while sing-box runs, even when no server
answers: with *All other traffic* on, the LAN then has no internet until a
server answers again (the other servers of the tunnel take over first).

## Own groups

**Add my group…** creates a group of your own (as many as needed).
- Contents: ASNs, networks and domain names, one per line.
- Each group picks its own VPN, e.g. "Bank" via a VPN in one country, "Work" via another.
- Domain names are resolved by the router every 30 minutes (the name and `www.`).
  Other subdomains join the group when a device first connects to them (see "How it works").
- **A name covers all its subdomains.** Before you add a whole domain, check that it
  does not also hold a service that must stay direct. Example: `novofon.ru` would also
  send `sip.novofon.ru` (the phone line) into the VPN. For the Novofon website, list
  `novofon.com`, `www.novofon.ru` and `my.novofon.ru` instead (`novofon.ru` only redirects
  to `novofon.com`).
- A group added from the CLI gets its lists only after `mt6890-vpnroute update`;
  a restart alone does not build them.

## VLESS from a subscription (Remnawave and others)

A VPN can also be a set of VLESS servers from a subscription instead of an
OpenVPN config.

1. Paste the subscription link under **VLESS subscription** and press **Fetch servers**.
   - The router asks as a sing-box client first; Remnawave then answers with a sing-box config.
   - Otherwise it reads `vless://` / `trojan://` links, plain or base64.
   - The list is refreshed every night (04:20).
2. On a VPN card press **VLESS (subscription)** and tick **locations**.
   - A location is a server name without its trailing number or `NEW`:
     `🇩🇪 Germany 1…5` → `🇩🇪 Germany`, `🏳️ Reserve [TOP] 2` → `🏳️ Reserve [TOP]`.
   - Every server of a ticked location is used, including ones the panel adds later.
   - Single servers can be ticked as well.
3. Send groups to that VPN as usual.

| Piece | What it does |
|---|---|
| `/etc/init.d/mt6890-vless` | runs sing-box (`/tmp/mt6890-vless`), one TUN device `sb_<vpn>` per VLESS VPN; starts whenever a VLESS VPN has servers, so the page can show delays |
| failover | several servers → `urltest`: every minute each is timed against `gstatic.com/generate_204`, the fastest that answers is used; a dead one is left at the next check (measured: 30 s), open connections move too |
| `/usr/sbin/mt6890-vless update` | fetch + parse (`/usr/libexec/mt6890-vless/gen.uc`) into `/etc/mt6890-vless/servers.json` (mode 600, kept on upgrade) |
| firewall | `INPUT -i sb_+ ACCEPT`: sing-box's TUN stack hands connections to its own listener on that device (input policy is DROP) |
| binary | sing-box built by `scripts/build-sing-box.sh` with only `with_utls,with_clash_api,with_quic`, stored xz-compressed (~9 MB) and unpacked to RAM (~35 MB) |

Supported: VLESS (TCP/Reality, WS, gRPC, HTTPUpgrade), Trojan, Hysteria2 (QUIC).
Not supported: the `xhttp` transport (not in sing-box); such servers are listed greyed out.

## Limits

- IPv4 only: the LAN has no routed IPv6.
- Domain-name groups are resolved by the router. A subdomain that is not listed
  goes direct until a device has opened it once.
  - dnsmasq-based ipsets are not possible here: OpenWrt 24.10's `dnsmasq-full`
    has only nftset, and this 4.19 vendor kernel uses iptables.
  - Devices that use their own encrypted DNS still match by IP, because they
    reach the same addresses.
- Services hosted on shared CDNs are only partly covered by their own ASN/list.
- Google/YouTube is large (thousands of networks).

## CLI

```
uci set mt6890-vpnroute.main.enabled=1
uci set mt6890-vpnroute.telegram.enabled=1
uci set mt6890-vpnroute.telegram.tunnel=calls
uci add_list mt6890-vpnroute.custom.domain='example.ru'
uci commit mt6890-vpnroute
mt6890-vpnroute update     # download, then apply
mt6890-vpnroute status     # JSON
```

## When a VPN stops answering

Every minute `mt6890-vpnroute health` sends a request through each VPN in use
(`curl --interface <device>` to two generate_204 URLs). After 2 failures in a
row the VPN counts as down: its policy route is withdrawn and its traffic goes
direct (or is blocked with the kill switch); the page shows "No server
answers". The probes go on through the device, and the first one that gets an
answer puts the traffic back. A VLESS tunnel that stops answering also fetches
the subscription again (servers may have changed). A failed subscription
update keeps the old server list and is retried every 30 min
(`mt6890-vless retry`, cron every 10 min).
