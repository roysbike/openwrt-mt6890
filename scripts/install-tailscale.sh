#!/bin/sh
# Put Tailscale on a router running this firmware (no internet needed on the
# router): downloads the official OpenWrt 24.10 package on this computer,
# checks it against the OpenWrt package index, stores tailscaled xz-compressed
# as /usr/lib/mt6890-tailscale/tailscaled.xz and reloads the Tailscale page.
#   scripts/install-tailscale.sh root@192.168.70.254 [ssh options...]
# Then enable it under Network > Tailscale and log in.
set -eu
DEST=${1:?usage: $0 root@router [ssh options]}; shift
REL=${OPENWRT_RELEASE:-24.10.8}
U=https://downloads.openwrt.org/releases/$REL/packages/aarch64_cortex-a53/packages
W=$(mktemp -d); trap 'rm -rf "$W"' EXIT
curl -fsS "$U/Packages" | awk '/^Package: tailscale$/,/^$/' > "$W/meta"
F=$(sed -n 's/^Filename: //p' "$W/meta"); SUM=$(sed -n 's/^SHA256sum: //p' "$W/meta")
[ -n "$F" ] && [ -n "$SUM" ] || { echo "tailscale not in the $REL package index" >&2; exit 1; }
curl -fsS -o "$W/$F" "$U/$F"
echo "$SUM  $W/$F" | sha256sum -c -
mkdir "$W/x" "$W/d"
tar -xzf "$W/$F" -C "$W/x"
tar -xzf "$W/x/data.tar.gz" -C "$W/d" ./usr/sbin/tailscaled
xz -9e -T0 -c "$W/d/usr/sbin/tailscaled" > "$W/tailscaled.xz"
ls -l "$W/tailscaled.xz"
ssh "$@" "$DEST" 'mkdir -p /usr/lib/mt6890-tailscale && cat > /usr/lib/mt6890-tailscale/tailscaled.xz.tmp &&
	mv /usr/lib/mt6890-tailscale/tailscaled.xz.tmp /usr/lib/mt6890-tailscale/tailscaled.xz &&
	rm -rf /tmp/mt6890-tailscale && echo installed' < "$W/tailscaled.xz"
