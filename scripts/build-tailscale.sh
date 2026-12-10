#!/bin/bash
# Build tailscaled (with the CLI) for the image and write it xz-compressed:
#
#   scripts/build-tailscale.sh <out.xz>
#
# From the release tag on GitHub, with the OpenWrt package's build tags and
# version stamp (OpenWrt 24.10 ships 1.80.3, flagged vulnerable). The binary
# (~28 MB) is unpacked to RAM at start by /etc/init.d/mt6890-tailscale.
# Needs: curl, go (GOTOOLCHAIN=auto fetches the version Tailscale asks for), xz.
set -euo pipefail
V="${TS_VERSION:-1.106.4}"
OUTXZ="$1"
REPO="$(cd "$(dirname "$0")/.." && pwd)"
SRC="${TS_SRC:-$REPO/build/cache/tailscale-$V}"
if [ ! -f "$SRC/go.mod" ]; then
	rm -rf "${SRC:?}"; mkdir -p "$SRC"
	curl -fsSL "https://codeload.github.com/tailscale/tailscale/tar.gz/v$V" | tar -xz -C "$SRC" --strip-components=1
fi
TAGS=ts_include_cli,ts_omit_aws,ts_omit_bird,ts_omit_clientupdate,ts_omit_completion,ts_omit_flashappliance,ts_omit_kube,ts_omit_systray,ts_omit_taildrop,ts_omit_tap,ts_omit_tpm
BIN="$(mktemp)"
(cd "$SRC" && GOTOOLCHAIN=auto GOOS=linux GOARCH=arm64 CGO_ENABLED=0 go build -trimpath -tags "$TAGS" \
	-ldflags "-s -w -buildid= -X 'tailscale.com/version.longStamp=$V-r1 (OpenWrt)' -X tailscale.com/version.shortStamp=$V" \
	-o "$BIN" ./cmd/tailscaled)
mkdir -p "$(dirname "$OUTXZ")"
xz -9e -T0 -c "$BIN" > "$OUTXZ"
rm -f "$BIN"
echo "tailscale $V: $(stat -c %s "$OUTXZ") bytes xz"
