'use strict';
'require view';
'require rpc';
'require uci';
'require poll';

/*
 * Home: the router at a glance. Internet -> router -> devices, then cards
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
	'.cpeh-topo{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:22px 10px 26px;flex-wrap:wrap}',
	'.cpeh-node{flex:0 0 200px;text-align:center;color:#1f2937}',
	'.cpeh-ico{width:84px;height:84px;margin:0 auto 10px;border-radius:50%;display:flex;align-items:center;justify-content:center;background:#eef4fc;color:#1d6fd1}',
	'.cpeh-ico svg{width:46px;height:46px}',
	'.cpeh-name{font-size:16px;font-weight:600}',
	'.cpeh-sub{color:#6b7686;font-size:13px;margin-top:3px;min-height:18px}',
	'.cpeh-link{flex:1 1 60px;min-width:40px;height:2px;background:#cfd8e3;position:relative;margin-bottom:46px}',
	'.cpeh-link.ok{background:#3fb26f}.cpeh-link.err{background:repeating-linear-gradient(90deg,#e5484d 0 8px,transparent 8px 14px)}',
	'.cpeh-link span{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:24px;height:24px;border-radius:50%;background:#fff;border:2px solid currentColor;display:flex;align-items:center;justify-content:center;font-size:13px;font-weight:700}',
	'.cpeh-link.ok span{color:#3fb26f}.cpeh-link.err span{color:#e5484d}.cpeh-link.unk span{color:#9aa5b1}',
	'.cpeh-bars{display:inline-flex;align-items:flex-end;gap:2px;height:14px;vertical-align:-2px;margin-left:6px}',
	'.cpeh-bars i{display:block;width:4px;background:#d5dbe3;border-radius:1px}.cpeh-bars i.on{background:#1d6fd1}',
	'.cpeh-strip{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));background:#f5f8fc;border:1px solid #dde3ec;border-radius:8px;margin-bottom:22px}',
	'.cpeh-strip>div{padding:14px 18px;border-left:1px solid #dde3ec}.cpeh-strip>div:first-child{border-left:none}',
	'.cpeh-strip small{display:block;color:#6b7686;font-size:12px}.cpeh-strip b{font-size:16px;font-weight:600;color:#1f2937;overflow-wrap:anywhere}',
	'.cpeh-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(330px,1fr));gap:16px}',
	'.cpeh-card.wide{grid-column:1/-1}',
	'.cpeh-card{border:1px solid #dde3ec;border-radius:8px;padding:16px 18px;background:#fff}',
	'.cpeh-card h3{display:flex;align-items:center;justify-content:space-between;margin:0 0 10px!important;font-size:15px!important}',
	'.cpeh-card h3 a{font-size:12px;font-weight:400}',
	'.cpeh-kv{display:grid;grid-template-columns:130px 1fr;gap:6px 12px;font-size:13px}',
	'.cpeh-kv>span:nth-child(odd){color:#6b7686}',
	'.cpeh-pill{display:inline-block;padding:0 8px;border-radius:10px;font-size:12px;line-height:19px;background:#eef1f5;color:#4b5563}',
	'.cpeh-pill.ok{background:#e3f6ea;color:#16794a}.cpeh-pill.warn{background:#fff4d6;color:#8a6100}.cpeh-pill.err{background:#fde7e7;color:#b42318}',
	'.cpeh-list{width:100%;border-collapse:collapse;font-size:13px}',
	'.cpeh-list td{padding:5px 4px;border-top:1px solid #eef1f5}.cpeh-list tr:first-child td{border-top:none}',
	'.cpeh-dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:6px;background:#c3cad3}.cpeh-dot.on{background:#3fb26f}',
	'.cpeh-muted{color:#8a94a3}',
	'@media(max-width:820px){.cpeh-topo{flex-wrap:nowrap;align-items:flex-start;padding:10px 0 18px}.cpeh-node{flex:1 1 0;min-width:0}.cpeh-name{font-size:14px;word-break:break-word}.cpeh-sub{font-size:12px}.cpeh-ico{width:56px;height:56px}.cpeh-ico svg{width:32px;height:32px}.cpeh-link{flex:0 0 16px;min-width:16px;margin-top:28px;margin-bottom:0}.cpeh-link span{width:16px;height:16px;font-size:9px;border-width:1.5px}.cpeh-kv{grid-template-columns:110px 1fr}.cpeh-mac{display:none}.cpeh-cards{grid-template-columns:1fr}}'
].join('\n');

var ICON = {
	globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3.2 3 14.8 0 18M12 3c-3 3.2-3 14.8 0 18"/>',
	router: '<rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 16.5h.01M10.5 16.5h.01M17 13V6M14 7.5a4.2 4.2 0 0 1 6 0M12 5a7.5 7.5 0 0 1 10 0"/>',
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
		var u = this.uplink(d), c = this.cell;
		var inetSub = [];

		if (c && c.act) {
			var lvl = signalLevel(c.signal && c.signal.rsrp);
			inetSub.push(E('div', [ netName(c.act), ' · ', OPERATORS[c.operator_plmn] || c.operator_plmn || '', bars(lvl[0]) ]));
		}
		else if (!c) {
			inetSub.push(E('div', { 'class': 'cpeh-muted' }, [ _('reading the modem…') ]));
		}
		if (u.failover)
			inetSub.push(E('div', [ _('Cable') + ': ', pill(u.ethUp ? (u.useEth ? _('active') : _('standby')) : _('not connected'), u.ethUp && u.useEth ? 'ok' : ''),
				' 5G: ', pill(u.cellUp ? (!u.useEth ? _('active') : _('standby')) : _('down'), u.cellUp ? (!u.useEth ? 'ok' : '') : 'err') ]));

		var online = (d.clients || []).filter(function(x) { return x.state != 'STALE'; }).length;
		var known = (d.clients || []).length;
		var ssids = 0;
		Object.keys(d.wifi || {}).forEach(function(r) {
			if (d.wifi[r].up) ssids += (d.wifi[r].interfaces || []).length;
		});

		var link = function(ok) {
			return E('div', { 'class': 'cpeh-link ' + (ok == null ? 'unk' : (ok ? 'ok' : 'err')) }, [ E('span', [ ok == null ? '?' : (ok ? '✓' : '✕') ]) ]);
		};

		return E('div', { 'class': 'cpeh-topo' }, [
			E('div', { 'class': 'cpeh-node' }, [
				E('div', { 'class': 'cpeh-ico' }, [ svg('globe') ]),
				E('div', { 'class': 'cpeh-name' }, [ _('Internet') ]),
				E('div', { 'class': 'cpeh-sub' }, inetSub)
			]),
			link(u.active ? true : (u.wan ? false : null)),
			E('div', { 'class': 'cpeh-node' }, [
				E('div', { 'class': 'cpeh-ico' }, [ svg('router') ]),
				E('div', { 'class': 'cpeh-name' }, [ this.board.hostname || _('Router') ]),
				E('div', { 'class': 'cpeh-sub' }, [ /evb6890/.test(this.board.model || '') ? 'DWR-2000M A3' : (this.board.model || '') ])
			]),
			link(known ? true : null),
			E('div', { 'class': 'cpeh-node' }, [
				E('div', { 'class': 'cpeh-ico' }, [ svg('devices') ]),
				E('div', { 'class': 'cpeh-name' }, [ _('Devices') ]),
				E('div', { 'class': 'cpeh-sub' }, [
					_('%d active, %d seen').format(online, known),
					E('br'), ssids ? _('%d Wi-Fi networks on').format(ssids) : _('Wi-Fi off')
				])
			])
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
		if (!c) return this.card(_('Mobile network'), 'admin/status/cellular', E('p', { 'class': 'cpeh-muted' }, [ _('Reading the modem…') ]));
		var s = c.signal || {}, lvl = signalLevel(s.rsrp);
		var sim = c.sim == 'COMPLETE_READY' ? pill(_('ready'), 'ok') : pill(c.sim || _('unknown'), 'err');
		var reg = c.registration == 'HOME' ? pill(_('home network'), 'ok') :
			(c.registration == 'ROAMING' ? pill(_('roaming'), 'warn') : pill(c.registration || _('not registered'), 'err'));
		return this.card(_('Mobile network'), 'admin/status/cellular', kv([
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
			return this.card(_('Telephony'), 'admin/services/sipgw', E('p', [ pill(_('switched off')) ]));
		if (!st || !st.running)
			return this.card(_('Telephony'), 'admin/services/sipgw', E('p', [ pill(_('PBX not running'), 'err') ]));

		var prov = uci.sections('sipgw', 'trunk').map(function(t) {
			var r = (st.registrations || []).filter(function(x) { return x.name == t['.name']; })[0];
			var ok = t.enabled == '1' && r && r.status == 'Registered';
			return E('div', [ E('span', { 'class': 'cpeh-dot' + (ok ? ' on' : '') }), t.label || t['.name'], ' ',
				t.enabled != '1' ? pill(_('off')) : pill(ok ? _('online') : (r ? r.status : _('not registered')).toLowerCase(), ok ? 'ok' : 'err') ]);
		});

		var exts = uci.sections('sipgw', 'phone').map(function(p) { return { ext: p.ext, name: p.name }; });
		var fx = uci.get('sipgw', 'fxs');
		if (fx && fx.enabled == '1') exts.push({ ext: fx.ext || '310', name: fx.name || _('Analog phone') });
		var phones = exts.map(function(p) {
			var on = (st.contacts || []).some(function(c) { return c.aor == p.ext; });
			return E('div', [ E('span', { 'class': 'cpeh-dot' + (on ? ' on' : '') }), E('strong', [ p.ext ]), ' ', p.name || '' ]);
		});

		return this.card(_('Telephony'), 'admin/services/sipgw', kv([
			[ _('Providers'), E('div', prov.length ? prov : [ '-' ]) ],
			[ _('Phones'), E('div', phones.length ? phones : [ '-' ]) ],
			[ _('Analog phone'), fx && fx.enabled == '1' ? pill(_('on')) : pill(_('off')) ],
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
		this.topo.replaceChildren(this.renderTopo(d));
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
		this.topo = E('div');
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
