'use strict';
'require view';
'require rpc';
'require poll';
'require ui';
'require fs';
'require uci';

var callBoard = rpc.declare({ object: 'system', method: 'board' });
var callInfo  = rpc.declare({ object: 'system', method: 'info' });
var callIfDump = rpc.declare({ object: 'network.interface', method: 'dump', expect: { 'interface': [] } });
var callWifi  = rpc.declare({ object: 'luci-rpc', method: 'getWirelessDevices', expect: { '': {} } });
var callHints = rpc.declare({ object: 'luci-rpc', method: 'getHostHints', expect: { '': {} } });
var callAssoc = rpc.declare({ object: 'iwinfo', method: 'assoclist', params: [ 'device' ], expect: { results: [] } });
/* usteer (optional): stations of the other access points it peers with */
var callUsteer = rpc.declare({ object: 'usteer', method: 'get_clients', expect: { '': {} } });
var callNetDevs = rpc.declare({ object: 'network.device', method: 'status', expect: { '': {} } });

/* byte counters of every interface from /proc/net/dev: a cheap read, where
   `network.device status` takes ~0.8 s on this router (cellular devices) */
var callProcNetDev = rpc.declare({ object: 'file', method: 'read', params: [ 'path' ], expect: { data: '' } });
function procNetDev() {
	return L.resolveDefault(callProcNetDev('/proc/net/dev'), '').then(function(txt) {
		var out = {};
		String(txt || '').split('\n').forEach(function(l) {
			var m = l.match(/^\s*([^:\s]+):\s*(.*)$/);
			if (!m) return;
			var f = m[2].trim().split(/\s+/);
			out[m[1]] = { rx_bytes: +f[0] || 0, rx_packets: +f[1] || 0, tx_bytes: +f[8] || 0, tx_packets: +f[9] || 0 };
		});
		return out;
	});
}

/* the full device map (type, MAC, bridge members) changes rarely: fetch it
   once a minute and refresh only its byte counters in between */
var _devs = null, _devsAt = 0;
function netDevs() {
	if (_devs && Date.now() - _devsAt < 60000)
		return procNetDev().then(function(c) {
			/* no access to /proc/net/dev (session from before an update): full map */
			if (!Object.keys(c).length)
				return L.resolveDefault(callNetDevs(), {}).then(function(d) { _devs = d; _devsAt = Date.now(); return d; });
			Object.keys(c).forEach(function(n) { if (_devs[n]) _devs[n].statistics = Object.assign({}, _devs[n].statistics, c[n]); });
			return _devs;
		});
	return L.resolveDefault(callNetDevs(), {}).then(function(d) { _devs = d; _devsAt = Date.now(); return d; });
}
/* how busy a radio's channel is: cumulative airtime counters, read per refresh */
/* fork: VoIP status (luci-app-sipgw); absent package -> card hidden */
var callSip = rpc.declare({ object: 'luci.sipgw', method: 'status', expect: { '': {} } });
var callCap = rpc.declare({ object: 'luci.mt6890', method: 'datacap', expect: { '': {} } });
var callSurvey = rpc.declare({ object: 'iwinfo', method: 'survey', params: [ 'device' ], expect: { results: [] } });

function svgNode(markup) {
	if (markup.indexOf('xmlns') < 0)
		markup = markup.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
	var doc = new DOMParser().parseFromString(markup, 'image/svg+xml');
	return document.importNode(doc.documentElement, true);
}
function fmtBytes(b) {
	if (!b && b !== 0) return '–';
	if (b >= 1073741824) return (b / 1073741824).toFixed(2) + ' GB';
	if (b >= 1048576) return (b / 1048576).toFixed(1) + ' MB';
	if (b >= 1024) return (b / 1024).toFixed(0) + ' KB';
	return b + ' B';
}
function fmtUptime(s) {
	if (!s) return '–';
	var d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
	var p = [];
	if (d) p.push(_('%dd').format(d));
	if (h) p.push(_('%dh').format(h));
	p.push(_('%dm').format(m));
	return p.join(' ');
}
function level(pct) { return pct < 60 ? 'ok' : pct < 85 ? 'warn' : 'crit'; }

function metricCard(icon, title, valueId, subId, withMeter) {
	var body = [
		E('div', { 'class': 'u-card-head' }, [
			E('div', { 'class': 'u-card-ico' }, [ svgNode(icon) ]),
			E('div', { 'class': 'u-card-title' }, [ title ])
		]),
		E('div', { 'class': 'u-card-metric', 'id': valueId }, [ '–' ])
	];
	if (withMeter)
		body.push(E('div', { 'class': 'u-meter', 'id': valueId + '-meter' }, [ E('i', { 'style': 'transform:scaleX(0)' }) ]));
	body.push(E('div', { 'class': 'u-card-sub', 'id': subId }, [ '' ]));
	return E('div', { 'class': 'u-card' }, body);
}

var OV_CSS = [
	'.u-ov-top{margin-bottom:14px}',
	'.u-ov-top>.u-card{padding:14px 16px}',
	'.u-ov-top .u-card-metric{font-size:24px}',
	'.u-qa-row{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 16px}',
	'.u-qa-row .u-qa{display:inline-flex!important;flex-direction:row!important;align-items:center;gap:8px;padding:7px 12px 7px 8px!important;min-height:0!important;' +
		'border:1px solid var(--u-line);border-radius:999px;background:var(--u-surface);text-decoration:none;color:var(--u-text)}',
	'.u-qa-row .u-qa:hover{border-color:var(--u-accent);color:var(--u-accent)}',
	'.u-qa-row .u-action-ico{width:24px!important;height:24px!important;margin:0!important;border-radius:50%;display:inline-flex;align-items:center;justify-content:center}',
	'.u-qa-row .u-action-ico svg{width:14px;height:14px}',
	'.u-qa-row .u-action-label{font-size:12.5px!important;font-weight:600;margin:0!important;white-space:nowrap}',
	'.u-ov-cards{margin-bottom:16px}',
	/* fork: devices card - who is online and what they use (DPI + HW NAT) */
	'.u-dv-row{display:grid;grid-template-columns:minmax(0,1.5fr) minmax(0,1.5fr) minmax(0,.9fr);gap:10px;align-items:center;padding:7px 0;border-top:1px solid var(--u-line);font-size:13px}',
	'.u-dv-row:first-child{border-top:0}',
	'.u-dv-head{font-size:11px;text-transform:uppercase;letter-spacing:.04em;color:var(--u-muted);padding:0 0 5px;border-top:0}',
	'.u-dv-dev{display:flex;align-items:center;gap:8px;min-width:0}',
	'.u-dv-dev>i{flex:none;width:8px;height:8px;border-radius:50%;background:#c3c9d2}',
	'.u-dv-dev>i.on{background:#2fb565;box-shadow:0 0 0 3px rgba(47,181,101,.18)}',
	'.u-dv-dev>div{min-width:0}',
	'.u-dv-name{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
	'.u-dv-sub,.u-dv-dim{font-size:12px;color:var(--u-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
	'.u-dv-now{min-width:0}',
	'.u-dv-app{display:flex;align-items:center;gap:6px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
	'.u-dv-app i{flex:none;width:8px;height:8px;border-radius:2px}',
	'.u-dv-rate{font-variant-numeric:tabular-nums;color:#1a8f4c;font-size:12px;white-space:nowrap}',
	'.u-dv-bar{height:3px;border-radius:2px;background:#2fb565;margin-top:3px;min-width:2px}',
	'.u-dv-num{font-variant-numeric:tabular-nums;white-space:nowrap;text-align:right}',
	'.u-dv-foot{display:flex;justify-content:space-between;gap:10px;margin-top:8px;font-size:12px;color:var(--u-muted)}',
	'.u-spark{display:flex;align-items:flex-end;gap:1px;height:44px;margin-top:12px;border-bottom:1px solid var(--u-line)}',
	'.u-spark i{flex:1;min-width:1px;background:var(--u-accent,#1d6fd1);opacity:.75;border-radius:1px 1px 0 0}',
	'.u-spark i:hover{opacity:1}',
	'.u-spark-ax{display:flex;justify-content:space-between;font-size:11px;color:var(--u-muted);margin-top:3px}',
	'@media (max-width:720px){.u-dv-row{grid-template-columns:minmax(0,1fr) minmax(0,1fr)}.u-dv-row>:nth-child(3){display:none}}'
].join('\n');

/* fork: per-device traffic from the DPI aggregator (mt6890-dpi) */
var callDpiLive = rpc.declare({ object: 'luci.mt6890', method: 'dpi_live', expect: { '': {} } });
var callHints2 = rpc.declare({ object: 'luci-rpc', method: 'getHostHints', expect: { '': {} } });
function tkRate(Bps) {
	var b = (Bps || 0) * 8;
	if (b < 1000) return '0';
	if (b < 1e6) return (b / 1e3).toFixed(0) + ' kbit/s';
	return (b / 1e6).toFixed(b < 1e7 ? 1 : 0) + ' Mbit/s';
}
function tkBytes(n) {
	n = n || 0;
	if (n < 1024 * 1024) return (n / 1024).toFixed(0) + ' KiB';
	if (n < 1024 * 1024 * 1024) return (n / 1048576).toFixed(n < 10485760 ? 1 : 0) + ' MiB';
	return (n / 1073741824).toFixed(2) + ' GiB';
}

var ICO = {
	chip:   '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6"/><line x1="9" y1="1" x2="9" y2="4"/><line x1="15" y1="1" x2="15" y2="4"/><line x1="9" y1="20" x2="9" y2="23"/><line x1="15" y1="20" x2="15" y2="23"/><line x1="20" y1="9" x2="23" y2="9"/><line x1="20" y1="14" x2="23" y2="14"/><line x1="1" y1="9" x2="4" y2="9"/><line x1="1" y1="14" x2="4" y2="14"/></svg>',
	ram:    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="7" width="20" height="10" rx="1"/><line x1="6" y1="7" x2="6" y2="17"/><line x1="12" y1="7" x2="12" y2="17"/><line x1="18" y1="7" x2="18" y2="17"/></svg>',
	clock:  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 16 14"/></svg>',
	box:    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M21 16V8a2 2 0 00-1-1.73l-7-4a2 2 0 00-2 0l-7 4A2 2 0 003 8v8a2 2 0 001 1.73l7 4a2 2 0 002 0l7-4A2 2 0 0021 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/></svg>',
	globe:  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><line x1="3" y1="12" x2="21" y2="12"/><path d="M12 3a15 15 0 014 9 15 15 0 01-4 9 15 15 0 01-4-9 15 15 0 014-9z"/></svg>',
	wifi:   '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.55a11 11 0 0114 0"/><path d="M1.42 9a16 16 0 0121.16 0"/><path d="M8.53 16.11a6 6 0 016.95 0"/><line x1="12" y1="20" x2="12.01" y2="20"/></svg>',
	users:  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 00-3-3.87"/><path d="M16 3.13a4 4 0 010 7.75"/></svg>',
	disk:   '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"/><path d="M3 12c0 1.66 4 3 9 3s9-1.34 9-3"/></svg>',
	bolt:   '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>',
	grid:   '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>',
	down:   '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="4" x2="12" y2="20"/><polyline points="6 14 12 20 18 14"/></svg>',
	up:     '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="20" x2="12" y2="4"/><polyline points="6 10 12 4 18 10"/></svg>'
};

/* shared route helper (degrades gracefully if L.url is unavailable) */
function url(path) { try { return L.url(path); } catch (e) { return '/cgi-bin/luci/' + path; } }

/* resolve a quick-action target against the LIVE menu tree so links can never
   404: dispatcher paths differ between LuCI builds, so we (1) try known
   candidate paths in order and (2) fall back to searching the tree for a leaf
   whose node name matches a keyword under a hint branch. Returns a real path
   that exists for THIS device, or null (in which case the tile is hidden). */
function nodeAt(tree, path) {
	var parts = path.split('/'), node = tree;
	for (var i = 0; i < parts.length; i++) {
		var kids = (node && node.children) || {};
		if (!kids[parts[i]]) return null;
		node = kids[parts[i]];
	}
	return node;
}
function searchTree(tree, re, hint) {
	var found = null;
	(function walk(node, path) {
		if (found) return;
		var kids = (node && node.children) || {};
		Object.keys(kids).forEach(function(name) {
			if (found) return;
			var p = path.concat(name);
			if (re.test(name) && (!hint || p.indexOf(hint) >= 0)) { found = p.join('/'); return; }
			walk(kids[name], p);
		});
	})(tree, []);
	return found;
}
function resolvePath(tree, candidates, re, hint) {
	if (!tree) return candidates && candidates[0] || null;   /* tree missing: best-effort */
	for (var i = 0; i < (candidates || []).length; i++)
		if (nodeAt(tree, candidates[i])) return candidates[i];
	return re ? searchTree(tree, re, hint) : null;
}

/* meters are driven by a composited transform rather than width */
function setMeter(meterEl, pct) {
	if (!meterEl) return;
	var fill = meterEl.firstElementChild;
	if (fill) fill.style.transform = 'scaleX(' + Math.max(0, Math.min(100, pct)) / 100 + ')';
}

function fmtRate(bps) {
	var mbps = (bps || 0) * 8 / 1e6;        /* bytes/s -> Mbps */
	if (mbps >= 100) return mbps.toFixed(0);
	if (mbps >= 10)  return mbps.toFixed(1);
	return mbps.toFixed(2);
}

/* Resolve the device whose counters actually reflect WAN throughput. On DSA
   switches (e.g. MT7622) with hardware flow offload the wan PORT's software
   byte counter stays near zero, so we must follow the bridge member and then
   the DSA 'conduit' device — the same resolution the header status bar uses.
   Works entirely from the full `network.device status` map (no extra calls). */
function resolveWanDev(ifaces, devs) {
	if (!Array.isArray(ifaces)) return null;
	var wan = ifaces.filter(function(i){ return i.interface === 'wan'  && i.up; })[0]
	       || ifaces.filter(function(i){ return i.interface === 'wan6' && i.up; })[0]
	       || ifaces.filter(function(i){ return /wan/i.test(i.interface) && i.up; })[0]
	       /* access point behind a main router: the LAN holds the default route */
	       || ifaces.filter(function(i){ return i.up && (i.route || []).some(function(r){ return r.target === '0.0.0.0' && r.mask === 0; }); })[0]
	       || ifaces.filter(function(i){ return i.up && i.interface !== 'loopback' && (i.l3_device || i.device); })[0];
	if (!wan) return null;
	var dev = wan.l3_device || wan.device, name = wan.interface;
	var d = devs && devs[dev];
	if (d) {
		if (d.type === 'bridge' && Array.isArray(d['bridge-members']) && d['bridge-members'].length) {
			/* the uplink port carries everything: take the busiest wired member */
			var most = -1;
			d['bridge-members'].forEach(function(m) {
				if (/^(wl|phy|wlan|ath|ra|rai|apcli)\d/.test(m)) return;
				var st = (devs[m] || {}).statistics || {}, b = (st.rx_bytes || 0) + (st.tx_bytes || 0);
				if (b > most) { most = b; dev = m; }
			});
			if (most < 0) dev = d['bridge-members'][0];
			d = (devs && devs[dev]) || d;
		}
		if (d && d.devtype === 'dsa' && d['hw-tc-offload'] && d.conduit && devs[d.conduit])
			dev = d.conduit;
	}
	return { dev: dev, name: name };
}

return view.extend({
	cores: 1,

	load: function() {
		var self = this;
		return Promise.all([
			L.resolveDefault(callBoard(), {}),
			L.resolveDefault(callInfo(), {}),
			L.resolveDefault(fs.read('/proc/cpuinfo'), ''),
			L.resolveDefault(ui.menu.load(), {}),
			this.findSensors()
		]).then(function(d) {
			/* core count comes from the ROUTER, never the browser */
			var m = String(d[2] || '').match(/^processor\s*:/gm);
			self.cores = (m && m.length) || 1;
			self.menuTree = d[3] || {};
			return d;
		});
	},

	/* Temperature sensors, found once per page load: thermal zones (the SoC)
	   and hwmon devices (often the Wi-Fi chips). Only the sensors that exist
	   are read again on each refresh. */
	findSensors: function() {
		var self = this, found = [];
		function probe(dir, nameFile, valFile, kind) {
			return L.resolveDefault(fs.read(dir + '/' + nameFile), null).then(function(n) {
				n = n && String(n).trim();
				if (n) found.push({ path: dir + '/' + valFile, name: n, kind: kind });
			});
		}
		var p = [];
		for (var i = 0; i < 4; i++) p.push(probe('/sys/class/thermal/thermal_zone' + i, 'type', 'temp', 'soc'));
		for (var j = 0; j < 6; j++) p.push(probe('/sys/class/hwmon/hwmon' + j, 'name', 'temp1_input', 'hw'));
		return Promise.all(p).then(function() {
			var seen = {};
			self.sensors = found.filter(function(s) {
				if (seen[s.name]) return false;   /* a thermal zone can also appear as hwmon */
				seen[s.name] = true;
				if (s.kind === 'hw') s.kind = /phy|wifi|wlan|mt7[69]|ath1[01]|ath9|iwl|brcm|rtw|wmac/i.test(s.name) ? 'wifi' : 'soc';
				return true;
			});
		});
	},

	render: function(data) {
		var board = data[0] || {}, info = data[1] || {};
		var self = this;

		/* fork: storage is a tile in this row (flash %, RAM disk in the sub line) */
		var grid = E('div', { 'class': 'u-grid u-ov-top', 'style': 'grid-template-columns:repeat(auto-fit,minmax(170px,1fr))' }, [
			metricCard(ICO.box,   _('System'),  'u-ov-sys',  'u-ov-sys-sub',  false),
			metricCard(ICO.chip,  _('CPU'),     'u-ov-cpu',  'u-ov-cpu-sub',  true),
			metricCard(ICO.ram,   _('Memory'),  'u-ov-ram',  'u-ov-ram-sub',  true),
			metricCard(ICO.disk,  _('Storage'), 'u-ov-disk', 'u-ov-disk-sub', true),
			metricCard(ICO.clock, _('Uptime'),  'u-ov-up',   'u-ov-up-sub',   false)
		]);

		var ifaceCard = E('div', { 'class': 'u-card' }, [
			E('div', { 'class': 'u-card-head' }, [
				E('div', { 'class': 'u-card-ico' }, [ svgNode(ICO.globe) ]),
				E('div', { 'class': 'u-card-title' }, [ _('Network Interfaces') ]),
				E('button', { 'type': 'button', 'class': 'btn cbi-button u-card-act', 'id': 'u-ov-inet-btn',
					'title': _('Ping the gateway and the Internet, and look up a name, from this router'),
					'click': function(ev) { self.checkInternet(ev.currentTarget); } }, [ _('Check Internet') ])
			]),
			E('div', { 'id': 'u-ov-ifaces' }, [ E('div', { 'class': 'u-card-sub' }, [ _('Loading…') ]) ]),
			E('div', { 'class': 'u-ov-inet', 'id': 'u-ov-inet', 'hidden': 'hidden', 'aria-live': 'polite' })
		]);

		var wifiCard = E('div', { 'class': 'u-card' }, [
			E('div', { 'class': 'u-card-head' }, [
				E('div', { 'class': 'u-card-ico' }, [ svgNode(ICO.wifi) ]),
				E('div', { 'class': 'u-card-title' }, [ _('Wireless') ])
			]),
			E('div', { 'id': 'u-ov-wifi' }, [ E('div', { 'class': 'u-card-sub' }, [ _('Loading…') ]) ])
		]);

		/* fork: VoIP card (providers, phones, analog line, calls) */
		var voipCard = E('div', { 'class': 'u-card', 'id': 'u-ov-voip-card', 'hidden': 'hidden' }, [
			E('div', { 'class': 'u-card-head' }, [
				E('div', { 'class': 'u-card-ico' }, [ svgNode('<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2z"/></svg>') ]),
				E('div', { 'class': 'u-card-title' }, [ E('a', { 'href': L.url('admin/mobile/telephony'), 'style': 'color:inherit' }, [ _('VoIP') ]) ])
			]),
			E('div', { 'id': 'u-ov-voip' }, [ E('div', { 'class': 'u-card-sub' }, [ _('Loading…') ]) ])
		]);

		var clientsCard = E('div', { 'class': 'u-card' }, [
			E('div', { 'class': 'u-card-head' }, [
				E('div', { 'class': 'u-card-ico' }, [ svgNode(ICO.users) ]),
				E('div', { 'class': 'u-card-title' }, [ _('Devices') ]),
				E('a', { 'href': L.url('admin/statistics/insights'), 'style': 'margin-left:auto;font-size:12.5px' }, [ _('Traffic insights') + ' →' ])
			]),
			E('div', { 'id': 'u-ov-clients' }, [ E('div', { 'class': 'u-card-sub' }, [ _('Loading…') ]) ])
		]);

		/* ---- Live throughput card: WAN down/up + peak, 24h and since-restart ---- */
		function tpRow(label, downId, upId) {
			return E('div', { 'class': 'u-tp-row' }, [
				E('span', { 'class': 'u-tp-label' }, [ label ]),
				E('span', { 'class': 'u-tp-down', 'id': downId }, [ '–' ]),
				E('span', { 'class': 'u-tp-up', 'id': upId }, [ '–' ])
			]);
		}
		var thruCard = E('div', { 'class': 'u-card' }, [
			E('div', { 'class': 'u-card-head' }, [
				E('div', { 'class': 'u-card-ico' }, [ svgNode(ICO.bolt) ]),
				E('div', { 'class': 'u-card-title' }, [ _('Live Throughput') ])
			]),
			E('div', { 'class': 'u-thru' }, [
				E('div', { 'class': 'u-thru-col' }, [
					E('div', { 'class': 'u-thru-head' }, [ svgNode(ICO.down), _('Download') ]),
					E('div', { 'class': 'u-thru-val', 'id': 'u-ov-rx' }, [ '0.00' ]),
					E('div', { 'class': 'u-thru-unit' }, [ 'Mbps' ])
				]),
				E('div', { 'class': 'u-thru-col' }, [
					E('div', { 'class': 'u-thru-head' }, [ svgNode(ICO.up), _('Upload') ]),
					E('div', { 'class': 'u-thru-val', 'id': 'u-ov-tx' }, [ '0.00' ]),
					E('div', { 'class': 'u-thru-unit' }, [ 'Mbps' ])
				])
			]),
			E('div', { 'class': 'u-tp-stats' }, [
				E('div', { 'class': 'u-tp-row u-tp-headrow' }, [
					E('span', { 'class': 'u-tp-label' }, [ '' ]),
					E('span', { 'class': 'u-tp-down' }, [ '\u2193 ' + _('Download') ]),
					E('span', { 'class': 'u-tp-up' }, [ '\u2191 ' + _('Upload') ])
				]),
				tpRow(_('Peak'),          'u-ov-peak-rx', 'u-ov-peak-tx'),
				tpRow(_('Today'),         'u-ov-day-rx',  'u-ov-day-tx'),
				tpRow(_('Since restart'), 'u-ov-tot-rx',  'u-ov-tot-tx')
			]),
			/* fork: 5G data used in the plan period (mt6890-datacap) */
			E('div', { 'class': 'u-tp-row', 'id': 'u-ov-cap', 'hidden': 'hidden', 'style': 'margin-top:10px' }, [
				E('span', { 'class': 'u-tp-label' }, [ E('a', { 'href': L.url('admin/network/internet'), 'style': 'color:inherit' }, [ _('5G this period') ]) ]),
				E('span', { 'id': 'u-ov-cap-v', 'style': 'grid-column:span 2;text-align:right;font-weight:600' }, [ '–' ])
			]),
			E('div', { 'class': 'u-meter', 'id': 'u-ov-cap-m', 'hidden': 'hidden', 'style': 'margin-top:6px' }, [ E('i', { 'style': 'transform:scaleX(0)' }) ]),
			/* fork: whole network, last 24 h (DPI + hardware NAT counters) */
			E('div', { 'id': 'u-ov-spark', 'hidden': 'hidden' }, [
				E('div', { 'class': 'u-spark' }),
				E('div', { 'class': 'u-spark-ax' }, [ E('span', [ _('24 h ago') ]), E('span', { 'class': 'u-spark-max' }), E('span', [ _('now') ]) ])
			]),
			E('div', { 'class': 'u-card-sub', 'id': 'u-ov-thru-sub', 'style': 'margin-top:10px' }, [ _('Measuring…') ])
		]);

		/* ---- Quick Actions launchpad ----
		   Each entry lists candidate dispatcher paths plus a keyword fallback;
		   resolvePath() picks the one that exists on THIS device. Tiles whose
		   target isn't registered are omitted, so a click can never 404. */
		/* fork: the simple pages first; one compact row of buttons */
		var actionDefs = [
			{ t: _('Internet'),        i: ICO.globe, c: ['admin/network/internet', 'admin/network/network'],                     re: /^internet$/,              h: 'network' },
			{ t: _('Wi-Fi'),           i: ICO.wifi,  c: ['admin/network/wifi', 'admin/network/wireless'],                        re: /^(wifi|wireless)$/,       h: 'network' },
			{ t: _('Home network'),    i: ICO.users, c: ['admin/network/home', 'admin/network/dhcp'],                            re: /^(home|dhcp)$/,           h: 'network' },
			{ t: _('Port forwarding'), i: ICO.box,   c: ['admin/network/portfw', 'admin/network/firewall'],                      re: /^(portfw|firewall)$/,     h: 'network' },
			{ t: _('VoIP'),            i: ICO.clock, c: ['admin/mobile/telephony'],                                              re: /^telephony$/,             h: 'mobile' },
			{ t: _('SMS'),             i: ICO.grid,  c: ['admin/mobile/sms'],                                                    re: /^sms$/,                   h: 'mobile' },
			{ t: _('Backup / Flash'),  i: ICO.bolt,  c: ['admin/system/flash', 'admin/system/flashops'],                        re: /^(flash|flashops)$/,      h: 'system' },
			{ t: _('Reboot'),          i: ICO.chip,  c: ['admin/system/reboot'],                                                re: /^reboot$/,                h: 'system' }
		];
		var actionTiles = [];
		actionDefs.forEach(function(a) {
			var path = resolvePath(self.menuTree, a.c, a.re, a.h);
			if (!path) return;   /* not present on this build -> skip (never 404) */
			actionTiles.push(E('a', { 'class': 'u-action u-qa', 'href': url(path) }, [
				E('span', { 'class': 'u-action-ico' }, [ svgNode(a.i) ]),
				E('span', { 'class': 'u-action-label' }, [ a.t ])
			]));
		});
		var actionsCard = actionTiles.length ? E('div', { 'class': 'u-qa-row' }, actionTiles) : null;

		var root = E('div', {}, [
			E('style', [ OV_CSS ]),
			grid,
			actionsCard,
			/* status cards of equal height, then the actions, then the
			   live figures (throughput beside clients) */
			E('div', { 'class': 'u-grid u-ov-cards' }, [ ifaceCard, wifiCard, voipCard ]),
			E('div', { 'class': 'u-grid u-ov-live' }, [ thruCard, clientsCard ]),
		].filter(Boolean));

		/* keep a handle so updates can resolve tiles even before LuCI
		   attaches this node to the document (otherwise the first paint
		   would no-op and tiles stay blank until the first poll) */
		this.root = root;

		/* static system card */
		var sysVal = /evb6890/i.test(board.model || '') ? 'D-Link DWR-2000M' : (board.model || board.board_name || '–');
		var sysSub = [ board.release ? (board.release.distribution + ' ' + board.release.version) : '', board.kernel ? ('Kernel ' + board.kernel) : '' ].filter(Boolean).join(' · ');
		root.querySelector('#u-ov-sys').textContent = sysVal;
		root.querySelector('#u-ov-sys').style.fontSize = '1.05rem';
		root.querySelector('#u-ov-sys-sub').textContent = sysSub;

		this.update(info);
		this.updateVoip();
		poll.add(L.bind(function() { if (!document.hidden) return this.updateVoip(); }, this), 10);
		this.updateCap();
		poll.add(L.bind(function() { if (!document.hidden) return this.updateCap(); }, this), 60);
		this.updateTalkers();
		poll.add(L.bind(function() { if (!document.hidden) return this.updateTalkers(); }, this), 15);

		poll.add(function() {
			if (document.hidden) return;   /* nothing polled from background tabs */
			/* reuse the status bar's system.info reading when it's fresh (<4.5s)
			   so the Overview page issues one system.info per cycle, not two */
			var cached = (window.__uniwrtInfo && (Date.now() - window.__uniwrtInfo.t) < 4500)
				? Promise.resolve(window.__uniwrtInfo.info) : null;
			/* station lists for the AP interfaces seen last time, and usteer,
			   go in the same batched request as everything else */
			var apIfs = (self._apIfs || []).slice(), radios = (self._surveyIfs || []).slice();
			return Promise.all([
				cached || L.resolveDefault(callInfo(), {}),
				L.resolveDefault(callIfDump(), []),
				L.resolveDefault(callWifi(), {}),
				L.resolveDefault(callHints(), {}),
				netDevs(),
				Promise.all(apIfs.map(function(ifn) { return L.resolveDefault(callAssoc(ifn), []); })),
				L.resolveDefault(callUsteer(), {}),
				Promise.all(radios.map(function(r) { return L.resolveDefault(callSurvey(r.ifname), []); })),
				Promise.all((self.sensors || []).map(function(t) { return L.resolveDefault(fs.read(t.path), ''); }))
			]).then(function(d) {
				self.readTemps(d[8]);
				self.update(d[0]);
				self._ifaces = d[1];
				self.updateIfaces(d[1]);
				self.channelBusy(radios, d[7]);
				self.updateWifi(d[2]);
				self.updateClients(d[3], d[4], d[1], d[2], { ifs: apIfs, r: [ d[5], d[6] ] });
				self.updateThroughput(d[4], d[1]);
			});
		}, 5);

		/* first interface/wifi/clients/throughput paint */
		Promise.all([ L.resolveDefault(callIfDump(), []), L.resolveDefault(callWifi(), {}), L.resolveDefault(callHints(), {}), netDevs() ])
			.then(function(d) { self._ifaces = d[0]; self.updateIfaces(d[0]); self.updateWifi(d[1]); self.updateClients(d[2], d[3], d[0], d[1]); self.updateThroughput(d[3], d[0]); });

		return root;
	},

	/* fork: per-device traffic now and today, the 24 h sparkline and the
	   'Today' row of the throughput card, from the DPI aggregator */
	updateTalkers: function() {
		var self = this, q = this.root || document;
		/* labels and colours of the Traffic insights page, if installed */
		if (!self._dpiLib) self._dpiLib = L.resolveDefault(L.require('mt6890.dpi'), null);
		return Promise.all([ L.resolveDefault(callDpiLive(), {}), self._dpiLib ]).then(function(r) {
			var live = (r[0] || {}).live, lib = r[1];
			self._live = live && live.clients ? live : null;
			self._lib = lib;
			if (!self._live) { self.paintDevices(); return; }
			var td = 0, tu = 0;
			Object.keys(live.clients).forEach(function(m) { var t = live.clients[m].today || [ 0, 0 ]; td += t[0]; tu += t[1]; });
			var dr = q.querySelector('#u-ov-day-rx'), dt = q.querySelector('#u-ov-day-tx');
			if (dr) { dr.textContent = tkBytes(td); dr.title = _('All devices today, counted by the router'); }
			if (dt) dt.textContent = tkBytes(tu);
			var sp = q.querySelector('#u-ov-spark'), s24 = live.s24;
			if (sp && s24 && s24.v) {
				var max = Math.max.apply(null, s24.v.concat([ 1 ]));
				var bar = sp.querySelector('.u-spark');
				bar.innerHTML = '';
				s24.v.forEach(function(v, i) {
					var t = new Date((s24.t0 + i * s24.step) * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
					bar.appendChild(E('i', { 'style': 'height:' + Math.max(v ? 2 : 0, 100 * v / max) + '%', 'title': t + ' · ' + tkBytes(v) }));
				});
				sp.querySelector('.u-spark-max').textContent = _('peak %s / 15 min').format(tkBytes(max));
				sp.hidden = false;
			}
			self.paintDevices();
		});
	},

	/* one list: devices the router knows (Wi-Fi signal or wired) joined
	   with what each one uses now and today */
	paintDevices: function() {
		var box = (this.root || document).querySelector('#u-ov-clients');
		var list = this._clientList;
		if (!box || !list) return;
		var live = (this._live || {}).clients || {}, lib = this._lib;
		var label = lib ? lib.appLabel : function(k) { return String(k || '').replace(/^(netify|proto|site)\./, ''); };
		var color = lib ? function(c) { return lib.cat(c)[1]; } : function() { return '#9aa5b1'; };
		var seen = {}, rows = list.map(function(c) {
			seen[c.mac] = true;
			var l = live[c.mac] || {};
			return { c: c, l: l, now: (l.down || 0) + (l.up || 0), today: l.today ? l.today[0] + l.today[1] : 0 };
		});
		/* devices with traffic that the host hints do not list (e.g. left) */
		Object.keys(live).forEach(function(mac) {
			if (seen[mac]) return;
			var l = live[mac];
			rows.push({ c: { name: l.ip || mac, ip: '', mac: mac, sub: '', kind: 'gone' }, l: l, now: (l.down || 0) + (l.up || 0), today: l.today ? l.today[0] + l.today[1] : 0 });
		});
		rows.sort(function(a, b) {
			var aa = a.now > 125, ba = b.now > 125;
			if (aa != ba) return aa ? -1 : 1;
			if (aa) return b.now - a.now;
			return (b.today - a.today) || String(a.c.name).localeCompare(String(b.c.name));
		});
		var max = Math.max.apply(null, rows.map(function(x) { return x.now; }).concat([ 1 ]));
		var active = rows.filter(function(x) { return x.now > 125; }).length;
		var shown = rows.slice(0, Math.max(8, Math.min(active, 12)));
		box.innerHTML = '';
		if (!rows.length) { box.appendChild(E('div', { 'class': 'u-card-sub' }, [ _('No known clients') ])); return; }
		box.appendChild(E('div', { 'class': 'u-dv-row u-dv-head' }, [ E('div', [ _('Device') ]), E('div', [ _('Now') ]), E('div', { 'class': 'u-dv-num' }, [ _('Today') ]) ]));
		shown.forEach(function(x) {
			var c = x.c, l = x.l, on = x.now > 125, app = on ? l.app : l.top;
			var where = [ c.ip, c.kind == 'wifi' || c.kind == 'mesh' ? c.sub : (c.kind == 'other' ? _('cable, or Wi-Fi asleep') : '') ].filter(Boolean).join(' · ');
			box.appendChild(E('div', { 'class': 'u-dv-row', 'title': c.mac }, [
				E('div', { 'class': 'u-dv-dev' }, [ E('i', { 'class': on ? 'on' : '' }), E('div', [
					E('div', { 'class': 'u-dv-name' }, [ String(c.name).replace(/\.lan$/, '') ]), E('div', { 'class': 'u-dv-sub' }, [ where || '\u00a0' ]) ]) ]),
				E('div', { 'class': 'u-dv-now' }, on ? [
					E('div', { 'class': 'u-dv-app' }, app ? [ E('i', { 'style': 'background:' + color(l.cat) }), label(app) ] : [ '–' ]),
					E('div', { 'class': 'u-dv-rate' }, [ '↓ ' + tkRate(l.down) + '  ↑ ' + tkRate(l.up) ]),
					E('div', { 'class': 'u-dv-bar', 'style': 'width:' + Math.max(2, Math.round(100 * x.now / max)) + '%' }) ]
					: [ E('div', { 'class': 'u-dv-dim' }, [ app ? _('idle · mostly %s').format(label(app)) : _('idle') ]) ]),
				E('div', { 'class': 'u-dv-num' + (x.today ? '' : ' u-dv-dim') }, [ x.today ? tkBytes(x.today) : '–' ])
			]));
		});
		box.appendChild(E('div', { 'class': 'u-dv-foot' }, [
			E('span', [ _('%d online now · %d known').format(active, rows.length) ]),
			rows.length > shown.length ? E('a', { 'href': L.url('admin/network/home') }, [ _('all %d devices →').format(rows.length) ]) : ''
		]));
	},

	/* fork: fill the VoIP card from luci.sipgw status */
	/* fork: 5G data plan line in the throughput card */
	updateCap: function() {
		var q = this.root || document;
		return L.resolveDefault(callCap(), null).then(function(c) {
			var row = q.querySelector('#u-ov-cap'), v = q.querySelector('#u-ov-cap-v'), m = q.querySelector('#u-ov-cap-m');
			if (!row || !c || !c.period_start) return;
			var used = +c.used || 0, quota = c.limited && +c.quota_gb ? +c.quota_gb * 1e9 : 0;
			var g = function(b) { return b >= 1e9 ? (b / 1e9).toFixed(1) + ' GB' : Math.round(b / 1e6) + ' MB'; };
			v.textContent = quota ? g(used) + ' / ' + c.quota_gb + ' GB' : g(used) + ' · ' + _('unlimited') + (c.start_date ? ' · ' + _('since %s').format(c.start_date) : '');
			row.hidden = false;
			if (quota) {
				var pct = Math.min(100, used * 100 / quota);
				m.hidden = false; m.className = 'u-meter ' + level(pct); setMeter(m, pct);
			}
		});
	},

	updateVoip: function() {
		var root = this.root;
		return Promise.all([ L.resolveDefault(callSip(), null), L.resolveDefault(uci.load('sipgw'), null) ]).then(function(r) {
			var st = r[0], card = root.querySelector('#u-ov-voip-card'), box = root.querySelector('#u-ov-voip');
			if (!st || !card) return;
			card.hidden = false;
			var dot = function(ok, warn) { return E('span', { 'style': 'display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:7px;background:' + (ok ? '#2fb565' : warn ? '#e0a100' : '#c3c9d2') }); };
			var row = function(ok, name, val, warn) {
				return E('div', { 'style': 'display:flex;justify-content:space-between;gap:10px;padding:5px 0;border-bottom:1px solid var(--u-border,#eef0f3);font-size:13px' }, [
					E('span', [ dot(ok, warn), name ]), E('span', { 'style': 'color:var(--u-text-3,#6b7686);text-align:right' }, [ val ]) ]);
			};
			if (uci.get('sipgw', 'general', 'enabled') == '0')
				return box.replaceChildren(E('div', { 'class': 'u-card-sub' }, [ _('VoIP is switched off') ]));
			if (!st.running)
				return box.replaceChildren(E('div', { 'class': 'u-card-sub' }, [ dot(false, true), _('PBX not running') ]));
			var rows = [];
			(st.registrations || []).forEach(function(g) {
				var ok = /^Registered/.test(g.status || '');
				rows.push(row(ok, uci.get('sipgw', g.name, 'label') || g.name, ok ? _('registered') : (g.status || _('offline')).toLowerCase(), !ok));
			});
			if (st.sim && st.sim.operator)
				rows.push(row(!!st.sim.voice, 'SIM · ' + st.sim.operator, st.sim.voice ? _('voice') : _('data only')));
			var online = {};
			(st.contacts || []).forEach(function(c) { if (/Avail|Reachable|Unknown/.test(c.status || '')) online[c.aor] = c; });
			uci.sections('sipgw', 'phone').forEach(function(ph) {
				if (!ph.ext || ph.enabled == '0') return;
				var c = online[ph.ext];
				rows.push(row(!!c, (ph.name || _('Phone')) + ' · ' + ph.ext, c ? (c.rtt ? Math.round(+c.rtt) + ' ms' : _('online')) : _('offline')));
			});
			if (st.fxs && st.fxs.installed) {
				var fs_ = st.fxs.state || (st.fxs.running ? 'idle' : 'off');
				var fname = { idle: _('ready'), ringing: _('ringing'), offhook: _('handset lifted'), dialing: _('dialling'), talk: _('in a call') }[fs_] || fs_;
				rows.push(row(st.fxs.running, (uci.get('sipgw', 'fxs', 'name') || _('Analog phone')) + ' · ' + (uci.get('sipgw', 'fxs', 'ext') || ''), fname));
			}
			rows.push(E('div', { 'style': 'margin-top:8px;font-size:13px;font-weight:600' }, [
				st.calls ? _('%d active call(s)').format(st.calls) : _('No active calls') ]));
			box.replaceChildren.apply(box, rows);
		});
	},

	update: function(info) {
		if (!info) return;
		var root = this.root;
		var $ = function(id) { return root ? root.querySelector('#' + id) : document.getElementById(id); };
		var cores = this.cores || 1;

		if (info.load && info.load.length && $('u-ov-cpu')) {
			var load1 = info.load[0] / 65536;
			/* the header's CPU usage reading (busy share of CPU time), so both
			   show the same figure; the load average until it has one */
			var sh = window.__uniwrtInfo;
			var pct = (sh && sh.cpu != null && Date.now() - sh.t < 12000) ? sh.cpu : Math.min(load1 / cores, 1) * 100;
			$('u-ov-cpu').textContent = pct.toFixed(0) + '%';
			var meter = $('u-ov-cpu-meter');
			if (meter) { meter.className = 'u-meter ' + level(pct); setMeter(meter, pct); }
			var sub = $('u-ov-cpu-sub'), soc = (this.temps || []).filter(function(t) { return t.kind === 'soc'; })[0];
			sub.textContent = _('Load average') + ': ' + load1.toFixed(2) + ' (' + cores + ' ' + (cores === 1 ? _('core') : _('cores')) + ')'
				+ (soc ? ' · ' + soc.c.toFixed(0) + ' °C' : '');
			sub.title = (this.temps || []).map(function(t) { return t.name + ': ' + t.c.toFixed(1) + ' °C'; }).join('\n');
		}
		if (info.memory && info.memory.total && $('u-ov-ram')) {
			var total = info.memory.total, avail = info.memory.available || info.memory.free, used = total - avail;
			var pctR = used / total * 100;
			$('u-ov-ram').textContent = pctR.toFixed(0) + '%';
			var mr = $('u-ov-ram-meter');
			if (mr) { mr.className = 'u-meter ' + level(pctR); setMeter(mr, pctR); }
			$('u-ov-ram-sub').textContent = fmtBytes(used) + ' / ' + fmtBytes(total);
		}
		if (info.uptime && $('u-ov-up')) {
			$('u-ov-up').textContent = fmtUptime(info.uptime);
			$('u-ov-up').style.fontSize = '1.4rem';
			/* 'unixtime' is the real instant; 'localtime' is already shifted by the
			   router's UTC offset, so it may only be shown as if it were UTC */
			if (info.unixtime) $('u-ov-up-sub').textContent = new Date(info.unixtime * 1000).toLocaleString();
			else if (info.localtime) $('u-ov-up-sub').textContent = new Date(info.localtime * 1000).toLocaleString(undefined, { timeZone: 'UTC' });
		}
		this.updateStorage(info);
	},

	readTemps: function(vals) {
		var out = [];
		(this.sensors || []).forEach(function(s, i) {
			var c = parseInt(vals[i], 10) / 1000;
			if (c > 0 && c < 150) out.push({ name: s.name, kind: s.kind, c: c });   /* skip unset/bogus readings */
		});
		/* hottest SoC sensor first */
		this.temps = out.sort(function(a, b) { return (a.kind === b.kind ? 0 : a.kind === 'soc' ? -1 : 1) || b.c - a.c; });
	},

	/* busy share of each radio's channel since the previous refresh. Most
	   drivers count airtime cumulatively; a few reset on every read, and then
	   the reading itself is the interval. */
	channelBusy: function(radios, results) {
		var prev = this._svPrev || {}, next = {}, busy = {};
		radios.forEach(function(r, i) {
			var e = (Array.isArray(results[i]) ? results[i] : []).filter(function(x) { return x && x.mhz === r.freq; })[0];
			if (!e || !(e.active_time > 0) || e.busy_time == null) return;
			var p = prev[r.radio];
			next[r.radio] = { a: e.active_time, b: e.busy_time };
			var da = p ? e.active_time - p.a : 0;
			var pct = !p ? null : da > 0 ? (e.busy_time - p.b) / da : e.busy_time / e.active_time;
			if (pct != null && pct >= 0) busy[r.radio] = Math.min(100, pct * 100);
		});
		this._svPrev = next;
		this.busy = busy;
	},

	/* On demand only: ping the gateway (on an access point, the main router),
	   ping a public address, and look up a name with the router's own resolver.
	   Says which of the three steps fails. */
	checkInternet: function(btn) {
		var self = this, box = (this.root || document).querySelector('#u-ov-inet');
		if (!box || btn.disabled) return;
		var gw = null;
		(Array.isArray(this._ifaces) ? this._ifaces : []).some(function(i) {
			return i.up && (i.route || []).some(function(r) {
				if (r.target === '0.0.0.0' && r.mask === 0 && r.nexthop && r.nexthop !== '0.0.0.0') { gw = r.nexthop; return true; }
			});
		});
		var HOST = '1.1.1.1', NAME = 'openwrt.org';
		function ping(ip) {
			return fs.exec('/bin/ping', [ '-c', '3', '-W', '2', '-w', '5', '-q', ip ]).then(function(r) {
				var out = (r && r.stdout) || '', got = out.match(/(\d+) packets received/), rt = out.match(/= [\d.]+\/([\d.]+)\//);
				return { ok: !!(got && +got[1] > 0), ms: rt ? parseFloat(rt[1]) : null };
			}).catch(function(e) { return { ok: false, err: e }; });
		}
		function lookup(name) {
			return fs.exec('/usr/bin/nslookup', [ name ]).then(function(r) {
				var out = (r && r.stdout) || '', ans = out.split(/Name:\s*/).slice(1).join(' ').match(/Address(?: \d+)?:\s*([0-9a-fA-F.:]+)/);
				return { ok: !!ans, addr: ans ? ans[1] : null };
			}).catch(function(e) { return { ok: false, err: e }; });
		}
		function row(ok, label, value) {
			return E('div', { 'class': 'u-kv' }, [
				E('span', { 'class': 'k' }, [ E('span', { 'class': 'u-dot ' + (ok ? 'up' : 'down') }), label ]),
				E('span', { 'class': 'v' }, [ value ])
			]);
		}
		function ms(r) { return r.ok ? (r.ms != null ? r.ms.toFixed(r.ms < 10 ? 1 : 0) + ' ms' : _('OK')) : _('No answer'); }

		btn.disabled = true;
		btn.classList.add('spinning');
		box.hidden = false;
		box.replaceChildren(E('div', { 'class': 'u-card-sub' }, [ _('Checking…') ]));
		return Promise.all([ gw ? ping(gw) : Promise.resolve(null), ping(HOST), lookup(NAME) ]).then(function(r) {
			var g = r[0], net = r[1], dns = r[2], verdict;
			if (r.every(function(x) { return x && x.err; }))
				verdict = _('The check could not run: %s').format(net.err.message || net.err);
			else if (net.ok && dns.ok) verdict = _('Internet is working.');
			else if (g && !g.ok && !net.ok) verdict = _('This router can’t reach its gateway: check the cable or the uplink.');
			else if (!net.ok) verdict = _('The gateway answers but the Internet doesn’t: check the main router or the Internet provider.');
			else verdict = _('The Internet answers but name lookups fail: check the DNS settings.');
			box.replaceChildren.apply(box, [
				g ? row(g.ok, _('Gateway %s').format(gw), ms(g)) : null,
				row(net.ok, _('Internet (%s)').format(HOST), ms(net)),
				row(dns.ok, _('Name lookup (%s)').format(NAME), dns.ok ? dns.addr : _('Failed')),
				E('div', { 'class': 'u-card-sub' }, [ verdict ])
			].filter(Boolean));
		}).finally(function() {
			btn.disabled = false;
			btn.classList.remove('spinning');
		});
	},

	/* fork: Storage tile - flash use as the figure, RAM disk / swap below */
	updateStorage: function(info) {
		var q = this.root || document, v = q.querySelector('#u-ov-disk'), sub = q.querySelector('#u-ov-disk-sub'), m = q.querySelector('#u-ov-disk-meter');
		if (!v || !info) return;
		var kib = function(fs) { return { used: 1024 * (fs.used != null ? fs.used : fs.total - fs.free), total: 1024 * fs.total }; };
		if (!info.root || !info.root.total) { v.textContent = '–'; return; }
		var r = kib(info.root), pct = r.used / r.total * 100;
		v.textContent = pct.toFixed(0) + '%';
		if (m) { m.className = 'u-meter ' + level(pct); setMeter(m, pct); }
		var parts = [ fmtBytes(r.used).replace(/ MB$/, '') + ' / ' + fmtBytes(r.total) ];
		if (info.tmp && info.tmp.total) { var t = kib(info.tmp); parts.push('tmp ' + Math.round(t.used / t.total * 100) + '%'); }
		if (info.swap && info.swap.total) parts.push(_('swap') + ' ' + Math.round((info.swap.total - info.swap.free) / info.swap.total * 100) + '%');
		sub.textContent = parts.join(' · ');
	},

	/* live WAN throughput from interface counter deltas */
	/* live WAN throughput + peak / 24h / since-restart, from interface counters.
	   Byte counters accumulate on the device even when this page is closed, so
	   sparse persisted snapshots let us compute true totals over a time window. */
	updateThroughput: function(devs, ifaces) {
		var q = this.root || document;
		var rxEl = q.querySelector('#u-ov-rx'), txEl = q.querySelector('#u-ov-tx');
		var subEl = q.querySelector('#u-ov-thru-sub');
		if (!rxEl || !txEl) return;
		function set(sel, val) { var el = q.querySelector(sel); if (el) el.textContent = val; }

		/* resolve the counter-bearing device once (conduit-aware) */
		if (!this._wan) {
			var r = resolveWanDev(ifaces, devs);
			if (r) { this._wan = r.dev; this._wanName = r.name; }
		}
		var dev = this._wan;
		var st = dev && devs && devs[dev] && devs[dev].statistics;
		if (!st) { if (subEl) subEl.textContent = _('Waiting for WAN device…'); return; }

		var now = Date.now(), nowS = Math.floor(now / 1000);
		var rx = st.rx_bytes || 0, tx = st.tx_bytes || 0;

		/* load persisted record for this device */
		var key = 'uniwrt-tp-' + dev, rec = null;
		try { rec = JSON.parse(localStorage.getItem(key) || 'null'); } catch (e) {}
		if (!rec || typeof rec !== 'object') rec = { peakRx: 0, peakTx: 0, s: [] };
		if (!Array.isArray(rec.s)) rec.s = [];
		/* counter reset (reboot/iface bounce) -> drop stale history & peaks */
		if (rec.s.length && rx < rec.s[rec.s.length - 1][1]) rec = { peakRx: 0, peakTx: 0, s: [] };

		/* live rate from the in-memory previous sample */
		if (this._lastT) {
			var dt = (now - this._lastT) / 1000;
			if (dt > 0) {
				var rxRate = Math.max(0, (rx - this._lastRx) / dt);
				var txRate = Math.max(0, (tx - this._lastTx) / dt);
				rxEl.textContent = fmtRate(rxRate);
				txEl.textContent = fmtRate(txRate);
				if (rxRate > rec.peakRx) rec.peakRx = rxRate;
				if (txRate > rec.peakTx) rec.peakTx = txRate;
			}
		}
		this._lastRx = rx; this._lastTx = tx; this._lastT = now;

		/* append a sparse snapshot (~every 5 min), keep ~25h */
		var last = rec.s[rec.s.length - 1];
		if (!last || (nowS - last[0]) >= 300) {
			rec.s.push([nowS, rx, tx]);
			var cutoff = nowS - 90000;
			rec.s = rec.s.filter(function(x) { return x[0] >= cutoff; });
		}

		/* fork: the 'Today' row and the 24 h chart come from the router
		   (updateTalkers), not from this browser's samples */

		try { localStorage.setItem(key, JSON.stringify(rec)); } catch (e) {}

		/* paint the stat rows */
		set('#u-ov-peak-rx', rec.peakRx > 0 ? fmtRate(rec.peakRx) + ' Mbps' : '–');
		set('#u-ov-peak-tx', rec.peakTx > 0 ? fmtRate(rec.peakTx) + ' Mbps' : '–');
		set('#u-ov-tot-rx', fmtBytes(rx));
		set('#u-ov-tot-tx', fmtBytes(tx));

		if (subEl) subEl.textContent = (this._wanName || dev) + (dev !== this._wanName ? ' \u00b7 ' + dev : '');
	},

	updateIfaces: function(ifaces) {
		var box = (this.root || document).querySelector('#u-ov-ifaces');
		if (!box || !Array.isArray(ifaces)) return;
		var rows = [];
		ifaces.forEach(function(iface) {
			if (iface.interface === 'loopback') return;
			var up = !!iface.up;
			var addr = (iface['ipv4-address'] && iface['ipv4-address'][0]) ? iface['ipv4-address'][0].address : null;
			if (!addr && iface['ipv6-address'] && iface['ipv6-address'][0]) addr = iface['ipv6-address'][0].address;
			rows.push(E('div', { 'class': 'u-kv' }, [
				E('span', { 'class': 'k' }, [ E('span', { 'class': 'u-dot ' + (up ? 'up' : 'down') }), iface.interface ]),
				E('span', { 'class': 'v' }, [ addr || (up ? _('Connected') : _('Disconnected')) ])
			]));
		});
		box.innerHTML = '';
		rows.length ? rows.forEach(function(r) { box.appendChild(r); }) : box.appendChild(E('div', { 'class': 'u-card-sub' }, [ _('No interfaces') ]));
	},

	updateClients: function(hints, devs, ifaces, wifi, pre) {
		var self = this;
		var box = (this.root || document).querySelector('#u-ov-clients');
		if (!box || !hints) return;
		/* host hints also cover this router's own interfaces and the gateways
		   it talks to (ISP, or the main router on an access point) */
		var own = {}, gws = {};
		Object.keys(devs || {}).forEach(function(n) { var d = devs[n] || {}, m = d.macaddr || d.mac; if (m) own[String(m).toUpperCase()] = true; });
		(Array.isArray(ifaces) ? ifaces : []).forEach(function(i) {
			(i.route || []).forEach(function(r) { if (r.nexthop && r.nexthop !== '0.0.0.0') gws[r.nexthop] = true; });
		});
		function hintOf(mac) { return hints[mac] || hints[mac.toUpperCase()] || hints[mac.toLowerCase()] || {}; }
		function ipOf(h) { return h.ipv4 || (h.ipaddrs && h.ipaddrs[0]) || h.ipv6 || ''; }
		/* an access point by the name its address has in the host hints */
		function apName(ip) {
			var found = null;
			Object.keys(hints).forEach(function(mac) { var h = hints[mac] || {}; if (!found && h.name && (h.ipaddrs || []).indexOf(ip) >= 0) found = h.name; });
			return found || ip;
		}

		/* this device's access point interfaces */
		var apIfs = [];
		Object.keys(wifi || {}).forEach(function(r) {
			((wifi[r] || {}).interfaces || []).forEach(function(i) {
				if (i && i.ifname && (i.config || {}).mode === 'ap') apIfs.push(i.ifname);
			});
		});

		this._apIfs = apIfs;

		/* the poll fetched these with everything else; only the first paint
		   (or a change of AP interfaces) needs a request of its own */
		var token = this._clientsToken = (this._clientsToken || 0) + 1;
		(pre && pre.ifs.join(' ') === apIfs.join(' ') ? Promise.resolve(pre.r) : Promise.all([
			Promise.all(apIfs.map(function(ifn) { return L.resolveDefault(callAssoc(ifn), []); })),
			L.resolveDefault(callUsteer(), {})
		])).then(function(r) {
			if (token !== self._clientsToken) return;
			var list = [], seen = {};
			function add(mac, kind, sub, signal) {
				mac = String(mac).toUpperCase();
				if (seen[mac] || own[mac]) return;
				var h = hintOf(mac), ip = ipOf(h), name = h.name || h.host || '';
				seen[mac] = true;
				list.push({ name: name || ip || mac, ip: name ? ip : '', mac: mac, kind: kind, sub: sub, signal: signal });
			}
			/* 1. stations on this device's radios */
			r[0].forEach(function(st) {
				(Array.isArray(st) ? st : []).forEach(function(s) {
					if (s && s.mac) add(s.mac, 'wifi', s.signal ? s.signal + ' dBm' : _('Wi-Fi'), s.signal || -100);
				});
			});
			/* 2. stations on the other access points usteer knows ('ip#hostapd.ifname') */
			var ust = r[1] || {};
			Object.keys(ust).forEach(function(mac) {
				var nodes = ust[mac] || {}, best = null;
				Object.keys(nodes).forEach(function(k) {
					var n = nodes[k] || {};
					if (n.connected && k.indexOf('#') > 0 && (!best || (n.signal || -150) > (best.signal || -150))) best = { ap: k.split('#')[0], signal: n.signal };
				});
				if (best) add(mac, 'mesh', _('via %s').format(apName(best.ap)) + (best.signal ? ' · ' + best.signal + ' dBm' : ''), best.signal || -150);
			});
			/* 3. everything else the host hints know (wired or idle) */
			Object.keys(hints).forEach(function(mac) {
				var h = hints[mac] || {};
				if ((h.ipaddrs || []).some(function(a) { return gws[a]; })) return;
				if (!(h.name || h.host) && !ipOf(h)) return;
				add(mac, 'other', '', -999);
			});

			var rank = { wifi: 0, mesh: 1, other: 2 };
			list.sort(function(a, b) {
				return (rank[a.kind] - rank[b.kind]) || (b.signal - a.signal) || String(a.name).localeCompare(String(b.name));
			});
			self._clientList = list;
			self.paintDevices();
		});
	},


	updateWifi: function(wifi) {
		var box = (this.root || document).querySelector('#u-ov-wifi');
		if (!box || !wifi) return;
		var rows = [], busy = this.busy || {}, surveyIfs = [];
		Object.keys(wifi).forEach(function(dev) {
			var radio = wifi[dev] || {}, ifaces = radio.interfaces || [];
			/* one interface per radio answers for its channel */
			var first = ifaces.filter(function(i) { return i && i.ifname && (i.iwinfo || {}).frequency; })[0];
			if (radio.up && first) surveyIfs.push({ radio: dev, ifname: first.ifname, freq: first.iwinfo.frequency });
			ifaces.forEach(function(i) {
				var cfg = i.config || {}, iw = i.iwinfo || {};
				var ssid = cfg.ssid || iw.ssid || '–';
				/* netifd reports 'up' per radio, not per network: a network is up
				   when its radio is and it got an interface */
				var up = ('up' in i) ? !!i.up : (!!radio.up && !!i.ifname && !radio.disabled && cfg.disabled != '1' && cfg.disabled !== true);
				var meta = (iw.channel ? (_('Channel %s').format(iw.channel)) : '') + (iw.signal ? ('  ' + iw.signal + ' dBm') : '')
					+ (up && busy[dev] != null ? ' · ' + _('%d%% busy').format(Math.round(busy[dev])) : '');
				rows.push(E('div', { 'class': 'u-kv' }, [
					E('span', { 'class': 'k' }, [ E('span', { 'class': 'u-dot ' + (up ? 'up' : 'down') }), ssid ]),
					E('span', { 'class': 'v', 'title': busy[dev] != null ? _('Share of time the channel was in use, by this router or its neighbours') : '' }, [ meta || dev ])
				]));
			});
		});
		this._surveyIfs = surveyIfs;
		box.innerHTML = '';
		rows.length ? rows.forEach(function(r) { box.appendChild(r); }) : box.appendChild(E('div', { 'class': 'u-card-sub' }, [ _('No wireless radios') ]));
	},

	handleSaveApply: null, handleSave: null, handleReset: null
});
