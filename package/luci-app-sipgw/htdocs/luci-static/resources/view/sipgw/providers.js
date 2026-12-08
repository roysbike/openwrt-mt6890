'use strict';
'require view';
'require form';
'require poll';
'require uci';
'require view.sipgw.common as common';

/* Telephony > Providers: SIP accounts (trunks) with presets. */

var lastStatus = null;

function paintStates() {
	document.querySelectorAll('[data-sipgw-reg]').forEach(function(el) {
		var s = common.regState(lastStatus, el.getAttribute('data-sipgw-reg'));
		el.replaceChildren(common.badge(s[0], s[1]));
	});
}

return view.extend({
	load: function() {
		return Promise.all([ uci.load('sipgw'), common.status() ]);
	},

	render: function(data) {
		var m, s, o;
		lastStatus = data[1];

		m = new form.Map('sipgw', _('SIP trunks'),
			_('Providers (Zadarma, du, Etisalat…) bring calls in and take calls out; a main PBX (FreePBX, MikoPBX) can receive the provider calls and send its outgoing calls through the router, like a GSM/VoIP gateway. ' +
			  'Which numbers go out through which trunk is set on the Call routing tab.'));

		s = m.section(form.GridSection, 'trunk');
		s.addremove = true;
		s.anonymous = false;
		s.nodescriptions = true;
		s.addbtntitle = _('Add trunk…');
		s.sectiontitle = function(sid) {
			return uci.get('sipgw', sid, 'label') || sid;
		};
		s.modaltitle = function(sid) { return _('Trunk') + ' » ' + (uci.get('sipgw', sid, 'label') || sid); };
		s.handleAdd = function(ev, name) {
			if (!/^[A-Za-z0-9_]+$/.test(name || '')) {
				alert(_('Short id: letters, digits and _ only, e.g. zadarma2'));
				return;
			}
			return form.GridSection.prototype.handleAdd.apply(this, [ ev, name ]);
		};

		s.tab('account', _('Account'));
		s.tab('advanced', _('Advanced'));

		o = s.taboption('account', form.Flag, 'enabled', _('On'));
		o.editable = true;
		o.rmempty = false;
		o.default = '1';

		o = s.taboption('account', form.ListValue, 'type', _('Provider'));
		Object.keys(common.PRESETS).forEach(function(k) { o.value(k, common.PRESETS[k].label); });
		o.default = 'custom';
		o.textvalue = function(sid) {
			var p = common.PRESETS[uci.get('sipgw', sid, 'type')];
			return p ? p.label : _('Other provider');
		};
		o.onchange = function(ev, sid, val) {
			var p = common.PRESETS[val], sec = this.section;
			if (!p) return;
			var set = function(name, v) {
				var opt = sec.getOption(name), el = opt && opt.getUIElement(sid);
				if (el) el.setValue(v);
			};
			set('host', p.host);
			set('port', p.port);
			set('transport', p.transport);
			set('srtp', p.srtp);
			set('from_domain', p.from_domain);
			set('codec', p.codec);
			if (p.role) set('role', p.role);
			if (p.mode) set('mode', p.mode);
			var lab = sec.getOption('label').getUIElement(sid);
			if (lab && !lab.getValue()) lab.setValue(p.label);
			var hint = document.getElementById('sipgw-hint-' + sid);
			if (hint) hint.textContent = p.hint;
		};

		o = s.taboption('account', form.DummyValue, '_hint', ' ');
		o.modalonly = true;
		o.rawhtml = true;
		o.renderWidget = function(sid) {
			var p = common.PRESETS[uci.get('sipgw', sid, 'type') || 'custom'] || common.PRESETS.custom;
			return E('div', { 'id': 'sipgw-hint-' + sid, 'class': 'cbi-value-description', 'style': 'max-width:40em' }, [ p.hint ]);
		};

		o = s.taboption('account', form.ListValue, 'role', _('Role'));
		o.value('provider', _('Provider (calls from the outside)'));
		o.value('pbx', _('Main PBX (FreePBX, MikoPBX…)'));
		o.default = 'provider';
		o.textvalue = function(sid) { return uci.get('sipgw', sid, 'role') == 'pbx' ? _('Main PBX') : _('Provider'); };

		o = s.taboption('account', form.ListValue, 'mode', _('Connection'));
		o.value('register', _('Router logs in (registration)'));
		o.value('peer', _('IP trunk, no registration'));
		o.value('account', _('The other side logs in to the router'));
		o.default = 'register';
		o.modalonly = true;

		o = s.taboption('account', form.Value, 'label', _('Name'));
		o.placeholder = 'Zadarma';
		o.modalonly = true;

		o = s.taboption('account', form.DummyValue, '_state', _('State'));
		o.modalonly = false;
		o.textvalue = function(sid) {
			var st = common.regState(lastStatus, sid);
			return E('span', { 'data-sipgw-reg': sid }, [ common.badge(st[0], st[1]) ]);
		};

		o = s.taboption('account', form.Value, 'username', _('Login'),
			_('IP trunk: only if the other side asks the router for a login.'));
		o.placeholder = '123456-101';
		o.depends('mode', 'register');
		o.depends('mode', 'peer');
		o.validate = function(id, v) {
			var mode = this.section.formvalue(id, 'mode');
			if (!v) return mode == 'peer' ? true : _('Required');
			return /^[A-Za-z0-9._+-]+$/.test(v) ? true : _('Letters, digits and . _ + - only');
		};

		o = s.taboption('account', form.DummyValue, '_login', _('Login for the other side'));
		o.modalonly = true;
		o.depends('mode', 'account');
		o.cfgvalue = function(sid) { return 'trunk-' + sid; };
		o.textvalue = function(sid) {
			return E('span', [ E('code', [ 'trunk-' + sid ]), ' ', _('at'), ' ', E('code', [ window.location.hostname + ':' + (uci.get('sipgw', 'general', 'udp_port') || '5060') ]), ' (UDP)' ]);
		};

		o = s.taboption('account', form.Value, 'secret', _('Password'));
		o.password = true;
		o.modalonly = true;

		o = s.taboption('account', form.Value, 'host', _('Server / address'),
			_('Provider: its SIP server or SBC. Main PBX: its IP address on your network.'));
		o.datatype = 'hostname';
		o.depends('mode', 'register');
		o.depends('mode', 'peer');

		o = s.taboption('account', form.ListValue, 'inbound', _('Incoming calls go to'),
			_('A main PBX gets the call with the dialled number (DID). If it does not answer the call (down, unreachable), the phones here ring instead.'));
		o.modalonly = true;
		o.depends('role', 'provider');
		o.value('', _('Phones on this router'));
		uci.sections('sipgw', 'trunk').forEach(function(t) {
			if (t.role == 'pbx') o.value(t['.name'], _('Main PBX: %s').format(t.label || t['.name']));
		});

		o = s.taboption('account', form.Value, 'inbound_number', _('Number sent to the PBX'),
			_('Empty: the number the caller dialled. Or a fixed extension/IVR number on the PBX.'));
		o.modalonly = true;
		o.datatype = 'string';
		o.validate = function(id, v) { return (!v || /^[0-9*#+]+$/.test(v)) ? true : _('Digits only'); };
		uci.sections('sipgw', 'trunk').forEach(function(t) { if (t.role == 'pbx') o.depends({ role: 'provider', inbound: t['.name'] }); });

		o = s.taboption('account', form.ListValue, 'fxs_ring', _('Ring on the analog phone'),
			_('A different ring rhythm per provider, so you know who is calling before you pick up. Calls between phones on the router use the standard ring.'));
		o.modalonly = true;
		o.depends({ role: 'provider', inbound: '' });
		o.value('', _('Standard (long rings)'));
		o.value('double', _('Double (ring-ring, pause)'));
		o.value('triple', _('Triple (three short rings)'));
		o.value('short', _('Short, then long'));

		o = s.taboption('advanced', form.ListValue, 'transport', _('Transport'),
			_('TLS encrypts signalling and is rarely blocked by mobile operators; UDP is plain text.'));
		o.value('tls', _('TLS (encrypted)'));
		o.value('udp', 'UDP');
		o.default = 'tls';
		o.modalonly = true;

		o = s.taboption('advanced', form.Value, 'port', _('Port'));
		o.datatype = 'port';
		o.placeholder = '5061';
		o.modalonly = true;

		o = s.taboption('advanced', form.ListValue, 'srtp', _('Voice encryption'),
			_('Zadarma and Novofon over TLS require SRTP ("488 SRTP required" otherwise).'));
		o.value('required', _('SRTP required'));
		o.value('optimistic', _('SRTP if the provider accepts it'));
		o.value('none', _('Off'));
		o.default = 'required';
		o.modalonly = true;

		o = s.taboption('advanced', form.MultiValue, 'codec', _('Codecs'),
			_('Order matters. A-law/µ-law work everywhere; Opus/G.722 only if the provider supports them.'));
		[ [ 'alaw', 'G.711 A-law' ], [ 'ulaw', 'G.711 µ-law' ], [ 'g722', 'G.722' ], [ 'opus', 'Opus' ], [ 'gsm', 'GSM' ] ]
			.forEach(function(c) { o.value(c[0], c[1]); });
		o.default = 'alaw ulaw';
		o.modalonly = true;

		o = s.taboption('advanced', form.Value, 'from_domain', _('From domain'),
			_('Novofon: sip.novofon.ru. Leave empty for Zadarma.'));
		o.datatype = 'hostname';
		o.modalonly = true;

		o = s.taboption('advanced', form.DynamicList, 'match', _('Also accept from'),
			_('IP trunk: more addresses or networks (CIDR) of the other side, e.g. a second SBC.'));
		o.datatype = 'or(ip4addr,cidr4)';
		o.depends('mode', 'peer');
		o.modalonly = true;

		o = s.taboption('advanced', form.Value, 'outbound_proxy', _('Outbound proxy'),
			_('Optional, only if the provider asks for it.'));
		o.datatype = 'hostname';
		o.modalonly = true;

		poll.add(function() {
			return common.status().then(function(st) { lastStatus = st; paintStates(); });
		}, 5);

		var simBox = E('div');
		var paintSim = function(st) {
			var si = common.simInfo(st);
			simBox.replaceChildren(si ? E('div', { 'class': 'cbi-section', 'style': 'opacity:.8' }, [
				E('h3', [ _('SIM card (5G modem)') ]),
				E('div', { 'class': 'cbi-section-descr' }, [
					_('Read from the modem, not editable here. The SIP gateway does not use the SIM for calls yet.') ]),
				common.table([ _('Provider'), _('State'), _('Number'), _('Network') ], [[
					E('strong', [ si.name ]), common.badge(si.state[0], si.state[1]), si.number || '-',
					[ si.network, si.act ].filter(function(x) { return x; }).join(' · ') || '-'
				]])
			]) : '');
		};
		paintSim(data[1]);
		poll.add(function() { return common.status().then(paintSim); }, 30);

		return m.render().then(function(node) { return E([], [ node, simBox ]); });
	}
});
