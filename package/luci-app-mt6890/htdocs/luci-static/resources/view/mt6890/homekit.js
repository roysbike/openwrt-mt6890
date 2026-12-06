'use strict';
'require view';
'require form';
'require rpc';
'require uci';
'require ui';
'require poll';

/*
 * System > HomeKit (fork addition): the router as a HomeKit bridge
 * (mt6890-homekit, brutella/hap). Shows the setup code, pairing state, and
 * which devices count as "someone at home".
 */

var callStatus = rpc.declare({ object: 'luci.homekit', method: 'status', expect: { '': {} } });
var callUnpair = rpc.declare({ object: 'luci.homekit', method: 'unpair' });
var callLeases = rpc.declare({ object: 'luci-rpc', method: 'getDHCPLeases', expect: { dhcp_leases: [] } });

function fmtPin(p) { return p && p.length == 8 ? p.substr(0, 3) + '-' + p.substr(3, 2) + '-' + p.substr(5) : '—'; }

return view.extend({
	load: function() {
		return Promise.all([ uci.load('mt6890-homekit'), uci.load('dhcp'), L.resolveDefault(callLeases(), []), L.resolveDefault(callStatus(), {}) ]);
	},

	statusBox: function(st) {
		var on = uci.get('mt6890-homekit', 'main', 'enabled') == '1';
		var paired = st.pairings > 0;
		return E('div', { 'class': 'cbi-section' }, [
			E('div', { 'style': 'display:flex;gap:28px;align-items:center;flex-wrap:wrap' }, [
				E('div', { 'style': 'font:700 30px/1 monospace;letter-spacing:2px;padding:14px 18px;border:2px solid currentColor;border-radius:10px' }, [ fmtPin(st.pin) ]),
				E('div', [
					E('div', { 'style': 'font-size:16px;font-weight:600' }, [
						!on ? _('Bridge is off') : !st.running ? _('Starting…') : paired ? _('Added to Apple Home') : _('Ready to add') ]),
					E('div', { 'style': 'margin-top:6px;max-width:560px;font-size:13px;opacity:.8' }, [
						paired ? _('Accessories appear in the Home app under the room you chose. Apple TV keeps them reachable when you are away.')
							: _('On the iPhone (same Wi-Fi): Home → + → Add Accessory → More options… → "%s" → enter the code. iPhone warns about an uncertified accessory: tap Add Anyway.').format(uci.get('mt6890-homekit', 'main', 'name') || 'DWR-2000M') ])
				])
			])
		]);
	},

	render: function(data) {
		var self = this, leases = data[2], st = data[3] || {}, m, s, o;
		var box = E('div', [ this.statusBox(st) ]);
		poll.add(function() { return L.resolveDefault(callStatus(), {}).then(function(r) { box.replaceChildren(self.statusBox(r)); }); }, 10);

		var known = {};
		uci.sections('dhcp', 'host').forEach(function(h) { if (h.mac) L.toArray(h.mac).forEach(function(x) { known[x.toUpperCase()] = h.label || h.name || h.ip; }); });
		leases.forEach(function(l) { if (l.macaddr && !known[l.macaddr.toUpperCase()]) known[l.macaddr.toUpperCase()] = l.hostname || l.ipaddr; });

		m = new form.Map('mt6890-homekit', _('HomeKit'),
			_('The router shows up in Apple Home as a bridge with sensors: who is at home (by their phone on Wi-Fi) and whether the internet works. Use them in automations, e.g. "when the last person leaves".'));

		s = m.section(form.NamedSection, 'main', 'homekit');
		o = s.option(form.Flag, 'enabled', _('Enabled'));
		o.rmempty = false;
		o = s.option(form.Value, 'name', _('Name in Home'));
		o.placeholder = 'DWR-2000M';
		o.validate = function(id, v) { return /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,30}$/.test(v || 'x') ? true : _('Letters, digits, space, . _ -'); };
		o = s.option(form.Flag, 'anyone', _('"Anyone home" sensor'), _('On while at least one of the devices below is at home.'));
		o.default = '1';
		o = s.option(form.Flag, 'internet', _('"Internet" sensor'), _('A contact sensor: closed while the router is online, open when the internet is down.'));
		o.default = '1';
		o = s.option(form.ListValue, 'away', _('Away after'), _('Phones sleep their Wi-Fi; a person counts as gone only after this long without their phone.'));
		[ [ '5', _('5 minutes') ], [ '10', _('10 minutes') ], [ '20', _('20 minutes') ], [ '30', _('30 minutes') ] ].forEach(function(x) { o.value(x[0], x[1]); });
		o.default = '10';

		s = m.section(form.GridSection, 'device', _('People (their phones)'),
			_('Each device becomes an occupancy sensor. Pick phones that stay with the person. Turn off "Private Wi-Fi address" for this network on the iPhone, otherwise it can change its address.'));
		s.addremove = true;
		s.anonymous = true;
		s.nodescriptions = true;
		o = s.option(form.Value, 'name', _('Name'));
		o.placeholder = _('e.g. Anna');
		o.rmempty = false;
		o = s.option(form.Value, 'mac', _('Device'));
		Object.keys(known).sort(function(a, b) { return known[a].localeCompare(known[b]); }).forEach(function(mac) {
			o.value(mac, known[mac] + ' (' + mac + ')');
		});
		o.datatype = 'macaddr';
		o.rmempty = false;

		return m.render().then(function(node) {
			return E([], [ box, node,
				E('div', { 'class': 'cbi-section' }, [
					E('h3', [ _('Pairing') ]),
					E('p', [ _('Remove the bridge in the Home app first, then reset here to add it again (a new home, a new iPhone).') ]),
					E('button', { 'class': 'btn cbi-button-negative', 'click': function() {
						if (!confirm(_('Forget all Apple Home pairings of this router?'))) return;
						return callUnpair().then(function() { ui.addNotification(null, E('p', [ _('Pairings removed. The bridge can be added again.') ]), 'info'); });
					} }, [ _('Reset pairing') ])
				])
			]);
		});
	}
});
