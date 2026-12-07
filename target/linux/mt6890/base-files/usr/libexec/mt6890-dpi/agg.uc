// Traffic insights aggregator (fork addition).
// Reads the Netify Agent (netifyd) JSON stream on stdin (socat from
// /var/run/netifyd/netifyd.sock) and keeps, per LAN client (MAC) and
// application, the bytes downloaded/uploaded per day (7 days) plus a
// 5-minute series of bytes per category for the last 24 hours.
// State: /tmp/mt6890-dpi.json every 20 s (read by rpc luci.mt6890 dpi),
// copied to flash hourly by mt6890-trafficdb; reloaded from there at start.
// Download = other_bytes (remote -> client), upload = local_bytes.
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

function prune(now) {
	let ds = sort(keys(st.days));
	while (length(ds) > KEEP_DAYS) delete st.days[shift(ds)];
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

function appKey(f) {
	if (f.detected_application && f.detected_application_name && f.detected_application_name != 'Unknown')
		return [ f.detected_application_name, appcat[f.category?.application] || 'unclassified' ];
	let p = f.detected_protocol_name || 'Unknown';
	return [ 'proto.' + p, protocat[f.category?.protocol] || 'unclassified' ];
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
		let k = appKey(f);
		let fl = flows[f.digest];
		if (!fl) fl = flows[f.digest] = { lb: 0, ob: 0 };
		fl.mac = uc(f.local_mac); fl.ip = f.local_ip; fl.app = k[0]; fl.cat = k[1];
		if (f.ip_version == 4 && f.local_port && f.other_port) {
			fl.key = sprintf('%s:%d>%s:%d', f.local_ip, f.local_port, f.other_ip, f.other_port);
			byTuple[fl.key] = fl;
		}
		st.meta[k[0]] = k[1];
		classify(f, k[0], k[1], now);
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
