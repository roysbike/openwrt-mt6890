#!/usr/bin/env python3
"""Check a built fork image before it is published (CI gate).

    check-image.py <out-dir>

Checks the sysupgrade image (UBI geometry, volume table, what the device's
platform_check_image tests), unpacks its rootfs and checks the fork's files,
packages, services, version stamp and that no user-imported vendor files are
inside; checks the stock web UI package layout. Stdlib only; exit 1 on any
failure.
"""
import glob
import os
import shutil
import struct
import subprocess
import sys
import tarfile
import tempfile

PEB = 256 * 1024
SLOT = 64 * 1024 * 1024
LAYOUT = 0x7FFFEFFF

fails = []
# the device shell is busybox ash; dash rejects some ash syntax
SH = ['busybox', 'ash'] if shutil.which('busybox') else ['bash', '--posix']


def check(ok, what):
    print(('  ok   ' if ok else '  FAIL ') + what)
    if not ok:
        fails.append(what)


def ubi_volumes(data):
    """volume table from the layout volume: {id: (name, type, flags)}"""
    for i in range(len(data) // PEB):
        p = data[i * PEB:(i + 1) * PEB]
        if p[:4] != b'UBI#':
            continue
        vo, do = struct.unpack('>II', p[16:24])
        v = p[vo:vo + 64]
        if v[:4] != b'UBI!' or struct.unpack('>I', v[8:12])[0] != LAYOUT:
            continue
        vols = {}
        t = p[do:do + 128 * 172]
        for k in range(128):
            r = t[k * 172:(k + 1) * 172]
            rp, _al, _dp, vt, _upd, nl = struct.unpack('>IIIBBH', r[:16])
            if rp:
                vols[k] = (r[16:16 + nl].decode(), vt, r[16 + 128])
        return vols
    return {}


def main():
    out = sys.argv[1]
    imgs = glob.glob(os.path.join(out, '*-sysupgrade.bin'))
    check(len(imgs) == 1, 'one sysupgrade image in %s' % out)
    if not imgs:
        return
    img = imgs[0]
    data = open(img, 'rb').read()
    print('image', os.path.basename(img))

    # --- what /lib/upgrade/platform.sh (platform_check_image) requires ---
    check(len(data) == SLOT, 'size is the 64 MiB slot')
    check(len(data) % PEB == 0, 'size is a multiple of the 256 KiB eraseblock')
    check(data[:4] == b'UBI#' and data[PEB:PEB + 4] == b'UBI#', 'UBI EC headers at PEB 0 and 1')
    vo, do = struct.unpack('>II', data[16:24])
    check((vo, do) == (4096, 8192), 'VID header at 4096, data at 8192 (as the base image)')
    vols = ubi_volumes(data)
    names = sorted(v[0] for v in vols.values())
    check(names == ['rootfs', 'rootfs_data'], 'volume table: rootfs + rootfs_data (got %s)' % names)
    rd = [v for v in vols.values() if v[0] == 'rootfs_data']
    check(bool(rd) and rd[0][2] & 1, 'rootfs_data has the autoresize flag')
    used = sum(1 for i in range(len(data) // PEB) if data[i * PEB:i * PEB + 4] == b'UBI#')
    check(used * PEB <= SLOT - 40 * PEB, 'at least 10 MiB left for settings (%d of 256 PEBs used)' % used)

    # --- rootfs contents ---
    with tempfile.TemporaryDirectory() as tmp:
        subprocess.run([sys.executable, '-I', os.path.join(os.path.dirname(__file__), 'ubi-extract.py'),
                        img, tmp + '/vols'], check=True, stdout=subprocess.DEVNULL)
        sq = tmp + '/vols/vol0.bin'
        check(open(sq, 'rb').read(4) == b'hsqs', 'volume 0 is squashfs')
        root = tmp + '/root'
        subprocess.run(['unsquashfs', '-q', '-ignore-errors', '-d', root, sq],
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        lst = subprocess.run(['unsquashfs', '-lls', sq], capture_output=True, text=True).stdout
        check('squashfs-root/dev/console' in lst and 'crw-------' in lst, '/dev/console device node present')

        def has(p):
            return os.path.exists(os.path.join(root, p))

        must = [
            'etc/mt6890_fork_release', 'lib/upgrade/keep.d/mt6890-fork', 'lib/upgrade/platform.sh',
            'usr/sbin/mt6890-vpnroute', 'usr/sbin/mt6890-datacap', 'usr/sbin/mt6890-backup',
            'usr/sbin/mt6890-safetest', 'usr/sbin/sipgw-fxs', 'etc/init.d/sipgw', 'etc/init.d/sipgw-fxs',
            'usr/libexec/sipgw/generate.sh', 'usr/libexec/rpcd/luci.sipgw', 'usr/libexec/rpcd/luci.mt6890',
            'usr/libexec/rpcd/luci.vpnroute', 'usr/libexec/mt6890-telegram/tg.uc',
            'usr/sbin/mt6890-vless', 'usr/libexec/mt6890-vless/gen.uc', 'usr/lib/mt6890-vless/sing-box.xz',
            'www/luci-static/resources/view/mt6890/vpnroute.js', 'www/luci-static/resources/view/mt6890/internet.js',
            'www/luci-static/resources/view/sipgw/stats.js', 'www/luci-static/resources/view/uniwrt/overview.js',
            'usr/share/ucode/luci/template/themes/uniwrt/header.ut', 'usr/share/luci/menu.d/luci-app-sipgw.json',
            'usr/sbin/asterisk', 'usr/bin/netifyd' if has('usr/bin/netifyd') else 'usr/sbin/netifyd',
            'usr/bin/mipc_wan_cli', 'lib/firmware/mt7915_patch_e2_hdr.bin',
        ]
        for p in must:
            check(has(p), 'file /' + p)
        for p in ['usr/lib/sipgw-fxs', 'usr/lib/mt6890-sms', 'usr/bin/stoneoim_sms', 'www/luci-static/argon',
                  'www/luci-static/resources/view/mt6890/traffic.js', 'etc/homekit', 'home']:
            check(not has(p), 'absent /' + p)
        rel = open(os.path.join(root, 'etc/mt6890_fork_release')).read()
        check('FORK_VERSION=v' in rel, 'version stamp: ' + rel.split('\n')[0])
        status = open(os.path.join(root, 'usr/lib/opkg/status')).read()
        for p in ['asterisk', 'asterisk-pjsip', 'asterisk-app-voicemail', 'netifyd', 'adblock', 'watchcat', 'openvpn-openssl',
                  'curl', 'xz']:
            check(('Package: %s\n' % p) in status, 'package ' + p)
        for p in ['luci-app-statistics', 'collectd', 'strongswan', 'luci-theme-argon', 'vnstat2', 'nlbwmon',
                  'nmap', 'bind-dig', 'tc-tiny']:
            check(('Package: %s\n' % p) not in status, 'package %s removed' % p)
        rcd = os.listdir(os.path.join(root, 'etc/rc.d'))
        for s in ['sipgw', 'mt6890-vpnroute', 'mt6890-vless', 'mt6890-datacap', 'mt6890-telegram', 'network', 'mt6890-modem']:
            check(any(x[3:] == s and x[0] == 'S' for x in rcd), 'service %s enabled' % s)
        for s in ['collectd', 'nlbwmon', 'swanctl', 'vnstat']:
            check(not any(x[3:] == s for x in rcd), 'service %s gone' % s)
        # every executable shell script parses
        bad = []
        for d in ['etc/init.d', 'usr/sbin', 'usr/libexec/rpcd', 'etc/uci-defaults']:
            for f in glob.glob(os.path.join(root, d, '*')):
                if os.path.isfile(f) and open(f, 'rb').read(2) == b'#!' and b'/bin/sh' in open(f, 'rb').readline():
                    if subprocess.run(SH + ['-n', f], capture_output=True).returncode:
                        bad.append(f[len(root):])
        check(not bad, 'shell scripts parse (%s)' % (', '.join(bad) or 'all'))

    # --- stock web UI package ---
    tars = glob.glob(os.path.join(out, '*-stock-webui.tar.gz'))
    check(len(tars) == 1, 'one stock web UI package')
    if tars:
        with tarfile.open(tars[0]) as t:
            n = t.getnames()
            check(sorted(n) == ['openwrt-fork-rootfs.squashfs', 'vendor_info'], 'stock package members %s' % n)
            vi = t.extractfile('vendor_info').read().decode()
            keys = dict(l.split('=', 1) for l in vi.splitlines() if '=' in l)
            check(keys.get('ENDC', '').startswith('ENDC_'), 'vendor_info carries ENDC')
            check(keys.get('MANUFACTURER') == 'D-Link' and keys.get('MODEL') == 'DWR-2000M' and keys.get('OPERATOR'),
                  'vendor_info carries MANUFACTURER/MODEL/OPERATOR (stock 1.50 check)')
            r = t.extractfile('openwrt-fork-rootfs.squashfs').read()
            check(r == data, 'stock package rootfs is the same UBI image')
            check(all(m.uid == 0 and m.gid == 0 and m.uname in ('', 'root') for m in t.getmembers()),
                  'stock package members owned by root')
        bins = glob.glob(os.path.join(out, '*-stock-webui.bin'))
        check(len(bins) == 1 and open(bins[0], 'rb').read() == open(tars[0], 'rb').read(),
              'stock package .bin copy is identical')

    print('\n%d check(s) failed' % len(fails) if fails else '\nall checks passed')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
