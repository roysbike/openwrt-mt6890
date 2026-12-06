'use strict';
'require view';
'require poll';
'require uci';
'require view.sipgw.common as common';

/* Telephony > Overview: what works right now, recent calls, number check. */

var TOPO_CSS = [
	'.tg{position:relative;display:grid;grid-template-columns:minmax(190px,1fr) minmax(150px,.7fr) minmax(210px,1fr);column-gap:70px;align-items:center;padding:8px 0 4px}',
	'.tg>svg{position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none;overflow:visible}',
	'.tg-col{display:flex;flex-direction:column;gap:10px;z-index:1}',
	'.tg-n{display:flex;gap:10px;align-items:center;background:var(--u-surface,#fff);border:1px solid var(--u-line,#dde3ec);border-radius:10px;padding:9px 12px;min-height:44px;box-shadow:0 1px 2px rgba(0,0,0,.04)}',
	'.tg-n.off{opacity:.62}',
	'.tg-n.ro{background:var(--u-surface-2,#f3f5f8);border-style:dashed;opacity:.72}',
	'.tg-n.ro .tg-i{background:transparent;color:var(--u-text-3,#6b7686);border:1px dashed var(--u-line,#c9d1dc)}',
	'.tg path.ro{stroke:#b8c0cc;stroke-dasharray:2 5}',
	'.tg-n b{display:block;font-size:14px;color:var(--u-text,#1f2937)}.tg-n small{display:block;font-size:12px;color:var(--u-text-3,#6b7686);line-height:16px}',
	'.tg-i{flex:none;width:34px;height:34px;border-radius:9px;display:flex;align-items:center;justify-content:center;background:var(--u-accent-soft,#e8f0fe);color:#1d6fd1}',
	'.tg-i svg{position:static;width:20px;height:20px}',
	'.tg-d{width:8px;height:8px;border-radius:50%;background:#c3c9d2;display:inline-block;margin-left:6px;vertical-align:middle}',
	'.tg-d.ok{background:#2fb565}.tg-d.err{background:#e5484d}.tg-d.warn{background:#f5a524}',
	'.tg-c .tg-n{flex-direction:column;text-align:center;padding:16px 12px}',
	'.tg-c .tg-i{width:46px;height:46px}.tg-c .tg-i svg{width:26px;height:26px}',
	'.tg-l{position:absolute;font-size:11.5px;line-height:15px;color:var(--u-text-2,#4b5563);background:var(--u-surface-2,#f3f5f8);border-radius:8px;padding:1px 7px;white-space:nowrap;transform:translate(-50%,-50%);z-index:2}',
	'.tg path{fill:none;stroke-width:2}',
	'.tg-r{display:flex;flex-wrap:wrap;gap:4px;margin-top:5px}.tg-r span{font-size:11.5px;line-height:17px;padding:0 7px;border-radius:9px;background:var(--u-surface-2,#eef1f5);color:var(--u-text-2,#4b5563)}',
	'.tg path.ok{stroke:#2fb565}.tg path.off{stroke:#c3c9d2;stroke-dasharray:5 5}.tg path.err{stroke:#e5484d;stroke-dasharray:5 5}',
	'.tg path.live{stroke:#1d6fd1;stroke-width:3;stroke-dasharray:8 6;animation:tgflow 1s linear infinite}',
	'@keyframes tgflow{to{stroke-dashoffset:-28}}',
	'@media(max-width:760px){.tg{grid-template-columns:1fr;row-gap:28px}.tg>svg,.tg-l{display:none}}'
].join('\n');

var ICON = {
	phone: 'M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2',
	analog: 'M4 9c3-4 13-4 16 0l-2.5 2.5-3-1.5V8H9.5v2l-3 1.5zM6 13h12l1 7H5z M12 15.5v2',
	pbx: 'M4 5h16v6H4zM4 13h16v6H4zM8 8h.01M8 16h.01',
	cloud: 'M7 18a5 5 0 0 1-.6-9.96A6 6 0 0 1 18 9a4.5 4.5 0 0 1-.5 9z',
	sim: 'M8 3h6l4 4v13a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM10 11h5v6h-5zM12.5 11v6M10 14h5'
};

function icon(name) {
	var ns = 'http://www.w3.org/2000/svg';
	var svg = document.createElementNS(ns, 'svg'), path = document.createElementNS(ns, 'path');
	svg.setAttribute('viewBox', '0 0 24 24');
	path.setAttribute('d', ICON[name]);
	path.setAttribute('fill', 'none'); path.setAttribute('stroke', 'currentColor');
	path.setAttribute('stroke-width', '1.8'); path.setAttribute('stroke-linecap', 'round'); path.setAttribute('stroke-linejoin', 'round');
	svg.appendChild(path);
	return E('span', { 'class': 'tg-i' }, [ svg ]);
}

/* short label of the numbers a route sends to its provider */
function routeShort(r) {
	var p = r.prefix || '', x;
	if (r.length) {
		x = p; while (x.length < +r.length) x += 'X';
		if (+r.strip > 0 || r.prepend) {
			var y = (r.prepend || '') + x.substring(+r.strip || 0);
			return x + ' → ' + y;
		}
		return x;
	}
	if (!p) return _('other numbers');
	var g = uci.get('sipgw', 'general') || {};
	return '+' + p + (p == '7' && g.ru_8_prefix != '0' ? ', 8…' : '');
}

function endpointBusy(st, name) {
	var e = ((st && st.endpoints) || []).filter(function(x) { return x.name == name; })[0];
	return !!(e && /^(in use|busy|ringing|ring\+inuse|on hold)$/i.test(e.state));
}

function card(title, body) {
	return E('div', { 'class': 'cbi-section' }, [ E('h3', title), body ]);
}

return view.extend({
	load: function() {
		return Promise.all([ uci.load('sipgw'), common.status(), common.history() ]);
	},

	renderTopo: function(st) {
		var self = this, left = [], right = [], links = [];
		var pbxOk = !!(st && st.running);

		common.phones().forEach(function(p) {
			var s = common.phoneState(st, p.ext);
			var live = p.kind == 'fxs' ? (st && st.fxs && /^(talk|calling|ringing)$/.test(st.fxs.state || '')) : endpointBusy(st, p.ext);
			var n = E('div', { 'class': 'tg-n' + (s.state == 'ok' ? '' : ' off') }, [
				icon(p.kind == 'fxs' ? 'analog' : 'phone'),
				E('div', [
					E('b', [ p.ext + ' · ' + p.name, E('i', { 'class': 'tg-d ' + (s.state || '') }) ]),
					E('small', [ p.kind == 'fxs' ? _('Analog phone, FXS port') + ' · ' + s.text : (s.from ? s.from + (s.rtt ? ' · ' + s.rtt : '') : s.text) ])
				])
			]);
			left.push(n);
			links.push({ a: n, side: 'l', cls: live ? 'live' : (s.state == 'ok' ? 'ok' : 'off') });
		});

		uci.sections('sipgw', 'trunk').forEach(function(t) {
			var id = t['.name'], r = common.regState(st, id);
			var routes = uci.sections('sipgw', 'route').filter(function(x) { return x.trunk == id; }).map(routeShort);
			var fb = uci.sections('sipgw', 'route').filter(function(x) { return x.fallback == id; }).map(routeShort);
			var n = E('div', { 'class': 'tg-n' + (r[1] == 'ok' ? '' : ' off') }, [
				icon('cloud'),
				E('div', [
					E('b', [ t.label || id, E('i', { 'class': 'tg-d ' + r[1] }) ]),
					E('small', [ r[0] + (t.username ? ' · ' + t.username : '') ]),
					E('div', { 'class': 'tg-r' }, routes.concat(fb.map(function(x) { return x + ' (' + _('backup') + ')'; })).map(function(x) {
						return E('span', [ x ]);
					}))
				])
			]);
			right.push(n);
			links.push({ a: n, side: 'r', cls: endpointBusy(st, 'trunk-' + id) ? 'live' : (r[1] == 'ok' ? 'ok' : (r[1] == 'off' ? 'off' : 'err')) });
		});

		var si = common.simInfo(st);
		if (si) {
			var sn = E('div', { 'class': 'tg-n ro', 'title': _('Read from the 5G modem') }, [
				icon('sim'),
				E('div', [
					E('b', [ si.name, E('i', { 'class': 'tg-d ' + (si.voice ? 'ok' : '') }) ]),
					E('small', [ [ si.number, si.network, si.act ].filter(function(x) { return x; }).join(' · ') ]),
					E('div', { 'class': 'tg-r' }, [ E('span', [ si.voice ? _('voice') : _('data only, no voice') ]), E('span', [ _('5G modem') ]) ])
				])
			]);
			right.push(sn);
			links.push({ a: sn, side: 'r', cls: 'ro' });
		}

		var center = E('div', { 'class': 'tg-n' }, [
			icon('pbx'),
			E('div', [
				E('b', [ _('Router PBX'), E('i', { 'class': 'tg-d ' + (pbxOk ? 'ok' : 'err') }) ]),
				E('small', [ pbxOk ? 'Asterisk ' + (st.version || '') : _('not running') ]),
				E('small', [ _('active calls: %d').format((st && st.calls) || 0) ])
			])
		]);

		var ns = 'http://www.w3.org/2000/svg';
		var svg = document.createElementNS(ns, 'svg');
		var box = E('div', { 'class': 'tg' }, [
			svg,
			E('div', { 'class': 'tg-col' }, left.length ? left : [ E('p', { 'class': 'cbi-section-descr' }, [ _('No phones yet.') ]) ]),
			E('div', { 'class': 'tg-col tg-c' }, [ center ]),
			E('div', { 'class': 'tg-col' }, right.length ? right : [ E('p', { 'class': 'cbi-section-descr' }, [ _('No providers yet.') ]) ])
		]);

		var draw = function() {
			if (!box.isConnected) return;
			var B = box.getBoundingClientRect(), C = center.getBoundingClientRect();
			while (svg.firstChild) svg.removeChild(svg.firstChild);
			box.querySelectorAll('.tg-l').forEach(function(l) { l.remove(); });
			links.forEach(function(k) {
				var R = k.a.getBoundingClientRect(), x1, y1, x2, y2;
				if (k.side == 'l') { x1 = R.right - B.left; x2 = C.left - B.left; }
				else { x1 = C.right - B.left; x2 = R.left - B.left; }
				y1 = (k.side == 'l' ? R.top + R.height / 2 : C.top + C.height / 2) - B.top;
				y2 = (k.side == 'l' ? C.top + C.height / 2 : R.top + R.height / 2) - B.top;
				var mx = (x1 + x2) / 2, path = document.createElementNS(ns, 'path');
				path.setAttribute('d', 'M' + x1 + ',' + y1 + ' C' + mx + ',' + y1 + ' ' + mx + ',' + y2 + ' ' + x2 + ',' + y2);
				path.setAttribute('class', k.cls);
				svg.appendChild(path);
				if (k.label) {
					var l = E('span', { 'class': 'tg-l' }, [ k.label ]);
					l.style.left = (x1 + (x2 - x1) * .55) + 'px';
					l.style.top = (y1 + (y2 - y1) * .55) + 'px';
					box.appendChild(l);
				}
			});
		};
		requestAnimationFrame(draw);
		if (!self.resizeHooked) {
			self.resizeHooked = true;
			window.addEventListener('resize', function() { if (self.redraw) self.redraw(); });
		}
		self.redraw = draw;
		return box;
	},

	renderService: function(st) {
		var g = uci.get('sipgw', 'general') || {};
		if (g.enabled == '0')
			return E('p', [ common.badge(_('Telephony is switched off'), 'off'), ' ',
				_('Turn it on in Settings.') ]);
		if (!st || !st.running)
			return E('p', [ common.badge(_('PBX is not running'), 'err'), ' ',
				_('Check System > Log for "sipgw" or "asterisk".') ]);
		return E('p', [ common.badge(_('PBX running'), 'ok'), ' Asterisk ', st.version || '',
			' · ', _('active calls: %d').format(st.calls || 0) ]);
	},

	renderProviders: function(st) {
		var rows = uci.sections('sipgw', 'trunk').map(function(t) {
			var s = common.regState(st, t['.name']);
			return [ E('strong', [ t.label || t['.name'] ]), common.badge(s[0], s[1]), t.username || '-', t.host || '-' ];
		});
		var si = common.simInfo(st);
		if (si) rows.push([
			E('span', { 'style': 'opacity:.7' }, [ E('strong', [ si.name ]), ' · ', _('SIM, 5G modem') ]),
			common.badge(si.state[0], si.state[1]),
			E('span', { 'style': 'opacity:.7' }, [ si.number || '-' ]),
			E('span', { 'style': 'opacity:.7' }, [ _('read-only') ])
		]);
		return common.table([ _('Provider'), _('State'), _('Login'), _('Server') ], rows,
			_('No providers yet: add one on the Providers tab.'));
	},

	renderPhones: function(st) {
		var fx = st && st.fxs;
		var rows = common.phones().map(function(p) {
			var s = common.phoneState(st, p.ext), note = '';
			if (p.kind == 'fxs' && fx && !fx.installed) { s = { text: _('bridge not installed'), state: 'warn' }; }
			if (s.from) note = s.from + (s.rtt ? ' · ' + s.rtt : '');
			return [ E('strong', [ p.ext ]), p.name, p.kind == 'fxs' ? _('Analog (FXS)') : 'SIP', common.badge(s.text, s.state), note || '-' ];
		});
		return common.table([ _('Number'), _('Name'), _('Type'), _('State'), _('Connected from') ], rows,
			_('No phones: add one on the Phones tab.'));
	},

	renderHistory: function(lines) {
		var calls = common.parseHistory(lines).slice(0, 15);
		var rows = calls.map(function(c) {
			var dir = c.dir == 'in' ? '↙ ' + _('in') : (c.dir == 'out' ? '↗ ' + _('out') : '↔ ' + _('internal'));
			var ok = c.disposition == 'ANSWERED';
			return [
				common.fmtTime(c.start), dir, c.from || '-', c.to || '-',
				c.provider ? common.trunkLabel(c.provider) : '-',
				common.badge(ok ? _('answered') : (c.disposition == 'BUSY' ? _('busy') :
					(c.disposition == 'NO ANSWER' ? _('no answer') : _('failed'))), ok ? 'ok' : (c.disposition == 'BUSY' || c.disposition == 'NO ANSWER' ? 'warn' : 'err')),
				ok ? common.fmtDuration(c.billsec) : '-'
			];
		});
		return common.table([ _('Time'), _('Direction'), _('From'), _('To'), _('Provider'), _('Result'), _('Talk time') ], rows,
			_('No calls since the router started.'));
	},

	renderTester: function() {
		var out = E('div', { 'style': 'margin-top:.5em' });
		var input = E('input', {
			'class': 'cbi-input-text', 'type': 'text', 'style': 'width:14em',
			'placeholder': '+79161234567, 101, *43',
			'input': function() {
				var r = common.simulate(input.value);
				var st = !r ? null : (r.kind == 'none' || r.kind == 'blocked' ? 'err' : 'ok');
				out.replaceChildren(r ? E('p', [ common.badge(st == 'ok' ? _('OK') : _('no'), st), ' ', r.text ]) : '');
			}
		});
		return E('div', [
			E('p', { 'class': 'cbi-section-descr' }, [ _('Type a number the way you would dial it on a phone to see where the call goes.') ]),
			input, out
		]);
	},

	renderConnect: function() {
		var g = uci.get('sipgw', 'general') || {}, host = window.location.hostname;
		return E('div', [
			E('p', [ _('Softphone (Linphone, Zoiper, Telephone…) on a device in this network:') ]),
			E('ul', [
				E('li', [ _('Server / domain'), ': ', E('code', host) ]),
				E('li', [ _('Port'), ': ', E('code', g.udp_port || '5060'), ' (UDP) ', _('or'), ' ', E('code', g.tls_port || '5061'), ' (TLS)' ]),
				E('li', [ _('User name and password: from the Phones tab ("How to connect" button).') ]),
				E('li', [ _('Echo test'), ': ', E('code', g.echo_ext || '*43') ])
			])
		]);
	},

	render: function(data) {
		var self = this;
		var svc = E('div'), topo = E('div'), prov = E('div'), ph = E('div'), hist = E('div');
		var paint = function(st, lines) {
			svc.replaceChildren(self.renderService(st));
			topo.replaceChildren(self.renderTopo(st));
			prov.replaceChildren(self.renderProviders(st));
			ph.replaceChildren(self.renderPhones(st));
			if (lines) hist.replaceChildren(self.renderHistory(lines));
		};
		paint(data[1], data[2]);
		poll.add(function() {
			return Promise.all([ common.status(), common.history() ]).then(function(r) { paint(r[0], r[1]); });
		}, 5);

		return E([], [
			E('style', [ TOPO_CSS ]),
			E('h2', _('Telephony')),
			E('div', { 'class': 'cbi-map-descr' }, [
				_('Phones in this network call through your SIP providers. Set up providers first, then phones, then check where numbers go.')
			]),
			svc,
			card(_('How calls flow'), topo),
			card(_('Providers'), prov),
			card(_('Phones'), ph),
			card(_('Where does a number go?'), this.renderTester()),
			card(_('Recent calls'), hist),
			card(_('Connect a softphone'), this.renderConnect())
		]);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
