'use strict';
'require view';
'require form';
'require uci';

/* Telephony > Settings: service switch, listener ports, TLS, dialling. */

return view.extend({
	load: function() {
		return uci.load('sipgw');
	},

	render: function() {
		var m, s, o;

		m = new form.Map('sipgw', _('Telephony settings'));

		s = m.section(form.NamedSection, 'general', 'general');
		s.tab('main', _('General'));
		s.tab('security', _('Security'));

		o = s.taboption('main', form.Flag, 'enabled', _('Telephony on'),
			_('Off stops the PBX and the analog phone bridge and keeps them off after a reboot (frees about 30 MB of memory). Settings are kept.'));
		o.rmempty = false;

		o = s.taboption('main', form.Value, 'echo_ext', _('Echo test number'),
			_('Call it to hear yourself: checks microphone, speaker and delay.'));
		o.placeholder = '*43';
		o.validate = function(id, v) { return (!v || /^[0-9*#]+$/.test(v)) ? true : _('Digits, * and # only'); };

		o = s.taboption('main', form.Flag, 'ru_8_prefix', _('Russian 8-prefix'),
			_('Treat 11-digit numbers starting with 8 (8 916 …) as +7.'));
		o.default = '1';

		o = s.taboption('main', form.Value, 'udp_port', _('Port for phones (UDP)'));
		o.datatype = 'port';
		o.placeholder = '5060';

		o = s.taboption('main', form.Value, 'tls_port', _('Port for phones and providers (TLS)'));
		o.datatype = 'port';
		o.placeholder = '5061';

		o = s.taboption('security', form.Flag, 'tls_verify', _('Check provider certificates'),
			_('Refuse to talk to a server whose TLS certificate is not valid. Keep on.'));
		o.default = '1';

		o = s.taboption('security', form.Flag, 'tls_wildcard', _('Accept wildcard certificates'),
			_('Needed for Zadarma (*.zadarma.com). The certificate is still checked.'));
		o.default = '1';
		o.depends('tls_verify', '1');

		o = s.taboption('security', form.DummyValue, '_lan', _('Exposure'));
		o.textvalue = function() {
			return _('Phones can register only from the local network: the firewall blocks these ports from the internet.');
		};

		return m.render();
	}
});
