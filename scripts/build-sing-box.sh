#!/bin/bash
# Build the VLESS client (sing-box) for VPN routing and write it xz-compressed:
#
#   scripts/build-sing-box.sh <out.xz>
#
# Only what the router uses is compiled in: VLESS/Trojan/VMess/Shadowsocks
# outbounds (core), Hysteria2 (with_quic), Reality + uTLS (with_utls), TUN with the system stack
# (core), and the Clash API for the status page (with_clash_api). The binary
# (~35 MB) is unpacked to RAM at start by /etc/init.d/mt6890-vless.
# Needs: git, go (GOTOOLCHAIN=auto fetches the version sing-box asks for), xz.
set -euo pipefail
SING_BOX_VERSION="${SING_BOX_VERSION:-1.14.8}"
OUTXZ="$1"
REPO="$(cd "$(dirname "$0")/.." && pwd)"
SRC="${SING_BOX_SRC:-$REPO/build/cache/sing-box-$SING_BOX_VERSION}"
if [ ! -f "$SRC/go.mod" ]; then
	rm -rf "${SRC:?}"
	git clone -q --depth 1 -b "v$SING_BOX_VERSION" https://github.com/SagerNet/sing-box.git "$SRC"
fi
BIN="$(mktemp)"
(cd "$SRC" && GOTOOLCHAIN=auto GOOS=linux GOARCH=arm64 CGO_ENABLED=0 \
	go build -trimpath -tags with_utls,with_clash_api,with_quic \
	-ldflags "-s -w -buildid= -X github.com/sagernet/sing-box/constant.Version=$SING_BOX_VERSION" \
	-o "$BIN" ./cmd/sing-box)
mkdir -p "$(dirname "$OUTXZ")"
xz -9e -T0 -c "$BIN" > "$OUTXZ"
rm -f "$BIN"
echo "sing-box $SING_BOX_VERSION: $(stat -c %s "$OUTXZ") bytes xz"
