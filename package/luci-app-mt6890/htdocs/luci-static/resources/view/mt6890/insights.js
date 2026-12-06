'use strict';
'require view';
'require poll';
'require rpc';

/*
 * Internet > Traffic insights: applications and categories per device,
 * from the Netify Agent (netifyd, nDPI) via the mt6890-dpi aggregator.
 * Click a device to see its applications, click an application to see
 * who uses it. NOT IN STOCK (original work, layout inspired by
 * UniFi-style traffic insight pages; no third-party assets).
 */

var callDpi = rpc.declare({ object: 'luci.mt6890', method: 'dpi', expect: { '': {} } });
var callHosts = rpc.declare({ object: 'luci-rpc', method: 'getHostHints', expect: { '': {} } });

var CAT = {
	'streaming-media': [ _('Streaming'), '#e5484d' ],
	'social-media': [ _('Social'), '#d6409f' ],
	'messaging': [ _('Messaging'), '#8e4ec6' ],
	'voip': [ _('Calls'), '#6e56cf' ],
	'games': [ _('Games'), '#f76b15' ],
	'web': [ _('Web'), '#3e63dd' ],
	'cdn': [ _('CDN'), '#0090ff' ],
	'hosting': [ _('Cloud'), '#00a2c7' ],
	'technology': [ _('Technology'), '#12a594' ],
	'os-software-updates': [ _('Updates'), '#30a46c' ],
	'business': [ _('Business'), '#46a758' ],
	'mail': [ _('Mail'), '#7c9b2f' ],
	'file-sharing': [ _('File sharing'), '#ffb224' ],
	'shopping': [ _('Shopping'), '#ad7f58' ],
	'news': [ _('News'), '#978365' ],
	'entertainment': [ _('Entertainment'), '#f2555a' ],
	'advertiser': [ _('Ads & tracking'), '#8d8d8d' ],
	'vpn-and-proxy': [ _('VPN'), '#5b5bd6' ],
	'vpn': [ _('VPN'), '#5b5bd6' ],
	'remote-desktop': [ _('Remote access'), '#0d74ce' ],
	'device-iot': [ _('Smart home'), '#29a383' ],
	'networking': [ _('Network'), '#6f6e77' ],
	'infrastructure': [ _('Network'), '#6f6e77' ],
	'cybersecurity': [ _('Security'), '#9aa5b1' ],
	'education': [ _('Education'), '#5eb1ef' ],
	'financial': [ _('Finance'), '#2f9e6e' ],
	'telco': [ _('Telecom'), '#7d66d9' ],
	'portal': [ _('Portals'), '#6e8bd9' ],
	'reference': [ _('Reference'), '#86a0b8' ],
	'unclassified': [ _('Other'), '#b4b4b4' ]
};

var NAMES = {
	youtube: 'YouTube', netflix: 'Netflix', whatsapp: 'WhatsApp', facebook: 'Facebook', instagram: 'Instagram',
	tiktok: 'TikTok', telegram: 'Telegram', twitter: 'X (Twitter)', google: 'Google', 'google-apis': 'Google APIs',
	apple: 'Apple', icloud: 'iCloud', 'apple-push': 'Apple Push', microsoft: 'Microsoft', outlook: 'Outlook',
	office365: 'Microsoft 365', teams: 'Teams', zoom: 'Zoom', cloudflare: 'Cloudflare', amazon: 'Amazon',
	aws: 'AWS', spotify: 'Spotify', discord: 'Discord', steam: 'Steam', twitch: 'Twitch', snapchat: 'Snapchat',
	linkedin: 'LinkedIn', github: 'GitHub', openai: 'OpenAI', anthropic: 'Anthropic', yandex: 'Yandex',
	'apple-icloud': 'iCloud', 'icloud-private-relay': 'iCloud Private Relay', 'apple-itunes': 'App Store',
	'google-play': 'Google Play', 'microsoft-365': 'Microsoft 365', 'whatsapp-call': 'WhatsApp call',
	vk: 'VK', mail_ru: 'Mail.ru', 'disney-plus': 'Disney+', 'amazon-prime': 'Prime Video', dropbox: 'Dropbox'
};

var CSS = [
	'.ins{--line:#e3e8ef;--muted:#6b7686}',
	'.ins-bar{display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin:0 0 14px}',
	'.ins-seg{display:inline-flex;border:1px solid var(--line);border-radius:8px;overflow:hidden;background:#fff}',
	'.ins-seg button{border:none;background:none;padding:6px 14px;font-size:13px;color:#374151;cursor:pointer}',
	'.ins-seg button.on{background:#1d6fd1;color:#fff}',
	'.ins-chip{display:inline-flex;align-items:center;gap:6px;background:#eaf2fd;color:#1d6fd1;border-radius:14px;padding:4px 6px 4px 12px;font-size:13px}',
	'.ins-chip button{border:none;background:#d4e5fb;color:#1d6fd1;border-radius:50%;width:20px;height:20px;cursor:pointer;line-height:18px}',
	'.ins-top{display:grid;grid-template-columns:minmax(360px,1.15fr) 1.85fr;gap:14px;margin-bottom:14px}',
	'.ins-card{background:#fff;border:1px solid var(--line);border-radius:10px;padding:14px 16px;min-width:0}',
	'.ins-card h3{margin:0 0 10px!important;font-size:14px!important;font-weight:600;display:flex;justify-content:space-between;align-items:baseline}',
	'.ins-card h3 small{color:var(--muted);font-weight:400;font-size:12px}',
	'.ins-donut{display:flex;gap:16px;align-items:center}',
	'.ins-donut svg{flex:none}',
	'.ins-legend{flex:1;min-width:150px;font-size:12.5px}',
	'.ins-legend div{display:flex;align-items:center;gap:6px;padding:2px 0;cursor:default}',
	'.ins-legend i{flex:none;width:10px;height:10px;border-radius:3px}',
	'.ins-legend span{flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
	'.ins-legend b{font-weight:500;color:#374151}',
	'.ins-total{font-size:22px;font-weight:600;fill:#1f2937}.ins-sub{font-size:11px;fill:#6b7686}',
	'.ins-stack{display:flex;align-items:flex-end;gap:1px;height:150px;padding-top:6px}',
	'.ins-stack>div{flex:1;display:flex;flex-direction:column-reverse;min-width:1px;height:100%}',
	'.ins-stack>div>i{display:block;width:100%}',
	'.ins-stack>div:hover{opacity:.75}',
	'.ins-axis{display:flex;justify-content:space-between;color:var(--muted);font-size:11px;margin-top:4px}',
	'.ins-grid{display:grid;grid-template-columns:1fr 1fr;gap:14px}',
	'.ins-tbl{width:100%;border-collapse:collapse;font-size:13px}',
	'.ins-tbl th{text-align:left;color:var(--muted);font-weight:500;font-size:12px;padding:4px 6px;border-bottom:1px solid var(--line)}',
	'.ins-tbl td{padding:7px 6px;border-bottom:1px solid #f0f2f5;vertical-align:middle}',
	'.ins-tbl tr.click{cursor:pointer}.ins-tbl tr.click:hover td{background:#f6f9fd}',
	'.ins-tbl tr.sel td{background:#eaf2fd}',
	'.ins-tbl .r{text-align:right;white-space:nowrap}',
	'.ins-tbl .m{color:var(--muted)}',
	'.ins-name{display:flex;align-items:center;gap:9px;min-width:0}',
	'.ins-name span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
	'.ins-name small{display:block;color:var(--muted);font-size:11.5px}',
	'.ins-av{flex:none;width:28px;height:28px;border-radius:8px;color:#fff;font-weight:600;font-size:13px;display:flex;align-items:center;justify-content:center}',
	'.ins-meter{height:4px;border-radius:2px;background:#eef1f5;margin-top:4px;overflow:hidden}.ins-meter i{display:block;height:100%}',
	'.ins-empty{color:var(--muted);padding:24px 0;text-align:center}',
	'@media(max-width:900px){.ins-top,.ins-grid{grid-template-columns:1fr}.ins-hide-m{display:none}}'
].join('\n');

function bytes(n) { return '%1024.1mB'.format(n || 0); }

function appLabel(k) {
	if (k.indexOf('proto.') == 0) {
		var p = k.substr(6);
		return { 'HTTP/S': _('Web (HTTPS)'), 'TLS': _('Encrypted (TLS)'), 'QUIC': _('Encrypted (QUIC)') }[p] || p;
	}
	var n = k.replace(/^netify\./, '');
	return NAMES[n] || n.replace(/[-_]/g, ' ').replace(/\b\w/g, function(c) { return c.toUpperCase(); });
}

function cat(c) { return CAT[c] || [ (c || 'other').replace(/-/g, ' '), '#9aa5b1' ]; }

function avatar(text, color) {
	return E('div', { 'class': 'ins-av', 'style': 'background:' + color }, [ (text || '?').replace(/[^A-Za-z0-9]/g, '').charAt(0).toUpperCase() || '?' ]);
}

function donut(parts, total, label) {
	var R = 58, C = 2 * Math.PI * R, off = 0, ns = 'http://www.w3.org/2000/svg';
	var s = document.createElementNS(ns, 'svg');
	s.setAttribute('width', 150); s.setAttribute('height', 150); s.setAttribute('viewBox', '0 0 150 150');
	var bg = document.createElementNS(ns, 'circle');
	bg.setAttribute('cx', 75); bg.setAttribute('cy', 75); bg.setAttribute('r', R);
	bg.setAttribute('fill', 'none'); bg.setAttribute('stroke', '#eef1f5'); bg.setAttribute('stroke-width', 18);
	s.appendChild(bg);
	parts.forEach(function(p) {
		if (!total || !p.v) return;
		var len = C * p.v / total, c = document.createElementNS(ns, 'circle');
		c.setAttribute('cx', 75); c.setAttribute('cy', 75); c.setAttribute('r', R);
		c.setAttribute('fill', 'none'); c.setAttribute('stroke', p.color); c.setAttribute('stroke-width', 18);
		c.setAttribute('stroke-dasharray', Math.max(0, len - 1.5) + ' ' + C);
		c.setAttribute('stroke-dashoffset', -off);
		c.setAttribute('transform', 'rotate(-90 75 75)');
		var t = document.createElementNS(ns, 'title'); t.textContent = p.name + ': ' + bytes(p.v);
		c.appendChild(t);
		s.appendChild(c);
		off += len;
	});
	var t1 = document.createElementNS(ns, 'text');
	t1.setAttribute('x', 75); t1.setAttribute('y', 76); t1.setAttribute('text-anchor', 'middle'); t1.setAttribute('class', 'ins-total');
	t1.textContent = bytes(total).replace(/\.\d /, ' ');
	var t2 = document.createElementNS(ns, 'text');
	t2.setAttribute('x', 75); t2.setAttribute('y', 95); t2.setAttribute('text-anchor', 'middle'); t2.setAttribute('class', 'ins-sub');
	t2.textContent = label;
	s.appendChild(t1); s.appendChild(t2);
	return s;
}

return view.extend({
	load: function() {
		return Promise.all([ L.resolveDefault(callDpi(), {}), L.resolveDefault(callHosts(), {}) ]);
	},

	hostName: function(mac) {
		var h = this.hosts[mac] || this.hosts[mac.toLowerCase()] || {};
		var ip = (h.ipaddrs || [])[0] || (this.st.clients[mac] || {}).ip;
		return { name: h.name ? h.name.replace(/\.lan$/, '') : (ip || mac), sub: h.name ? (ip || mac) : mac };
	},

	/* {mac: {app: [down, up]}} merged over the chosen days */
	usage: function() {
		var days = Object.keys(this.st.days || {}).sort(), out = {};
		if (this.range == 'today') days = days.slice(-1);
		days.forEach(L.bind(function(d) {
			var dm = this.st.days[d];
			Object.keys(dm).forEach(function(mac) {
				var o = out[mac] = out[mac] || {};
				Object.keys(dm[mac]).forEach(function(app) {
					var a = o[app] = o[app] || [ 0, 0 ];
					a[0] += dm[mac][app][0]; a[1] += dm[mac][app][1];
				});
			});
		}, this));
		return out;
	},

	paint: function() {
		var self = this, u = this.usage(), meta = this.st.meta || {};
		var apps = {}, clients = {}, cats = {}, total = 0;

		Object.keys(u).forEach(function(mac) {
			Object.keys(u[mac]).forEach(function(app) {
				var v = u[mac][app], t = v[0] + v[1];
				var cf = !self.selApp || self.selApp == app, mf = !self.selMac || self.selMac == mac;
				if (cf) {
					var c = clients[mac] = clients[mac] || { mac: mac, down: 0, up: 0, apps: {} };
					c.down += v[0]; c.up += v[1]; c.apps[app] = (c.apps[app] || 0) + t;
				}
				if (mf) {
					var a = apps[app] = apps[app] || { app: app, down: 0, up: 0, users: {} };
					a.down += v[0]; a.up += v[1]; a.users[mac] = 1;
				}
				if (cf && mf) {
					var k = meta[app] || 'unclassified';
					cats[k] = (cats[k] || 0) + t; total += t;
				}
			});
		});

		/* filter chips */
		var chips = [];
		if (this.selMac) chips.push(E('span', { 'class': 'ins-chip' }, [ this.hostName(this.selMac).name,
			E('button', { 'click': function() { self.selMac = null; self.paint(); } }, [ '×' ]) ]));
		if (this.selApp) chips.push(E('span', { 'class': 'ins-chip' }, [ appLabel(this.selApp),
			E('button', { 'click': function() { self.selApp = null; self.paint(); } }, [ '×' ]) ]));
		this.chipBox.replaceChildren.apply(this.chipBox, chips);

		/* categories donut */
		var parts = Object.keys(cats).map(function(k) { return { name: cat(k)[0], color: cat(k)[1], v: cats[k] }; })
			.sort(function(a, b) { return b.v - a.v; });
		var merged = [];
		parts.forEach(function(p) {
			var m = merged.filter(function(x) { return x.name == p.name; })[0];
			if (m) m.v += p.v; else merged.push(p);
		});
		this.catBox.replaceChildren(total ? E('div', { 'class': 'ins-donut' }, [
			donut(merged, total, this.range == 'today' ? _('today') : _('7 days')),
			E('div', { 'class': 'ins-legend' }, merged.slice(0, 9).map(function(p) {
				return E('div', [ E('i', { 'style': 'background:' + p.color }), E('span', [ p.name ]),
					E('b', [ (100 * p.v / total).toFixed(p.v / total < 0.1 ? 1 : 0) + '%' ]) ]);
			}))
		]) : E('div', { 'class': 'ins-empty' }, [ _('No traffic recorded yet.') ]));

		/* 24 h stacked columns by category (whole network) */
		var series = this.st.series || {}, now = Math.floor(Date.now() / 1000 / 300) * 300, cols = [], max = 1;
		for (var i = 287; i >= 0; i -= 3) {
			var col = {};
			for (var j = 0; j < 3; j++) {
				var b = series[String(now - (i - j) * 300)] || {};
				Object.keys(b).forEach(function(k) { var n = cat(k)[0]; col[n] = (col[n] || 0) + b[k]; });
			}
			var sum = Object.keys(col).reduce(function(s, k) { return s + col[k]; }, 0);
			max = Math.max(max, sum);
			cols.push({ t: now - i * 300, v: col, sum: sum });
		}
		var colorOf = {};
		Object.keys(CAT).forEach(function(k) { colorOf[CAT[k][0]] = CAT[k][1]; });
		this.timeBox.replaceChildren(
			E('div', { 'class': 'ins-stack' }, cols.map(function(c) {
				var tip = new Date(c.t * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + ' · ' + bytes(c.sum);
				return E('div', { 'title': tip }, Object.keys(c.v).sort().map(function(n) {
					return E('i', { 'style': 'height:' + (100 * c.v[n] / max) + '%;background:' + (colorOf[n] || '#9aa5b1') });
				}));
			})),
			E('div', { 'class': 'ins-axis' }, [ E('span', [ _('24 h ago') ]), E('span', [ _('12 h') ]), E('span', [ _('now') ]) ])
		);

		/* applications */
		var al = Object.keys(apps).map(function(k) { return apps[k]; })
			.sort(function(a, b) { return (b.down + b.up) - (a.down + a.up); }).slice(0, 25);
		var amax = al.length ? al[0].down + al[0].up : 1;
		this.appBox.replaceChildren(al.length ? E('table', { 'class': 'ins-tbl' }, [
			E('tr', [ E('th', [ _('Application') ]), E('th', { 'class': 'r ins-hide-m' }, [ _('Devices') ]),
				E('th', { 'class': 'r' }, [ '↓' ]), E('th', { 'class': 'r' }, [ '↑' ]) ])
		].concat(al.map(function(a) {
			var c = cat(meta[a.app]), t = a.down + a.up;
			return E('tr', { 'class': 'click' + (self.selApp == a.app ? ' sel' : ''), 'click': function() {
				self.selApp = self.selApp == a.app ? null : a.app; self.paint();
			} }, [
				E('td', [ E('div', { 'class': 'ins-name' }, [ avatar(appLabel(a.app), c[1]), E('div', { 'style': 'min-width:0;flex:1' }, [
					E('span', [ appLabel(a.app) ]), E('small', [ c[0] ]),
					E('div', { 'class': 'ins-meter' }, [ E('i', { 'style': 'width:' + (100 * t / amax) + '%;background:' + c[1] }) ]) ]) ]) ]),
				E('td', { 'class': 'r m ins-hide-m' }, [ String(Object.keys(a.users).length) ]),
				E('td', { 'class': 'r' }, [ bytes(a.down) ]),
				E('td', { 'class': 'r m' }, [ bytes(a.up) ])
			]);
		}))) : E('div', { 'class': 'ins-empty' }, [ _('Nothing yet.') ]));

		/* devices */
		var cl = Object.keys(clients).map(function(k) { return clients[k]; })
			.sort(function(a, b) { return (b.down + b.up) - (a.down + a.up); }).slice(0, 25);
		var cmax = cl.length ? cl[0].down + cl[0].up : 1;
		this.devBox.replaceChildren(cl.length ? E('table', { 'class': 'ins-tbl' }, [
			E('tr', [ E('th', [ _('Device') ]), E('th', { 'class': 'ins-hide-m' }, [ _('Top application') ]),
				E('th', { 'class': 'r' }, [ '↓' ]), E('th', { 'class': 'r' }, [ '↑' ]) ])
		].concat(cl.map(function(c) {
			var h = self.hostName(c.mac), t = c.down + c.up;
			var top = Object.keys(c.apps).sort(function(a, b) { return c.apps[b] - c.apps[a]; })[0];
			return E('tr', { 'class': 'click' + (self.selMac == c.mac ? ' sel' : ''), 'click': function() {
				self.selMac = self.selMac == c.mac ? null : c.mac; self.paint();
			} }, [
				E('td', [ E('div', { 'class': 'ins-name' }, [ avatar(h.name, '#1d6fd1'), E('div', { 'style': 'min-width:0;flex:1' }, [
					E('span', [ h.name ]), E('small', [ h.sub ]),
					E('div', { 'class': 'ins-meter' }, [ E('i', { 'style': 'width:' + (100 * t / cmax) + '%;background:#1d6fd1' }) ]) ]) ]) ]),
				E('td', { 'class': 'm ins-hide-m' }, [ top ? appLabel(top) : '-' ]),
				E('td', { 'class': 'r' }, [ bytes(c.down) ]),
				E('td', { 'class': 'r m' }, [ bytes(c.up) ])
			]);
		}))) : E('div', { 'class': 'ins-empty' }, [ _('Nothing yet.') ]));
	},

	render: function(data) {
		var self = this, d = data[0] || {};
		this.hosts = {};
		Object.keys(data[1] || {}).forEach(function(m) { self.hosts[m.toUpperCase()] = data[1][m]; });
		this.st = d.state || { days: {}, series: {}, meta: {}, clients: {} };
		this.range = 'today';

		this.chipBox = E('span');
		this.catBox = E('div');
		this.timeBox = E('div');
		this.appBox = E('div');
		this.devBox = E('div');

		var seg = E('div', { 'class': 'ins-seg' }, [ [ 'today', _('Today') ], [ 'week', _('7 days') ] ].map(function(r) {
			return E('button', { 'class': r[0] == self.range ? 'on' : '', 'click': function(ev) {
				self.range = r[0];
				Array.prototype.forEach.call(seg.children, function(b) { b.classList.toggle('on', b === ev.target); });
				self.paint();
			} }, [ r[1] ]);
		}));

		poll.add(function() {
			return L.resolveDefault(callDpi(), null).then(function(r) {
				if (r && r.state) { self.st = r.state; self.paint(); }
			});
		}, 20);

		var node = E('div', { 'class': 'ins' }, [
			E('style', [ CSS ]),
			E('h2', [ _('Traffic insights') ]),
			d.netifyd ? '' : E('div', { 'class': 'alert-message warning' }, [ _('The Netify Agent (netifyd) is not running: no new data is recorded.') ]),
			E('div', { 'class': 'ins-bar' }, [ seg, this.chipBox ]),
			E('div', { 'class': 'ins-top' }, [
				E('div', { 'class': 'ins-card' }, [ E('h3', [ _('Categories') ]), this.catBox ]),
				E('div', { 'class': 'ins-card' }, [ E('h3', [ _('Last 24 hours'), E('small', [ _('whole network, by category') ]) ]), this.timeBox ])
			]),
			E('div', { 'class': 'ins-grid' }, [
				E('div', { 'class': 'ins-card' }, [ E('h3', [ _('Applications'), E('small', [ _('click to see who uses it') ]) ]), this.appBox ]),
				E('div', { 'class': 'ins-card' }, [ E('h3', [ _('Devices'), E('small', [ _('click to see its applications') ]) ]), this.devBox ])
			]),
			E('p', { 'class': 'cbi-section-descr', 'style': 'margin-top:10px' }, [
				_('Applications are recognised on the router by the Netify Agent (nDPI); nothing is sent to the internet. Encrypted traffic the agent cannot name is shown as Web (HTTPS), TLS or QUIC.') ])
		]);
		this.paint();
		return node;
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
