// Traffic insights aggregator (fork addition).
// Reads the Netify Agent (netifyd) JSON stream on stdin (socat from
// /var/run/netifyd/netifyd.sock) and keeps, per LAN client (MAC) and
// application, the bytes downloaded/uploaded per day (7 days) plus a
// 5-minute series of bytes per category for the last 24 hours.
// State: /tmp/mt6890-dpi.json every 20 s (read by rpc luci.mt6890 dpi),
// copied to flash hourly by mt6890-trafficdb; reloaded from there at start.
// Download = other_bytes (remote -> client), upload = local_bytes.
// HTTPS/QUIC flows without a known application are named by their site
// (TLS SNI / HTTP Host, e.g. site.ozon.ru), at most 60 sites per client a day.
// /tmp/mt6890-dpi-live.json: per client speed now and today, plus the whole
// network's last 24 h in 15-minute steps (Overview).
//
// HW NAT: the PPE (hw_nat, PPE1 = modem path) takes busy downloads off the
// CPU after the first packets, so netifyd and conntrack stop seeing their
// bytes (~90 % of all download). Every 15 s the bound PPE entries and their
// MIB byte counters are read (the driver prints them to the kernel log) and
// the growth is added as download to the flow netifyd named. Read only: no
// PPE setting is changed.

import * as fs from 'fs';

const OUT = '/tmp/mt6890-dpi.json';
const SAVED = '/etc/traffic-db/dpi.json';
const CATS = '/etc/netify.d/netify-categories.json';
const KEEP_DAYS = 7, BUCKET = 300, BUCKETS = 288;

let appcat = {}, protocat = {};
let cj = json(fs.readfile(CATS) || '{}') || {};
for (let n, id in (cj.application_tag_index || {})) appcat[id] = n;
for (let n, id in (cj.protocol_tag_index || {})) protocat[id] = n;

let st = json(fs.readfile(OUT) || fs.readfile(SAVED) || 'null');
if (type(st) != 'object' || st.v != 1)
	st = { v: 1, days: {}, series: {}, meta: {}, clients: {} };

let flows = {}, lastWrite = 0;
let byTuple = {};               /* 'lanip:port>remoteip:port' -> flow */
let hn = { at: 0, base: null }; /* PPE poll: entry key -> last byte count */
const HNAT_EVERY = 15;
/* per-client bytes of the last poll window, for the live 'now' figures */
let win = { t: time(), c: {} };

/* Traffic classes by application / category: flows the agent names are
   added to the ipsets that /etc/init.d/mt6890-qos matches (remote
   ip,proto:port, 30 min timeout). Config re-read every minute. */
const QOS_CFG = '/etc/config/mt6890-qos';
let cls = { app: {}, cat: {} }, clsMtime = -1, clsChecked = 0, setCache = {}, setCacheN = 0;

function loadClasses(now) {
	clsChecked = now;
	let st = fs.stat(QOS_CFG);
	if (!st || st.mtime == clsMtime) return;
	clsMtime = st.mtime;
	cls = { app: {}, cat: {} };
	setCache = {};
	let cur = null;
	for (let l in split(fs.readfile(QOS_CFG) || '', '\n')) {
		let m = match(l, /^\s*config\s+(\S+)\s*'?([^'\s]*)/);
		if (m) { cur = (m[1] == 'qos' && m[2] == 'main'); continue; }
		m = cur && match(l, /^\s*list\s+(prio|bg)_(app|cat)\s+'([^']+)'/);
		if (m) cls[m[2]][m[3]] = (m[1] == 'prio') ? 'mt6890_app_hi' : 'mt6890_app_lo';
	}
}

function classify(f, app, cat, now) {
	if (now - clsChecked >= 60) loadClasses(now);
	let set = cls.app[app] || cls.cat[cat];
	if (!set || f.ip_version != 4) return;
	let ip = f.other_ip, port = f.other_port;
	let proto = { '6': 'tcp', '17': 'udp' }[f.ip_protocol];
	if (!proto || !match(ip, /^[0-9.]+$/) || !(port > 0)) return;
	/* name lookups and clock sync carry the name of what is looked up
	   (DNS to 8.8.8.8 "is" Apple updates): never class those servers */
	if (port == 53 || port == 853 || port == 123 || port == 5353 ||
	    f.detected_protocol_name == 'DNS' || f.detected_protocol_name == 'NTP') return;
	let key = sprintf('%s,%s:%d', ip, proto, port);
	if (setCache[key] == set && now - (setCache[key + '#'] || 0) < 600) return;
	if (++setCacheN > 20000) { setCache = {}; setCacheN = 0; }
	setCache[key] = set; setCache[key + '#'] = now;
	system([ 'ipset', '-exist', '-q', 'add', set, key, 'timeout', '1800' ]);
}

function day(t) {
	let lt = localtime(t);
	return sprintf('%04d-%02d-%02d', lt.year, lt.mon, lt.mday);
}

let metaPruned = 0;
function prune(now) {
	let ds = sort(keys(st.days));
	while (length(ds) > KEEP_DAYS) delete st.days[shift(ds)];
	/* labels of applications no longer in any day (sites come and go) */
	if (now - metaPruned >= 3600) {
		metaPruned = now;
		let used = {};
		for (let d, dm in st.days) for (let m, am in dm) for (let a in am) used[a] = 1;
		for (let a in keys(st.meta)) if (!used[a] && substr(a, 0, 5) == 'site.') delete st.meta[a];
	}
	let lim = now - BUCKET * BUCKETS;
	for (let k in keys(st.series)) if (+k < lim) delete st.series[k];
}

function save(now) {
	prune(now);
	st.updated = now;
	let tmp = OUT + '.tmp';
	fs.writefile(tmp, sprintf('%J', st));
	fs.rename(tmp, OUT);
	lastWrite = now;
}

/* VPN routing by name: mt6890-vpnroute writes '<name> <vpn>' lines for
   the names of enabled groups. A flow to that name or any subdomain of it
   (TLS SNI / HTTP Host) puts the remote address in vr_d_<vpn>, so
   'rzd.ru' also covers ticket.rzd.ru. The first connection may still go
   direct; the next ones take the VPN. */
const VR_NAMES = '/tmp/vpnroute.names';
let vrNames = {}, vrMtime = -1, vrChecked = 0, vrSeen = {}, vrSeenN = 0;

function vpnLearn(f, now) {
	if (now - vrChecked >= 30) {
		vrChecked = now;
		let s = fs.stat(VR_NAMES), mt = s ? s.mtime : 0;
		if (mt != vrMtime) {
			vrMtime = mt; vrNames = {}; vrSeen = {};
			for (let l in split(fs.readfile(VR_NAMES) || '', '\n')) {
				let m = match(l, /^([a-z0-9.-]+) ([a-z0-9_]+)$/);
				if (m) vrNames[m[1]] = m[2];
			}
		}
	}
	if (!length(vrNames) || f.ip_version != 4 || !match(f.other_ip, /^[0-9.]+$/)) return;
	let h = replace(lc(f.ssl?.client_sni || f.host_server_name || ''), /\.$/, '');
	if (!h) return;
	let p = split(h, '.'), t = null;
	for (let i = 0; i < length(p) - 1 && !t; i++) t = vrNames[join('.', slice(p, i))];
	if (!t) return;
	let key = f.other_ip + ' ' + t;
	if (now - (vrSeen[key] || 0) < 600) return;
	if (++vrSeenN > 5000) { vrSeen = {}; vrSeenN = 0; }
	vrSeen[key] = now;
	system([ 'ipset', '-exist', '-q', 'add', 'vr_d_' + t, f.other_ip, 'timeout', '7200' ]);
}

/* the site a flow goes to, from the TLS SNI / HTTP Host / DNS answer:
   'www.ozon.ru' -> 'ozon.ru', 'a.b.co.uk' -> 'b.co.uk' */
const SLD2 = { co: 1, com: 1, net: 1, org: 1, gov: 1, ac: 1, edu: 1, ne: 1, or: 1, go: 1 };
function siteOf(f) {
	let h = lc(f.ssl?.client_sni || f.host_server_name || f.dns_host_name || '');
	h = replace(h, /\.$/, '');
	if (!match(h, /^[a-z0-9.-]+\.[a-z][a-z0-9-]+$/) || match(h, /\.(lan|local|arpa|home)$/)) return null;
	let p = split(h, '.'), n = length(p);
	let k = (n >= 3 && length(p[n - 1]) == 2 && SLD2[p[n - 2]]) ? 3 : 2;
	return join('.', slice(p, n - k));
}

/* sites per client and day are capped; the rest stay under the protocol */
const SITES_MAX = 60;
function siteRoom(mac, key, now) {
	let m = st.days[day(now)]?.[mac];
	if (!m || m[key]) return true;
	let n = 0;
	for (let a in m) if (substr(a, 0, 5) == 'site.' && ++n >= SITES_MAX) return false;
	return true;
}

function appKey(f, mac, now) {
	if (f.detected_application && f.detected_application_name && f.detected_application_name != 'Unknown')
		return [ f.detected_application_name, appcat[f.category?.application] || 'unclassified' ];
	let p = f.detected_protocol_name || 'Unknown';
	let pc = protocat[f.category?.protocol] || 'unclassified';
	if (p == 'HTTP/S' || p == 'HTTP' || p == 'QUIC' || p == 'TLS') {
		let s = siteOf(f);
		if (s && siteRoom(mac, 'site.' + s, now)) return [ 'site.' + s, pc == 'unclassified' ? 'web' : pc ];
	}
	return [ 'proto.' + p, pc ];
}

function add(fl, down, up, now) {
	let d = day(now);
	st.days[d] ??= {};
	st.days[d][fl.mac] ??= {};
	let a = (st.days[d][fl.mac][fl.app] ??= [ 0, 0 ]);
	a[0] += down; a[1] += up;
	let b = '' + (int(now / BUCKET) * BUCKET);
	st.series[b] ??= {};
	st.series[b][fl.cat] = (st.series[b][fl.cat] || 0) + down + up;
	st.clients[fl.mac] = { ip: fl.ip, seen: now };
	let w = (win.c[fl.mac] ??= { d: 0, u: 0, apps: {} });
	w.d += down; w.u += up;
	w.apps[fl.app] = (w.apps[fl.app] || 0) + down + up;
}

function account(fl, lb, ob, now) {
	let up = lb - fl.lb, down = ob - fl.ob;
	fl.lb = lb; fl.ob = ob;
	if (up < 0 || down < 0 || (up == 0 && down == 0)) return;
	add(fl, down, up, now);
}

/* run shell commands, return what the kernel logged meanwhile */
let markN = 0;
function klog(cmds) {
	let mark = sprintf('mt6890-dpi-mark-%d-%d', time(), ++markN);
	let p = fs.popen(sprintf("echo '%s' > /dev/kmsg; %s; dmesg | sed -n '/%s/,$p'", mark, cmds, mark), 'r');
	if (!p) return '';
	let out = p.read('all');
	p.close();
	return out || '';
}

function client_by_ip(ip) {
	for (let m, c in st.clients) if (c.ip == ip) return m;
}

function hnat_poll(now) {
	hn.at = now;
	if (!fs.access('/proc/hnat/hnat_entry')) return;
	/* bound entries: PPE0's are listed before 'PPE0 Total State', PPE1's after */
	let ents = {}, ppe = 0, prev = null;
	for (let l in split(klog('cat /proc/hnat/hnat_entry >/dev/null'), '\n')) {
		if (match(l, /PPE0 Total State/)) { ppe = 1; continue; }
		let m = match(l, /NAPT\(([0-9]+)\):/);
		if (m) { prev = m[1]; continue; }
		m = prev && match(l, /\]\s*([0-9.]+):([0-9]+)->([0-9.]+):([0-9]+)\s*$/);
		if (m) {
			ents[prev + '/' + ppe] = { idx: prev, ppe: ppe, key: sprintf('%s:%s>%s:%s', m[3], m[4], m[1], m[2]), ip: m[3] };
			prev = null;
		}
	}
	let ks = keys(ents);
	if (!length(ks)) { hn.base ??= {}; return; }
	let q = join('; ', map(ks, k => sprintf('echo "4 %d %d" > /proc/hnat/hnat_mib', +ents[k].idx, ents[k].ppe)));
	let cnt = {};
	for (let l in split(klog(q), '\n')) {
		let m = match(l, /ppe([01])\(([0-9]+)\), pkt_cnt: *[0-9]+, byte_cnt: *([0-9]+)/);
		if (m) cnt[m[2] + '/' + m[1]] = +m[3];
	}
	let first = (hn.base == null), base = {};
	for (let k in ks) {
		let e = ents[k], b = cnt[k];
		if (b == null) continue;
		let id = k + '|' + e.key;
		base[id] = b;
		if (first) continue;   /* after a restart: start from here, never count twice */
		let d = b - (hn.base[id] ?? 0);
		if (d <= 0) continue;
		let fl = byTuple[e.key];
		if (!fl) {
			let mac = client_by_ip(e.ip);
			if (!mac) continue;
			fl = { mac: mac, ip: e.ip, app: 'proto.HTTP/S', cat: st.meta['proto.HTTP/S'] || 'web' };
		}
		add(fl, d, 0, now);
	}
	hn.base = base;
}

function live(now) {
	let dt = now - win.t;
	if (dt < 5) return;
	st.live = { t: now, dt: dt, c: {} };
	for (let m, w in win.c) {
		let top = null, tb = -1;
		for (let a, b in w.apps) if (b > tb) { tb = b; top = a; }
		st.live.c[m] = [ int(w.d / dt), int(w.u / dt), top ];
	}
	win = { t: now, c: {} };

	/* small file for the dashboards: per client now (B/s) and today */
	let today = st.days[day(now)] || {}, out = { t: now, dt: dt, clients: {} };
	for (let m, c in st.clients) {
		let td = 0, tu = 0, top = null, tb = -1;
		for (let a, v in (today[m] || {})) {
			td += v[0]; tu += v[1];
			if (v[0] + v[1] > tb) { tb = v[0] + v[1]; top = a; }
		}
		let l = st.live.c[m];
		if (!l && !td && !tu) continue;
		out.clients[m] = { ip: c.ip, seen: c.seen, down: l ? l[0] : 0, up: l ? l[1] : 0,
			app: l ? l[2] : null, today: [ td, tu ], top: top,
			cat: (l && st.meta[l[2]]) || st.meta[top] || null };
	}
	/* whole network, last 24 h in 96 quarter hours (oldest first) */
	let q0 = int(now / 900) * 900 - 95 * 900, s24 = [];
	for (let i = 0; i < 96; i++) push(s24, 0);
	for (let b, v in st.series) {
		let i = int((+b - q0) / 900);
		if (i < 0 || i > 95) continue;
		for (let c, n in v) s24[i] += n;
	}
	out.s24 = { t0: q0, step: 900, v: s24 };
	let tmp = '/tmp/mt6890-dpi-live.json.tmp';
	fs.writefile(tmp, sprintf('%J', out));
	fs.rename(tmp, '/tmp/mt6890-dpi-live.json');
}

let line;
while ((line = fs.stdin.read('line')) != null && length(line)) {
	if (substr(line, 0, 10) == '{"length":') continue;
	let m = json(line);
	if (type(m) != 'object') continue;
	let now = time(), f = m.flow;

	if (m.type == 'flow' && f && m.internal) {
		if (f.other_type != 'remote' || !f.local_mac) continue;
		let k = appKey(f, uc(f.local_mac), now);
		let fl = flows[f.digest];
		if (!fl) fl = flows[f.digest] = { lb: 0, ob: 0 };
		fl.mac = uc(f.local_mac); fl.ip = f.local_ip; fl.app = k[0]; fl.cat = k[1];
		if (f.ip_version == 4 && f.local_port && f.other_port) {
			fl.key = sprintf('%s:%d>%s:%d', f.local_ip, f.local_port, f.other_ip, f.other_port);
			byTuple[fl.key] = fl;
		}
		st.meta[k[0]] = k[1];
		classify(f, k[0], k[1], now);
		vpnLearn(f, now);
	}
	else if ((m.type == 'flow_stats' || m.type == 'flow_purge') && f && flows[f.digest]) {
		account(flows[f.digest], f.local_bytes || 0, f.other_bytes || 0, now);
		if (m.type == 'flow_purge') {
			let fl = flows[f.digest];
			/* the PPE entry may still count for a while: keep the tuple
			   until the next PPE poll has seen it */
			if (fl.key) fl.purged = now;
			delete flows[f.digest];
		}
	}

	if (now - hn.at >= HNAT_EVERY) {
		hnat_poll(now);
		live(now);
		for (let k, fl in byTuple)
			if (fl.purged && now - fl.purged > 2 * HNAT_EVERY) delete byTuple[k];
	}

	if (now - lastWrite >= 20) save(now);
}
save(time());
