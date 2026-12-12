'use strict';
'require view';
'require form';
'require poll';
'require uci';
'require ui';
'require view.sipgw.common as common';

/* Telephony > Phones: SIP phones on the LAN and the analog (FXS) phone. */

var lastStatus = null;

function paintStates() {
	document.querySelectorAll('[data-sipgw-ext]').forEach(function(el) {
		var s = common.phoneState(lastStatus, el.getAttribute('data-sipgw-ext'));
		el.replaceChildren(common.badge(s.text, s.state), s.from ? ' ' + s.from : '');
	});
	var fx = document.getElementById('sipgw-fxs-state');
	if (fx) fx.replaceChildren(fxsState());
}

function fxsState() {
	var f = uci.get('sipgw', 'fxs') || {}, b = (lastStatus && lastStatus.fxs) || {};
	if (f.enabled != '1') return common.badge(_('off'), 'off');
	if (!b.slic) return common.badge(_('phone chip not found (/dev/ql_slic)'), 'err');
	if (!b.installed) return common.badge(_('enabled, waiting for the FXS bridge (sipgw-fxs)'), 'warn');
	if (!b.running) return common.badge(_('bridge not running'), 'err');
	var s = common.phoneState(lastStatus, f.ext);
	return common.badge(s.state == 'ok' ? _('ready') : _('bridge not registered'), s.state == 'ok' ? 'ok' : 'warn');
}

function showConnect(sid) {
	var p = uci.get('sipgw', sid) || {}, g = uci.get('sipgw', 'general') || {}, host = window.location.hostname;
	var row = function(k, v) {
		return E('tr', { 'class': 'tr' }, [ E('td', { 'class': 'td', 'style': 'width:12em' }, [ k ]), E('td', { 'class': 'td' }, [ E('code', { 'style': 'user-select:all' }, [ v ]) ]) ]);
	};
	ui.showModal(_('Connect phone %s').format(p.ext || ''), [
		E('p', [ _('Enter these values in the softphone or desk phone (account type SIP):') ]),
		E('table', { 'class': 'table' }, [
			row(_('Server / domain'), host),
			row(_('User name'), p.ext || ''),
			row(_('Password'), p.secret || ''),
			row(_('Transport, port'), 'UDP ' + (g.udp_port || '5060') + '  ' + _('or') + '  TLS ' + (g.tls_port || '5061')),
			row(_('Voice encryption'), p.srtp == 'required' ? 'SRTP (SDES)' : (p.srtp == 'optimistic' ? _('SRTP optional') : _('off')))
		]),
		E('p', { 'class': 'cbi-section-descr' }, [
			_('With TLS turn certificate verification off in the phone: the router uses a self-signed certificate. Echo test: %s.').format(g.echo_ext || '*43')
		]),
		E('div', { 'class': 'right' }, [ E('button', { 'class': 'btn', 'click': ui.hideModal }, [ _('Close') ]) ])
	]);
}

return view.extend({
	load: function() {
		return Promise.all([ uci.load('sipgw'), common.status() ]);
	},

	render: function(data) {
		var m, s, o;
		lastStatus = data[1];

		m = new form.Map('sipgw', _('Phones'),
			_('Every phone gets a short internal number. Phones call each other by that number and call out through the providers.'));

		/* --- SIP phones ------------------------------------------------ */
		s = m.section(form.GridSection, 'phone', _('SIP phones'),
			_('Softphones (Linphone, Zoiper, Telephone…), desk IP phones and ATAs in this network.'));
		s.addremove = true;
		s.anonymous = true;
		s.nodescriptions = true;
		s.addbtntitle = _('Add phone');
		s.modaltitle = function(sid) { return _('Phone') + ' ' + (uci.get('sipgw', sid, 'ext') || ''); };
		s.handleAdd = function(ev) {
			var used = common.phones().map(function(p) { return +p.ext; }), ext = 300;
			while (used.indexOf(ext) >= 0) ext++;
			var sid = this.map.data.add('sipgw', 'phone');
			this.map.data.set('sipgw', sid, 'ext', String(ext));
			this.map.data.set('sipgw', sid, 'name', _('Phone %d').format(ext));
			this.map.data.set('sipgw', sid, 'secret', common.genSecret());
			this.map.data.set('sipgw', sid, 'srtp', 'none');
			this.map.data.set('sipgw', sid, 'enabled', '1');
			this.addedSection = sid;
			return this.renderMoreOptionsModal(sid);
		};
		s.renderRowActions = function(sid) {
			var td = form.GridSection.prototype.renderRowActions.apply(this, [ sid ]);
			var box = td.querySelector('div') || td;
			box.insertBefore(E('button', {
				'class': 'btn cbi-button-action', 'title': _('Server, login and password for this phone'),
				'click': function(ev) { ev.preventDefault(); showConnect(sid); }
			}, [ _('How to connect') ]), box.firstChild);
			return td;
		};

		o = s.option(form.Flag, 'enabled', _('On'));
		o.editable = true;
		o.default = '1';
		o.rmempty = false;

		o = s.option(form.Value, 'ext', _('Number'));
		o.rmempty = false;
		o.validate = function(sid, v) {
			if (!/^[0-9]{2,6}$/.test(v || '')) return _('2–6 digits');
			var dup = common.phones().filter(function(p) { return p.ext == v && p.sid != sid; })[0];
			if (dup) return _('Number already used by %s').format(dup.name);
			var r = uci.sections('sipgw', 'route').filter(function(r) {
				return r.length && v.length == +r.length && v.indexOf(r.prefix || '') == 0;
			})[0];
			if (r) return _('Clashes with route "%s" (%s): pick another number, e.g. 3XX').format(r.name || '-', common.routeNumbers(r));
			return true;
		};

		o = s.option(form.Value, 'name', _('Name'));
		o.placeholder = _('Kitchen, Mac, …');

		o = s.option(form.DummyValue, '_state', _('State'));
		o.modalonly = false;
		o.textvalue = function(sid) {
			var ext = uci.get('sipgw', sid, 'ext'), st = common.phoneState(lastStatus, ext);
			return E('span', { 'data-sipgw-ext': ext }, [ common.badge(st.text, st.state), st.from ? ' ' + st.from : '' ]);
		};

		o = s.option(form.Value, 'secret', _('Password'), _('At least 8 characters. A random one is filled in for new phones.'));
		o.password = true;
		o.rmempty = false;
		o.modalonly = true;
		o.validate = function(sid, v) { return (v && v.length >= 8) ? true : _('At least 8 characters'); };

		o = s.option(form.ListValue, 'srtp', _('Voice encryption'),
			_('Leave off unless the phone is set to SRTP/SDES: some clients (e.g. Telephone for macOS) reject encrypted offers.'));
		o.value('none', _('Off (works with every phone)'));
		o.value('optimistic', _('If the phone supports it'));
		o.value('required', _('SRTP required'));
		o.default = 'none';
		o.modalonly = true;

		/* --- analog phone ---------------------------------------------- */
		s = m.section(form.NamedSection, 'fxs', 'fxs', _('Analog phone (RJ11 "Phone" port)'),
			_('A regular telephone plugged into the router. It becomes an internal number like the SIP phones: ' +
			  'lift the handset, hear the dial tone, dial a number; incoming calls make it ring. ' +
			  'Driven by the FXS bridge (sipgw-fxs), which is still being brought up on this router.'));
		s.addremove = false;

		s.tab('main', _('Phone'));
		s.tab('line', _('Line'));

		o = s.taboption('main', form.DummyValue, '_state', _('State'));
		o.renderWidget = function() { return E('span', { 'id': 'sipgw-fxs-state' }, [ fxsState() ]); };

		o = s.taboption('main', form.Flag, 'enabled', _('Enable'));
		o.rmempty = false;

		o = s.taboption('main', form.Value, 'ext', _('Number'));
		o.placeholder = '310';
		o.validate = function(sid, v) {
			if (!/^[0-9]{2,6}$/.test(v || '')) return _('2–6 digits');
			var dup = uci.sections('sipgw', 'phone').filter(function(p) { return p.ext == v; })[0];
			return dup ? _('Number already used by %s').format(dup.name || dup.ext) : true;
		};

		o = s.taboption('main', form.Value, 'name', _('Name'), _('Shown as caller name on other phones.'));
		o.placeholder = _('Analog phone');

		o = s.taboption('main', form.Value, 'hotline', _('Hotline number'),
			_('Dialled as soon as the handset is lifted (e.g. a parent\'s number). Empty: normal dial tone.'));
		o.validate = function(sid, v) { return (!v || /^[+0-9*#]+$/.test(v)) ? true : _('Digits, +, * and # only'); };

		o = s.taboption('main', form.ListValue, 'digit_timeout', _('Dial after'),
			_('Seconds of silence after the last digit before the number is dialled. Press # to dial at once.'));
		[ '2', '3', '4', '5', '6', '8' ].forEach(function(v) { o.value(v, _('%s s').format(v)); });
		o.default = '4';

		o = s.taboption('line', form.ListValue, 'region', _('Tones and ringing'),
			_('Dial tone, busy and ringback tones and the ring rhythm of this country.'));
		Object.keys(common.REGIONS).forEach(function(k) { o.value(k, common.REGIONS[k]); });
		o.default = 'ae';

		o = s.taboption('line', form.ListValue, 'cid', _('Caller ID'),
			_('How the caller\'s number is sent to the phone display. Most phones in Europe/UAE/Russia: FSK ETSI.'));
		o.value('fsk_etsi', 'FSK (ETSI)');
		o.value('fsk_bellcore', 'FSK (Bellcore, USA)');
		o.value('dtmf', 'DTMF');
		o.value('off', _('Off'));
		o.default = 'fsk_etsi';

		var gains = function(opt) {
			[ '-6', '-3', '0', '3', '6' ].forEach(function(v) { opt.value(v, (v > 0 ? '+' : '') + v + ' dB'); });
			opt.default = '0';
		};
		o = s.taboption('line', form.ListValue, 'gain_rx', _('Earpiece volume'));
		gains(o);
		o = s.taboption('line', form.ListValue, 'gain_tx', _('Microphone level'));
		gains(o);

		o = s.taboption('line', form.Value, 'flash_min', _('Flash: shortest (ms)'),
			_('A hook flash (R key) between these two times is a flash, longer is a hang-up.'));
		o.datatype = 'range(50,1000)';
		o.placeholder = '100';
		o = s.taboption('line', form.Value, 'flash_max', _('Flash: longest (ms)'));
		o.datatype = 'range(100,1500)';
		o.placeholder = '600';

		poll.add(function() {
			return common.status().then(function(st) { lastStatus = st; paintStates(); });
		}, 5);

		return m.render();
	}
});
