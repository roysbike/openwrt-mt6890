# SMS

LuCI: **5G & Telephony → SMS** (`luci-app-mt6890`, rpcd `luci.sms`).

- Reading and deleting go through AT (`mipc_wan_cli --at_cmd_old`, PDU mode); the view decodes
  GSM-7 / UCS-2 and joins long messages.
- Sending uses the stock Quectel tool `stoneoim_sms sendSms <number> <text>` (it encodes the PDU via
  `libqlril`). It is a vendor binary, so it is not in git: import it from an extracted stock rootfs
  together with the stock libraries it was linked against:

```sh
scripts/import-stock.sh <stock-rootfs> <dest-root> sms
# -> /usr/lib/mt6890-sms/bin/stoneoim_sms
#    /usr/lib/mt6890-sms/lib/{libqlril.so,libqlnet.so,libubus.so.20210603,libubox.so,libuci.so}
```

The libraries stay in that private directory and are only used through `LD_LIBRARY_PATH` when the
tool runs, so the system's newer libubus/libuci are never shadowed. `<dest-root>` is `/` on the router
(copy the tree over) or the `files/` overlay of the build tree.

## Telegram

**Notifications → Telegram** (`/etc/config/mt6890-telegram`, service `mt6890-telegram`,
`/usr/libexec/mt6890-telegram/tg.uc`). The router polls every 15 s – 5 min and sends to your own bot:
new SMS (decoded on the router, long messages joined, optionally deleted from the SIM afterwards),
missed calls from the VoIP providers (Asterisk CDR) and new voicemail. Only outbound HTTPS to
api.telegram.org, so it works behind carrier NAT. The first pass only records what already exists.

Setup: @BotFather → /newbot → paste the token → Save & Apply → press Start in the bot →
*Find my chat* → Save & Apply → *Send a test message*.

CLI checks: `ucode /usr/libexec/mt6890-telegram/tg.uc decode` (stored SMS, decoded) and
`... pdu <hex>` (one PDU).
