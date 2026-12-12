# luci-app-sipgw — SIP gateway for the DWR-2000M port

Asterisk 20 PBX on the router with a LuCI section (**Services → Telephony**, tabs Overview / Providers /
Phones / Call routing / Settings):
LAN softphones register to the router, calls go out through SIP providers
(trunks) chosen by number prefix. Built and tested on a DWR-2000M A3 running
this port (v3.2.3) on a du (UAE) data SIM behind CGNAT.

Package: [`package/luci-app-sipgw`](../package/luci-app-sipgw).

## Architecture

```
softphone (LAN) ──UDP/TLS──▶ Asterisk (router) ──TLS + SRTP──▶ Zadarma PBX
                                     │                      └──▶ Novofon PBX
                       /etc/config/sipgw (UCI, LuCI form)
                                     │  procd reload trigger on "Save & Apply"
                       /usr/libexec/sipgw/generate.sh
                                     ▼
                   /etc/asterisk/pjsip.conf + extensions.conf (generated)
```

| File | Role |
|---|---|
| `root/etc/config/sipgw` | default config: 2 phones, Zadarma + Novofon trunks (disabled), routes |
| `root/usr/libexec/sipgw/generate.sh` | renders UCI into `pjsip.conf` / `extensions.conf`; validates every value, escapes `;` in secrets; exit 0 = changed, 3 = unchanged |
| `root/etc/init.d/sipgw` | procd service without a daemon: regenerates on start/reload, starts Asterisk or reloads `res_pjsip` + dialplan |
| `root/etc/uci-defaults/90-sipgw` | backs up stock Asterisk configs to `/etc/asterisk/sipgw-orig/`, makes a self-signed EC key for the LAN TLS listener, fills empty phone secrets with random ones |
| `root/usr/libexec/rpcd/luci.sipgw` | `status` method: registrations, endpoints, contacts, active calls (read-only `asterisk -rx`) |
| `htdocs/.../view/sipgw/common.js` | shared: provider presets, status badges, phone list, `simulate()` (mirror of the generated dialplan), CDR parsing |
| `htdocs/.../view/sipgw/overview.js` | status, providers, phones online, "where does a number go?", recent calls (CDR), softphone hints |
| `htdocs/.../view/sipgw/providers.js` | trunks with presets (Zadarma / Novofon / other) that fill server, port, TLS, SRTP, codecs |
| `htdocs/.../view/sipgw/phones.js` | SIP phones (auto number + random password, "How to connect" dialog) and the analog phone (FXS) |
| `htdocs/.../view/sipgw/calls.js` | outgoing routes in plain words, incoming calls (which phones ring per provider), number check |
| `htdocs/.../view/sipgw/settings.js` | on/off, ports, TLS checks |

Dependencies (Makefile): `asterisk asterisk-pjsip asterisk-res-srtp asterisk-res-rtp-asterisk asterisk-codec-{alaw,ulaw,g722,opus,gsm} asterisk-bridge-simple asterisk-res-timing-pthread asterisk-app-stack asterisk-cdr asterisk-cdr-csv ca-bundle openssl-util rpcd`.
Call history: `cdr_csv` → `/var/log/asterisk/cdr-csv/Master.csv` (RAM, lost on reboot), `cdr.conf` generated with
unanswered/congestion logging; rpcd `luci.sipgw history` returns the last 100 rows.
All come from the official `aarch64_cortex-a53` 24.10 telephony feed. About 10 MB of overlay.

## Calls on the SIM (VoLTE)

`sipgw-sim` ([`package/sipgw-fxs/src/sipgw-sim.c`](../package/sipgw-fxs/src/sipgw-sim.c), section `config sim 'sim'`):
an incoming call on the SIM rings `sim.ring` (default: every phone, the analog one included) through
`[sipgw-sim-in]`. When a phone answers, the daemon answers the modem (`ATA`), turns the speech path on and
carries the voice between the modem's PCM interface and Asterisk over RTP at 16 kHz (L16 from Asterisk,
G.722 to it: Asterisk 20 takes static L16 as 8 kHz and drops dynamic L16 without SDP). Downlink AGC up to
+20 dB. Hang-up on either side ends both.

Needs: IMS registered on the SIM (`AT+CIREG?` -> `2,1`), the stock speech files (`scripts/import-stock.sh`),
`asterisk-chan-rtp` + `asterisk-res-rtp-multicast`. Without a voice SIM leave `sim.enabled 0` and
`fxs.sim_calls 0`: the daemon polls the modem for calls every 0.8 s. Details and pitfalls:
[session notes §19-20](SESSION-NOTES-2026-12-05.md).

## Door stations (intercom panels)

A phone with `option ring` is a door station, for example a Dahua VTO registered as a SIP phone:

    config phone
    	option ext '900'
    	option name 'Door (Dahua VTO)'
    	option secret '<14+ random chars>'
    	option ring 'all'        # or a list: '300 301 310'

Whatever number the panel dials rings those phones (60 s, caller name = its name); phones reach the panel by
dialling its extension. Door stations are not part of "all phones" for SIM calls and trunks. Opening the door
with a key press is planned (the panel's own DTMF code, or Asterisk calling its openDoor HTTP API).

## Configuration reference (`/etc/config/sipgw`)

### `general`
| Option | Default | Meaning |
|---|---|---|
| `enabled` | 1 | 0 stops Asterisk |
| `udp_port` / `tls_port` | 5060 / 5061 | listeners (bound to 0.0.0.0; the `wan` zone rejects input, so LAN only) |
| `tls_verify` | 1 | verify provider certificates against `/etc/ssl/certs/ca-certificates.crt` |
| `tls_wildcard` | 1 | `allow_wildcard_certs` — needed for Zadarma (`*.zadarma.com`); chain and name are still checked |
| `ru_8_prefix` | 1 | `8XXXXXXXXXX` → `7XXXXXXXXXX` |
| `echo_ext` | `*43` | echo test |

### `phone` (anonymous)
`enabled` (1), `ext` (2–6 digits), `name`, `secret` (≥ 8 chars), `srtp` = `none` (default) / `optimistic` / `required`.

### `fxs` (named `fxs`) — analog phone on the RJ11 port
`enabled` (0), `ext` (310), `name`, `secret` (random), `region` (`ae`/`ru`/`eu`/`us`: tones and ring cadence),
`cid` (`fsk_etsi`/`fsk_bellcore`/`dtmf`/`off`), `digit_timeout` (s), `gain_rx`/`gain_tx` (dB), `flash_min`/`flash_max` (ms),
`hotline`. When enabled the generator adds extension `ext` (A-law/µ-law only) exactly like a SIP phone; the FXS
bridge `sipgw-fxs` (to be written: `libqlslic` for hook/ring/tones/CID/DTMF, PCM to the SLIC) registers on it like an ATA.

### `trunk` (named — the section name is the provider id used by routes)
`enabled`, `type` (preset: `zadarma`/`novofon`/`custom`), `label`, `host`, `port` (5061), `transport` (`tls`/`udp`), `username`, `secret`,
`from_domain`, `outbound_proxy`, `srtp` = `required` (default) / `optimistic` / `none`,
`codec` (list), `ring` (list of extensions; empty = all phones).

Generated per trunk: registration (`line=yes`, `expiration=120`, retries forever), auth, AOR (`qualify_frequency=30`),
endpoint (`direct_media=no`, `rtp_symmetric`, `force_rport`, `rewrite_contact`), identify (`match=host`).
Global `keep_alive_interval=20` keeps the TLS connection open through CGNAT, which is what lets
inbound calls arrive.

### `route` (anonymous)
| Option | Meaning |
|---|---|
| `prefix` | digits; empty = default route |
| `length` | exact number length — makes a *short* route (e.g. prefix 1 + length 3 = `1XX`), matched before normalisation |
| `strip` / `prepend` | digits removed from the front / added after stripping |
| `trunk` / `fallback` | provider id; fallback is tried on CHANUNAVAIL/CONGESTION (not on BUSY/NOANSWER) |

Full numbers are normalised to E.164 digits without `+` (`+X…`, `00X…`, optional `8XXXXXXXXXX` → `7…`,
anything ≥ 5 digits) and matched in `[sipgw-out]`; Asterisk picks the most specific pattern.
A route whose provider is **disabled keeps its pattern and rejects the call** (Congestion) or uses its
fallback — numbers never leak to the default provider.

### Example routing (as deployed)

| Dialled | Goes to |
|---|---|
| `300`, `301` | local phones |
| `1XX` | Zadarma PBX extension, unchanged |
| `2XX` | Novofon PBX extension, sent as `1XX` (`strip 1`, `prepend 1`) |
| `+7…`, `8…`, `7…` | Novofon only (no fallback) |
| everything else | Zadarma |
| `*43` | echo test |

## Providers

Both providers here are used as **virtual-PBX extensions** (login `<account>-<ext>`), not as raw SIP numbers.

| | Zadarma | Novofon |
|---|---|---|
| Server | `pbx.zadarma.com:5061` (CNAME `pbxfr1`) | `sip.novofon.ru:5061` |
| Certificate | wildcard `*.zadarma.com` → needs `tls_wildcard` | |
| Media | **SRTP required** over TLS (`488 SRTP required` otherwise) | SRTP required set as well |
| Inbound | arrives on the registration (`line=` contact), offers `RTP/SAVP` | same |
| Restriction | — | calls only from Russian IPs (see *Open items*) |

Official guides: [Zadarma Asterisk PJSIP](https://zadarma.com/en/support/instructions/asteriskpjsip/),
[Zadarma Asterisk (chan_sip)](https://zadarma.com/ru/support/instructions/asterisk/),
[Novofon Asterisk PJSIP](https://novofon.com/instructions/calls/asterisk-pjsip/).
Their TLS examples use `verify_server=no`; this package verifies.

## Softphones

Server = router LAN IP, port 5061 (TLS) or 5060 (UDP), user = extension, password from LuCI.
Disable certificate verification in the client (self-signed `CN=pbx.lan`) or install the router cert.
Tested: **Telephone 1.6 (macOS)** — no SRTP support, see below.

## Lessons / troubleshooting

| Symptom | Cause | Fix (in the package) |
|---|---|---|
| Settings typed in LuCI do nothing | "Save" only stages to `/var/run/rpcd/uci-<sid>/` | press **Save & Apply** |
| Zadarma `Rejected`, log: *RFC 5922 does not allow TLS wildcard certificates* | pjproject rejects `*.zadarma.com` | `allow_wildcard_certs=yes` (`tls_wildcard`) |
| Status page shows no registrations | `exp` is an awk builtin; busybox awk aborted | variable renamed |
| `*43` fails: *Couldn't negotiate stream … (nothing)* | phone required SRTP, client offers plain RTP | phones default `srtp=none` |
| Inbound never rings the Mac, client answers `488` | optimistic SRTP adds `a=crypto` to an `RTP/AVP` offer; Telephone rejects it | phones default `srtp=none` |
| Every outgoing call `603 Decline`, log: *No application 'Gosub'* | `app_stack` is a separate package | depend on `asterisk-app-stack` |
| Zadarma `488 SRTP required` | trunk offered `RTP/AVP`+crypto | trunks default `srtp=required` (`RTP/SAVP`) |
| Both trunks stuck `Rejected` after the 5G link dropped (new CGNAT IP) | default `auth_rejection_permanent=yes`, one 401 stops retrying | `auth_rejection_permanent=no`, `max_retries=100000`, forbidden/fatal retry 120 s |
| Call connects, silence both ways | one Zadarma media relay sent no RTP (conntrack `[UNREPLIED]`, other LAN devices too); next call used another relay and worked. Firewall dropped nothing | none needed; redial |

Debugging recipe (never leave it on — it logs SDES keys):

```sh
asterisk -rx "core set verbose 4"
asterisk -rx "logger add channel sipdbg notice,warning,error,verbose"   # /var/log/asterisk/sipdbg
asterisk -rx "pjsip set logger on"            # or: pjsip set logger host <ip>
# ... reproduce ...
asterisk -rx "pjsip set logger off"; asterisk -rx "logger remove channel sipdbg"
rm /var/log/asterisk/sipdbg
grep -E "^(udp|tcp)" /proc/net/nf_conntrack | grep <provider-ip>   # RTP replied?
```

Avoid test registrations against real provider hosts with fake credentials (fail2ban); use a `.invalid` host.

## Manual install on a running router (until the feed ships it)

```sh
opkg update
opkg install asterisk asterisk-pjsip asterisk-res-srtp asterisk-res-rtp-asterisk \
  asterisk-codec-alaw asterisk-codec-ulaw asterisk-codec-opus asterisk-codec-g722 \
  asterisk-codec-gsm asterisk-bridge-simple asterisk-res-timing-pthread \
  asterisk-format-wav asterisk-format-gsm asterisk-app-stack asterisk-cdr asterisk-cdr-csv ca-bundle
# from this repo. Never pack "." into "tar -x -C /": the "." entry rewrites the owner
# and mode of / (it did once: / and /usr ended up uid 1000, mode 775).
tar -C package/luci-app-sipgw/root -cz --owner=0 --group=0 --mode=go-w etc usr | ssh root@router 'tar -xz -C /'
tar -C package/luci-app-sipgw/htdocs -cz --owner=0 --group=0 --mode=go-w luci-static | ssh root@router 'tar -xz -C /www'
ssh root@router 'sh /etc/uci-defaults/90-sipgw && rm /etc/uci-defaults/90-sipgw;
  /etc/init.d/rpcd restart; rm -f /tmp/luci-indexcache*; /etc/init.d/sipgw start'
```

## Open items

- **Novofon from a non-Russian IP**: registration works, calls are refused outside Russia.
  Plan: OpenVPN (no WireGuard in the vendor kernel) to a host in Russia; a Novofon-only PJSIP transport
  bound to the tunnel address plus `media_address` + `bind_rtp_to_media_address=yes`, and
  `ip rule from <tunnel-ip> lookup <vpn-table>` — signalling and RTP of that trunk use the tunnel,
  everything else stays direct. New trunk option "Source / VPN address" in LuCI.
- LAN TLS certificate from Let's Encrypt: WAN is CGNAT, so only DNS-01 via the `acme` package.
- Russian UI translation (`po/ru`).
- `.ipk` built in CI (see [SESSION-NOTES](SESSION-NOTES-2026-12-05.md)).

## Without telephony

- **On a running router:** Telephony → Settings → *Telephony on* = off. Asterisk and the analog
  phone bridge stop and stay off after reboots (about 30 MB of memory back); settings are kept.
- **In the image:** telephony is not in `DEFAULT_PACKAGES`; leave `luci-app-sipgw` and `sipgw-fxs`
  unselected in `make menuconfig` (LuCI → Applications / Network → Telephony) and no Asterisk
  package is pulled in. The stock voice files for the analog phone are imported separately
  (`scripts/import-stock.sh <stock-rootfs> <dest-root> voice`).
