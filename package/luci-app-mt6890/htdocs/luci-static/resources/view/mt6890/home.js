'use strict';
'require view';
'require rpc';
'require uci';
'require poll';

/*
 * Home: the router at a glance. 5G / Ethernet WAN -> router -> devices and
 * the analog phone, then cards
 * for the mobile network, Wi-Fi, telephony and the devices in the LAN.
 * Every source is optional: a call that fails just leaves its card empty.
 * NOT IN STOCK (original work).
 */

var callCell = rpc.declare({ object: 'luci.mt6890', method: 'status' });
var callClients = rpc.declare({ object: 'luci.mt6890', method: 'clients', expect: { clients: [] } });
var callLeases = rpc.declare({ object: 'luci-rpc', method: 'getDHCPLeases', expect: { dhcp_leases: [] } });
var callDevices = rpc.declare({ object: 'luci-rpc', method: 'getNetworkDevices', expect: { '': {} } });
var callIfaces = rpc.declare({ object: 'network.interface', method: 'dump', expect: { interface: [] } });
var callWifi = rpc.declare({ object: 'network.wireless', method: 'status', expect: { '': {} } });
var callInfo = rpc.declare({ object: 'system', method: 'info', expect: { '': {} } });
var callBoard = rpc.declare({ object: 'system', method: 'board', expect: { '': {} } });
var callSip = rpc.declare({ object: 'luci.sipgw', method: 'status', expect: { '': {} } });

var OPERATORS = {
	'42402': 'Etisalat (e&)', '42403': 'du',
	'25001': 'MTS', '25002': 'MegaFon', '25099': 'Beeline', '25020': 'Tele2', '25011': 'Yota'
};

var CSS = [
	'.cpeh-topo{display:grid;grid-template-columns:minmax(150px,1fr) minmax(40px,1.2fr) minmax(150px,1fr) minmax(40px,1.2fr) minmax(150px,1fr);grid-template-rows:auto auto;align-items:center;row-gap:18px;padding:18px 6px 24px}',
	'.cpeh-node{text-align:center;color:var(--u-text,#1f2937);min-width:0}',
	'.cpeh-node.center{grid-column:3;grid-row:1/span 2}',
	'.cpeh-ico{width:72px;height:72px;margin:0 auto 8px;border-radius:50%;display:flex;align-items:center;justify-content:center;background:#eef4fc;color:#1d6fd1}',
	'.cpeh-node.center .cpeh-ico{width:92px;height:92px}.cpeh-node.center .cpeh-ico svg{width:52px;height:52px}',
	'.cpeh-node.dim .cpeh-ico{background:var(--u-surface-2,#f1f3f6);color:#9aa5b1}',
	'.cpeh-ico svg{width:40px;height:40px}',
	'.cpeh-name{font-size:15px;font-weight:600}',
	'.cpeh-sub{color:var(--u-text-3,#6b7686);font-size:12.5px;margin-top:3px;min-height:18px;line-height:19px}',
	'.cpeh-link{height:2px;background:#cfd8e3;position:relative;margin-bottom:40px}',
	'.cpeh-link.ok{background:#3fb26f}.cpeh-link.err{background:repeating-linear-gradient(90deg,#e5484d 0 8px,transparent 8px 14px)}',
	'.cpeh-link.unk{background:repeating-linear-gradient(90deg,#cfd8e3 0 6px,transparent 6px 12px)}',
	'.cpeh-link.stby{background:repeating-linear-gradient(90deg,#3fb26f 0 6px,transparent 6px 12px)}',
	'.cpeh-link span{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:22px;height:22px;border-radius:50%;background:var(--u-surface,#fff);border:2px solid currentColor;display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:700}',
	'.cpeh-link.ok span,.cpeh-link.stby span{color:#3fb26f}.cpeh-link.err span{color:#e5484d}.cpeh-link.unk span{color:#9aa5b1}',
	'.cpeh-bars{display:inline-flex;align-items:flex-end;gap:2px;height:14px;vertical-align:-2px;margin-left:6px}',
	'.cpeh-bars i{display:block;width:4px;background:#d5dbe3;border-radius:1px}.cpeh-bars i.on{background:#1d6fd1}',
	'.cpeh-strip{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));background:var(--u-surface-2,#f5f8fc);border:1px solid var(--u-line,#dde3ec);border-radius:8px;margin-bottom:22px}',
	'.cpeh-strip>div{padding:14px 18px;border-left:1px solid var(--u-line,#dde3ec)}.cpeh-strip>div:first-child{border-left:none}',
	'.cpeh-strip small{display:block;color:var(--u-text-3,#6b7686);font-size:12px}.cpeh-strip b{font-size:16px;font-weight:600;color:var(--u-text,#1f2937);overflow-wrap:anywhere}',
	'.cpeh-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(330px,1fr));gap:16px}',
	'.cpeh-card.wide{grid-column:1/-1}',
	'.cpeh-card{border:1px solid var(--u-line,#dde3ec);border-radius:8px;padding:16px 18px;background:var(--u-surface,#fff)}',
	'.cpeh-card h3{display:flex;align-items:center;justify-content:space-between;margin:0 0 10px!important;font-size:15px!important}',
	'.cpeh-card h3 a{font-size:12px;font-weight:400}',
	'.cpeh-kv{display:grid;grid-template-columns:130px 1fr;gap:6px 12px;font-size:13px}',
	'.cpeh-kv>span:nth-child(odd){color:var(--u-text-3,#6b7686)}',
	'.cpeh-pill{display:inline-block;padding:0 8px;border-radius:10px;font-size:12px;line-height:19px;background:var(--u-surface-2,#eef1f5);color:var(--u-text-2,#4b5563)}',
	'.cpeh-pill.ok{background:#e3f6ea;color:#16794a}.cpeh-pill.warn{background:#fff4d6;color:#8a6100}.cpeh-pill.err{background:#fde7e7;color:#b42318}',
	'.cpeh-list{width:100%;border-collapse:collapse;font-size:13px}',
	'.cpeh-list td{padding:5px 4px;border-top:1px solid #eef1f5}.cpeh-list tr:first-child td{border-top:none}',
	'.cpeh-dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:6px;background:#c3cad3}.cpeh-dot.on{background:#3fb26f}',
	'.cpeh-muted{color:#8a94a3}',
	'@media(max-width:820px){.cpeh-topo{grid-template-columns:1fr 14px 1fr 14px 1fr;padding:8px 0 16px;row-gap:12px}.cpeh-name{font-size:13px;word-break:break-word}.cpeh-sub{font-size:11.5px;line-height:16px}.cpeh-ico{width:50px;height:50px}.cpeh-ico svg{width:28px;height:28px}.cpeh-node.center .cpeh-ico{width:60px;height:60px}.cpeh-node.center .cpeh-ico svg{width:34px;height:34px}.cpeh-link{margin-bottom:34px}.cpeh-link span{width:14px;height:14px;font-size:8px;border-width:1.5px}.cpeh-kv{grid-template-columns:110px 1fr}.cpeh-mac{display:none}.cpeh-cards{grid-template-columns:1fr}}'
].join('\n');

var ICON = {
	globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3.2 3 14.8 0 18M12 3c-3 3.2-3 14.8 0 18"/>',
	router: '<rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 16.5h.01M10.5 16.5h.01M17 13V6M14 7.5a4.2 4.2 0 0 1 6 0M12 5a7.5 7.5 0 0 1 10 0"/>',
	tower: '<path d="M12 10v11M8.5 21h7M12 10l-3.5 11M12 10l3.5 11"/><circle cx="12" cy="8" r="1.6"/><path d="M8.2 4.6a5.4 5.4 0 0 0 0 6.8M15.8 4.6a5.4 5.4 0 0 1 0 6.8M5.6 2.5a9 9 0 0 0 0 11M18.4 2.5a9 9 0 0 1 0 11"/>',
	ethernet: '<rect x="4" y="5" width="16" height="12" rx="1.5"/><path d="M8 17v3h8v-3M8 9v2.5M10.7 9v2.5M13.3 9v2.5M16 9v2.5"/>',
	phone: '<path d="M4 9.5C4 6 7.6 4 12 4s8 2 8 5.5l-2.8 1.2-1.7-2.4H8.5l-1.7 2.4z"/><path d="M6.5 12.5h11L19 20H5z"/><circle cx="12" cy="16.2" r="1.8"/>',
	devices: '<rect x="2.5" y="4" width="14" height="10" rx="1.5"/><path d="M6 18h7M9.5 14v4"/><rect x="17" y="8" width="5" height="11" rx="1.2"/>'
};

function svg(name) {
	var s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
	s.setAttribute('viewBox', '0 0 24 24');
	s.setAttribute('fill', 'none');
	s.setAttribute('stroke', 'currentColor');
	s.setAttribute('stroke-width', '1.5');
	s.setAttribute('stroke-linecap', 'round');
	s.setAttribute('stroke-linejoin', 'round');
	s.innerHTML = ICON[name];
	return s;
}

function pill(text, state) {
	return E('span', { 'class': 'cpeh-pill ' + (state || '') }, [ text ]);
}

function kv(pairs) {
	var out = [];
	pairs.forEach(function(p) {
		if (p) out.push(E('span', [ p[0] ]), E('span', [ p[1] == null || p[1] === '' ? '-' : p[1] ]));
	});
	return E('div', { 'class': 'cpeh-kv' }, out);
}

/* RSRP (dBm) -> 0..4 bars and a word */
function signalLevel(rsrp) {
	if (rsrp == null) return [ 0, _('unknown') ];
	if (rsrp >= -80) return [ 4, _('excellent') ];
	if (rsrp >= -90) return [ 3, _('good') ];
	if (rsrp >= -100) return [ 2, _('fair') ];
	if (rsrp >= -110) return [ 1, _('poor') ];
	return [ 0, _('very poor') ];
}

function bars(n) {
	var b = E('span', { 'class': 'cpeh-bars', 'title': n + '/4' });
	for (var i = 1; i <= 4; i++)
		b.appendChild(E('i', { 'class': i <= n ? 'on' : '', 'style': 'height:' + (3 + i * 3) + 'px' }));
	return b;
}

function netName(act) {
	return { 'NR-SA': '5G SA', 'NR-NSA': '5G NSA', 'LTE': '4G LTE' }[act] || act || '';
}

function iface(list, name) {
	return (list || []).filter(function(i) { return i.interface == name; })[0] || null;
}

function ipv4(i) {
	return i && i['ipv4-address'] && i['ipv4-address'][0] ? i['ipv4-address'][0].address : null;
}

/* analog phone line state, as the VoIP pages show it: the bridge does not
   register a SIP contact, it reports its line state through luci.sipgw */
var FXS_STATES = {
	idle: [ 'ready', 'ok' ], ringing: [ 'ringing', 'ok' ], dialtone: [ 'handset lifted', 'ok' ],
	dialing: [ 'dialling', 'ok' ], calling: [ 'calling', 'ok' ], talk: [ 'in a call', 'ok' ], busy: [ 'busy tone', 'warn' ]
};
function fxsLine(st) {
	var fx = (st && st.fxs) || {};
	if (!st || !st.running) return { text: _('PBX not running'), cls: 'err', on: false };
	if (!fx.installed) return { text: _('bridge not installed'), cls: 'warn', on: false };
	if (!fx.running) return { text: _('bridge not running'), cls: 'err', on: false };
	var m = FXS_STATES[fx.state] || [ 'starting', 'warn' ];
	return { text: _(m[0]), cls: m[1], on: m[1] == 'ok' };
}

return view.extend({
	load: function() {
		return Promise.all([
			L.resolveDefault(uci.load('ethwan'), null),
			L.resolveDefault(uci.load('sipgw'), null),
			L.resolveDefault(callBoard(), {})
		]);
	},

	fetch: function() {
		return Promise.all([
			L.resolveDefault(callInfo(), {}),
			L.resolveDefault(callIfaces(), []),
			L.resolveDefault(callDevices(), {}),
			L.resolveDefault(callWifi(), {}),
			L.resolveDefault(callLeases(), []),
			L.resolveDefault(callClients(), []),
			L.resolveDefault(callSip(), null)
		]).then(function(r) {
			return { info: r[0], ifaces: r[1], devs: r[2], wifi: r[3], leases: r[4], clients: r[5], sip: r[6] };
		});
	},

	/* the active uplink: Ethernet WAN when failover is on and the cable is up and primary */
	uplink: function(d) {
		var wan = iface(d.ifaces, 'wan'), eth = iface(d.ifaces, 'ethwan');
		var e = uci.get('ethwan', 'main') || {};
		var failover = e.mode == 'failover' && eth;
		var ethUp = failover && eth.up, cellUp = wan && wan.up;
		var useEth = ethUp && (e.primary != 'wan' || !cellUp);
		return { wan: wan, eth: eth, failover: failover, ethUp: ethUp, cellUp: cellUp, active: useEth ? eth : (cellUp ? wan : null), useEth: useEth };
	},

	renderTopo: function(d) {
		var u = this.uplink(d), c = this.cell, e = uci.get('ethwan', 'main') || {};

		var link = function(state, row) {
			var mark = { ok: '✓', stby: '✓', err: '✕', unk: '?' }[state];
			return E('div', { 'class': 'cpeh-link ' + state, 'style': 'grid-column:' + (row[0]) + ';grid-row:' + row[1] }, [ E('span', [ mark ]) ]);
		};
		var node = function(icon, name, sub, pos, dim) {
			return E('div', { 'class': 'cpeh-node' + (dim ? ' dim' : ''), 'style': pos }, [
				E('div', { 'class': 'cpeh-ico' }, [ svg(icon) ]),
				E('div', { 'class': 'cpeh-name' }, [ name ]),
				E('div', { 'class': 'cpeh-sub' }, sub)
			]);
		};
		var role = function(up, active) {
			if (!up) return pill(_('down'), 'err');
			return active ? pill(_('active'), 'ok') : pill(_('standby'));
		};

		/* 5G WAN */
		var cellSub = [];
		if (c && c.act) {
			var lvl = signalLevel(c.signal && c.signal.rsrp);
			cellSub.push(E('div', [ netName(c.act), ' · ', OPERATORS[c.operator_plmn] || c.operator_plmn || '', bars(lvl[0]) ]));
		}
		else if (!c)
			cellSub.push(E('div', { 'class': 'cpeh-muted' }, [ _('reading the modem…') ]));
		cellSub.push(E('div', [ role(u.cellUp, u.cellUp && !u.useEth), ' ', ipv4(u.wan) || '' ]));
		var cellState = u.cellUp ? (u.useEth ? 'stby' : 'ok') : (u.wan ? 'err' : 'unk');

		/* Ethernet WAN */
		var ethSub, ethState, ethDim = false;
		if (!uci.get('ethwan', 'main')) {
			ethSub = [ E('div', { 'class': 'cpeh-muted' }, [ _('not configured') ]) ];
			ethState = 'unk'; ethDim = true;
		}
		else if (!u.failover) {
			ethSub = [ E('div', [ _('port LAN2/WAN') ]), E('div', [ pill(_('used as LAN')) ]) ];
			ethState = 'unk'; ethDim = true;
		}
		else {
			ethSub = [ E('div', [ (e.primary == 'wan' ? _('backup') : _('primary')) + ' · LAN2/WAN' ]),
				E('div', [ u.ethUp ? role(true, u.useEth) : pill(_('no cable'), 'err'), ' ', ipv4(u.eth) || '' ]) ];
			ethState = u.ethUp ? (u.useEth ? 'ok' : 'stby') : 'err';
		}

		/* devices */
		var online = (d.clients || []).filter(function(x) { return x.state != 'STALE'; }).length;
		var known = (d.clients || []).length;
		var ssids = 0;
		Object.keys(d.wifi || {}).forEach(function(r) {
			if (d.wifi[r].up) ssids += (d.wifi[r].interfaces || []).length;
		});

		/* analog phone on the FXS port */
		var fx = uci.get('sipgw', 'fxs'), st = d.sip, fxSub, fxState, fxDim = false;
		if (!fx) {
			fxSub = [ E('div', { 'class': 'cpeh-muted' }, [ _('telephony not installed') ]) ];
			fxState = 'unk'; fxDim = true;
		}
		else if (fx.enabled != '1') {
			fxSub = [ E('div', [ _('ext. %s').format(fx.ext || '310') ]), E('div', [ pill(_('off')) ]) ];
			fxState = 'unk'; fxDim = true;
		}
		else {
			var ln = fxsLine(st);
			fxSub = [ E('div', [ _('ext. %s').format(fx.ext || '310') ]), E('div', [ pill(ln.text, ln.cls) ]) ];
			fxState = ln.on ? 'ok' : 'err';
		}

		return E('div', { 'class': 'cpeh-topo' }, [
			node('tower', _('5G WAN'), cellSub, 'grid-column:1;grid-row:1', !u.wan),
			link(cellState, [ 2, 1 ]),
			node('ethernet', _('Ethernet WAN'), ethSub, 'grid-column:1;grid-row:2', ethDim),
			link(ethState, [ 2, 2 ]),
			E('div', { 'class': 'cpeh-node center' }, [
				E('div', { 'class': 'cpeh-ico' }, [ svg('router') ]),
				E('div', { 'class': 'cpeh-name' }, [ this.board.hostname || _('Router') ]),
				E('div', { 'class': 'cpeh-sub' }, [ /evb6890/.test(this.board.model || '') ? 'DWR-2000M A3' : (this.board.model || ''),
					E('br'), u.active ? pill(_('online'), 'ok') : pill(_('offline'), 'err') ])
			]),
			link(known ? 'ok' : 'unk', [ 4, 1 ]),
			node('devices', _('Devices'), [
				E('div', [ _('%d active, %d seen').format(online, known) ]),
				E('div', [ ssids ? _('%d Wi-Fi networks on').format(ssids) : _('Wi-Fi off') ])
			], 'grid-column:5;grid-row:1'),
			link(fxState, [ 4, 2 ]),
			node('phone', _('Phone (FXS)'), fxSub, 'grid-column:5;grid-row:2', fxDim)
		]);
	},

	renderStrip: function(d) {
		var u = this.uplink(d), a = u.active, dev = a && d.devs[a.l3_device], st = dev && dev.stats;
		return E('div', { 'class': 'cpeh-strip' }, [
			E('div', [ E('small', [ _('Internet up time') ]), E('b', [ a && a.uptime != null ? '%t'.format(a.uptime) : '-' ]) ]),
			E('div', [ E('small', [ _('System up time') ]), E('b', [ d.info.uptime != null ? '%t'.format(d.info.uptime) : '-' ]) ]),
			E('div', [ E('small', [ _('WAN IP address') ]), E('b', [ ipv4(a) || '-' ]) ]),
			E('div', [ E('small', [ _('Data since connect') ]), E('b', [
				st ? '↓ %1024.1mB  ↑ %1024.1mB'.format(st.rx_bytes, st.tx_bytes) : '-'
			]) ])
		]);
	},

	card: function(title, href, body, wide) {
		return E('div', { 'class': 'cpeh-card' + (wide ? ' wide' : '') }, [
			E('h3', [ title, href ? E('a', { 'href': L.url(href) }, [ _('Settings') + ' →' ]) : '' ]),
			body
		]);
	},

	renderMobile: function() {
		var c = this.cell;
		if (!c) return this.card(_('Mobile network'), 'admin/mobile/cellular', E('p', { 'class': 'cpeh-muted' }, [ _('Reading the modem…') ]));
		var s = c.signal || {}, lvl = signalLevel(s.rsrp);
		var sim = c.sim == 'COMPLETE_READY' ? pill(_('ready'), 'ok') : pill(c.sim || _('unknown'), 'err');
		var reg = c.registration == 'HOME' ? pill(_('home network'), 'ok') :
			(c.registration == 'ROAMING' ? pill(_('roaming'), 'warn') : pill(c.registration || _('not registered'), 'err'));
		return this.card(_('Mobile network'), 'admin/mobile/cellular', kv([
			[ _('SIM card'), sim ],
			[ _('Operator'), E('span', [ OPERATORS[c.operator_plmn] || c.operator_plmn || '-', ' ', reg ]) ],
			[ _('Network'), netName(c.act) + (c.rat_mode ? ' (' + _('allowed') + ': ' + c.rat_mode + ')' : '') ],
			[ _('Signal'), E('span', [ lvl[1], bars(lvl[0]) ]) ],
			[ 'RSRP / RSRQ / SINR', [ s.rsrp, s.rsrq, s.snr ].map(function(v, i) { return v == null ? '-' : v + [ ' dBm', ' dB', ' dB' ][i]; }).join(' · ') ],
			[ 'APN', c.apn ],
			[ _('Mobile data'), c.wan_up ? pill(_('connected'), 'ok') : pill(_('disconnected'), 'err') ]
		]));
	},

	renderWifi: function(d) {
		var rows = [];
		Object.keys(d.wifi || {}).sort().forEach(function(r) {
			var radio = d.wifi[r];
			var band = /^rai|^rax/.test(radio.config && radio.config.main_ifname || '') ? '5 GHz' : '2.4 GHz';
			(radio.interfaces || []).forEach(function(i) {
				var c = i.config || {};
				rows.push(E('tr', [
					E('td', [ E('span', { 'class': 'cpeh-dot' + (radio.up && !radio.disabled ? ' on' : '') }), E('strong', [ c.ssid || '-' ]) ]),
					E('td', { 'class': 'cpeh-muted' }, [ band ]),
					E('td', { 'class': 'cpeh-muted' }, [ c.encryption && c.encryption != 'none' ? _('password') : _('open') ]),
					E('td', [ radio.up ? pill(_('on'), 'ok') : pill(_('off')) ])
				]));
			});
		});
		return this.card(_('Wi-Fi'), 'admin/network/wireless',
			rows.length ? E('table', { 'class': 'cpeh-list' }, rows) : E('p', { 'class': 'cpeh-muted' }, [ _('No Wi-Fi networks.') ]));
	},

	renderPhone: function(d) {
		if (!uci.get('sipgw', 'general')) return null;
		var st = d.sip;
		if (uci.get('sipgw', 'general', 'enabled') == '0')
			return this.card(_('VoIP'), 'admin/mobile/telephony', E('p', [ pill(_('switched off')) ]));
		if (!st || !st.running)
			return this.card(_('VoIP'), 'admin/mobile/telephony', E('p', [ pill(_('PBX not running'), 'err') ]));

		var prov = uci.sections('sipgw', 'trunk').map(function(t) {
			var r = (st.registrations || []).filter(function(x) { return x.name == t['.name']; })[0];
			var ok = t.enabled == '1' && r && r.status == 'Registered';
			return E('div', [ E('span', { 'class': 'cpeh-dot' + (ok ? ' on' : '') }), t.label || t['.name'], ' ',
				t.enabled != '1' ? pill(_('off')) : pill(ok ? _('online') : (r ? r.status : _('not registered')).toLowerCase(), ok ? 'ok' : 'err') ]);
		});

		var exts = uci.sections('sipgw', 'phone').map(function(p) { return { ext: p.ext, name: p.name }; });
		var fx = uci.get('sipgw', 'fxs');
		var fxOn = fx && fx.enabled == '1';
		if (fxOn) exts.push({ ext: fx.ext || '310', name: fx.name || _('Analog phone'), fxs: true });
		var ln = fxsLine(st);
		var phones = exts.map(function(p) {
			var on = p.fxs ? ln.on : (st.contacts || []).some(function(c) { return c.aor == p.ext; });
			return E('div', [ E('span', { 'class': 'cpeh-dot' + (on ? ' on' : '') }), E('strong', [ p.ext ]), ' ', p.name || '' ]);
		});

		return this.card(_('VoIP'), 'admin/mobile/telephony', kv([
			[ _('Providers'), E('div', prov.length ? prov : [ '-' ]) ],
			[ _('Phones'), E('div', phones.length ? phones : [ '-' ]) ],
			[ _('Analog phone'), fxOn ? pill(ln.text, ln.cls) : pill(_('off')) ],
			[ _('Active calls'), String(st.calls || 0) ]
		]));
	},

	renderDevices: function(d) {
		var names = {};
		(d.leases || []).forEach(function(l) { if (l.macaddr) names[l.macaddr.toUpperCase()] = l.hostname; });
		var list = (d.clients || []).slice().sort(function(a, b) {
			var x = (a.state == 'STALE') - (b.state == 'STALE');
			return x || (names[a.mac] ? 0 : 1) - (names[b.mac] ? 0 : 1);
		});
		var rows = list.slice(0, 12).map(function(c) {
			return E('tr', [
				E('td', [ E('span', { 'class': 'cpeh-dot' + (c.state != 'STALE' ? ' on' : '') }), names[c.mac] || E('span', { 'class': 'cpeh-muted' }, [ _('unnamed') ]) ]),
				E('td', [ c.ip ]),
				E('td', { 'class': 'cpeh-muted cpeh-mac' }, [ c.mac ])
			]);
		});
		if (list.length > 12)
			rows.push(E('tr', [ E('td', { 'colspan': 3, 'class': 'cpeh-muted' }, [ _('and %d more').format(list.length - 12) ]) ]));
		return this.card(_('Devices'), 'admin/network/dhcp',
			rows.length ? E('table', { 'class': 'cpeh-list' }, rows) : E('p', { 'class': 'cpeh-muted' }, [ _('No devices seen yet.') ]), true);
	},

	paint: function(d) {
		this.last = d;
		if (!this.uniwrt) this.topo.replaceChildren(this.renderTopo(d));
		this.strip.replaceChildren(this.renderStrip(d));
		this.cards.replaceChildren.apply(this.cards, [
			this.renderMobile(), this.renderWifi(d), this.renderPhone(d), this.renderDevices(d)
		].filter(function(x) { return x; }));
	},

	refreshCell: function() {
		var self = this;
		return L.resolveDefault(callCell(), null).then(function(c) {
			if (c) self.cell = c;
			if (self.last) self.paint(self.last);
		});
	},

	render: function(data) {
		var self = this;
		this.board = data[2] || {};
		this.cell = null;
		/* under the UniWRT theme its Network Map is the topology (with the
		   fork's 5G, ports and telephony); link to it instead of drawing ours */
		this.uniwrt = !!document.querySelector('link[rel="stylesheet"][href*="/uniwrt/css/cascade.css"]');
		this.topo = this.uniwrt ? E('p', { 'style': 'margin:-6px 0 16px' }, [
			E('a', { 'class': 'btn cbi-button', 'href': L.url('admin/uniwrt-netmap') }, [ _('Network map') + ' →' ]) ]) : E('div');
		this.strip = E('div');
		this.cards = E('div', { 'class': 'cpeh-cards' });

		this.fetch().then(function(d) {
			self.paint(d);
			self.refreshCell();
		});

		poll.add(function() {
			return self.fetch().then(function(d) { self.paint(d); });
		}, 5);
		poll.add(L.bind(this.refreshCell, this), 15);

		return E([], [
			E('style', [ CSS ]),
			E('h2', [ _('Home') ]),
			this.topo,
			this.strip,
			this.cards
		]);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
