#!/bin/bash
# Build the fork's firmware for the D-Link DWR-2000M A3.
#
#   scripts/build-image.sh [--version X.Y.Z] [--out DIR] [--work DIR]
#
# Needs: the OpenWrt 24.10.8 SDK (env SDK=path; downloaded when missing),
# curl, zstd, python3. Steps:
#   1. download the base image (image/base.env), check its sha256
#   2. unpack its rootfs (UBI volume 0, squashfs)
#   3. remove image/packages-remove.txt, install image/packages-add.txt from
#      the official OpenWrt feeds (host opkg of the SDK, --offline-root)
#   4. build sipgw-fxs with the SDK toolchain, stage the repo's files
#      (scripts/stage-fork-files.sh), add the VLESS client
#      (scripts/build-sing-box.sh, needs go), enable the fork's services
#   5. stamp the version, repack squashfs (xz, 256 KiB blocks) and UBI
#      (256 KiB PEB, 4 KiB pages, volumes rootfs + rootfs_data autoresize),
#      pad to the 64 MiB slot
#   6. write the outputs (see README "Firmware files") + sha256sums.txt
#
# No vendor material beyond what the base image already carries is added:
# the analog-phone (FXS) voice stack and the SMS sender stay on the user's
# own unit (imported from stock, kept across updates by keep.d).
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
VERSION="$(cat "$REPO/VERSION")"
OUT="$REPO/out"
WORK="${WORK:-$REPO/build/image}"
while [ $# -gt 0 ]; do
	case "$1" in
	--version) VERSION="$2"; shift 2 ;;
	--out) OUT="$2"; shift 2 ;;
	--work) WORK="$2"; shift 2 ;;
	*) echo "unknown option $1" >&2; exit 2 ;;
	esac
done
# shellcheck disable=SC1091
. "$REPO/image/base.env"

log() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
die() { printf '\033[1;31mERROR:\033[0m %s\n' "$*" >&2; exit 1; }

mkdir -p "$WORK" "$OUT"
WORK="$(cd "$WORK" && pwd)"; OUT="$(cd "$OUT" && pwd)"
CACHE="${CACHE:-$REPO/build/cache}"; mkdir -p "$CACHE"

# --- SDK (toolchain + host opkg/mksquashfs/ubinize) -----------------------
if [ -z "${SDK:-}" ]; then
	SDK="$CACHE/sdk"
	if [ ! -x "$SDK/staging_dir/host/bin/opkg" ]; then
		log "downloading the OpenWrt SDK"
		curl -fsSL "$SDK_URL" -o "$CACHE/sdk.tar.zst"
		mkdir -p "$SDK"
		tar --zstd -xf "$CACHE/sdk.tar.zst" -C "$SDK" --strip-components=1
		rm -f "$CACHE/sdk.tar.zst"
	fi
fi
HB="$SDK/staging_dir/host/bin"
TC="$(ls -d "$SDK"/staging_dir/toolchain-aarch64_* | head -n1)"
for t in opkg mksquashfs4 ubinize; do [ -x "$HB/$t" ] || die "SDK lacks $t ($HB)"; done
[ -x "$TC/bin/aarch64-openwrt-linux-musl-gcc" ] || die "SDK toolchain not found"

# --- 1. base image ---------------------------------------------------------
BASE="$CACHE/base-$BASE_VERSION.bin"
if [ ! -f "$BASE" ] || ! echo "$BASE_SHA256  $BASE" | sha256sum -c --status; then
	log "downloading base image $BASE_VERSION"
	curl -fsSL "$BASE_URL" -o "$BASE.tmp" && mv "$BASE.tmp" "$BASE"
fi
echo "$BASE_SHA256  $BASE" | sha256sum -c --status || die "base image sha256 mismatch"

# --- 2. unpack -----------------------------------------------------------
log "unpacking the base rootfs"
R="$WORK/rootfs"
[ -n "$WORK" ] && rm -rf "${WORK:?}/rootfs" "${WORK:?}/vols"
python3 -I "$REPO/scripts/ubi-extract.py" "$BASE" "$WORK/vols" >/dev/null
# all files are root-owned; the only device node (/dev/console) cannot be
# created unprivileged and is put back by mksquashfs (-p) below
"$HB/unsquashfs4" -q -ignore-errors -d "$R" "$WORK/vols/vol0.bin" >/dev/null 2>&1 || true
[ -f "$R/etc/openwrt_release" ] || die "rootfs did not unpack"

# --- 3. packages ---------------------------------------------------------
OPKGCONF="$WORK/opkg.conf"
cat > "$OPKGCONF" <<EOF
dest root /
lists_dir ext $WORK/opkg-lists
option overlay_root /overlay
arch all 1
arch noarch 1
arch aarch64_cortex-a53 10
arch aarch64_cortex-a55 15
src/gz openwrt_base $OPENWRT_FEEDS/base
src/gz openwrt_luci $OPENWRT_FEEDS/luci
src/gz openwrt_packages $OPENWRT_FEEDS/packages
src/gz openwrt_routing $OPENWRT_FEEDS/routing
src/gz openwrt_telephony $OPENWRT_FEEDS/telephony
EOF
export IPKG_INSTROOT="$R"
OPKG=("$HB/opkg" --offline-root "$R" -f "$OPKGCONF" --force-postinstall)
pkglist() { grep -vE '^\s*(#|$)' "$1" | awk '{print $1}'; }

log "removing $(pkglist "$REPO/image/packages-remove.txt" | wc -l) packages"
# shellcheck disable=SC2046
"${OPKG[@]}" remove --force-depends --force-removal-of-dependent-packages $(pkglist "$REPO/image/packages-remove.txt") >"$WORK/opkg-remove.log" 2>&1 || true
"${OPKG[@]}" remove --autoremove --force-depends glib2 libattr libffi libgd libjpeg-turbo libpng libwebp >>"$WORK/opkg-remove.log" 2>&1 || true

log "installing packages from the OpenWrt feeds"
"${OPKG[@]}" update >"$WORK/opkg-update.log" 2>&1 || die "opkg update failed (see $WORK/opkg-update.log)"
# shellcheck disable=SC2046
if ! "${OPKG[@]}" install $(pkglist "$REPO/image/packages-add.txt") >"$WORK/opkg-install.log" 2>&1; then
	tail -n 30 "$WORK/opkg-install.log" >&2; die "opkg install failed"
fi
for p in $(pkglist "$REPO/image/packages-add.txt"); do
	grep -q "^Package: $p\$" "$R/usr/lib/opkg/status" || die "package $p is missing after install"
done
# the base image's own packages at the feed's current versions (security
# fixes): everything upgradable except kernel modules and the kernel, which
# belong to the vendor kernel, and LuCI: the port builds it with its own
# changes (the Wi-Fi page knows the MediaTek driver, its footer replaces the
# bootstrap one) that the feed's packages would overwrite
UPG="$("${OPKG[@]}" list-upgradable 2>/dev/null | awk '{print $1}' | grep -vE '^(kmod-|kernel$|base-files$|luci-)' | tr '\n' ' ' || true)"
if [ -n "$UPG" ]; then
	log "upgrading $(echo $UPG | wc -w) packages to the feed versions"
	# shellcheck disable=SC2086
	"${OPKG[@]}" upgrade $UPG >"$WORK/opkg-upgrade.log" 2>&1 || { tail -n 30 "$WORK/opkg-upgrade.log" >&2; die "opkg upgrade failed"; }
	left="$("${OPKG[@]}" list-upgradable 2>/dev/null | awk '{print $1}' | grep -vE '^(kmod-|kernel$|base-files$|luci-)' | tr '\n' ' ' || true)"
	[ -z "$left" ] || die "still upgradable after upgrade: $left"
fi
rm -rf "$R/tmp/"* "$R/var/opkg-lists" 2>/dev/null || true
# opkg -o keeps its absolute lists_dir under the offline root
# ($R$WORK/opkg-lists): drop it and the empty parents it created
rm -rf "${R:?}${WORK:?}/opkg-lists"
rmdir -p "$R$WORK" 2>/dev/null || true
# directories left empty by removed packages (themes, apps)
find "$R/www" "$R/usr/share/ucode/luci" "$R/usr/lib/lua" -depth -type d -empty -delete 2>/dev/null || true

# --- 4. fork files ---------------------------------------------------------
log "building sipgw-fxs"
FXS="$WORK/fxs"; mkdir -p "$FXS"
export STAGING_DIR="$SDK/staging_dir"
CC="$TC/bin/aarch64-openwrt-linux-musl-gcc"
"$CC" -Os -Wall -o "$FXS/sipgw-fxs" "$REPO/package/sipgw-fxs/src/sipgw-fxs.c" -rdynamic -lpthread -ldl -lm
"$CC" -Os -Wall -o "$FXS/sipgw-sim" "$REPO/package/sipgw-fxs/src/sipgw-sim.c" -lpthread -ldl -lm
"$CC" -Os -Wall -o "$FXS/pcmtest" "$REPO/package/sipgw-fxs/src/pcmtest.c" -lm
"$TC/bin/aarch64-openwrt-linux-musl-strip" "$FXS/sipgw-fxs" "$FXS/sipgw-sim" "$FXS/pcmtest"

log "staging the fork's files"
sh "$REPO/scripts/stage-fork-files.sh" "$R" "$REPO" "$FXS"

log "building the VLESS client (sing-box)"
SBXZ="$CACHE/sing-box-${SING_BOX_VERSION:-1.14.8}.xz"
[ -s "$SBXZ" ] || bash "$REPO/scripts/build-sing-box.sh" "$SBXZ"
install -D -m 0644 "$SBXZ" "$R/usr/lib/mt6890-vless/sing-box.xz"

log "building Tailscale"
TSXZ="$CACHE/tailscale-${TS_VERSION:-1.106.4}.xz"
[ -s "$TSXZ" ] || bash "$REPO/scripts/build-tailscale.sh" "$TSXZ"
install -D -m 0644 "$TSXZ" "$R/usr/lib/mt6890-tailscale/tailscaled.xz"

# enable the fork's services like an image build's postinst does
enable() {
	local s="$1" f="$R/etc/init.d/$1" st sp
	[ -f "$f" ] || return 0
	st="$(sed -n 's/^START=\([0-9]*\).*/\1/p' "$f" | head -n1)"
	sp="$(sed -n 's/^STOP=\([0-9]*\).*/\1/p' "$f" | head -n1)"
	[ -n "$st" ] && ln -sf "../init.d/$s" "$R/etc/rc.d/S$st$s"
	[ -n "$sp" ] && ln -sf "../init.d/$s" "$R/etc/rc.d/K$sp$s"
	return 0
}
for s in sipgw sipgw-fxs asterisk netifyd mt6890-datacap mt6890-dpi mt6890-ethwan mt6890-qos \
	mt6890-telegram mt6890-trafficdb mt6890-vpnroute mt6890-vless mt6890-tailscale; do enable "$s"; done
# services of removed packages
for s in collectd luci_statistics miniupnpd nlbwmon vnstat swanctl; do rm -f "$R"/etc/rc.d/[SK][0-9][0-9]"$s"; done

# --- 5. version stamp ------------------------------------------------------
COMMIT="$(git -C "$REPO" rev-parse --short HEAD 2>/dev/null || echo unknown)"
DATE="$(date -u +%Y-%m-%d)"
cat > "$R/etc/mt6890_fork_release" <<EOF
FORK_VERSION=v$VERSION
FORK_COMMIT=$COMMIT
FORK_DATE=$DATE
FORK_BASE=$BASE_VERSION
FORK_URL=https://github.com/roysbike/openwrt-mt6890
EOF
sed -i "s|^DISTRIB_DESCRIPTION=.*|DISTRIB_DESCRIPTION='OpenWrt 24.10.8 DWR-2000M fork v$VERSION'|" "$R/etc/openwrt_release"
# opkg feeds: the fork has no package feed of its own yet; drop the base's
sed -i '/mt6890_core/d' "$R/etc/opkg/distfeeds.conf" 2>/dev/null || true

# vendor guard: the voice stack / SMS sender imported on the user's unit
# must never end up in the image (the base image's own vendor files are fine)
for v in usr/lib/sipgw-fxs usr/lib/mt6890-sms usr/bin/stoneoim_sms; do
	[ -e "$R/$v" ] && die "vendor file $v must not be in the image"
done

# --- 6. repack -------------------------------------------------------------
log "packing squashfs"
SQ="$WORK/root.squashfs"; rm -f "$SQ"
rm -f "$R/dev/console"
"$HB/mksquashfs4" "$R" "$SQ" -nopad -noappend -root-owned -comp xz -b 262144 -no-xattrs -quiet \
	-p "/dev/console c 600 0 0 5 1" >/dev/null
log "packing UBI"
cat > "$WORK/ubinize.cfg" <<EOF
[rootfs]
mode=ubi
vol_id=0
vol_type=dynamic
vol_name=rootfs
image=$SQ

[rootfs_data]
mode=ubi
vol_id=1
vol_type=dynamic
vol_name=rootfs_data
vol_size=1MiB
vol_flags=autoresize
EOF
UBI="$WORK/ubi.bin"
"$HB/ubinize" -o "$UBI" -p 262144 -m 4096 -s 4096 -O 4096 -e 0 "$WORK/ubinize.cfg"
SLOT=$((64 * 1024 * 1024))
SZ=$(stat -c %s "$UBI")
[ "$SZ" -le $((SLOT - 40 * 262144)) ] || die "image too large: $SZ bytes leaves under 10 MiB for settings"
NAME="dwr2000m-openwrt-fork-v$VERSION"
python3 -I - "$UBI" "$OUT/$NAME-sysupgrade.bin" "$SLOT" <<'PY'
import sys
src, dst, size = sys.argv[1], sys.argv[2], int(sys.argv[3])
d = open(src, 'rb').read()
open(dst, 'wb').write(d + b'\xff' * (size - len(d)))
PY

# stock web UI package: the stock sysupgrade writes *.squashfs raw into the
# idle slot's rootfs partition and switches the A/B record. It checks that
# the file is a tar.gz whose vendor_info ENDC matches the modem (1.43) and,
# since stock 1.50, that MANUFACTURER, MODEL and OPERATOR match the unit's
# /etc/vendor_info (OPERATOR is the carrier variant: STOCK_OPERATOR).
STK="$WORK/stock"; rm -rf "${STK:?}"; mkdir -p "$STK"
cp "$OUT/$NAME-sysupgrade.bin" "$STK/openwrt-fork-rootfs.squashfs"
printf 'MANUFACTURER=D-Link\nMODEL=DWR-2000M\nOPERATOR=%s\nENDC=%s\n' \
	"${STOCK_OPERATOR:-ETISALAT}" "${ENDC:-ENDC_211028}" > "$STK/vendor_info"
# plain ustar owned by root (busybox tar on the stock firmware), fixed mtime
tar -C "$STK" --format=ustar --owner=0 --group=0 --numeric-owner \
	--mtime="@${SOURCE_DATE_EPOCH:-0}" -cf - vendor_info openwrt-fork-rootfs.squashfs |
	gzip -9n > "$OUT/$NAME-stock-webui.tar.gz"
# the stock upload dialog only offers *.bin files: same package, .bin name
cp "$OUT/$NAME-stock-webui.tar.gz" "$OUT/$NAME-stock-webui.bin"

grep "^Package:\|^Version:" "$R/usr/lib/opkg/status" | paste - - | awk '{print $2, $4}' | sort > "$OUT/$NAME.manifest"
cp "$R/etc/mt6890_fork_release" "$OUT/$NAME.release"
( cd "$OUT" && sha256sum "$NAME"-* "$NAME".manifest > sha256sums.txt )

log "done: $(du -h "$OUT/$NAME-sysupgrade.bin" | cut -f1) image, squashfs $(du -h "$SQ" | cut -f1), UBI used $((SZ / 1048576)) MiB of 64"
ls -la "$OUT"
