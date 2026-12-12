# Session notes 2026-12-05 — modem, FXS voice, SIP gateway, fork plan

Findings on a DWR-2000M A3 running port v3.2.3 (OpenWrt 24.10.8, slot B), du (UAE) data SIM.
Personal identifiers (IMEI, numbers, SIP logins) are deliberately left out.

## 1. Hardware / modem

| | |
|---|---|
| Board | D-Link DWR-2000M A3 = Quectel **RG500L-EU** (stock `/etc/quectel-project-version`: `RG500LEUACR04A01M8G_OCPU_BSP`, branch T750) |
| SoC | MediaTek MT6890 (Dimensity T750), **modem integrated** (CCCI/CCMNI/DPMAIF), not a separate module |
| Modem FW | `MOLY.NR15.R3.MD700.MP.V53.5.P62` (2023-11-07) |
| Control | MIPC (`mipc_wan_cli`), AT via `mipc_wan_cli --at_cmd_old "AT…"` |
| Network seen | 5G **NSA** (EN-DC): `+COPS: …,13`, `+C5GREG: 0,0` |
| WAN | CGNAT `100.64.0.0/10`, no IPv6 |

### Port bugs found
- `mipc_wan_cli --at_cmd` always prints `Failed to execute`; only `--at_cmd_old` works.
  `/etc/init.d/mt6890-simswitch` used `--at_cmd`, so SIM switching did nothing. **Fixed in the fork.**
- LuCI cellular page maps AcT 13 to "NR-SA"; 3GPP 27.007: 13 = E-UTRA-NR dual connectivity (NSA), 11 = NR (SA).
- `scripts/import-stock.sh` and the `include/image.mk` patch are referenced by the docs/tests but not in the repo,
  so the image cannot be built from git alone.
- After flashing, `mt6890-bootctl status` showed `b_success=00 armed=yes` — the slot was never confirmed
  (`mt6890-bootctl confirm`); a bad boot falls back to slot A (stock).

## 1a. Ports and extras (hardware survey)

| Block | Finding | State |
|---|---|---|
| Ethernet | MT7531 switch, CPU port 5; VLAN 1..4 = switch ports 0..3 (`eth0.1`..`eth0.4`), stock bridges only `eth0.1 eth0.2` (2 physical LAN ports). `eth1` (SGMII) has no link | works |
| SIM | one external slot (usim0, mux A). Stock UI hid "External SIM / 4G eSIM / 5G eSIM". **usim1 probed with `AT+ESIMMAP=2`: `+CME ERROR: 10`, `+ESIMS: 0` — no eSIM on usim1.** usim0 mux B (slot 2) needs `/sys/devices/platform/simcards/device`, but `CONFIG_MTK_SIMCARDS` is not set in the vendor kernel, so it is not reachable; the DT GPIO numbers are from the EVB and were not driven | external SIM only |
| Type-C | MTU3 dual role (`usb_otg_iddig` gpio-52, `cmode` 1 = device now; stock `switch_otg_daemon` wrote 1/2/3). Kernel: gadget RNDIS/ACM/mass-storage/FFS/HID (no ECM/NCM), host xHCI + `USB_STORAGE` (no usbnet, no usb-serial) | unused; USB stick/SSD via OTG planned |
| FXS | see §2 | |
| GNSS | integrated (`gps@18C00000`, `/dev/gpsdl0`), stock daemon `mnld` not ported | unused |
| Buttons | RESTORE gpio-18, WPS gpio-19 on `gpio-keys` with codes `KEY_5`/`KEY_6`; no `button-hotplug` for this kernel | likely inert, left as is |
| Bluetooth | `btmtk_uart` loaded, no `hci` device | not fitted |
| I2C sensors / LCD / touch | EVB devicetree names | not fitted |

Containers: `CONFIG_NAMESPACES` and `CONFIG_SECCOMP` are not set and there is 630 MB RAM, so Docker/LXC
cannot run on the vendor kernel (MikoPBX etc. are out).

### Ethernet WAN with 5G failover (fork)
`/etc/config/ethwan` (`mode lan|failover`, `primary ethwan|wan`, `device eth0.2`), applied by
`/etc/init.d/mt6890-ethwan` (START=18, reload trigger) — LuCI **Network → Ethernet WAN**.
`failover` takes the port out of `br-lan`, creates `network.ethwan` (DHCP, metric 10; wan gets metric 20),
adds it to the `wan` zone and sets mwan3 `default_rule_v4`/`https` to `ethwan_wan` (or `wan_ethwan`).
`lan` puts the port back and disables `ethwan`. Tested on the router without a cable in the port
(5G stayed online through mwan3) and reverted.

## 2. Phone port (FXS) and cellular voice

- The RJ11 port is **FXS** (for an analogue handset), not FXO: Silicon Labs **Si321x ProSLIC** on `spi3.0`
  (`proslic_spi`), char device `/dev/ql_slic` (major 234 `proslic_interface`), ASoC component on the
  `mt6880-mt6359` card (PCM/TDM DAI, `Hostless_Speech`). Kernel side is complete in the stock kernel.
- The port ships **no voice userspace**. Stock (slot A, OpenWrt 19.07) had:

  | Stock init | Binary | Notes |
  |---|---|---|
  | S55 `speech_daemon` | `/usr/bin/speech_daemon` | creates `/tmp/ap_speech/speech.config`; socket `/tmp/socket-sphdrv` |
  | S56 `libmodem_afe_service` | `libmodem-afe-ctrl-server-bin` | |
  | S57 `audio-ctrl-service` | `audio-ctrl-service` | FIFOs in `/tmp/audio_ctrl_service` (must be removed before restart) |
  | S91 `ql-slic-sample` | `sample_slic 0` | handset: hook, ring, tones, DTMF; ignores SIGTERM |
  | S99 `ql_sms_over_ip_on` | `mipc_wan_cli --at_cmd AT+ECFGSET="sms_over_ip","1"` | |

  Extra libs: `libqlaudio libqlvoice libspeech_dmn libxml2.so.2 libaudioparamparser libsystemlib
  libmodemafectrl libspeech_drv` (~2.4 MB) + `/etc/audio/{config/dtmf_mode_cfg,tone/*.wav}`,
  `/etc/config/speech_property`.
- **Ran on the port from `/tmp`**: all four daemons up, SLIC answered (`rom 2, channels 1`).
  `speech_daemon` **segfaults with the 24.10 `libstdc++`/`libubox`**; works with the stock copies
  via a private `LD_LIBRARY_PATH` (do not replace the system ones).
- Cellular voice needs IMS/VoLTE: `mipc_wan_cli --ims_set_config 3` (stock LuCI value), IMS APN profile from
  `/vendor/etc/md/apncfg/<mcc>_<mnc>.conf` (`fvoice` for 424-03), `AT+EIMSCFG=1,0,0,0,1,1`
  (`=?` → `(0,1,3),(0,1,3),(0,1),(0,1),(0,1),(0,1)`). MCF OP-OTA files are 100-byte stubs, SBP = generic.
  On the test SIM the network answered **`+CIREP: 1,0` (IMS voice over PS not supported)** — the SIM is
  data-only, so cellular voice could not be tested. IMS was set back to Off.
- Not done yet: `vendor-voice-stack` package (import from stock dump, compat libs under a private dir) +
  `mt6890-voice` procd init. Needs a voice SIM and a handset to validate.

## 3. SIP gateway

Done — see [SIPGW.md](SIPGW.md). Outgoing SIP-TLS through du works (TLS 1.3 to public SIP servers, verified).

## 4. Fork / CI plan (`roysbike/openwrt-mt6890`)

- Remotes: `origin` = fork, `upstream` = Mr-JoE1. Work branch: `feature/luci-app-sipgw`.
- Firmware build in GitHub Actions on **self-hosted runners** (none attached yet). Stock blobs must never be
  committed (public repo): the runner keeps the stock dump locally (e.g. `build/rootfs_a-full`).
- To do for a reproducible build:
  1. write `scripts/import-stock.sh` (interface is pinned by `package/mt6890-mtkmipc/tests/import-stock.sh`:
     `-p vendor|all -s <rootfs> -V <vendor dir> -m <pins.sha256>`);
  2. add the `include/image.mk` patch (skip kernel-image check when `KERNEL :=` is empty);
  3. workflow: checkout → OpenWrt v24.10.8 + feeds → copy `target/` + `package/` → import → build →
     `scripts/verify-image.py` → artefacts. Start with package-only (`.ipk`) builds.
- Also pending: Novofon via Russian VPN; USB storage on Type-C (OTG host mode).

## 5. How the stock slot was read (read-only)

```sh
ssh root@router 'dd if=/dev/mtd29ro bs=256k' > rootfs_a.bin      # rootfs_a, 64 MiB raw UBI
python3 scripts/ubi-extract.py rootfs_a.bin vols/   # vol0 = squashfs
unsquashfs -d sqa vols/vol0.bin
```

## 9. CPE theme and Home page (2026-12-06)

A router-style LuCI layout, original work (no vendor web files are used; the stock D-Link UI only
served as a layout reference: blue header, section tiles, sidebar).

| Piece | Where |
|---|---|
| Theme `luci-theme-cpe` | `package/luci-theme-cpe`: `ucode/template/themes/cpe/{header,footer,sysauth}.ut`, `htdocs/luci-static/cpe/cpe.css`, `htdocs/luci-static/resources/menu-cpe.js`. Widgets reuse `luci-theme-bootstrap`'s `cascade.css` (dependency); `cpe.css` adds layout and colours. Login = bootstrap's `bootstrap.sysauth` view on a blue card |
| Tiles | `GROUPS` in `menu-cpe.js`: Home, Internet (Ethernet WAN, failover status, interfaces, LAN/DHCP, firewall, SQM, traffic, diagnostics), Wi-Fi, Mobile (cellular status, SMS), Telephony (children of `admin/services/sipgw`), More (the complete standard menu as a panel). Pages that are not installed are skipped; the longest matching menu path picks the tile and the sidebar entry; pages with sub-pages get the usual tab bar |
| Home page | `luci-app-mt6890`: `view/mt6890/home.js`, menu `admin/home` (order 1, so it is the landing page in every theme), ACL `luci-app-mt6890-home`. Internet -> router -> devices diagram (5G type, operator, signal bars, cable/5G failover state), uptime / WAN IP / traffic strip, cards for mobile network, Wi-Fi, telephony, devices |
| Devices | new rpcd method `luci.mt6890 clients`: `ip -4 neigh` on `br-lan` (REACHABLE/DELAY/PROBE = active, STALE = seen), names from DHCP leases |
| Default theme | `30_luci-theme-cpe` registers the theme; `97-mt6890-luci-theme` makes CPE the first-boot default when installed (Argon otherwise). Argon/Bootstrap stay selectable in System > System > Language and Style |

The vendor DTB reports the reference board (`MediaTek evb6890v1_64_cpe_nand`); header and Home show
`DWR-2000M A3 (MT6890)` instead.

Hardening done at the same time: LuCI's `E(tag, attrs, "string")` sets `innerHTML` (only arrays become
text nodes). Four places passed config values as a bare string (provider label, phone number, SIM
number); they are wrapped in arrays now, so a value like `<img onerror=…>` is shown as text.

## 10. Configuration snapshots (`mt6890-backup`)

Taken before every change on the router (after the 2026-12-06 factory reset lost the telephony config):

```sh
mt6890-backup <label>          # /root/backups/<date>-<label>.tar.gz (sysupgrade -b), newest 15 kept, dir 0700
mt6890-backup list
mt6890-backup restore <file>   # snapshot of the current state first, then unpack over /; no service restart
```

`/etc/asterisk/` is added to `/etc/sysupgrade.conf` so the PBX keys and generated configs are in the archive.
Snapshots contain Wi-Fi keys and SIP passwords: keep copies off the router private, never in git.

The Home page topology now shows both uplinks (5G WAN, Ethernet WAN on `eth0.2`) with active/standby state,
the router, the LAN devices and the analog phone on the FXS port (extension, registration of its bridge).

## 11. SQM with HW NAT (`mt6890-qos`) and the auto-rollback (`mt6890-safetest`)

**Why SQM did nothing:** `hw_nat` binds a flow into the PPE after 30 packets/s (`PPE_BIND_RATE` at
`0x1b100e28` = `0x0001001e`); bound packets bypass the qdisc (10 s upload: qdisc 0.4 MB vs device 64 MB).
Unloading `hw_nat` or `hwnat -O 1` (MD hook off) cut the internet (2026-12-06). The safe knob is the
bind threshold: `echo 1 <pps> > /proc/hnat/hnat_setting` (read back: `cat` it, values land in dmesg).
At 65535 pps every flow stays on the CPU and passes tc; the PPE/MDMA path itself is untouched.

Measured through the router (Cloudflare, 6×25 MB down / 60 MB up, ping 1.1.1.1 under load):

| State | Down | Up | Ping under upload load avg/max | CPU |
|---|---|---|---|---|
| stock (threshold 30, SQM off) | 256 Mbit/s | 50 Mbit/s | 210 / 470 ms | 6% |
| threshold 65535, SQM off | 250 Mbit/s | 47 Mbit/s | 225 / 471 ms | 10% |
| threshold 65535, SQM simple.qos 230/42 Mbit + classes | 251 Mbit/s | 37 Mbit/s | 32 / 44 ms | 12–13% |

Ingress shaping (IFB) sees almost nothing: modem RX reaches the stack past `tc ingress`. Download
bufferbloat is moderate (~30 ms avg) and left alone; upload, where voice suffers, is fixed.

`/etc/init.d/mt6890-qos` (config `/etc/config/mt6890-qos`, fw3 include `/usr/lib/mt6890/qos-firewall.sh`):
while SQM is enabled it sets the threshold and a mangle chain `MT6890_QOS` (FORWARD + OUTPUT) that marks
DSCP for simple.qos: voice UDP ports (Asterisk RTP 10000–20000, SIP, STUN/TURN, FaceTime, Zoom, Meet) EF,
SSH/SIP-TLS AF42 -> priority class 1:11; TCP connections with >10 MB upstream CS1 -> background 1:13.
SQM off -> threshold 30, chain removed.

`mt6890-safetest run <name> '<apply>' '<revert>' [window]`: snapshot, apply, detached watchdog; reverts
after 60 s without internet (reboots if still offline 90 s later) or when not confirmed within the window.
Both paths were tested on the router (unconfirmed window; ICMP to the probe hosts blocked).

**LuCI page Internet > Traffic classes** (`view/mt6890/qos.js`, rpc `luci.mt6890 qos`): live per-class
rate/bytes/drops of simple.qos (1:11 priority, 1:12 normal, 1:13 background); SQM on/off and link
speeds in Mbit/s (written to `/etc/config/sqm`); app presets for calls (`voice_app`: sip, whatsapp,
facetime, zoom, meet, teams, wifi_calling), extra UDP ports, priority TCP ports, background-after-MB;
per-device class by MAC (`config device`, priority = AF42, background = CS1; calls from a background
device stay EF). Verified through the page: upload 42 -> 41 Mbit/s reshaped the HTB root, a device
row produced its `-m mac` rule.

## 12. Traffic page (replaces vnStat Graphs)

> Removed again on 2026-12-06: the dark Grafana look did not fit the CPE
> theme. Traffic insights (section 13) replaces it; vnStat and nlbwmon pages
> stay under More, and their databases are still persisted by
> `mt6890-trafficdb`.

Internet > Traffic statistics now opens `view/mt6890/traffic.js`: Grafana-style dark panels drawn with
uPlot 1.6.32 (MIT, bundled unmodified in `htdocs/luci-static/resources/uplot/`, ~53 KB, canvas):
download/upload now (2 s polls of the uplink byte counters, `luci.mt6890 rates`, includes the
Ethernet WAN in failover mode), today / this month with a month estimate, live chart of the last
5 minutes, 5G WAN history from vnStat with 24 h (5-minute average rate) / 4 days (per hour) /
30 days (per day) / 12 months ranges, top devices and top applications from nlbwmon
(`luci.mt6890 traffic`). The old vnStat2 and nlbwmon pages stay under More.

vnStat and nlbwmon keep their databases in `/var` (RAM): `mt6890-trafficdb` copies them to
`/etc/traffic-db` hourly (cron, minute 7) and at shutdown (STOP=95), and restores them at boot
before the daemons (START=55). `/etc/traffic-db/` is kept across sysupgrade.

## 13. Traffic insights (DPI) and the ports page

**Traffic insights** (Internet → Traffic insights) shows which applications
each device uses, in the style of UniFi traffic insights (own design, no
third-party assets):

- Netify Agent `netifyd` 4.4.7 (GPL, nDPI) watches `br-lan`; the cloud
  sink is off, the agent only serves `/var/run/netifyd/netifyd.sock`.
  Cost on the router: ~21-28 MB RSS, ~3% CPU of one core.
- `/usr/libexec/mt6890-dpi/agg.uc` (ucode, run by `/etc/init.d/mt6890-dpi`
  as `socat … | ucode agg.uc`) turns `flow` / `flow_stats` / `flow_purge`
  events into bytes per device (MAC) × application per day (7 days kept)
  and a 5-minute series per category (24 h). Download = `other_bytes`,
  upload = `local_bytes`. State: `/tmp/mt6890-dpi.json`, copied hourly to
  `/etc/traffic-db/dpi.json` by `mt6890-trafficdb`.
- rpc `luci.mt6890 dpi`; page `view/mt6890/insights.js`: category donut,
  24 h stacked columns, applications and devices tables with cross
  filtering (click an app → who uses it, click a device → its apps).
- HW NAT: flows offloaded to the PPE are invisible to netifyd, so
  `mt6890-qos` keeps the bind threshold at 65535 while netifyd is enabled,
  even with SQM off.

**Ports page** (Internet → Ethernet WAN) now talks about the case labels:
LAN1 = switch port 0 (`eth0.1`), LAN2/WAN = switch port 1 (`eth0.2`),
live link/speed from `swconfig` (rpc `luci.mt6890 ports`). The cable
connection type (DHCP / static / PPPoE) is edited in place and stored in
`network.ethwan`; `mt6890-ethwan` keeps a proto the user chose.

## 14. Traffic classes by application (UniFi-style traffic rules)

Traffic classes → **Applications**: every netifyd category (Calls, Games,
Streaming, Updates, File sharing …) is set to Priority / Normal /
Background; single applications can override their category
(`prio_app` / `bg_app`, e.g. `netify.zoom`). Defaults: voip, games,
remote-desktop → priority; file-sharing, os-software-updates → background.

- `agg.uc` re-reads `/etc/config/mt6890-qos` every minute; when the agent
  names a flow whose app/category has a class, it adds the remote
  `ip,proto:port` to ipset `mt6890_app_hi` / `mt6890_app_lo`
  (hash:ip,port, 30 min timeout).
- `mt6890-qos` matches the sets (dst,dst outgoing, src,src replies) on
  packets still at DSCP 0 → AF42 (priority) or CS1 (background); explicit
  port/voice rules come first, device rules after.
- DNS/NTP/mDNS servers are never classed: netifyd names a DNS flow after
  the domain looked up (DNS to 8.8.8.8 showed up as "updates").
- Limits: the first packets of a flow go before it is named; a class set
  by ip:port also covers other services on the same CDN address; only
  upload is shaped (modem RX bypasses IFB), as for all classes.

## 15. UniWRT theme (default web UI)

`package/luci-theme-uniwrt` is vendored unmodified from
https://github.com/ox1d3x3/uniwrt-luci (Apache-2.0, upstream commit in
`package/luci-theme-uniwrt/UPSTREAM`): a UniFi OS-style LuCI theme with
light/dark mode, its own Overview and Network Map pages and a status bar.
It is in the image and becomes the active theme on a fresh install (its
uci-default runs after the CPE theme's). CPE, Argon and Bootstrap stay
selectable in System → System → Language and Style.

Our pages (Home, Traffic insights, Traffic classes, Ethernet WAN,
Telephony) use the theme's CSS variables (`--u-surface`, `--u-text`,
`--u-line` …) with the old light colours as fallback, so they follow
UniWRT's dark mode and still look the same under CPE.

## 16. Network Map as the topology; menu block; page check

- Menu: Mobile network, SMS and Telephony form the top-level block
  **5G & Telephony** (`admin/mobile/*`, antenna icon in UniWRT).
- UniWRT's Network Map (`view/uniwrt/netmap.js`, local change noted in
  `package/luci-theme-uniwrt/UPSTREAM`) is the topology: the Internet node
  is the 5G modem (operator, 5G SA/NSA/LTE, RSRP bars, cable uplink state
  when LAN2/WAN is in failover), the LAN node shows the LAN1 / LAN2-WAN
  ports with link state, and a Telephony group lists the SIP phones and the
  analog FXS port. Modem status (slow, ~7 s) is fetched at most every
  30 s in the background. Under UniWRT the Home page links to the map
  instead of drawing its own topology (kept for the CPE theme).
- Product name: `/lib/preinit/03_sysinfo_mt6890` sets
  `/tmp/sysinfo/model` to "D-Link DWR-2000M" (the device tree names the
  MediaTek reference board), so `/etc/board.json`, LuCI and the map show it.
- Every menu page was opened headless: no errors on our pages or the
  theme's. Left as is: Mount Points (hidden without `block-mount`, needed
  later for Type-C storage), OpenVPN sub-pages that need an instance in
  the URL, internal dispatcher endpoints.

## 17. FXS port bring-up (handset on the router)

- SDK: OpenWrt 24.10.8 `mediatek/filogic` (aarch64, gcc 13.3, musl) unpacked next to the repo
  (`../sdk`), used to cross-compile tools for the router.
- Stock voice daemons (`speech_daemon`, `libmodem-afe-ctrl-server-bin`, `audio-ctrl-service`) run
  from RAM with the stock libs under a private `LD_LIBRARY_PATH`. `sample_slic` (stock test tool)
  initialises the line only as **type 3 = DXS101**; type 2 (Si321x) fails (`Si3218x: failed to detect`).
- Verified with a handset: ring, off-hook/on-hook events, dial tone, DTMF digits.
- Audio: the SLIC sits on **ETDM**. Stock call path is hostless modem <-> ETDM
  (`ETDM_PB_CH1 PCM_2_CAP_CH1`, `PCM_2_PB_CH1 ETDM_CAP_CH1`). AP path that works:
  playback `hw:0,0` (DL1) with `ETDM_PB_CH1 DL1_CH1` on -> heard in the handset; capture
  `hw:0,5` (UL1, 2 ch, 16 kHz) with `UL1_CH1 ETDM_CAP_CH1` on -> mic samples (left channel).
- **Kernel crashes (each one reboots the router):** reading `/proc/asound/card0/pcm*/sub*/status`
  (`mtk_afe_pcm_pointer`), and ALSA silence filling of the SRAM DMA buffer (`fill_silence ->
  __memset` alignment fault; alsa-lib `aplay` triggers it at drain). Use `package/sipgw-fxs/src/pcmtest.c`
  (raw ioctls, `silence_size = 0`, stop with DROP) instead of alsa-lib tools.
- Next: `sipgw-fxs` daemon - libqlslic for the line, raw-ioctl PCM, Asterisk AudioSocket for the call.

### 17.1 sipgw-fxs bridge (working)

- `package/sipgw-fxs`: `src/sipgw-fxs.c` (bridge), `src/pcmtest.c`, `files/sipgw-fxs.init`.
  Stock voice files (not in git) go to `/usr/lib/sipgw-fxs/{bin,lib,etc}`: `speech_daemon`,
  `libmodem-afe-ctrl-server-bin`, `audio-ctrl-service` and their libs incl. `libqlslic.so`.
- Generator: extension 310 has no SIP endpoint; it rings `Local/s@sipgw-fxs-in` (UserEvent FxsRing,
  then the bridge Redirects to `answer` -> `AudioSocket(uuid,127.0.0.1:9310)`); dialled numbers are
  Originated as `Local/<n>@sipgw-fxs-out` -> `sipgw-phones` with the analog caller ID.
  `manager.conf` is generated (AMI on 127.0.0.1 only, user `sipgw-fxs`, the fxs secret).
- libqlslic facts: `ql_slic_init(3 /*DXS101*/, mcc)`, events `{int type; u8 dtmf}` with
  1 on-hook, 2 off-hook, 3 DTMF (value 0-9), 4 flash; `ql_slic_set_tone(1, 17 dial | 19 busy | 21 ringback)`,
  `ql_slic_set_tone(0, 1)` stops; `ql_slic_set_ring(0|1)`. Init reports a spurious off-hook (ignored 3 s).
  The library replaces the SIGTERM handler (install ours after init); `ql_slic_deinit()` hangs (not called).
- Audio quirks: capture from ETDM sometimes arrives **one bit late** (sample >> 1 with a stray top bit);
  the bridge detects it from signal smoothness and shifts back. AudioSocket messages must go out in one
  `send()` (Asterisk reads the payload with a single `read()` and hangs up on a short read).
- Daemons: never `kill -9` `speech_daemon`/afe/audio-ctrl - the modem speech channel stays half-open
  and only a reboot recovers it. At boot `speech_daemon` fails until the modem is up; the bridge gives
  up `ql_slic_init()` after 40 s and procd restarts it.
- Verified: 301 -> 310 (ring, answer, two-way audio), 310 -> 301, dial tone, ringback, busy.

### 17.2 Caller ID on the analog phone

- `ql_slic_set_cid(type, number, name)` before ringing: 0 DTMF, 1 FSK SDMF, 2 FSK MDMF, 3/4 VMWI on/off.
  The library sends it after the first ring; MDMF carries the router's date/time (Gigaset sets its clock).
- uci `sipgw.fxs.cid` = fsk_etsi (default, MDMF) | fsk_bellcore | sdmf | dtmf | off. Name: caller name from the provider,
  else the provider label (`SIPGW_VIA`, set in `sipgw-ring-<trunk>`), max 15 ASCII chars.
- Verified on a Gigaset DECT base: number and clock shown for 301 -> 310.

### 17.3 Voicemail, SIM provider card, DTMF during calls

- Voicemail: `app_voicemail`, shared box `1@sipgw`, spool symlinked to flash `/srv/sipgw-voicemail`
  (kept on upgrade); unanswered provider calls after `voicemail.ring_seconds`; listen on `*97` or `500`.
- The DXS SLIC rings the phone with every FSK message-lamp (VMWI) change, so the lamp is opt-in
  (`fxs.mwi_lamp`); new messages give a 2 s stutter dial tone instead.
- DTMF typed during a call: Asterisk 20 AudioSocket ignores DTMF from the client; the bridge sends
  AMI `PlayDTMF` (needs `asterisk-app-senddtmf`) into the AudioSocket channel and Asterisk passes it on.
- SIM card shown read-only next to the SIP providers: `AT+CNUM`, long name via
  `AT+COPS=3,0;+COPS?;+COPS=3,2` (restores the numeric format other code parses), IMS via `AT+CIREG?`.

## 18. UI clean-up (v3.3 direction)

- Removed from the image and the router: the Argon theme (UniWRT > CPE > bootstrap is the default
  order, uci-defaults 97), luci-app-statistics + collectd + rrdtool graphs, vnStat (luci-app-vnstat2,
  vnstat2, vnstati2), nlbwmon (luci-app-nlbwmon), luci-app-sqm. Statistics = Traffic insights
  (netifyd DPI) under *Statistics*.
- SQM: `sqm-scripts` stays as the shaper; it is driven only by *Network → Traffic priority*
  (classes, apps, devices and link speed), so there is one page instead of two.
- SMS sending: stock `stoneoim_sms` imported with its stock libs into `/usr/lib/mt6890-sms`
  (docs/SMS.md, scripts/import-stock.sh).
- Telephony switch: off stops and disables asterisk and the FXS bridge.

### 17.4 Echo cancellation on the analog line (2026-12-08)
The 2-wire hybrid returns part of the earpiece signal into the mouthpiece, so
the far end heard itself. The DXS101 library exposes no line echo canceller,
so `sipgw-fxs` runs libspeexdsp (loaded with dlopen) at 8 kHz: MDF echo
canceller, 20 ms frames, 256 ms tail (hybrid + our ~40-80 ms playback queue),
plus the preprocessor's residual echo suppression (-45 dB, -15 dB while the
near end talks) and light noise suppression. The reference is the frame
written to the earpiece in the previous round, which always precedes its
echo. Off with `uci set sipgw.fxs.echo_cancel=0` (passes `-E 0`); without
libspeexdsp the bridge runs as before. Verified by a 301 -> 310 call: no echo.

### 17.5 Earpiece AGC (2026-12-08)
A whispering caller was hard to hear on the analog phone. The SLIC's own
earpiece gain (`quectel_dxslic_set_gain`, DToA -12..0 dB) cannot go above
0 dB, so `sipgw-fxs` applies a small AGC to the earpiece signal: target
~-18 dBFS RMS, up to +20 dB, ~10 dB/s up, fast down, gain held below a
noise gate (pauses are not lifted), soft limiter above 24000. The AEC
reference is the processed frame, so echo cancellation sees what is played.
Off with `uci set sipgw.fxs.agc=0` (`-G 0`). Verified: whisper over Zadarma
is now clearly audible on the handset.

### 17.6 Distinctive ring per provider (2026-12-08)
Each SIP account has "Ring on the analog phone" (Standard, Double, Triple,
Short-then-long). The dialplan passes it in the FxsRing UserEvent (`Ring:`
header); the bridge exports `DxsRingCadenceInit` (`-rdynamic`), which the
vendor library calls through its GOT, rewrites the cadence bits (50 ms per
bit, MSB first) and calls the real function. Not yet confirmed by a test
call on the handset (caller ID with the shorter first pause included).

## 18. VLESS tunnels and own groups (2026-12-09)
- Per-site speed limit: not feasible with hw_nat on (PPE1 binds the flow
  at once; deleting the entry re-binds; ACK pacing is erratic). Shelved
  in git stash `speed-limit-attempt`.
- VLESS/Trojan/Hysteria2 from a subscription via sing-box 1.14.8
  (`with_utls,with_clash_api,with_quic`, xz on flash, unpacked to RAM),
  one TUN `sb_<vpn>` per VPN, locations = server name without number,
  urltest failover (30 s measured), average delay per location on the page.
- Fixes found on the device: INPUT must accept `sb_+` (TUN stack listener,
  input policy DROP); procd must watch config.json to restart on changes.
- Own groups ("Add my group…"), and groups apply to the router's own
  traffic (mangle OUTPUT; sing-box marks its connections 0x100000).
- Live setup: Telegram + WhatsApp via the Netherlands location, 2ip.ru and
  the SIP provider's network (AS216236) via the Russia location (Hysteria2).
  Some RU sites (gosuslugi) refuse that exit; "white" servers exit in FI and
  drop some RU sites.

### 19. SIM (VoLTE) calls on the analog phone (2026-12-10, router 2)
- IMS: as stock's "IMS on with APN": `mipc_wan_cli --apn_profile_set ims`, radio off,
  `AT+CIREG=2`, radio on, `--ims_set_config 3` (+ `AT+EIMSCFG=1,0,0,0,1,1`). CIREG 2,1 = registered.
  Calls that arrive before IMS registers are not delivered (operator sends a missed-call SMS).
- Incoming calls are seen with `AT+CLCC` (`1,1,4,20,…` = MT, incoming, IMS). sipgw-fxs `-S`
  (uci `sipgw.fxs.sim_calls`, default 1) polls it, rings the phone with caller ID "SIM",
  answers with `ATA` on off-hook, `AT+CHUP` on on-hook.
- Audio: `audio_ctrl_service_speech_on()` (stock "speech on"). The SLIC library already turns
  it on at init and the service ignores a repeated on, so the bridge cycles it off -> on when the
  call is active and leaves it on afterwards (never off: the SLIC needs the PCM clock).
- speech_daemon crashed on every call (silence, the network dropped the call after ~20 s):
  it needs `libspeechparser_vendor.so` and `/system/etc/audio_param/*.xml` (28 files, 216 KB),
  both now in `import-stock.sh voice`; the init links /system/etc/audio_param and creates
  /etc/config/speech_property. Re-run the voice import on routers imported before this.
- Open: `mipc_wan_cli` logs every poll, so logread only holds ~30 s; SIM -> SIP phones (stage 2).
- mt6890-backup no longer puts older snapshots into a new one (they doubled in size).

### 20. SIM calls to the SIP phones, wideband (2026-12-10, router 2)
- `sipgw-sim` (package/sipgw-fxs/src/sipgw-sim.c): an incoming SIM call is sent to
  Asterisk with AMI Originate `Local/s@sipgw-sim-in` -> `Dial(UnicastRTP/127.0.0.1:9320/c(slin16))`;
  `[sipgw-sim-in]` rings the group from `sipgw.sim.ring` (default: all phones and the
  analog one). When a phone answers: ATA, speech off->on, AFE routes
  DL2 -> PCM_2 (to the modem) and PCM_2 -> UL2 (from it), 16 kHz.
- Needs `asterisk-chan-rtp` + `asterisk-res-rtp-multicast`.
- chan_rtp pitfalls (Asterisk 20.8.1), all measured with an Echo loop:
  - the codec option is `UnicastRTP/<ip:port>/c(slin16)`; `.../asterisk/slin16` is
    ignored and Asterisk sends G.711;
  - Asterisk sends slin16 as payload type 118 but drops 118 coming back (no SDP);
  - static types 10/11 mean 8 kHz L16 to it: 16 kHz sent that way plays an octave
    low (1 kHz tone came back as 500 Hz);
  - so the daemon sends G.722 (static type 9, RTP clock 8000; own encoder in
    g722enc.h) and receives L16. The tone then comes back at 1000 Hz.
- Downlink AGC (target 4000, up to +20 dB) so whispering on the mobile is heard.
- Debug: `touch /tmp/sipgw-sim.dump` records the next call to /tmp/sipgw-sim-call.raw
  (16 kHz stereo: modem downlink / what goes to Asterisk); every 5 s the log has
  `audio: modem level, gain, RTP in/out`.
- pjsip endpoints get `tos_audio=ef`, `cos_audio=5`.
- Outgoing from the analog phone through the SIM (`ATD<number>;`, number as dialled)
  is written but untested (no balance on the SIM).

### 21. Door station (Dahua VTO) as a SIP phone (2026-12-10, router 2)
- A `phone` section with `option ring` is a door station: its endpoint gets
  context `sipgw-door-<ext>`, and any number it dials rings `ring` ('all' =
  every phone but door stations, analog one included), 60 s, caller name = its
  name. Door stations are left out of "all phones" (SIM ring default, trunk
  ring default). Codecs g722/alaw/ulaw.
- Router 2: extension 900 "Door (Dahua VTO)", ring all. Door opening on "0"
  (DTMF in the VTO, or Asterisk calling the VTO's openDoor HTTP API) is next,
  once the panel's IP is known.

### 22. Router 2: Ethernet WAN, everything-but-Russia through Europe, Tailscale (2026-12-10)
- Router 2 (no paid SIM) gets internet on LAN2/WAN from router 1 (`ethwan.main.mode failover`,
  primary ethwan); its LAN moved to 192.168.1.0/24 (overlap with the home 192.168.70.0/24 broke routing).
  SSH from the WAN side is allowed for 192.168.70.0/24 only (firewall rule added by the user); WAN address
  192.168.70.165.
- VLESS settings copied from router 1. One tunnel "EU" (PL, DE, NL, SE, FI; urltest picks the fastest,
  tolerance 80 ms) with `default 1`; all Russian networks, Gosuslugi/banks lists, 2ip.ru, Novofon `direct`.
  Measured: 206 Mbit/s direct, 55 Mbit/s through the tunnel; the exit is in the UK for "Poland 1" (a cascade
  in the panel). 2 of 54 subscription servers use XHTTP, which sing-box does not have: skipped.
- New in VPN routing: `default` tunnel, `direct` services, health probes every minute (2 failures -> direct,
  first success -> back), subscription retry every 30 min after a failure, and a fix for the apply lock that
  the background name lookups kept (busybox ash keeps a copy of a redirected fd: close it with `exec`).
- Tailscale: `scripts/install-tailscale.sh` builds 1.106.4 from the release tag with the OpenWrt package's
  flags (24.10 has 1.80.3, flagged vulnerable), kept xz-compressed (7.4 MB) and unpacked to RAM. Zone
  `tailscale` (netfilter-mode off), mwan3 rule for 100.64.0.0/10. Router 2 = 100.66.53.71, LAN route
  192.168.1.0/24 approved; this PC joined the tailnet (`--accept-routes`): `ssh router2`, and
  192.168.1.x is reachable. LuCI answers 403 + `x-luci-login-required` before login: that is the login page.
- mt6890-backup: snapshots leave out imported vendor files and the tailscale binary (2.2 MB -> 150 KB) and
  drop old ones while the flash has less than 4 MiB free.
- Router 1: only the SIM/voice rollout (sipgw-sim off there: data-only SIM, no IMS).

### 23. Flash of ff81790 on router 2: settings lost, restored; fixed MACs (2026-12-10)
- `sysupgrade -v` of v4.0.0-rc.20261210+ff81790 (packages upgraded to the 24.10 feed versions, LuCI left
  out: the port's wireless.js) booted slot B without the settings: fresh defaults, no vendor files. Cause not
  found yet (the logs went with the reboot); flashing router 1 waits for it. Restored with `sysupgrade -r` of
  the pre-flash backup, vendor files (sipgw-fxs, mt6890-sms, tailscale) copied from slot A's rootfs_data
  (ubiattach mtd29, ubifs mounted ro). Tailscale kept its identity.
- The Ethernet driver makes a random MAC each boot (WAN address changed on every reboot). The factory data
  `/customer/cpe/code/user_code` (mounted by mt6890-mts, START=00) has SN, WIFI_MAC and ETH_MAC (label MAC).
  `uci-defaults/89-mt6890-mac`: br-lan = ETH_MAC, eth0.2 = ETH_MAC+1, unless set. Router 2 WAN now stays
  192.168.70.207.
- Tailscale once stayed stuck without the coordination server after a reboot: hotplug hook + cron watchdog.

### 24. Settings lost on firmware update: found and fixed (2026-12-11)
- Debug run (platform.sh logging to the old slot's rootfs_data): the backup (11.9 MB) was there, the new
  slot attached (rootfs_data autoresized to 29 MiB), but `mount -t ubifs /dev/ubi7_1` failed with EINVAL.
  In the stage2 ramfs /dev has no node for a volume attached there; ubifs then parses "/dev/ubi7_1" as a
  volume name and gives up. Reproduced on the idle slot: in the normal system the same mount works
  ("default file-system created"). Fix: mount by name (`ubiD_N`), then the /dev path.
- The image never had the fork's package/mt6890-sysupgrade: build staged only LuCI apps and base-files,
  the hooks came from the port's base image. stage-fork-files.sh now stages it.
- mt6890-tailscale is enabled in the image (a restore does not carry rc.d links; it is idle while disabled).
- Verified on router 2: 2a13af2 flashed from c0fb380 with the fixed hooks kept everything (a marker in
  system.notes, firewall rule, Wi-Fi, VPN, SIP, vendor voice/SMS files and tailscale through keep.d);
  slot B confirmed. Router 1 can now be updated, but runs the old hooks: install the fixed
  /lib/upgrade/platform.sh there before flashing.

### 25. Settings that do not fit (2026-12-11)
After the 2a13af2 flash the speech services died with a bus error: the vendor
`libxml2.so.2` came back truncated and `libz.so.1` missing. The first boot of a
new slot unpacks the settings archive into rootfs_data while the archive itself
still sits there; with the 7 MB tailscale binary kept, archive (11.9 MB) plus
contents (14 MB) did not fit, and the last files in the archive were cut.
Slot A's rootfs_data is also smaller (17.3 MB) than B's (23.9 MB).
Fix (ca98fea): tailscaled ships in the image (`scripts/build-tailscale.sh`), it
is no longer kept, and `platform_pre_upgrade` refuses the upgrade, writing
nothing, when archive plus contents exceed the target slot's room
(`mt6890_backup_fits`). Router 2 flashed to ca98fea: everything kept, voice
services up, slot A confirmed. A copy of the vendor voice/SMS files is kept
off-router in backups/router2/vendor/. Router 1 needs the new
`/lib/upgrade/platform.sh` and keep.d before its next flash.

## 26. Router 1: RU tunnel down, RuTracker via EU, voicemail off (2026-12-12)

- The only Russian server in the subscription ("Россия", hysteria2) stopped answering.
  Router 1 runs the old firmware without the health fallback, so every group sent to the
  RU tunnel went dark: the Novofon website, gosuslugi/banks and the Novofon SIP trunk
  (registration "Rejected"). Groups Novofon, "Russian sites closed to foreign visitors" and
  "Russian government services and banks" were switched off; everything works direct again.
- New own group "Novofon website" (off until the RU server is back): `novofon.com`,
  `www.novofon.ru`, `my.novofon.ru`. Not `novofon.ru`: a listed name also covers its
  subdomains, which would pull `sip.novofon.ru` into the VPN.
- New own group "RuTracker" via EU (enabled): rutracker.org/.net/.cc and t-ru.org.
  Checked from a LAN PC: Cloudflare trace `loc=PL`. A CLI-added group needs
  `mt6890-vpnroute update` before it has lists. The image now has a "RuTracker" preset (off).
- Voicemail switched off on router 1 (`sipgw.voicemail.enabled=0`, `/etc/init.d/sipgw reload`):
  an unanswered call now rings 25 s and hangs up instead of being answered (and billed).
  The image default was already off.
