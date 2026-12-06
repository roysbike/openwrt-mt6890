'use strict';
'require view';
'require poll';
'require rpc';

/*
 * Internet > Traffic: Grafana-style panels on uPlot (bundled, MIT).
 * Live uplink rate (2 s), vnStat history of the 5G WAN (5 min / hour /
 * day / month), nlbwmon totals per device and per application.
 * NOT IN STOCK (original work).
 */

var callRates = rpc.declare({ object: 'luci.mt6890', method: 'rates', expect: { '': {} } });
var callTraffic = rpc.declare({ object: 'luci.mt6890', method: 'traffic', expect: { '': {} } });
var callHosts = rpc.declare({ object: 'luci-rpc', method: 'getHostHints', expect: { '': {} } });

var RX = '#73bf69', TX = '#5794f2', LIVE_POINTS = 150;

var CSS = [
	'.gf{--bg:#111217;--panel:#181b1f;--line:#2c3235;--text:#ccccdc;--muted:#8e8e9e;color:var(--text);background:var(--bg);border-radius:8px;padding:12px;margin:0 -6px}',
	'.gf-row{display:grid;gap:10px;margin-bottom:10px}',
	'.gf-stats{grid-template-columns:repeat(auto-fit,minmax(160px,1fr))}',
	'.gf-two{grid-template-columns:repeat(auto-fit,minmax(380px,1fr))}',
	'.gf-p{background:var(--panel);border:1px solid var(--line);border-radius:4px;padding:8px 10px 10px;min-width:0}',
	'.gf-h{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:13px;font-weight:500;color:var(--text);margin:0 0 6px}',
	'.gf-h small{color:var(--muted);font-weight:400}',
	'.gf-stat .v{font-size:26px;font-weight:500;line-height:1.25;white-space:nowrap}',
	'.gf-stat .s{color:var(--muted);font-size:12px;margin-top:2px}',
	'.gf-rx{color:' + RX + '}.gf-tx{color:' + TX + '}',
	'.gf-btns{display:flex;gap:2px;flex-wrap:wrap}',
	'.gf-btns button{background:#22252b;border:1px solid var(--line);color:var(--text);font-size:12px;padding:2px 9px;border-radius:2px;cursor:pointer;line-height:20px}',
	'.gf-btns button.on{background:#3d71d9;border-color:#3d71d9;color:#fff}',
	'.gf-chart{width:100%;min-height:220px}',
	'.gf .uplot{font-family:inherit}.gf .u-legend{color:var(--text);font-size:12px}.gf .u-legend .u-marker{border-radius:2px}',
	'.gf-tbl{width:100%;border-collapse:collapse;font-size:12.5px}',
	'.gf-tbl td{padding:4px 4px;border-top:1px solid #22252b;vertical-align:middle}',
	'.gf-tbl tr:first-child td{border-top:none}',
	'.gf-tbl .n{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:180px}',
	'.gf-tbl .b{width:45%}.gf-tbl .num{text-align:right;white-space:nowrap;color:var(--muted)}',
	'.gf-bar{display:flex;height:8px;border-radius:2px;overflow:hidden;background:#22252b}',
	'.gf-bar i{display:block;height:100%}',
	'.gf-empty{color:var(--muted);font-size:12.5px;padding:18px 0;text-align:center}',
	'@media(max-width:820px){.gf{margin:0 -8px;padding:8px}.gf-two{grid-template-columns:1fr}.gf-stat .v{font-size:21px}.gf-tbl .n{max-width:120px}}'
].join('\n');

function bytes(n) {
	return n == null ? '-' : '%1024.2mB'.format(n);
}

function rate(bps) {
	if (bps == null || isNaN(bps)) return '-';
	if (bps >= 1e9) return (bps / 1e9).toFixed(2) + ' Gbit/s';
	if (bps >= 1e6) return (bps / 1e6).toFixed(1) + ' Mbit/s';
	return (bps / 1e3).toFixed(0) + ' kbit/s';
}

function loadScript(src) {
	if (window.uPlot) return Promise.resolve();
	return new Promise(function(resolve, reject) {
		var css = document.createElement('link');
		css.rel = 'stylesheet';
		css.href = L.resource('uplot/uPlot.min.css');
		document.head.appendChild(css);
		var s = document.createElement('script');
		s.src = src;
		s.onload = resolve;
		s.onerror = reject;
		document.head.appendChild(s);
	});
}

/* vnStat entry -> unix seconds (local time of the router as given) */
function ts(e) {
	if (e.timestamp) return e.timestamp;
	var d = e.date || {}, t = e.time || {};
	return new Date(d.year, (d.month || 1) - 1, d.day || 1, t.hour || 0, t.minute || 0).getTime() / 1000;
}

var RANGES = {
	'24h': { key: 'fiveminute', step: 300, span: 86400, label: _('24 hours'), unit: 'rate', sub: _('5-minute average') },
	'4d': { key: 'hour', step: 3600, span: 4 * 86400, label: _('4 days'), unit: 'bytes', sub: _('per hour') },
	'30d': { key: 'day', step: 86400, span: 31 * 86400, label: _('30 days'), unit: 'bytes', sub: _('per day') },
	'12m': { key: 'month', step: 0, span: 0, label: _('12 months'), unit: 'bytes', sub: _('per month') }
};

function axisColor(u) {
	return { stroke: '#8e8e9e', grid: { stroke: '#2c3235', width: 1 }, ticks: { stroke: '#2c3235', width: 1 }, font: '11px sans-serif' };
}

return view.extend({
	load: function() {
		return Promise.all([
			loadScript(L.resource('uplot/uPlot.iife.min.js')),
			L.resolveDefault(callTraffic(), {}),
			L.resolveDefault(callHosts(), {})
		]);
	},

	/* ---- stat panels ---------------------------------------------- */
	stat: function(title, cls) {
		var v = E('div', { 'class': 'v ' + (cls || '') }, [ '-' ]), s = E('div', { 'class': 's' }, [ '' ]);
		return { node: E('div', { 'class': 'gf-p gf-stat' }, [ E('div', { 'class': 'gf-h' }, [ title ]), v, s ]), v: v, s: s };
	},

	paintTotals: function(vn) {
		var t = vn && vn.traffic, day = t && (t.day || []).slice(-1)[0], mon = t && (t.month || []).slice(-1)[0];
		var today = new Date();
		if (day && ts(day) * 1000 > today.getTime() - 86400000) {
			this.sToday.v.textContent = bytes(day.rx + day.tx);
			this.sToday.s.textContent = '↓ ' + bytes(day.rx) + '  ↑ ' + bytes(day.tx);
		}
		if (mon) {
			var dim = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate();
			var frac = (today.getDate() - 1 + today.getHours() / 24) / dim;
			this.sMonth.v.textContent = bytes(mon.rx + mon.tx);
			this.sMonth.s.textContent = frac > 0.03 ? _('estimate %s').format(bytes((mon.rx + mon.tx) / frac)) : '↓ ' + bytes(mon.rx) + '  ↑ ' + bytes(mon.tx);
		}
	},

	/* ---- live chart ------------------------------------------------ */
	livePush: function(r) {
		var p = this.lastRate;
		this.lastRate = r;
		if (!p || !r.t || r.t <= p.t || r.dev != p.dev) return;
		var dt = r.t - p.t;
		var rx = Math.max(0, (r.rx - p.rx + (r.eth_rx - p.eth_rx)) * 8 / dt);
		var tx = Math.max(0, (r.tx - p.tx + (r.eth_tx - p.eth_tx)) * 8 / dt);
		var d = this.live;
		d[0].push(r.t); d[1].push(rx / 1e6); d[2].push(tx / 1e6);
		if (d[0].length > LIVE_POINTS) { d[0].shift(); d[1].shift(); d[2].shift(); }
		this.sDown.v.textContent = rate(rx);
		this.sUp.v.textContent = rate(tx);
		var mx = d[1].reduce(function(a, b) { return Math.max(a, b); }, 0), mt = d[2].reduce(function(a, b) { return Math.max(a, b); }, 0);
		this.sDown.s.textContent = _('peak %s (5 min)').format(rate(mx * 1e6));
		this.sUp.s.textContent = _('peak %s (5 min)').format(rate(mt * 1e6));
		if (this.liveChart) this.liveChart.setData(d);
	},

	makeLive: function(el) {
		var w = el.clientWidth || 600;
		this.liveChart = new uPlot({
			width: w, height: 220,
			cursor: { points: { size: 6 } },
			legend: { live: true },
			scales: { x: { time: true }, y: { range: function(u, mn, mx) { return [ 0, Math.max(1, mx * 1.15) ]; } } },
			axes: [ axisColor(), Object.assign(axisColor(), { size: 60, values: function(u, v) { return v.map(function(x) { return x + ' Mb'; }); } }) ],
			series: [
				{},
				{ label: _('Download'), stroke: RX, width: 1.5, fill: 'rgba(115,191,105,0.18)', value: function(u, v) { return v == null ? '-' : rate(v * 1e6); } },
				{ label: _('Upload'), stroke: TX, width: 1.5, fill: 'rgba(87,148,242,0.18)', value: function(u, v) { return v == null ? '-' : rate(v * 1e6); } }
			]
		}, this.live, el);
	},

	/* ---- history chart --------------------------------------------- */
	historyData: function(range) {
		var R = RANGES[range], t = this.vn && this.vn.traffic, rows = (t && t[R.key]) || [];
		var now = Date.now() / 1000;
		if (R.span) rows = rows.filter(function(e) { return ts(e) > now - R.span; });
		else rows = rows.slice(-12);
		rows = rows.slice().sort(function(a, b) { return ts(a) - ts(b); });
		var x = [], rx = [], tx = [];
		rows.forEach(function(e) {
			x.push(ts(e));
			if (R.unit == 'rate') { rx.push(e.rx * 8 / R.step / 1e6); tx.push(e.tx * 8 / R.step / 1e6); }
			else { rx.push(e.rx); tx.push(e.tx); }
		});
		return [ x, rx, tx ];
	},

	makeHistory: function() {
		var R = RANGES[this.range], el = this.histEl, data = this.historyData(this.range);
		if (this.histChart) { this.histChart.destroy(); this.histChart = null; }
		el.replaceChildren();
		this.histSub.textContent = R.sub;
		if (!data[0].length) {
			el.appendChild(E('div', { 'class': 'gf-empty' }, [ _('No data for this range yet: vnStat fills it as time goes by.') ]));
			return;
		}
		var isRate = R.unit == 'rate', bars = uPlot.paths && uPlot.paths.bars ? uPlot.paths.bars({ size: [ 0.7, 60 ], gap: 1 }) : null;
		var fmt = function(v) { return v == null ? '-' : (isRate ? rate(v * 1e6) : bytes(v)); };
		var month = this.range == '12m';
		this.histChart = new uPlot({
			width: el.clientWidth || 600, height: 240,
			legend: { live: true },
			cursor: { points: { size: 6 } },
			scales: { x: { time: true }, y: { range: function(u, mn, mx) { return [ 0, Math.max(isRate ? 1 : 1048576, mx * 1.12) ]; } } },
			axes: [
				Object.assign(axisColor(), month ? { values: function(u, v) { return v.map(function(s) { var d = new Date(s * 1000); return d.toLocaleString(undefined, { month: 'short', year: '2-digit' }); }); } } : {}),
				Object.assign(axisColor(), { size: 66, values: function(u, v) { return v.map(function(x) { return isRate ? x + ' Mb' : '%1024.0mB'.format(x); }); } })
			],
			series: [
				month ? { value: function(u, v) { return v == null ? '-' : new Date(v * 1000).toLocaleString(undefined, { month: 'long', year: 'numeric' }); } } : {},
				{ label: _('Download'), stroke: RX, width: isRate ? 1.5 : 1, fill: isRate ? 'rgba(115,191,105,0.18)' : 'rgba(115,191,105,0.75)', paths: isRate ? undefined : bars, points: { show: false }, value: function(u, v) { return fmt(v); } },
				{ label: _('Upload'), stroke: TX, width: isRate ? 1.5 : 1, fill: isRate ? 'rgba(87,148,242,0.18)' : 'rgba(87,148,242,0.75)', paths: isRate ? undefined : bars, points: { show: false }, value: function(u, v) { return fmt(v); } }
			]
		}, data, el);
	},

	/* ---- top tables ------------------------------------------------ */
	topTable: function(json, labelOf, limit) {
		if (!json || !json.data || !json.data.length)
			return E('div', { 'class': 'gf-empty' }, [ _('No data yet (nlbwmon).') ]);
		var cols = json.columns, iRx = cols.indexOf('rx_bytes'), iTx = cols.indexOf('tx_bytes');
		var rows = json.data.map(function(r) { return { r: r, rx: r[iRx] || 0, tx: r[iTx] || 0 }; })
			.filter(function(x) { return x.rx + x.tx > 0; })
			.sort(function(a, b) { return (b.rx + b.tx) - (a.rx + a.tx); });
		var merged = {}, out = [];
		rows.forEach(function(x) {
			var name = labelOf(x.r, cols);
			if (!name) return;
			if (!merged[name]) { merged[name] = { name: name, rx: 0, tx: 0 }; out.push(merged[name]); }
			merged[name].rx += x.rx; merged[name].tx += x.tx;
		});
		out = out.slice(0, limit);
		var max = out.reduce(function(m, x) { return Math.max(m, x.rx + x.tx); }, 1);
		return E('table', { 'class': 'gf-tbl' }, out.map(function(x) {
			return E('tr', [
				E('td', { 'class': 'n', 'title': x.name }, [ x.name ]),
				E('td', { 'class': 'b' }, [ E('div', { 'class': 'gf-bar', 'style': 'width:' + Math.max(2, 100 * (x.rx + x.tx) / max) + '%' }, [
					E('i', { 'style': 'background:' + RX + ';width:' + (100 * x.rx / (x.rx + x.tx || 1)) + '%' }),
					E('i', { 'style': 'background:' + TX + ';width:' + (100 * x.tx / (x.rx + x.tx || 1)) + '%' })
				]) ]),
				E('td', { 'class': 'num' }, [ '↓ ' + bytes(x.rx) ]),
				E('td', { 'class': 'num' }, [ '↑ ' + bytes(x.tx) ])
			]);
		}));
	},

	paintTop: function(d) {
		var hosts = this.hosts || {};
		var byMac = {};
		Object.keys(hosts).forEach(function(m) { byMac[m.toLowerCase()] = hosts[m]; });
		this.devBox.replaceChildren(this.topTable(d.hosts, function(r, cols) {
			var mac = String(r[cols.indexOf('mac')] || '').toLowerCase();
			if (!mac || mac == '00:00:00:00:00:00') return _('router itself');
			var h = byMac[mac] || {};
			return h.name ? h.name.replace(/\.lan$/, '') : ((h.ipaddrs || [])[0] || mac.toUpperCase());
		}, 12));
		this.appBox.replaceChildren(this.topTable(d.apps, function(r, cols) {
			var l7 = r[cols.indexOf('layer7')], proto = r[cols.indexOf('proto')], port = r[cols.indexOf('port')];
			return l7 || (port ? proto + ' ' + port : _('other'));
		}, 12));
	},

	refreshHistory: function() {
		var self = this;
		return L.resolveDefault(callTraffic(), null).then(function(d) {
			if (!d) return;
			self.vn = d.vnstat && d.vnstat.interfaces && d.vnstat.interfaces[0];
			self.paintTotals(self.vn);
			self.paintTop(d);
			if (self.histChart) self.histChart.setData(self.historyData(self.range));
			else self.makeHistory();
		});
	},

	render: function(data) {
		var self = this, d = data[1] || {};
		this.hosts = data[2] || {};
		this.vn = d.vnstat && d.vnstat.interfaces && d.vnstat.interfaces[0];
		this.live = [ [], [], [] ];
		this.range = '24h';

		this.sDown = this.stat(_('Download now'), 'gf-rx');
		this.sUp = this.stat(_('Upload now'), 'gf-tx');
		this.sToday = this.stat(_('Today'));
		this.sMonth = this.stat(_('This month'));
		this.paintTotals(this.vn);

		var liveEl = E('div', { 'class': 'gf-chart' });
		this.histEl = E('div', { 'class': 'gf-chart' });
		this.histSub = E('small', [ '' ]);
		this.devBox = E('div');
		this.appBox = E('div');

		var btns = E('div', { 'class': 'gf-btns' }, Object.keys(RANGES).map(function(k) {
			return E('button', { 'class': k == self.range ? 'on' : '', 'click': function(ev) {
				self.range = k;
				Array.prototype.forEach.call(btns.children, function(b) { b.classList.toggle('on', b === ev.target); });
				self.makeHistory();
			} }, [ RANGES[k].label ]);
		}));

		var root = E('div', { 'class': 'gf' }, [
			E('div', { 'class': 'gf-row gf-stats' }, [ this.sDown.node, this.sUp.node, this.sToday.node, this.sMonth.node ]),
			E('div', { 'class': 'gf-row' }, [ E('div', { 'class': 'gf-p' }, [
				E('div', { 'class': 'gf-h' }, [ E('span', [ _('Uplink, live') ]), E('small', [ _('last 5 minutes, every 2 s') ]) ]), liveEl ]) ]),
			E('div', { 'class': 'gf-row' }, [ E('div', { 'class': 'gf-p' }, [
				E('div', { 'class': 'gf-h' }, [ E('span', [ _('5G WAN history'), ' ', this.histSub ]), btns ]), this.histEl ]) ]),
			E('div', { 'class': 'gf-row gf-two' }, [
				E('div', { 'class': 'gf-p' }, [ E('div', { 'class': 'gf-h' }, [ _('Top devices'), E('small', [ _('this period, nlbwmon') ]) ]), this.devBox ]),
				E('div', { 'class': 'gf-p' }, [ E('div', { 'class': 'gf-h' }, [ _('Top applications'), E('small', [ _('this period, nlbwmon') ]) ]), this.appBox ])
			])
		]);
		this.paintTop(d);

		/* charts need the element in the DOM to measure their width */
		requestAnimationFrame(function() {
			self.makeLive(liveEl);
			self.makeHistory();
			var resize = function() {
				if (self.liveChart) self.liveChart.setSize({ width: liveEl.clientWidth, height: 220 });
				if (self.histChart) self.histChart.setSize({ width: self.histEl.clientWidth, height: 240 });
			};
			window.addEventListener('resize', function() { clearTimeout(self.rt); self.rt = setTimeout(resize, 150); });
		});

		poll.add(function() { return L.resolveDefault(callRates(), null).then(function(r) { if (r) self.livePush(r); }); }, 2);
		poll.add(L.bind(this.refreshHistory, this), 60);

		return E([], [
			E('style', [ CSS ]),
			E('h2', [ _('Traffic') ]),
			root
		]);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
