# VPN routing: only chosen apps through a VPN

Network → **VPN routing** sends the traffic of selected services (Telegram,
WhatsApp/Meta, X, Zoom, Google/YouTube, or your own list) through a VPN, while
everything else keeps using 5G directly.

## How it works

- Services are recognised by their networks: the IPv4 prefixes announced by
  their ASNs (the same data bgp.he.net shows under *Prefixes*), downloaded
  from RIPEstat and refreshed every Sunday 03:40 (`/etc/mt6890-vpnroute/*.lst`).
- `mt6890-vpnroute apply` puts them in ipset `vpnroute_v4`. Packets from the LAN to
  those networks get fwmark `0x10000`, and `ip rule prio 1500` sends that mark to
  table 200. Table 200 has a default route via the VPN device, plus MASQUERADE
  and forward accept rules for it.
- If the VPN is down, table 200 is empty and traffic goes direct. With the kill
  switch on, it is `unreachable` instead.
- Re-applied on VPN up/down (hotplug), on firewall reload (fw3 include), and at boot.
- Only IPv4: the LAN has no routed IPv6.

## Example: Telegram calls through a VPN

1. Get an OpenVPN config (`.ovpn`) from any VPN provider, for a server where
   Telegram works.
2. Network → VPN routing → *Add an OpenVPN config*: choose the file, enter the
   login/password if the provider gave one, then **Save connection**.
   - The router strips options that run scripts or redirect all traffic.
   - It adds `dev tun9` and `route-nopull`, so the VPN never becomes the default
     route.
3. Under *Routing*, tick **Use the VPN for the services below** and
   **Telegram (chats and calls)**, then **Save & Apply**. The lists are
   downloaded a few seconds later.
4. The status box shows *Routing through VPN*, the number of networks, and the
   packets routed so far.

Telegram ASNs used: AS62041, AS62014, AS59930, AS44907, AS211157.

## Own list / CLI

```
uci add_list mt6890-vpnroute.custom.asn='AS12345'
uci add_list mt6890-vpnroute.custom.prefix='203.0.113.0/24'
uci set mt6890-vpnroute.custom.enabled=1
uci set mt6890-vpnroute.main.enabled=1
uci commit mt6890-vpnroute
mt6890-vpnroute update          # fetch lists, then apply
mt6890-vpnroute status          # JSON
```

WireGuard or any other tunnel works too: set `mt6890-vpnroute.main.device` to its
device (`wg0`, `tun0`) or netifd interface name.

Limits:
- Services that sit on shared CDNs (Cloudflare, Akamai) are not covered by their
  own ASN.
- Google/YouTube is large (thousands of networks).
