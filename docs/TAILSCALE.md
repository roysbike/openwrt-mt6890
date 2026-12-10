# Tailscale

Network > Tailscale: reach the router and its LAN from anywhere through your
tailnet, or use the router as an exit node.

## Install (once per router)

The binary is not in the firmware image (23 MB). From this repository:

    scripts/install-tailscale.sh root@<router> [-i <ssh key>]

It downloads the official OpenWrt 24.10 package on your computer, checks it
against the OpenWrt package index, and stores `tailscaled` xz-compressed
(~6 MB) as `/usr/lib/mt6890-tailscale/tailscaled.xz`. It is kept across
firmware updates, like the login state in `/etc/tailscale/`.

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
