# Changelog

Versions of this fork. `v4.x` is built from the upstream port release named in
[`image/base.env`](image/base.env) (`v3.2.3` by Mr-JoE1); upstream history is in `docs/NOTES-v3.*.md`.

## v4.0.0

First release of the fork: a home 5G router with a simple UI, a VoIP gateway and
selective VPN routing.

### Interface
- UniWRT theme: Home, Overview, Network map, light/dark, phone layout.
- Simple pages for everyday settings; engineering pages behind the **Advanced** switch.
- Internet: 5G and cable WAN on one page, 5G data plan (quota, renewal day, warn / block), auto-recovery.
- Home network: device list, rename, fixed address, block internet per device; port forwarding; Wi‑Fi.
- Ad blocking page; Traffic insights (DPI: applications and sites, categories, devices, speed now,
  today / yesterday / 7 days, search and filters; downloads through the hardware NAT are counted).
- Overview: one Devices card (online now, what each device uses, speed, today) and a 24 h traffic chart.
- Traffic priority by class (voice, video, games, bulk) instead of SQM.
- Removed: Argon, vnStat, collectd/rrdtool graphs, nlbwmon, SQM UI, strongSwan, UPnP.

### VoIP gateway
- Asterisk 20 (PJSIP, SRTP, opus/G.722/G.711), SIP trunks with templates (Zadarma, Novofon, du, Etisalat,
  FreePBX/MikoPBX as the main PBX), routing by number prefix, internal SIP phones.
- Analog phone on the FXS port: ring, dial tone, DTMF, caller ID with name and clock, voicemail with
  stutter tone (needs the voice files imported from your own stock firmware).
- Call statistics (ASR, ACD, per trunk), call-flow topology, history kept across reboots.

### Routing and notifications
- VPN routing: several OpenVPN tunnels, ready groups from public lists (Russia, Telegram, WhatsApp, Discord,
  Meet, Zoom, X, TikTok, Google), own ASNs / networks / domains, kill switch, weekly list updates.
- VLESS tunnels from a subscription (Remnawave etc.): pick locations per VPN, servers follow the panel,
  automatic failover to the fastest server that answers (sing-box, unpacked to RAM).
- Telegram bot: SMS, missed calls, voicemail with the recording as a voice message, daily or weekly status report.
- SMS page: read and send.

### Build
- Firmware image built in CI from the upstream image + OpenWrt 24.10.8 packages + this repository
  (`scripts/build-image.sh`), checked by `scripts/check-image.py` and the on-device test table.
- Release assets: sysupgrade image, experimental stock web UI package, manifest, checksums.
