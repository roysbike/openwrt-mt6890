#!/bin/sh
# Copy this repository's own packages into an unpacked rootfs, the way their
# OpenWrt Makefiles install them (scripts/build-image.sh calls this).
#   stage-fork-files.sh <rootfs> <repo> [sipgw-fxs binary dir]
# For a package the base image already has, the files of the base version are
# removed first (its opkg .list), so files the fork deleted do not linger.
set -eu

ROOT="$1"
REPO="$2"
FXSBIN="${3:-}"
[ -d "$ROOT/etc" ] || { echo "not a rootfs: $ROOT" >&2; exit 1; }

drop_old() { # remove the files the base version of package $1 installed
	_list="$ROOT/usr/lib/opkg/info/$1.list"
	[ -f "$_list" ] || return 0
	while IFS= read -r _old; do
		case "$_old" in /etc/config/*) continue ;; esac   # conffiles: keep, overwritten below
		[ -n "$_old" ] && [ -f "$ROOT$_old" ] && rm -f "$ROOT$_old"
	done < "$_list"
	return 0
}

copy_tree() { # copy_tree <src dir> <dest dir under rootfs>
	[ -d "$1" ] || return 0
	mkdir -p "$ROOT$2"
	cp -R "$1/." "$ROOT$2/"
}

# LuCI packages (feeds/luci/luci.mk layout): htdocs -> /www, root -> /,
# ucode -> /usr/share/ucode/luci
for p in luci-app-mt6890 luci-app-sipgw luci-theme-cpe luci-theme-uniwrt; do
	d="$REPO/package/$p"
	[ -d "$d" ] || continue
	drop_old "$p"
	copy_tree "$d/htdocs" /www
	copy_tree "$d/root" /
	copy_tree "$d/ucode" /usr/share/ucode/luci
	echo "staged $p"
done

# mt6890-luci-footer: explicit install list in its Makefile
FT="$REPO/package/mt6890-luci-footer/files"
if [ -d "$FT" ]; then
	drop_old mt6890-luci-footer
	mkdir -p "$ROOT/usr/share/ucode/luci/template/themes/bootstrap" "$ROOT/etc/uci-defaults"
	cp "$FT/usr/share/ucode/template/themes/bootstrap/footer.ut" "$ROOT/usr/share/ucode/luci/template/themes/bootstrap/"
	for u in "$FT"/etc/uci-defaults/*; do cp "$u" "$ROOT/etc/uci-defaults/"; done
	echo "staged mt6890-luci-footer"
fi

# mt6890-sysupgrade (A/B upgrade hooks): the base image has the port's build;
# the fork's copy carries fixes (files/ is installed as-is by its Makefile)
if [ -d "$REPO/package/mt6890-sysupgrade/files" ]; then
	copy_tree "$REPO/package/mt6890-sysupgrade/files" /
	echo "staged mt6890-sysupgrade"
fi

# target overlay (base-files): the fork's scripts, services, defaults
copy_tree "$REPO/target/linux/mt6890/base-files" /
echo "staged target base-files"

# analog phone bridge (sipgw-fxs): binaries built with the SDK toolchain;
# the vendor SLIC/voice libraries are NOT shipped (imported from stock)
if [ -n "$FXSBIN" ] && [ -x "$FXSBIN/sipgw-fxs" ]; then
	install -D -m 0755 "$FXSBIN/sipgw-fxs" "$ROOT/usr/sbin/sipgw-fxs"
	install -D -m 0755 "$FXSBIN/sipgw-sim" "$ROOT/usr/sbin/sipgw-sim"
	install -D -m 0755 "$FXSBIN/pcmtest" "$ROOT/usr/sbin/sipgw-fxs-pcmtest"
	install -D -m 0755 "$REPO/package/sipgw-fxs/files/sipgw-fxs.init" "$ROOT/etc/init.d/sipgw-fxs"
	echo "staged sipgw-fxs"
fi

# make sure executables are executable whatever the checkout did
for d in etc/init.d usr/sbin usr/bin usr/libexec/rpcd etc/uci-defaults lib/preinit; do
	[ -d "$ROOT/$d" ] && find "$ROOT/$d" -type f -exec chmod 0755 {} +
done
find "$ROOT/usr/libexec" -type f \( -name '*.sh' -o -path '*/sipgw/*' \) -exec chmod 0755 {} + 2>/dev/null || true
exit 0
