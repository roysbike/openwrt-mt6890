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

## Limits

- IPv4 only: the LAN has no routed IPv6.
- Domain-name groups are resolved by the router, so subdomains that are not
  listed are not covered.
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
