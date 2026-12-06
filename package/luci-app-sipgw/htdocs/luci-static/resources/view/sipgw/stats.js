'use strict';
'require view';
'require poll';
'require uci';
'require view.sipgw.common as common';

/*
 * VoIP > Statistics: how the gateway is doing. Call counts, answer rate (ASR),
 * average talk time (ACD) and missed calls for a period, calls per hour/day,
 * and per trunk: state, round-trip time, calls in/out and their answer rate.
 * Source: the Asterisk call history (cdr-csv, kept on flash by cdr-keep).
 */

var CSS = [
	'.vs-bar{display:flex;gap:6px;margin:0 0 14px}',
	'.vs-bar button.on{background:var(--u-accent,#2563eb);color:#fff;border-color:transparent}',
	'.vs-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin-bottom:16px}',
	'.vs-kpi{margin:0!important;padding:12px 14px!important}',
	'.vs-kpi .l{font-size:12px;color:var(--u-text-3,#6b7686)}',
	'.vs-kpi .v{font-size:24px;font-weight:650;margin-top:4px;color:var(--u-text,#191919)}',
	'.vs-kpi .s{font-size:12px;color:var(--u-text-3,#6b7686);margin-top:2px}',
	'.vs-chart{position:relative}',
	'.vs-chart svg{display:block;width:100%;height:190px}',
	'.vs-chart .g line{stroke:var(--u-line,#e5e7eb);stroke-width:1}',
	'.vs-chart text{font-size:11px;fill:var(--u-text-3,#6b7686)}',
	'.vs-a{fill:#257de0}.vs-n{fill:#f47230}',
	'[data-theme="dark"] .vs-a{fill:#338ced}[data-theme="dark"] .vs-n{fill:#e76624}',
	'.vs-leg{display:flex;gap:16px;font-size:12.5px;color:var(--u-text-2,#4b5563);margin:4px 0 8px}',
	'.vs-leg i{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:6px;vertical-align:-1px}',
	'.vs-tip{position:absolute;pointer-events:none;background:var(--u-surface,#fff);color:var(--u-text,#191919);border:1px solid var(--u-line,#e5e7eb);' +
		'box-shadow:0 4px 14px rgba(0,0,0,.12);border-radius:6px;padding:6px 9px;font-size:12px;white-space:nowrap;display:none;z-index:5}',
	'.vs-hit{fill:transparent;cursor:default}.vs-hit:hover{fill:rgba(127,127,127,.08)}',
	'.vs-tbl td,.vs-tbl th{white-space:nowrap}'
].join('\n');

var RANGES = [ [ 'day', _('Last 24 hours') ], [ 'week', _('7 days') ], [ 'month', _('30 days') ] ];

function pct(a, b) { return b ? Math.round(a * 100 / b) + '%' : '—'; }
function mins(s) { return s >= 3600 ? (s / 3600).toFixed(1) + ' h' : Math.round(s / 60) + ' min'; }

function buckets(range, now) {
	var out = [], i, d;
	if (range == 'day') {
		var h = new Date(now); h.setMinutes(0, 0, 0);
		for (i = 23; i >= 0; i--) {
			d = new Date(h.getTime() - i * 3600e3);
			out.push({ from: d.getTime(), to: d.getTime() + 3600e3, label: String(d.getHours()).padStart(2, '0') + ':00', a: 0, n: 0 });
		}
	} else {
		var n = range == 'week' ? 7 : 30, day = new Date(now); day.setHours(0, 0, 0, 0);
		for (i = n - 1; i >= 0; i--) {
			d = new Date(day); d.setDate(day.getDate() - i);
			var e = new Date(d); e.setDate(d.getDate() + 1);
			out.push({ from: d.getTime(), to: e.getTime(), label: (d.getDate()) + '.' + String(d.getMonth() + 1).padStart(2, '0'), a: 0, n: 0 });
		}
	}
	return out;
}

function chart(bs) {
	var W = 720, H = 190, L = 30, B = 22, T = 8, max = 1;
	bs.forEach(function(b) { max = Math.max(max, b.a + b.n); });
	var step = max <= 4 ? 1 : Math.ceil(max / 4), top = step * Math.ceil(max / step);
	var bw = (W - L) / bs.length, gap = Math.max(2, bw * 0.25), y = function(v) { return T + (H - B - T) * (1 - v / top); };
	var ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg');
	var el = function(tag, attrs, txt) {
		var e = document.createElementNS(ns, tag);
		Object.keys(attrs).forEach(function(k) { e.setAttribute(k, attrs[k]); });
		if (txt != null) e.textContent = txt;
		return e;
	};
	svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
	svg.setAttribute('preserveAspectRatio', 'none');
	svg.setAttribute('role', 'img');
	svg.setAttribute('aria-label', _('Calls per period, answered and not answered'));
	var g = el('g', { 'class': 'g' });
	for (var v = 0; v <= top; v += step) {
		g.appendChild(el('line', { x1: L, x2: W, y1: y(v), y2: y(v) }));
		g.appendChild(el('text', { x: L - 6, y: y(v) + 4, 'text-anchor': 'end' }, v));
	}
	svg.appendChild(g);
	var every = Math.ceil(bs.length / 12);
	var wrap = E('div', { 'class': 'vs-chart' }), tip = E('div', { 'class': 'vs-tip' });
	bs.forEach(function(b, i) {
		var x = L + i * bw + gap / 2, w = bw - gap, base = y(0);
		/* stacked: answered at the baseline, not answered above, 2px surface gap */
		if (b.a) svg.appendChild(el('rect', { 'class': 'vs-a', x: x, y: y(b.a), width: w, height: Math.max(1, base - y(b.a)), rx: b.n ? 0 : 2 }));
		if (b.n) svg.appendChild(el('rect', { 'class': 'vs-n', x: x, y: y(b.a + b.n), width: w, height: Math.max(1, y(b.a) - y(b.a + b.n) - (b.a ? 2 : 0)), rx: 2 }));
		if (i % every == 0) svg.appendChild(el('text', { x: x + w / 2, y: H - 6, 'text-anchor': 'middle' }, b.label));
		var hit = el('rect', { 'class': 'vs-hit', x: L + i * bw, y: T, width: bw, height: H - B - T });
		hit.addEventListener('mousemove', function(ev) {
			var r = wrap.getBoundingClientRect();
			tip.replaceChildren(E('strong', [ b.label ]), E('br'),
				_('Answered: %d').format(b.a), E('br'), _('Not answered: %d').format(b.n));
			tip.style.display = 'block';
			var left = ev.clientX - r.left + 12;
			if (left + 150 > r.width) left = ev.clientX - r.left - 150;
			tip.style.left = left + 'px';
			tip.style.top = (ev.clientY - r.top - 10) + 'px';
		});
		hit.addEventListener('mouseleave', function() { tip.style.display = 'none'; });
		svg.appendChild(hit);
	});
	wrap.appendChild(svg);
	wrap.appendChild(tip);
	return wrap;
}

return view.extend({
	load: function() {
		return Promise.all([ uci.load('sipgw'), common.status(), common.history(5000) ]);
	},

	range: 'day',

	render: function(data) {
		var self = this, st = data[1], calls = common.parseHistory(data[2]);
		var body = E('div');
		var bar = E('div', { 'class': 'vs-bar' });

		var paint = function() {
			var now = Date.now(), bs = buckets(self.range, now), from = bs[0].from;
			var inR = calls.filter(function(c) { return c.start && c.start.getTime() >= from && c.dir != 'local'; });
			var ans = inR.filter(function(c) { return c.answered; });
			var talk = ans.reduce(function(t, c) { return t + c.billsec; }, 0);
			var missed = inR.filter(function(c) { return c.dir == 'in' && !c.answered; }).length;
			inR.forEach(function(c) {
				var t = c.start.getTime();
				for (var i = 0; i < bs.length; i++) if (t >= bs[i].from && t < bs[i].to) { c.answered ? bs[i].a++ : bs[i].n++; break; }
			});

			var kpi = function(l, v, s) {
				return E('div', { 'class': 'cbi-section vs-kpi' }, [ E('div', { 'class': 'l' }, [ l ]), E('div', { 'class': 'v' }, [ v ]), s ? E('div', { 'class': 's' }, [ s ]) : '' ]);
			};
			var nIn = inR.filter(function(c) { return c.dir == 'in'; }).length;
			var kpis = E('div', { 'class': 'vs-kpis' }, [
				kpi(_('Active now'), String(st && st.calls || 0), st && st.running ? _('calls in progress') : _('PBX stopped')),
				kpi(_('Calls'), String(inR.length), _('%d in · %d out').format(nIn, inR.length - nIn)),
				kpi(_('Answered (ASR)'), pct(ans.length, inR.length), _('%d of %d').format(ans.length, inR.length)),
				kpi(_('Average talk (ACD)'), ans.length ? common.fmtDuration(Math.round(talk / ans.length)) : '—', _('per answered call')),
				kpi(_('Talk time'), mins(talk), _('all answered calls')),
				kpi(_('Missed incoming'), String(missed), missed ? _('incl. sent to voicemail') : _('none'))
			]);

			/* per trunk */
			var trunks = uci.sections('sipgw', 'trunk');
			var rows = trunks.map(function(t) {
				var id = t['.name'], rs = common.regState(st, id), ct = common.trunkContact(st, id);
				var mine = inR.filter(function(c) { return c.provider == id || c.pbx == id; });
				var mi = mine.filter(function(c) { return c.dir == 'in' && c.provider == id; }).length;
				var mo = mine.filter(function(c) { return c.dir == 'out' && c.provider == id; }).length;
				var viaPbx = mine.filter(function(c) { return c.pbx == id; }).length;
				var ma = mine.filter(function(c) { return c.answered; });
				var rtt = ct && ct.rtt && ct.rtt != 'nan' ? Math.round(parseFloat(ct.rtt)) + ' ms' : '—';
				return [
					E('strong', [ t.label || id ]),
					t.role == 'pbx' ? _('Main PBX') : _('Provider'),
					common.badge(rs[0], rs[1]),
					rtt,
					t.role == 'pbx' ? _('%d via PBX').format(viaPbx) : String(mi),
					t.role == 'pbx' ? '—' : String(mo),
					pct(ma.length, mine.length),
					mins(ma.reduce(function(s, c) { return s + c.billsec; }, 0))
				];
			});
			var si = common.simInfo(st);
			if (si) rows.push([ E('strong', [ si.name ]), _('SIM (5G modem)'), common.badge(si.state[0], si.state[1]), '—', '—', '—', '—', _('voice not used') ]);

			var tbl = common.table([ _('Trunk'), _('Role'), _('State'), _('Round trip'), _('In'), _('Out'), _('Answered'), _('Talk') ], rows);
			tbl.classList.add('vs-tbl');

			body.replaceChildren(
				kpis,
				E('div', { 'class': 'cbi-section' }, [
					E('h3', { 'style': 'margin-top:0' }, [ self.range == 'day' ? _('Calls per hour') : _('Calls per day') ]),
					E('div', { 'class': 'vs-leg' }, [
						E('span', [ E('i', { 'style': 'background:#257de0' }), _('Answered') ]),
						E('span', [ E('i', { 'style': 'background:#f47230' }), _('Not answered (missed, busy, failed)') ])
					]),
					inR.length ? chart(bs) : E('p', { 'class': 'cbi-section-descr' }, [ _('No calls in this period yet.') ]),
					inR.length ? E('details', { 'style': 'margin-top:8px' }, [ E('summary', [ _('Show as table') ]),
						common.table([ _('Period'), _('Answered'), _('Not answered') ],
							bs.filter(function(b) { return b.a || b.n; }).map(function(b) { return [ b.label, String(b.a), String(b.n) ]; })) ]) : ''
				]),
				E('div', { 'class': 'cbi-section' }, [ E('h3', { 'style': 'margin-top:0' }, [ _('Trunks') ]),
					E('div', { 'style': 'overflow-x:auto' }, [ tbl ]) ])
			);
			bar.querySelectorAll('button').forEach(function(b) { b.classList.toggle('on', b.getAttribute('data-r') == self.range); });
		};

		RANGES.forEach(function(r) {
			bar.appendChild(E('button', { 'class': 'btn', 'data-r': r[0], 'click': function() { self.range = r[0]; paint(); } }, [ r[1] ]));
		});
		paint();

		poll.add(function() {
			return Promise.all([ common.status(), common.history(5000) ]).then(function(r) {
				st = r[0]; calls = common.parseHistory(r[1]); paint();
			});
		}, 30);

		return E([], [
			E('style', [ CSS ]),
			E('h2', [ _('VoIP statistics') ]),
			E('div', { 'class': 'cbi-map-descr' }, [ _('Calls through the gateway and the health of each trunk. History survives reboots (saved to flash hourly, last 5000 calls).') ]),
			bar, body
		]);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
