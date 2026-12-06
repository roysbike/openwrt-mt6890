# HomeKit bridge

**System → HomeKit** (`package/mt6890-homekit`, Go + [brutella/hap](https://github.com/brutella/hap)).

The router is a HomeKit bridge on the LAN (`br-lan`, TCP 51826, mDNS `_hap._tcp`) with:

- an **occupancy sensor per person** (their phone: Wi-Fi association or a LAN neighbour that
  answers; "away" only after N minutes without it, phones sleep their Wi-Fi),
- **Anyone home** (on while any of them is home),
- **Internet** contact sensor (closed = online, open = both uplinks down).

Add: iPhone on the home Wi-Fi → Home → + → Add Accessory → More options → *DWR-2000M* → the code
shown on the page → *Add Anyway* (uncertified accessory). Apple TV is the home hub, so automations
and remote access keep working.

Storage: the 7.9 MB binary is installed gzip'ed (3 MB) in `/usr/lib/mt6890-homekit` and unpacked
to `/tmp` at start; pairings and the accessory key in `/etc/homekit` (*Reset pairing* removes
them). The setup code is generated on first start (`mt6890-homekit.main.pin`).
