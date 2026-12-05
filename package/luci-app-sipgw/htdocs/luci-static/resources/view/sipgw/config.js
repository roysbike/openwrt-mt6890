'use strict';
'require view';
'require form';
'require poll';
'require rpc';
'require uci';
'require ui';

/* rpcd plugin /usr/libexec/rpcd/luci.sipgw, ACL luci-app-sipgw */
var callStatus = rpc.declare({
	object: 'luci.sipgw',
	method: 'status'
});

function badge(text, ok) {
	return E('span', {
		'class': 'label',
		'style': 'background:' + (ok ? '#2e7d32' : '#c62828') + ';color:#fff;padding:2px 6px;border-radius:3px'
	}, [ text ]);
}

function tbl(head, rows) {
	return E('table', { 'class': 'table' }, [
		E('tr', { 'class': 'tr table-titles' }, head.map(function(h) {
			return E('th', { 'class': 'th' }, [ h ]);
		}))
	].concat(rows.length ? rows.map(function(r) {
		return E('tr', { 'class': 'tr' }, r.map(function(c) {
			return E('td', { 'class': 'td' }, [ c ]);
		}));
	}) : [ E('tr', { 'class': 'tr placeholder' }, [
		E('td', { 'class': 'td', 'colspan': head.length }, [ E('em', _('None')) ])
	]) ]));
}

function renderStatus(box, st) {
	if (!st || !st.running) {
		box.replaceChildren(E('p', [ badge(_('Asterisk is not running'), false) ]));
		return;
	}
	var regs = (st.registrations || []).map(function(r) {
		return [ r.name, r.server, badge(r.status, r.status == 'Registered'),
			r.expires ? r.expires + ' s' : '-' ];
	});
	var phones = (st.endpoints || []).filter(function(e) {
		return e.name.indexOf('trunk-') != 0;
	}).map(function(e) {
		var c = (st.contacts || []).filter(function(x) { return x.aor == e.name; })[0];
		return [ e.name, badge(e.state, e.state != 'Unavailable'),
			c ? c.uri.replace(/^sip:/, '').replace(/;.*$/, '') : '-',
			c && c.rtt && c.rtt != 'nan' ? c.rtt + ' ms' : '-' ];
	});
	box.replaceChildren(
		E('p', [ badge(_('Asterisk running'), true), ' ', st.version || '',
			' · ', _('Active calls: %d').format(st.calls || 0) ]),
		E('h4', _('Provider registrations')),
		tbl([ _('Provider'), _('Server'), _('Status'), _('Expires') ], regs),
		E('h4', _('Phones')),
		tbl([ _('Extension'), _('State'), _('Registered from'), _('RTT') ], phones)
	);
}

function digits(empty_ok) {
	return function(section_id, value) {
		if (value == null || value === '')
			return empty_ok ? true : _('Required');
		return /^[0-9]+$/.test(value) ? true : _('Digits only');
	};
}

return view.extend({
	load: function() {
		return Promise.all([
			uci.load('sipgw'),
			L.resolveDefault(callStatus(), null)
		]);
	},

	render: function(data) {
		var m, s, o;

		m = new form.Map('sipgw', _('SIP Gateway'),
			_('Asterisk PBX: LAN phones register here; calls go out through SIP providers chosen by number prefix. ' +
			  'Numbers are normalised to international digits without "+": +7…, 007… and 8XXXXXXXXXX all become 7….'));

		/* general */
		s = m.section(form.NamedSection, 'general', 'general', _('General'));
		o = s.option(form.Flag, 'enabled', _('Enable'));
		o.rmempty = false;
		o = s.option(form.Value, 'udp_port', _('UDP port (LAN phones)'));
		o.datatype = 'port';
		o.placeholder = '5060';
		o = s.option(form.Value, 'tls_port', _('TLS port (LAN phones and providers)'));
		o.datatype = 'port';
		o.placeholder = '5061';
		o = s.option(form.Flag, 'tls_verify', _('Verify provider certificates'),
			_('Check the provider TLS certificate against the system CA bundle.'));
		o.default = '1';
		o = s.option(form.Flag, 'tls_wildcard', _('Accept wildcard certificates'),
			_('Needed for Zadarma (*.zadarma.com). The certificate chain and name are still verified.'));
		o.default = '1';
		o.depends('tls_verify', '1');
		o = s.option(form.Flag, 'ru_8_prefix', _('Russian 8-prefix'),
			_('Treat 11-digit numbers starting with 8 as +7.'));
		o.default = '1';
		o = s.option(form.Value, 'echo_ext', _('Echo test number'));
		o.placeholder = '*43';
		o.validate = function(id, v) { return (!v || /^[0-9*#]+$/.test(v)) ? true : _('Digits, * and # only'); };

		/* trunks */
		s = m.section(form.GridSection, 'trunk', _('SIP providers'),
			_('Section name is the provider id used by routes (letters, digits, _).'));
		s.addremove = true;
		s.anonymous = false;
		s.nodescriptions = true;
		s.modaltitle = function(id) { return _('SIP provider') + ' » ' + id; };

		o = s.option(form.Flag, 'enabled', _('Enabled'));
		o.editable = true;
		o.rmempty = false;
		o = s.option(form.Value, 'label', _('Name'));
		o = s.option(form.Value, 'host', _('Server'));
		o.datatype = 'hostname';
		o.rmempty = false;
		o = s.option(form.ListValue, 'transport', _('Transport'));
		o.value('tls', 'TLS');
		o.value('udp', 'UDP');
		o.default = 'tls';
		o = s.option(form.Value, 'port', _('Port'));
		o.datatype = 'port';
		o.placeholder = '5061';
		o.modalonly = true;
		o = s.option(form.Value, 'username', _('Login (SIP number)'));
		o.rmempty = false;
		o.validate = function(id, v) { return /^[A-Za-z0-9._+-]+$/.test(v || '') ? true : _('Letters, digits and . _ + - only'); };
		o = s.option(form.Value, 'secret', _('Password'));
		o.password = true;
		o.modalonly = true;
		o.rmempty = false;
		o = s.option(form.Value, 'from_domain', _('From domain'),
			_('Novofon: sip.novofon.ru. Leave empty for Zadarma.'));
		o.datatype = 'hostname';
		o.modalonly = true;
		o = s.option(form.Value, 'outbound_proxy', _('Outbound proxy'),
			_('Optional, e.g. sip-4.novofon.ru for multi-channel lines.'));
		o.datatype = 'hostname';
		o.modalonly = true;
		o = s.option(form.ListValue, 'srtp', _('Media encryption'),
			_('Zadarma/Novofon over TLS answer "488 SRTP required" unless SRTP is required here.'));
		o.value('required', _('SRTP required (RTP/SAVP)'));
		o.value('optimistic', _('SRTP if accepted (RTP/AVP + crypto)'));
		o.value('none', _('None'));
		o.default = 'required';
		o.modalonly = true;
		o = s.option(form.MultiValue, 'codec', _('Codecs'));
		[ 'alaw', 'ulaw', 'g722', 'opus', 'gsm' ].forEach(function(c) { o.value(c); });
		o.default = 'alaw ulaw';
		o.modalonly = true;
		o = s.option(form.DynamicList, 'ring', _('Incoming calls ring'),
			_('Extensions to ring; empty rings every phone.'));
		o.datatype = 'uinteger';
		o.modalonly = true;

		/* phones */
		s = m.section(form.GridSection, 'phone', _('Phones'),
			_('Softphones / ATAs on the LAN. Server: this router, port above (TLS recommended), user = extension.'));
		s.addremove = true;
		s.anonymous = true;
		s.nodescriptions = true;
		o = s.option(form.Value, 'ext', _('Extension'));
		o.rmempty = false;
		o.validate = function(id, v) { return /^[0-9]{2,6}$/.test(v || '') ? true : _('2–6 digits'); };
		o = s.option(form.Value, 'name', _('Name'));
		o = s.option(form.Value, 'secret', _('Password'), _('At least 8 characters.'));
		o.password = true;
		o.rmempty = false;
		o.modalonly = true;
		o.validate = function(id, v) { return (v && v.length >= 8) ? true : _('At least 8 characters'); };
		o = s.option(form.ListValue, 'srtp', _('Media encryption'));
		o.value('none', _('None (works with every client)'));
		o.value('optimistic', _('SRTP if supported (some clients reject the offer)'));
		o.value('required', _('SRTP required (phone must support SRTP/SDES)'));
		o.default = 'none';

		/* routes */
		s = m.section(form.GridSection, 'route', _('Outgoing routes'),
			_('Full numbers: the longest matching prefix wins, an empty prefix is the default route. Short numbers: set Exact length.'));
		s.addremove = true;
		s.anonymous = true;
		s.sortable = true;
		s.nodescriptions = true;
		o = s.option(form.Value, 'name', _('Name'));
		o = s.option(form.Value, 'prefix', _('Number prefix'));
		o.placeholder = _('(default)');
		o.validate = digits(true);
		o = s.option(form.Value, 'length', _('Exact length'),
			_('Short numbers only: e.g. prefix 1 + length 3 = 100–199 (provider PBX extensions), sent unchanged.'));
		o.placeholder = _('any');
		o.datatype = 'range(2,15)';
		o = s.option(form.Value, 'strip', _('Strip'),
			_('Leading digits removed before sending, e.g. 1 turns 201 into 01.'));
		o.placeholder = '0';
		o.datatype = 'range(0,15)';
		o.modalonly = true;
		o = s.option(form.Value, 'prepend', _('Prepend'),
			_('Digits added in front after stripping, e.g. strip 1 + prepend 1 turns 201 into 101.'));
		o.validate = digits(true);
		o.modalonly = true;
		o = s.option(form.ListValue, 'trunk', _('Provider'));
		o.rmempty = false;
		o = s.option(form.ListValue, 'fallback', _('Fallback provider'),
			_('Tried when the first provider is unreachable or rejects the call.'));
		o.value('', _('none'));
		uci.sections('sipgw', 'trunk').forEach(function(t) {
			var label = (t.label || t['.name']) + (t.enabled == '1' ? '' : ' (' + _('disabled') + ')');
			s.children.forEach(function(opt) {
				if (opt.option == 'trunk' || opt.option == 'fallback')
					opt.value(t['.name'], label);
			});
		});

		var statusBox = E('div', { 'class': 'cbi-section-node' });
		renderStatus(statusBox, data[1]);
		poll.add(function() {
			return L.resolveDefault(callStatus(), null).then(function(st) {
				renderStatus(statusBox, st);
			});
		}, 5);

		return m.render().then(function(node) {
			node.insertBefore(E('div', { 'class': 'cbi-section' }, [
				E('h3', _('Status')), statusBox
			]), node.querySelector('.cbi-section'));
			return node;
		});
	}
});
