'use strict';
'require view';
'require rpc';
'require uci';
'require ui';
'require poll';

/*
 * Network > Internet (fork addition): both ways out on one page - the 5G
 * modem and the cable port - which one is in use, and the DNS provider.
 * Settings that need care stay on their own pages (Mobile network, Ports
 * and cable internet); this page links to them. DNS: the two
 * https-dns-proxy instances (ports 5053/5054) get the chosen provider pair.
 */

var callCell = rpc.declare({ object: 'luci.mt6890', method: 'status' });
var callPorts = rpc.declare({ object: 'luci.mt6890', method: 'ports', expect: { ports: [] } });
var callIfaces = rpc.declare({ object: 'network.interface', method: 'dump', expect: { interface: [] } });

var OPERATORS = {
	'42402': 'Etisalat (e&)', '42403': 'du',
	'25001': 'MTS', '25002': 'MegaFon', '25099': 'Beeline', '25020': 'Tele2', '25011': 'Yota'
};
var DOH = {
	cloudflare: [ 'Cloudflare', 'https://cloudflare-dns.com/dns-query' ],
	google: [ 'Google', 'https://dns.google/dns-query' ],
	quad9: [ 'Quad9', 'https://dns.quad9.net/dns-query' ],
	adguard: [ 'AdGuard', 'https://dns.adguard-dns.com/dns-query' ],
	cfamily: [ 'Cloudflare for Families', 'https://family.cloudflare-dns.com/dns-query' ]
};
var DNS_CHOICES = [
	[ 'cloudflare,google', _('Cloudflare, Google as backup (fast)') ],
	[ 'quad9,cloudflare', _('Quad9, Cloudflare as backup (blocks malware sites)') ],
	[ 'adguard,quad9', _('AdGuard, Quad9 as backup (blocks ads and trackers)') ],
	[ 'cfamily,quad9', _('Cloudflare for Families (blocks malware and adult sites)') ]
];

var CSS = [
	'.in-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:16px}',
	'.in-card{margin:0!important}',
	'.in-head{display:flex;justify-content:space-between;align-items:center;gap:8px}',
	'.in-big{font-size:20px;font-weight:600;margin:6px 0 2px}',
	'.in-sub{font-size:12.5px;color:var(--u-text-3,#6b7686)}',
	'.in-kv{display:grid;grid-template-columns:auto 1fr;gap:6px 16px;margin-top:12px;font-size:13.5px}',
	'.in-kv div:nth-child(odd){color:var(--u-text-3,#6b7686)}',
	'.in-pill{display:inline-block;font-size:12px;font-weight:600;padding:1px 9px;border-radius:10px;background:#e6f6ec;color:#1f8a4c}',
	'.in-pill.bk{background:#eef1f5;color:#4b5563}.in-pill.dn{background:#fde8e8;color:#c0262d}',
	'.in-bars{display:inline-flex;gap:2px;align-items:flex-end;height:13px;margin-left:6px;vertical-align:middle}',
	'.in-bars i{width:4px;background:#c3c9d2;border-radius:1px}.in-bars i.f{background:#2fb565}'
].join('\n');

function netName(a) { return { 'NR-SA': '5G SA', 'NR-NSA': '5G NSA', 'LTE': '4G LTE' }[a] || a || '—'; }
function bars(rsrp) {
	if (rsrp == null) return '';
	var n = rsrp >= -85 ? 4 : rsrp >= -95 ? 3 : rsrp >= -105 ? 2 : 1;
	return E('span', { 'class': 'in-bars', 'title': 'RSRP ' + rsrp + ' dBm' }, [ 4, 7, 10, 13 ].map(function(h, i) {
		return E('i', { 'class': i < n ? 'f' : '', 'style': 'height:' + h + 'px' });
	}));
}
function quality(rsrp) {
	if (rsrp == null) return '';
	return rsrp >= -85 ? _('excellent') : rsrp >= -95 ? _('good') : rsrp >= -105 ? _('fair') : _('weak');
}
function iface(list, n) { return list.filter(function(i) { return i.interface == n; })[0]; }
function ip4(i) { return i && i['ipv4-address'] && i['ipv4-address'][0] ? i['ipv4-address'][0].address : null; }

return view.extend({
	load: function() { return Promise.all([ uci.load('ethwan'), uci.load('https-dns-proxy') ]).catch(function() {}); },

	gather: function() {
		return Promise.all([ L.resolveDefault(callCell(), {}), L.resolveDefault(callPorts(), []), L.resolveDefault(callIfaces(), []) ]);
	},

	dnsNow: function() {
		var urls = uci.sections('https-dns-proxy', 'https-dns-proxy').map(function(s) { return s.resolver_url; });
		var key = function(u) { return Object.keys(DOH).filter(function(k) { return DOH[k][1] == u; })[0] || null; };
		var ks = urls.map(key);
		return { urls: urls, key: ks.every(function(k) { return k; }) ? ks.join(',') : null,
			label: urls.map(function(u) { var k = key(u); return k ? DOH[k][0] : u.replace(/^https:\/\/([^/]+).*/, '$1'); }).join(' + ') };
	},

	editDns: function() {
		var cur = this.dnsNow();
		var sel = E('select', { 'class': 'cbi-input-select' }, DNS_CHOICES.map(function(c) {
			return E('option', { 'value': c[0], 'selected': c[0] == cur.key ? '' : null }, [ c[1] ]);
		}));
		ui.showModal(_('DNS provider'), [
			E('p', [ _('All devices at home look up names through the router, encrypted (DNS over HTTPS). Pick who answers.') ]),
			sel,
			E('div', { 'class': 'right', 'style': 'margin-top:16px' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, [ _('Cancel') ]), ' ',
				E('button', { 'class': 'btn cbi-button-positive', 'click': function() {
					var ks = sel.value.split(','), secs = uci.sections('https-dns-proxy', 'https-dns-proxy');
					secs.slice(0, 2).forEach(function(s, i) { uci.set('https-dns-proxy', s['.name'], 'resolver_url', DOH[ks[i] || ks[0]][1]); });
					ui.hideModal();
					return uci.save().then(function() { return ui.changes.apply(true); });
				} }, [ _('Save') ])
			])
		]);
	},

	render: function() {
		var self = this, grid = E('div', { 'class': 'in-grid' });
		var mode = uci.get('ethwan', 'main', 'mode') || 'lan', primary = uci.get('ethwan', 'main', 'primary') || 'ethwan';
		var hasDoh = uci.sections('https-dns-proxy', 'https-dns-proxy').length > 0;

		var paint = function() {
			return self.gather().then(function(r) {
				var c = r[0] || {}, ports = r[1] || [], ifs = r[2] || [];
				var wan5 = c.wan_up, cableIf = iface(ifs, 'ethwan'), cableUp = mode == 'wan' && cableIf && cableIf.up;
				var port = ports.filter(function(p) { return p.port == 1; })[0] || {};
				var using = cableUp && (primary == 'ethwan' || !wan5) ? 'cable' : (wan5 ? '5g' : null);
				var pill = function(k, up) {
					if (using == k) return E('span', { 'class': 'in-pill' }, [ _('in use') ]);
					if (up) return E('span', { 'class': 'in-pill bk' }, [ _('standby') ]);
					if (k == 'cable' && mode != 'wan') return E('span', { 'class': 'in-pill bk' }, [ _('not used') ]);
					return E('span', { 'class': 'in-pill dn' }, [ _('down') ]);
				};
				var sig = c.signal || {};
				var cards = [
					E('div', { 'class': 'cbi-section in-card' }, [
						E('div', { 'class': 'in-head' }, [ E('h3', { 'style': 'margin:0' }, [ _('5G mobile') ]), pill('5g', wan5) ]),
						E('div', { 'class': 'in-big' }, [ (OPERATORS[c.operator_plmn] || c.operator_plmn || '—') + ' · ' + netName(c.act), bars(sig.rsrp) ]),
						E('div', { 'class': 'in-sub' }, [ sig.rsrp != null ? _('Signal %s (RSRP %d dBm, SNR %s dB)').format(quality(sig.rsrp), sig.rsrp, sig.snr != null ? sig.snr : '?') : _('No signal data') ]),
						E('div', { 'class': 'in-kv' }, [
							E('div', [ _('Internet address') ]), E('div', [ c.wan_ipv4 || '—' ]),
							E('div', [ _('Access point (APN)') ]), E('div', [ c.apn || '—' ]),
							E('div', [ _('Operator DNS') ]), E('div', [ c.dns || '—' ]),
							E('div', [ _('SIM') ]), E('div', [ c.sim == 'COMPLETE_READY' ? _('ready') : (c.sim || '—') ])
						]),
						E('p', { 'style': 'margin:12px 0 0' }, [ E('a', { 'href': L.url('admin/mobile') }, [ _('Mobile network settings →') ]) ])
					]),
					E('div', { 'class': 'cbi-section in-card' }, [
						E('div', { 'class': 'in-head' }, [ E('h3', { 'style': 'margin:0' }, [ _('Cable (LAN2/WAN port)') ]), pill('cable', cableUp) ]),
						E('div', { 'class': 'in-big' }, [ mode == 'wan' ? _('Internet by cable') : _('Home network port') ]),
						E('div', { 'class': 'in-sub' }, [ mode == 'wan'
							? (primary == 'ethwan' ? _('Cable first, 5G takes over when it fails') : _('5G first, cable takes over when it fails'))
							: _('The port works like LAN1; internet comes only from 5G.') ]),
						E('div', { 'class': 'in-kv' }, [
							E('div', [ _('Cable') ]), E('div', [ port.up ? _('connected') + (port.speed ? ', ' + port.speed + ' Mbit/s' : '') : _('not plugged in') ]),
							E('div', [ _('Internet address') ]), E('div', [ mode == 'wan' ? (ip4(cableIf) || '—') : '—' ])
						]),
						E('p', { 'style': 'margin:12px 0 0' }, [ E('a', { 'href': L.url('admin/network/ethwan') }, [ _('Ports and cable internet →') ]) ])
					])
				];
				if (hasDoh) {
					var d = self.dnsNow();
					cards.push(E('div', { 'class': 'cbi-section in-card' }, [
						E('div', { 'class': 'in-head' }, [ E('h3', { 'style': 'margin:0' }, [ _('DNS') ]),
							E('button', { 'class': 'btn cbi-button-action', 'click': ui.createHandlerFn(self, 'editDns') }, [ _('Change') ]) ]),
						E('div', { 'class': 'in-big' }, [ d.label ]),
						E('div', { 'class': 'in-sub' }, [ _('Encrypted (DNS over HTTPS) for every device at home. The operator DNS is not used.') ])
					]));
				}
				grid.replaceChildren.apply(grid, cards);
			});
		};
		poll.add(function() { if (!document.querySelector('.modal')) return paint(); }, 10);
		grid.appendChild(E('p', { 'class': 'spinning' }, [ _('Asking the modem…') ]));
		paint();
		return Promise.resolve().then(function() {
			return E([], [
				E('style', [ CSS ]),
				E('h2', [ _('Internet') ]),
				E('div', { 'class': 'cbi-map-descr' }, [ _('How the router reaches the internet: the 5G modem, the cable port, and who answers name lookups.') ]),
				grid
			]);
		});
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
