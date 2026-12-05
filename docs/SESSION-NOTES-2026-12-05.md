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
  `/etc/init.d/mt6890-simswitch` uses `--at_cmd`, so SIM switching very likely does nothing.
- LuCI cellular page maps AcT 13 to "NR-SA"; 3GPP 27.007: 13 = E-UTRA-NR dual connectivity (NSA), 11 = NR (SA).
- `scripts/import-stock.sh` and the `include/image.mk` patch are referenced by the docs/tests but not in the repo,
  so the image cannot be built from git alone.
- After flashing, `mt6890-bootctl status` showed `b_success=00 armed=yes` — the slot was never confirmed
  (`mt6890-bootctl confirm`); a bad boot falls back to slot A (stock).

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
- Also pending: fix `--at_cmd` → `--at_cmd_old` in `mt6890-simswitch`; Novofon via Russian VPN.

## 5. How the stock slot was read (read-only)

```sh
ssh root@router 'dd if=/dev/mtd29ro bs=256k' > rootfs_a.bin      # rootfs_a, 64 MiB raw UBI
python3 scripts/ubi-extract.py rootfs_a.bin vols/   # vol0 = squashfs
unsquashfs -d sqa vols/vol0.bin
```
