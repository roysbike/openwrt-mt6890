#!/bin/sh
# Put Tailscale on a router running this firmware (no internet needed on the
# router). Builds tailscaled (with the CLI inside, like the OpenWrt package)
# from the release tag on GitHub, with the OpenWrt package's build tags and
# version stamp, stores it xz-compressed as
# /usr/lib/mt6890-tailscale/tailscaled.xz and restarts the service.
# OpenWrt 24.10 itself only has 1.80.x, which the admin console flags as
# vulnerable. Needs go (GOTOOLCHAIN=auto fetches the version go.mod asks for).
#   scripts/install-tailscale.sh root@192.168.70.165 [ssh options...]
#   TS_VERSION=1.106.4 (default)
set -eu
DEST=${1:?usage: $0 root@router [ssh options]}; shift
V=${TS_VERSION:-1.106.4}
W=$(mktemp -d); trap 'rm -rf "$W"' EXIT
curl -fsSL -o "$W/ts.tgz" "https://codeload.github.com/tailscale/tailscale/tar.gz/v$V"
mkdir "$W/src"; tar -xzf "$W/ts.tgz" -C "$W/src" --strip-components=1
TAGS=ts_include_cli,ts_omit_aws,ts_omit_bird,ts_omit_clientupdate,ts_omit_completion,ts_omit_flashappliance,ts_omit_kube,ts_omit_systray,ts_omit_taildrop,ts_omit_tap,ts_omit_tpm
( cd "$W/src" && GOTOOLCHAIN=auto GOOS=linux GOARCH=arm64 CGO_ENABLED=0 go build -trimpath -tags "$TAGS" \
	-ldflags "-s -w -X 'tailscale.com/version.longStamp=$V-r1 (OpenWrt)' -X tailscale.com/version.shortStamp=$V" \
	-o "$W/tailscaled" ./cmd/tailscaled )
xz -9e -T0 -c "$W/tailscaled" > "$W/tailscaled.xz"
ls -l "$W/tailscaled.xz"
ssh "$@" "$DEST" 'mkdir -p /usr/lib/mt6890-tailscale && cat > /usr/lib/mt6890-tailscale/tailscaled.xz.tmp &&
	mv /usr/lib/mt6890-tailscale/tailscaled.xz.tmp /usr/lib/mt6890-tailscale/tailscaled.xz &&
	/etc/init.d/mt6890-tailscale stop; rm -rf /tmp/mt6890-tailscale; /etc/init.d/mt6890-tailscale start; echo installed' < "$W/tailscaled.xz"
