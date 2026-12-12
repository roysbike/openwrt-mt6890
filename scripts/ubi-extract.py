#!/usr/bin/env python3
"""Extract the volumes of a raw UBI image (e.g. `dd if=/dev/mtd29ro` of rootfs_a).

Usage: ubi-extract.py <ubi.bin> <outdir>
Writes <outdir>/vol<N>.bin per volume (LEBs in order, missing LEBs as 0xff).
Assumes 256 KiB PEBs (DWR-2000M SPI-NAND). Stdlib only; read-only on the input.
"""
import sys, struct, os
img, outdir = sys.argv[1], sys.argv[2]
data = open(img,'rb').read()
PEB = int(os.environ.get('UBI_PEB', 256 * 1024))
vols = {}
for i in range(len(data)//PEB):
    p = data[i*PEB:(i+1)*PEB]
    if p[:4] != b'UBI#': continue
    vid_off, data_off = struct.unpack('>II', p[16:24])
    v = p[vid_off:vid_off+64]
    if v[:4] != b'UBI!': continue
    vol_id, lnum = struct.unpack('>II', v[8:16])
    data_size = struct.unpack('>I', v[20:24])[0]
    vol_type = v[5]
    vols.setdefault(vol_id, {})[lnum] = (p[data_off:], data_size, vol_type)
os.makedirs(outdir, exist_ok=True)
for vid, lebs in vols.items():
    if vid > 0x7fffefff: continue
    n = max(lebs)+1
    leb_size = len(next(iter(lebs.values()))[0])
    out = bytearray()
    for l in range(n):
        out += lebs[l][0] if l in lebs else b'\xff'*leb_size
    fn = os.path.join(outdir, f'vol{vid}.bin')
    open(fn,'wb').write(out)
    print(vid, n, 'LEBs', out[:4])
