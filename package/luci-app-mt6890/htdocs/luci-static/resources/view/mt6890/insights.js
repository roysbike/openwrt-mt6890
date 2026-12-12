'use strict';
'require view';
'require poll';
'require rpc';
'require mt6890.dpi as dpi';

/*
 * Statistics > Traffic insights: applications, sites and categories per
 * device, from the Netify Agent (netifyd, nDPI) via the mt6890-dpi
 * aggregator, plus the live speed per device (DPI + hardware NAT counters).
 * Click a category, an application or a device to filter the page by it;
 * the filters combine and show as chips. NOT IN STOCK (original work,
 * layout inspired by UniFi-style traffic insight pages; no third-party assets).
 */

var callDpi = rpc.declare({ object: 'luci.mt6890', method: 'dpi', expect: { '': {} } });
var callLive = rpc.declare({ object: 'luci.mt6890', method: 'dpi_live', expect: { '': {} } });
var callHosts = rpc.declare({ object: 'luci-rpc', method: 'getHostHints', expect: { '': {} } });

var CSS = [
	'.ins{--line:var(--u-line,#e3e8ef);--muted:var(--u-text-3,#6b7686)}',
	'.ins-bar{display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin:0 0 14px}',
	'.ins-seg{display:inline-flex;border:1px solid var(--line);border-radius:8px;overflow:hidden;background:var(--u-surface,#fff)}',
	'.ins-seg button{border:none;background:none;padding:6px 14px;font-size:13px;color:var(--u-text,#374151);cursor:pointer}',
	'.ins-seg button.on{background:#1d6fd1;color:#fff}',
	'.ins-search{flex:0 1 240px;min-width:140px;border:1px solid var(--line);border-radius:8px;padding:6px 10px;font-size:13px;background:var(--u-surface,#fff);color:var(--u-text,#374151)}',
	'.ins-chip{display:inline-flex;align-items:center;gap:6px;background:var(--u-accent-soft,#eaf2fd);color:#1d6fd1;border-radius:14px;padding:4px 6px 4px 12px;font-size:13px}',
	'.ins-chip button{border:none;background:#d4e5fb;color:#1d6fd1;border-radius:50%;width:20px;height:20px;cursor:pointer;line-height:18px;padding:0}',
	'.ins-kpis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px;margin-bottom:14px}',
	'.ins-kpi{background:var(--u-surface,#fff);border:1px solid var(--line);border-radius:10px;padding:12px 16px;min-width:0}',
	'.ins-kpi small{display:block;color:var(--muted);font-size:12px;margin-bottom:4px}',
	'.ins-kpi b{font-size:20px;font-weight:600;font-variant-numeric:tabular-nums;white-space:nowrap}',
	'.ins-kpi span{display:block;color:var(--muted);font-size:12px;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
	'.ins-top{display:grid;grid-template-columns:minmax(340px,1fr) 1.9fr;gap:14px;margin-bottom:14px}',
	'.ins-card{background:var(--u-surface,#fff);border:1px solid var(--line);border-radius:10px;padding:14px 16px;min-width:0}',
	'.ins-card h3{margin:0 0 10px!important;font-size:14px!important;font-weight:600;display:flex;justify-content:space-between;align-items:baseline;gap:8px}',
	'.ins-card h3 small{color:var(--muted);font-weight:400;font-size:12px}',
	'.ins-donut{display:flex;gap:16px;align-items:center}',
	'.ins-donut svg{flex:none}',
	'.ins-legend{flex:1;min-width:150px;font-size:12.5px}',
	'.ins-legend div{display:flex;align-items:center;gap:6px;padding:3px 4px;border-radius:5px;cursor:pointer}',
	'.ins-legend div:hover{background:var(--u-accent-soft,#f2f6fc)}',
	'.ins-legend div.sel{background:var(--u-accent-soft,#eaf2fd)}',
	'.ins-legend div.dim{opacity:.45}',
	'.ins-legend i{flex:none;width:10px;height:10px;border-radius:3px}',
	'.ins-legend span{flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
	'.ins-legend b{font-weight:500;color:var(--u-text,#374151);font-variant-numeric:tabular-nums}',
	'.ins-total{font-size:19px;font-weight:600;fill:var(--u-text,#1f2937)}.ins-sub{font-size:11px;fill:var(--muted)}',
	'.ins-chart{position:relative;display:grid;grid-template-columns:auto 1fr;gap:0 8px}',
	'.ins-yax{display:flex;flex-direction:column;justify-content:space-between;color:var(--muted);font-size:11px;text-align:right;height:200px;font-variant-numeric:tabular-nums}',
	'.ins-stack{position:relative;display:flex;align-items:flex-end;gap:2px;height:200px;border-bottom:1px solid var(--line);background:linear-gradient(var(--u-line-2,#f0f2f5) 1px,transparent 1px) 0 0/100% 50%}',
	'.ins-stack>div{flex:1;display:flex;flex-direction:column-reverse;min-width:1px;height:100%;cursor:crosshair}',
	'.ins-stack>div>i{display:block;width:100%}',
	'.ins-stack>div>i:last-child{border-radius:2px 2px 0 0}',
	'.ins-stack>div:hover>i{filter:brightness(.85)}',
	'.ins-axis{grid-column:2;display:flex;justify-content:space-between;color:var(--muted);font-size:11px;margin-top:4px}',
	'.ins-tip{position:absolute;z-index:5;pointer-events:none;background:var(--u-surface,#fff);border:1px solid var(--line);border-radius:8px;box-shadow:0 4px 14px rgba(0,0,0,.12);padding:8px 10px;font-size:12px;min-width:150px}',
	'.ins-tip b{display:block;margin-bottom:4px}',
	'.ins-tip div{display:flex;align-items:center;gap:6px;justify-content:space-between}',
	'.ins-tip i{width:8px;height:8px;border-radius:2px;flex:none}',
	'.ins-tip span{flex:1}',
	'.ins-grid{display:grid;grid-template-columns:1fr 1fr;gap:14px}',
	'.ins-tbl{width:100%;border-collapse:collapse;font-size:13px}',
	'.ins-tbl th{text-align:left;color:var(--muted);font-weight:500;font-size:12px;padding:4px 6px;border-bottom:1px solid var(--line)}',
	'.ins-tbl td{padding:6px;border-bottom:1px solid var(--u-line-2,#f0f2f5);vertical-align:middle}',
	'.ins-tbl tr.click{cursor:pointer}.ins-tbl tr.click:hover td{background:var(--u-accent-soft,#f6f9fd)}',
	'.ins-tbl tr.sel td{background:var(--u-accent-soft,#eaf2fd)}',
	'.ins-tbl td:first-child{width:100%;max-width:0}',
	'.ins-tbl .r{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}',
	'.ins-tbl .m{color:var(--muted)}',
	'.ins-name{display:flex;align-items:center;gap:9px;min-width:0}',
	'.ins-name>div:not(.ins-av){min-width:0;flex:1}',
	'.ins-name span{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
	'.ins-name small{display:block;color:var(--muted);font-size:11.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
	'.ins-av{position:relative;flex:none;width:28px;height:28px;border-radius:8px;color:#fff;font-weight:600;font-size:13px;display:flex;align-items:center;justify-content:center}',
	'.ins-av.live:after{content:"";position:absolute;right:-3px;bottom:-3px;width:9px;height:9px;border-radius:50%;background:#2fb565;border:2px solid var(--u-surface,#fff)}',
	'.ins-meter{height:4px;border-radius:2px;background:var(--u-surface-2,#eef1f5);margin-top:4px;overflow:hidden}.ins-meter i{display:block;height:100%;border-radius:2px}',
	'.ins-now{color:#1a8f4c;font-size:12px}',
	'.ins-more{display:block;width:100%;margin-top:8px;border:none;background:none;color:#1d6fd1;font-size:13px;cursor:pointer;padding:4px}',
	'.ins-empty{color:var(--muted);padding:24px 0;text-align:center}',
	'.ins-dev{display:flex;flex-wrap:wrap;align-items:center;gap:8px 18px;margin-bottom:14px}',
	'.ins-dev .ins-av{width:40px;height:40px;font-size:17px;border-radius:10px}',
	'.ins-dev h4{margin:0;font-size:16px;font-weight:600}',
	'.ins-dev small{color:var(--muted);font-size:12px}',
	'.ins-dev .sp{flex:1}',
	'@media(max-width:1100px){.ins-kpis{grid-template-columns:repeat(2,minmax(0,1fr))}}',
	'@media(max-width:900px){.ins-top,.ins-grid{grid-template-columns:1fr}.ins-hide-m{display:none}.ins-search{flex:1 1 100%}.ins-tbl td,.ins-tbl th{padding:6px 3px;font-size:12px}.ins-card{padding:12px}.ins-stack{gap:0}}'
].join('\n');

function bytes(n) {
	n = n || 0;
	if (n < 1024) return n + ' B';
	if (n < 1048576) return (n / 1024).toFixed(0) + ' KiB';
	if (n < 1073741824) return (n / 1048576).toFixed(n < 10485760 ? 1 : 0) + ' MiB';
	return (n / 1073741824).toFixed(n < 10737418240 ? 2 : 1) + ' GiB';
}

function rate(Bps) {
	var b = (Bps || 0) * 8;
	if (b < 1000) return '0';
	if (b < 1e6) return (b / 1e3).toFixed(0) + ' kbit/s';
	return (b / 1e6).toFixed(b < 1e7 ? 1 : 0) + ' Mbit/s';
}

var appLabel = dpi.appLabel, cat = dpi.cat;
var ACTIVE = 125;    /* B/s: below this a device counts as idle */
var SHOW = 12;       /* rows per table before 'Show all' */

function avatar(text, color, live) {
	return E('div', { 'class': 'ins-av' + (live ? ' live' : ''), 'style': 'background:' + color },
		[ (text || '?').replace(/[^A-Za-z0-9]/g, '').charAt(0).toUpperCase() || '?' ]);
}

function clock(t) {
	return new Date(t * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function donut(parts, total, label) {
	var R = 58, C = 2 * Math.PI * R, off = 0, ns = 'http://www.w3.org/2000/svg';
	var s = document.createElementNS(ns, 'svg');
	s.setAttribute('width', 150); s.setAttribute('height', 150); s.setAttribute('viewBox', '0 0 150 150');
	var bg = document.createElementNS(ns, 'circle');
	bg.setAttribute('cx', 75); bg.setAttribute('cy', 75); bg.setAttribute('r', R);
	bg.setAttribute('fill', 'none'); bg.setAttribute('stroke', 'var(--u-surface-2,#eef1f5)'); bg.setAttribute('stroke-width', 18);
	s.appendChild(bg);
	parts.forEach(function(p) {
		if (!total || !p.v) return;
		var len = C * p.v / total, c = document.createElementNS(ns, 'circle');
		c.setAttribute('cx', 75); c.setAttribute('cy', 75); c.setAttribute('r', R);
		c.setAttribute('fill', 'none'); c.setAttribute('stroke', p.color); c.setAttribute('stroke-width', 18);
		c.setAttribute('stroke-dasharray', Math.max(0, len - 2) + ' ' + C);
		c.setAttribute('stroke-dashoffset', -off);
		c.setAttribute('transform', 'rotate(-90 75 75)');
		if (p.dim) c.setAttribute('opacity', '.3');
		var t = document.createElementNS(ns, 'title'); t.textContent = p.name + ': ' + bytes(p.v);
		c.appendChild(t);
		s.appendChild(c);
		off += len;
	});
	var t1 = document.createElementNS(ns, 'text');
	t1.setAttribute('x', 75); t1.setAttribute('y', 76); t1.setAttribute('text-anchor', 'middle'); t1.setAttribute('class', 'ins-total');
	t1.textContent = bytes(total).replace(/\.\d+ /, ' ');
	var t2 = document.createElementNS(ns, 'text');
	t2.setAttribute('x', 75); t2.setAttribute('y', 95); t2.setAttribute('text-anchor', 'middle'); t2.setAttribute('class', 'ins-sub');
	t2.textContent = label;
	s.appendChild(t1); s.appendChild(t2);
	return s;
}

return view.extend({
	load: function() {
		return Promise.all([ L.resolveDefault(callDpi(), {}), L.resolveDefault(callHosts(), {}), L.resolveDefault(callLive(), {}) ]);
	},

	host: function(mac) {
		var h = this.hosts[mac] || {};
		var ip = (h.ipaddrs || [])[0] || (this.st.clients[mac] || {}).ip || ((this.live.clients || {})[mac] || {}).ip;
		var name = h.name ? h.name.replace(/\.lan$/, '') : null;
		return { name: name || ip || mac, ip: ip || '', sub: name ? (ip || mac) : mac };
	},

	liveOf: function(mac) {
		var c = (this.live.clients || {})[mac];
		return c && (c.down + c.up) > ACTIVE ? c : null;
	},

	rangeLabel: function() {
		return { today: _('today'), yesterday: _('yesterday'), week: _('7 days') }[this.range];
	},

	/* {mac: {app: [down, up]}} merged over the chosen days */
	usage: function() {
		var days = Object.keys(this.st.days || {}).sort(), out = {};
		var d = new Date(), pad = function(n) { return (n < 10 ? '0' : '') + n; };
		var key = function(t) { return t.getFullYear() + '-' + pad(t.getMonth() + 1) + '-' + pad(t.getDate()); };
		if (this.range == 'today') days = days.filter(function(x) { return x == key(d); });
		else if (this.range == 'yesterday') { d.setDate(d.getDate() - 1); days = days.filter(function(x) { return x == key(d); }); }
		days.forEach(L.bind(function(day) {
			var dm = this.st.days[day];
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

	matches: function(mac, app) {
		var q = this.query;
		if (!q) return true;
		var h = this.host(mac);
		return (h.name + ' ' + h.ip + ' ' + mac + ' ' + appLabel(app)).toLowerCase().indexOf(q) >= 0;
	},

	paint: function() {
		var self = this, u = this.usage(), meta = this.st.meta || {};
		var apps = {}, clients = {}, cats = {}, total = 0, tdown = 0, tup = 0;
		var catName = function(app) { return cat(meta[app] || 'unclassified')[0]; };

		Object.keys(u).forEach(function(mac) {
			Object.keys(u[mac]).forEach(function(app) {
				if (!self.matches(mac, app)) return;
				var v = u[mac][app], t = v[0] + v[1], cn = catName(app);
				var af = !self.selApp || self.selApp == app, mf = !self.selMac || self.selMac == mac;
				var kf = !self.selCat || self.selCat == cn;
				if (af && kf) {
					var c = clients[mac] = clients[mac] || { mac: mac, down: 0, up: 0, apps: {} };
					c.down += v[0]; c.up += v[1]; c.apps[app] = (c.apps[app] || 0) + t;
				}
				if (mf && kf) {
					var a = apps[app] = apps[app] || { app: app, down: 0, up: 0, users: {} };
					a.down += v[0]; a.up += v[1]; a.users[mac] = 1;
				}
				if (af && mf) {
					cats[cn] = cats[cn] || { name: cn, color: cat(meta[app] || 'unclassified')[1], v: 0 };
					cats[cn].v += t;
					if (kf) { total += t; tdown += v[0]; tup += v[1]; }
				}
			});
		});

		this.paintChips();
		this.paintKpis(clients, apps, total, tdown, tup);
		this.paintDevice();

		/* categories donut; the selected one stays bright */
		var merged = Object.keys(cats).map(function(k) { return cats[k]; }).sort(function(a, b) { return b.v - a.v; });
		var all = merged.reduce(function(s, p) { return s + p.v; }, 0);
		merged.forEach(function(p) { p.dim = self.selCat && self.selCat != p.name; });
		this.catBox.replaceChildren(all ? E('div', { 'class': 'ins-donut' }, [
			donut(merged, all, this.rangeLabel()),
			E('div', { 'class': 'ins-legend' }, merged.slice(0, 10).map(function(p) {
				return E('div', {
					'class': (self.selCat == p.name ? 'sel' : '') + (p.dim ? ' dim' : ''),
					'title': bytes(p.v),
					'click': function() { self.selCat = self.selCat == p.name ? null : p.name; self.paint(); }
				}, [ E('i', { 'style': 'background:' + p.color }), E('span', [ p.name ]),
					E('b', [ (100 * p.v / all).toFixed(p.v / all < 0.1 ? 1 : 0) + '%' ]) ]);
			}))
		]) : E('div', { 'class': 'ins-empty' }, [ _('No traffic recorded for this period.') ]));

		this.paintChart();
		this.paintApps(apps, meta);
		this.paintDevices(clients);
	},

	paintChips: function() {
		var self = this, chips = [];
		var chip = function(text, clear) {
			return E('span', { 'class': 'ins-chip' }, [ text, E('button', { 'title': _('Remove filter'), 'click': function() { clear(); self.paint(); } }, [ '×' ]) ]);
		};
		if (this.selMac) chips.push(chip(this.host(this.selMac).name, function() { self.selMac = null; }));
		if (this.selApp) chips.push(chip(appLabel(this.selApp), function() { self.selApp = null; }));
		if (this.selCat) chips.push(chip(this.selCat, function() { self.selCat = null; }));
		this.chipBox.replaceChildren.apply(this.chipBox, chips);
	},

	paintKpis: function(clients, apps, total, tdown, tup) {
		var self = this, lc = this.live.clients || {}, nowD = 0, nowU = 0, active = 0, busiest = null;
		Object.keys(lc).forEach(function(m) {
			if (self.selMac && self.selMac != m) return;
			var c = lc[m], t = (c.down || 0) + (c.up || 0);
			nowD += c.down || 0; nowU += c.up || 0;
			if (t > ACTIVE) { active++; if (!busiest || t > busiest.t) busiest = { m: m, t: t, app: c.app }; }
		});
		var topApp = Object.keys(apps).sort(function(a, b) { return (apps[b].down + apps[b].up) - (apps[a].down + apps[a].up); })[0];
		var nDev = Object.keys(clients).length;
		var kpi = function(label, value, sub) { return E('div', { 'class': 'ins-kpi' }, [ E('small', [ label ]), E('b', [ value ]), E('span', [ sub || ' ' ]) ]); };
		this.kpiBox.replaceChildren(
			kpi(_('Traffic') + ' · ' + this.rangeLabel(), bytes(total), '↓ ' + bytes(tdown) + '  ↑ ' + bytes(tup)),
			kpi(_('Speed now'), '↓ ' + rate(nowD), '↑ ' + rate(nowU)),
			kpi(_('Active devices'), active + ' / ' + nDev,
				busiest ? _('Busiest: %s').format(this.host(busiest.m).name + (busiest.app ? ' · ' + appLabel(busiest.app) : '')) : _('nobody is using the internet now')),
			kpi(_('Top application'), topApp ? appLabel(topApp) : '–',
				topApp ? bytes(apps[topApp].down + apps[topApp].up) + ' · ' + cat(this.st.meta[topApp])[0] : '')
		);
	},

	/* header of the selected device: who it is, what it does now */
	paintDevice: function() {
		if (!this.selMac) { this.devHead.replaceChildren(); this.devHead.style.display = 'none'; return; }
		var h = this.host(this.selMac), l = this.liveOf(this.selMac), lc = (this.live.clients || {})[this.selMac] || {};
		this.devHead.style.display = '';
		this.devHead.replaceChildren(
			avatar(h.name, '#1d6fd1', !!l),
			E('div', [ E('h4', [ h.name ]), E('small', [ [ h.ip, this.selMac ].filter(Boolean).join(' · ') ]) ]),
			E('div', [ E('small', [ _('Now') ]), E('div', { 'class': l ? 'ins-now' : 'm' }, [ l ? '↓ ' + rate(l.down) + '  ↑ ' + rate(l.up) + (l.app ? ' · ' + appLabel(l.app) : '') : _('idle') ]) ]),
			E('div', [ E('small', [ _('Today') ]), E('div', [ lc.today ? '↓ ' + bytes(lc.today[0]) + '  ↑ ' + bytes(lc.today[1]) : '–' ]) ]),
			E('div', { 'class': 'sp' }),
			E('a', { 'class': 'btn cbi-button', 'href': L.url('admin/network/home') }, [ _('Rename / block…') ])
		);
	},

	/* 24 h, whole network, by category, in 15-minute columns */
	paintChart: function() {
		var self = this, series = this.st.series || {}, step = 900, n = 96;
		var now = Math.floor(Date.now() / 1000 / step) * step, cols = [], max = 0;
		var colorOf = {};
		Object.keys(dpi.CAT).forEach(function(k) { colorOf[dpi.CAT[k][0]] = dpi.CAT[k][1]; });
		for (var i = n - 1; i >= 0; i--) {
			var t0 = now - i * step, col = {};
			for (var b = t0; b < t0 + step; b += 300) {
				var v = series[String(b)] || {};
				Object.keys(v).forEach(function(k) {
					var nm = cat(k)[0];
					if (self.selCat && self.selCat != nm) return;
					col[nm] = (col[nm] || 0) + v[k];
				});
			}
			var sum = Object.keys(col).reduce(function(s, k) { return s + col[k]; }, 0);
			max = Math.max(max, sum);
			cols.push({ t: t0, v: col, sum: sum });
		}
		if (!max) { this.timeBox.replaceChildren(E('div', { 'class': 'ins-empty' }, [ _('No traffic in the last 24 hours.') ])); return; }
		/* round the scale up to a readable number */
		var unit = Math.pow(1024, Math.max(0, Math.floor(Math.log(max) / Math.log(1024))));
		var top = [ 1, 2, 3, 4, 5, 6, 8, 10, 15, 20, 25, 30, 40, 50, 60, 80, 100, 150, 200, 250, 300, 400, 500, 600, 800, 1000, 1024 ]
			.filter(function(x) { return x * unit >= max; })[0] * unit;

		var tip = E('div', { 'class': 'ins-tip', 'style': 'display:none' });
		var stack = E('div', { 'class': 'ins-stack' }, cols.map(function(c) {
			var order = Object.keys(c.v).sort(function(a, b) { return c.v[b] - c.v[a]; });
			return E('div', {
				'mouseenter': function(ev) {
					tip.replaceChildren.apply(tip, [ E('b', [ clock(c.t) + '–' + clock(c.t + step) + ' · ' + bytes(c.sum) ]) ].concat(
						order.slice(0, 5).map(function(k) { return E('div', [ E('i', { 'style': 'background:' + (colorOf[k] || '#9aa5b1') }), E('span', [ k ]), bytes(c.v[k]) ]); })));
					tip.style.display = '';
					var box = stack.getBoundingClientRect(), r = ev.currentTarget.getBoundingClientRect();
					var x = r.left - box.left + r.width / 2;
					tip.style.left = Math.min(Math.max(0, x - 80), box.width - 170) + 'px';
					tip.style.top = '4px';
				},
				'mouseleave': function() { tip.style.display = 'none'; }
			}, order.slice().reverse().map(function(k) {
				return E('i', { 'style': 'height:' + (100 * c.v[k] / top) + '%;background:' + (colorOf[k] || '#9aa5b1') });
			}));
		}));
		stack.appendChild(tip);
		var ticks = [ 0, 24, 48, 72, 95 ].map(function(i) { return E('span', [ i == 95 ? _('now') : clock(cols[i].t) ]); });
		this.timeBox.replaceChildren(E('div', { 'class': 'ins-chart' }, [
			E('div', { 'class': 'ins-yax' }, [ E('span', [ bytes(top).replace(/\.0+ /, ' ') ]), E('span', [ bytes(top / 2).replace(/\.0+ /, ' ') ]), E('span', [ '0' ]) ]),
			stack,
			E('div', { 'class': 'ins-axis' }, ticks)
		]));
	},

	paintApps: function(apps, meta) {
		var self = this;
		var al = Object.keys(apps).map(function(k) { return apps[k]; })
			.sort(function(a, b) { return (b.down + b.up) - (a.down + a.up); });
		var amax = al.length ? al[0].down + al[0].up : 1;
		var shown = this.allApps ? al.slice(0, 200) : al.slice(0, SHOW);
		var live = {};
		Object.keys(this.live.clients || {}).forEach(function(m) {
			var c = self.live.clients[m];
			if (c.app && (c.down + c.up) > ACTIVE && (!self.selMac || self.selMac == m)) live[c.app] = (live[c.app] || 0) + c.down + c.up;
		});
		this.appBox.replaceChildren(al.length ? E('div', [ E('table', { 'class': 'ins-tbl' }, [
			E('tr', [ E('th', [ _('Application or site') ]), E('th', { 'class': 'r ins-hide-m' }, [ _('Devices') ]),
				E('th', { 'class': 'r' }, [ '↓' ]), E('th', { 'class': 'r' }, [ '↑' ]) ])
		].concat(shown.map(function(a) {
			var c = cat(meta[a.app]), t = a.down + a.up, now = live[a.app];
			return E('tr', { 'class': 'click' + (self.selApp == a.app ? ' sel' : ''), 'click': function() {
				self.selApp = self.selApp == a.app ? null : a.app; self.paint();
			} }, [
				E('td', [ E('div', { 'class': 'ins-name' }, [ avatar(appLabel(a.app), c[1], !!now), E('div', [
					E('span', [ appLabel(a.app) ]),
					E('small', [ (dpi.isSite && dpi.isSite(a.app) ? _('site') + ' · ' : '') + c[0] + (now ? ' · ' : '') ].concat(now ? [ E('span', { 'class': 'ins-now', 'style': 'display:inline' }, [ rate(now) + ' ' + _('now') ]) ] : [])),
					E('div', { 'class': 'ins-meter' }, [ E('i', { 'style': 'width:' + (100 * t / amax) + '%;background:' + c[1] }) ]) ]) ]) ]),
				E('td', { 'class': 'r m ins-hide-m' }, [ String(Object.keys(a.users).length) ]),
				E('td', { 'class': 'r' }, [ bytes(a.down) ]),
				E('td', { 'class': 'r m' }, [ bytes(a.up) ])
			]);
		}))), al.length > SHOW ? E('button', { 'class': 'ins-more', 'click': function() { self.allApps = !self.allApps; self.paint(); } },
			[ this.allApps ? _('Show fewer') : _('Show all %d').format(al.length) ]) : '' ])
			: E('div', { 'class': 'ins-empty' }, [ _('Nothing matches.') ]));
	},

	paintDevices: function(clients) {
		var self = this;
		var cl = Object.keys(clients).map(function(k) { var c = clients[k]; c.live = self.liveOf(k); return c; })
			.sort(function(a, b) {
				var la = a.live ? a.live.down + a.live.up : 0, lb = b.live ? b.live.down + b.live.up : 0;
				return self.sortNow && (la || lb) ? lb - la : (b.down + b.up) - (a.down + a.up);
			});
		var cmax = Math.max.apply(null, cl.map(function(c) { return c.down + c.up; }).concat([ 1 ]));
		var shown = this.allDevs ? cl : cl.slice(0, SHOW);
		var head = function(text, key, cls) {
			return E('th', { 'class': cls, 'style': 'cursor:pointer', 'title': _('Sort'), 'click': function() { self.sortNow = key; self.paint(); } },
				[ text + ((!!self.sortNow) == key ? ' ▾' : '') ]);
		};
		this.devBox.replaceChildren(cl.length ? E('div', [ E('table', { 'class': 'ins-tbl' }, [
			E('tr', [ E('th', [ _('Device') ]), head(_('Now'), true, 'r ins-hide-m'), head('↓', false, 'r'), E('th', { 'class': 'r' }, [ '↑' ]) ])
		].concat(shown.map(function(c) {
			var h = self.host(c.mac), t = c.down + c.up;
			var top = Object.keys(c.apps).sort(function(a, b) { return c.apps[b] - c.apps[a]; })[0];
			var what = c.live && c.live.app ? c.live.app : top;
			return E('tr', { 'class': 'click' + (self.selMac == c.mac ? ' sel' : ''), 'click': function() {
				self.selMac = self.selMac == c.mac ? null : c.mac; self.paint();
			} }, [
				E('td', [ E('div', { 'class': 'ins-name' }, [ avatar(h.name, '#1d6fd1', !!c.live), E('div', [
					E('span', [ h.name ]),
					E('small', [ h.ip + (what ? ' · ' + appLabel(what) : '') ]),
					E('div', { 'class': 'ins-meter' }, [ E('i', { 'style': 'width:' + (100 * t / cmax) + '%;background:#1d6fd1' }) ]) ]) ]) ]),
				E('td', { 'class': 'r ins-hide-m ' + (c.live ? 'ins-now' : 'm') }, [ c.live ? rate(c.live.down + c.live.up) : '–' ]),
				E('td', { 'class': 'r' }, [ bytes(c.down) ]),
				E('td', { 'class': 'r m' }, [ bytes(c.up) ])
			]);
		}))), cl.length > SHOW ? E('button', { 'class': 'ins-more', 'click': function() { self.allDevs = !self.allDevs; self.paint(); } },
			[ this.allDevs ? _('Show fewer') : _('Show all %d').format(cl.length) ]) : '' ])
			: E('div', { 'class': 'ins-empty' }, [ _('Nothing matches.') ]));
	},

	render: function(data) {
		var self = this, d = data[0] || {};
		this.hosts = {};
		Object.keys(data[1] || {}).forEach(function(m) { self.hosts[m.toUpperCase()] = data[1][m]; });
		this.st = d.state || { days: {}, series: {}, meta: {}, clients: {} };
		this.live = (data[2] || {}).live || {};
		this.range = 'today';
		this.query = '';
		this.sortNow = false;

		this.chipBox = E('span', { 'style': 'display:inline-flex;gap:6px;flex-wrap:wrap' });
		this.kpiBox = E('div', { 'class': 'ins-kpis' });
		this.devHead = E('div', { 'class': 'ins-card ins-dev', 'style': 'display:none' });
		this.catBox = E('div');
		this.timeBox = E('div');
		this.appBox = E('div');
		this.devBox = E('div');

		var seg = E('div', { 'class': 'ins-seg' }, [ [ 'today', _('Today') ], [ 'yesterday', _('Yesterday') ], [ 'week', _('7 days') ] ].map(function(r) {
			return E('button', { 'class': r[0] == self.range ? 'on' : '', 'click': function(ev) {
				self.range = r[0];
				Array.prototype.forEach.call(seg.children, function(b) { b.classList.toggle('on', b === ev.target); });
				self.paint();
			} }, [ r[1] ]);
		}));
		var search = E('input', { 'type': 'search', 'class': 'ins-search', 'placeholder': _('Find a device, site or app'), 'input': function(ev) {
			self.query = ev.target.value.trim().toLowerCase(); self.paint();
		} });

		poll.add(function() {
			if (document.hidden) return;
			return Promise.all([ L.resolveDefault(callDpi(), null), L.resolveDefault(callLive(), null) ]).then(function(r) {
				if (r[0] && r[0].state) self.st = r[0].state;
				if (r[1] && r[1].live) self.live = r[1].live;
				self.paint();
			});
		}, 15);

		var node = E('div', { 'class': 'ins' }, [
			E('style', [ CSS ]),
			E('h2', [ _('Traffic insights') ]),
			d.netifyd ? '' : E('div', { 'class': 'alert-message warning' }, [ _('The Netify Agent (netifyd) is not running: no new data is recorded.') ]),
			E('div', { 'class': 'ins-bar' }, [ seg, search, this.chipBox ]),
			this.kpiBox,
			this.devHead,
			E('div', { 'class': 'ins-top' }, [
				E('div', { 'class': 'ins-card' }, [ E('h3', [ _('Categories'), E('small', [ _('click to filter') ]) ]), this.catBox ]),
				E('div', { 'class': 'ins-card' }, [ E('h3', [ _('Last 24 hours'), E('small', [ _('whole network, per 15 min') ]) ]), this.timeBox ])
			]),
			E('div', { 'class': 'ins-grid' }, [
				E('div', { 'class': 'ins-card' }, [ E('h3', [ _('Applications and sites'), E('small', [ _('click to see who uses it') ]) ]), this.appBox ]),
				E('div', { 'class': 'ins-card' }, [ E('h3', [ _('Devices'), E('small', [ _('click to see its applications') ]) ]), this.devBox ])
			]),
			E('p', { 'class': 'cbi-section-descr', 'style': 'margin-top:10px' }, [
				_('Applications are recognised on the router by the Netify Agent (nDPI); nothing is sent to the internet. Encrypted traffic without a known application is listed by the site name it asked for (for example ozon.ru), or as Web (HTTPS) / QUIC when there is none. Big downloads go through the hardware NAT, past the agent: their bytes are read from its counters every 15 s, so a download shorter than that may be missed. A green dot means the device or application is using the internet now.') ])
		]);
		this.paint();
		return node;
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
