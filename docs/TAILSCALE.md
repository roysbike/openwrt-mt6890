# Tailscale

Network > Tailscale: reach the router and its LAN from anywhere through your
tailnet, or use the router as an exit node.

## Install (once per router)

The image ships `tailscaled` (CLI included) xz-compressed (~7.4 MB) as
`/usr/lib/mt6890-tailscale/tailscaled.xz`, built by `scripts/build-tailscale.sh` from the
release tag on GitHub with the OpenWrt package's tags and version stamp (default 1.106.4;
OpenWrt 24.10 only has 1.80.x, which the admin console flags as vulnerable; `TS_VERSION`
picks another). The login state in `/etc/tailscale/` is kept across firmware updates.

To put a newer version on a running router without reflashing:

    scripts/install-tailscale.sh root@<router> [-i <ssh key>]

It writes the same file to the overlay (it then shadows the image's copy until the next
firmware update).

## Use

1. Network > Tailscale: tick **Enable Tailscale**, Save & apply.
2. **Log in to Tailscale** opens the login; add the router to your tailnet.
3. In the Tailscale admin console approve the LAN route (and the exit node,
   if ticked): Machines -> the router -> Edit route settings.

## How it is wired

- `/etc/init.d/mt6890-tailscale` unpacks the binary to `/tmp/mt6890-tailscale`
  and runs `tailscaled` (about 60 MB of RAM).
- `tailscaled` does not touch the firewall (`--netfilter-mode=off`): fw3 would
  remove its rules on every reload. On first start the service adds a
  `tailscale` interface (tailscale0) and firewall zone (input/forward accept)
  with forwardings tailscale<->lan and tailscale->wan (exit node), and an
  mwan3 rule that keeps 100.64.0.0/10 off the WAN policies.
- Settings (`/etc/config/mt6890-tailscale`): `enabled`, `lan_access` (advertise
  the LAN subnet), `exit_node`. `/etc/init.d/mt6890-tailscale up` hands them to
  tailscale (`up --reset`, MagicDNS off: the router keeps its own DNS).
- VPN routing never sends 100.64.0.0/10 to a VPN.

## SSH and the web UI over the tailnet

The `tailscale` zone accepts input, and dropbear/uhttpd listen on all
addresses, so `ssh root@<router's 100.x address>` and `http://<100.x>/` work
from any device in the tailnet.

## Stuck after boot

Started before the uplink, tailscaled sometimes stays on "Unable to connect to
the Tailscale coordination server" and the router is unreachable over the
tailnet. A hotplug hook (`/etc/hotplug.d/iface/95-mt6890-tailscale`) checks
20 s after WAN or Ethernet WAN comes up, and cron runs
`/etc/init.d/mt6890-tailscale watchdog` every 5 min; either restarts
tailscaled (at most every 10 min).
