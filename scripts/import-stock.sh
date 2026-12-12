#!/bin/sh
# Copy the stock (D-Link / Quectel) binaries that the fork uses but cannot
# ship (vendor files, not in git) from an extracted stock rootfs into a
# destination root: an image overlay ("files/" of the build tree) or "/" on
# the router (run there, or point DEST at an sshfs mount).
#
#   scripts/import-stock.sh <stock-rootfs> <dest-root> [voice] [sms]
#
#   voice -> /usr/lib/sipgw-fxs/{bin,lib,etc}   analog phone (FXS) bridge
#   sms   -> /usr/lib/mt6890-sms/{bin,lib}      SMS sending (stoneoim_sms)
#
# Both sets live in private directories and are loaded with LD_LIBRARY_PATH
# by their users, so the old stock libubus/libuci never shadow the system
# ones. With no set named, both are imported.
set -eu

[ $# -ge 2 ] || { sed -n '2,15p' "$0"; exit 2; }
SRC="$1" DST="$2"; shift 2
[ $# -gt 0 ] || set -- voice sms
[ -d "$SRC/usr/lib" ] || { echo "not a rootfs: $SRC" >&2; exit 1; }

cp_one() { # <dir in SRC> <name> <dest dir>
	local f="$SRC/$1/$2"
	[ -e "$f" ] || { echo "missing in stock rootfs: /$1/$2" >&2; exit 1; }
	mkdir -p "$3"
	cp -L "$f" "$3/$2"
}

for set in "$@"; do
	case "$set" in
	voice)
		V="$DST/usr/lib/sipgw-fxs"
		for b in speech_daemon libmodem-afe-ctrl-server-bin audio-ctrl-service sample_slic; do
			cp_one usr/bin "$b" "$V/bin"
		done
		for l in libasound.so.2 libaudio-ctrl-service-interface.so libaudioparamparser.so \
			libmipc_msg.so libmodemafectrl.so libmtk_audio_mixer_ctrl.so libql_at.so \
			libql_mipc.so libql_qlog.so libqlaudio.so libqlslic.so libqlvoice.so \
			libspeech_dmn.so libspeech_drv.so libspeechparser_vendor.so libstdc++.so.6 libsystemlib.so \
			libxml2.so.2 libz.so.1; do
			cp_one usr/lib "$l" "$V/lib"
		done
		for l in libubus.so.20210603 libubox.so libuci.so; do cp_one lib "$l" "$V/lib"; done
		mkdir -p "$V/etc"
		rm -rf "$V/etc/audio"
		cp -a "$SRC/etc/audio" "$V/etc/audio"
		# speech parameters: speech_daemon reads them for every call and
		# crashes without them (no audio on SIM calls)
		rm -rf "$V/etc/audio_param"
		cp -a "$SRC/system/etc/audio_param" "$V/etc/audio_param"
		printf "config speech_property 'property'\n" > "$V/etc/speech_property"
		chmod 755 "$V"/bin/*
		echo "voice: $(find "$V" -type f | wc -l) files in ${V#$DST}"
		;;
	sms)
		M="$DST/usr/lib/mt6890-sms"
		cp_one bin stoneoim_sms "$M/bin"
		for l in libqlril.so libqlnet.so; do cp_one usr/lib "$l" "$M/lib"; done
		for l in libubus.so.20210603 libubox.so libuci.so; do cp_one lib "$l" "$M/lib"; done
		chmod 755 "$M/bin/stoneoim_sms"
		echo "sms: $(find "$M" -type f | wc -l) files in ${M#$DST}"
		;;
	*) echo "unknown set: $set (voice|sms)" >&2; exit 2 ;;
	esac
done
