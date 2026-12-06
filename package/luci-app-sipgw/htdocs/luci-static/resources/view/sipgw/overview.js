'use strict';
'require view';
'require poll';
'require uci';
'require view.sipgw.common as common';

/* Telephony > Overview: what works right now, recent calls, number check. */

function card(title, body) {
	return E('div', { 'class': 'cbi-section' }, [ E('h3', title), body ]);
}

return view.extend({
	load: function() {
		return Promise.all([ uci.load('sipgw'), common.status(), common.history() ]);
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
		var svc = E('div'), prov = E('div'), ph = E('div'), hist = E('div');
		var paint = function(st, lines) {
			svc.replaceChildren(self.renderService(st));
			prov.replaceChildren(self.renderProviders(st));
			ph.replaceChildren(self.renderPhones(st));
			if (lines) hist.replaceChildren(self.renderHistory(lines));
		};
		paint(data[1], data[2]);
		poll.add(function() {
			return Promise.all([ common.status(), common.history() ]).then(function(r) { paint(r[0], r[1]); });
		}, 5);

		return E([], [
			E('h2', _('Telephony')),
			E('div', { 'class': 'cbi-map-descr' }, [
				_('Phones in this network call through your SIP providers. Set up providers first, then phones, then check where numbers go.')
			]),
			svc,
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
