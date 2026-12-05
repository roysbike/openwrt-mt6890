'use strict';
'require view';
'require form';
'require poll';
'require rpc';
'require uci';

/* Network > Ethernet WAN: /etc/config/ethwan, applied by
   /etc/init.d/mt6890-ethwan (reload trigger on Save & Apply). */
var ifDump = rpc.declare({
	object: 'network.interface',
	method: 'dump',
	expect: { 'interface': [] }
});

function badge(text, ok) {
	return E('span', {
		'class': 'label',
		'style': 'background:' + (ok ? '#2e7d32' : '#757575') + ';color:#fff;padding:2px 6px;border-radius:3px'
	}, [ text ]);
}

function renderStatus(box, ifaces) {
	var rows = [ [ 'ethwan', _('Ethernet') ], [ 'wan', _('5G') ] ].map(function(d) {
		var i = (ifaces || []).filter(function(x) { return x.interface == d[0]; })[0];
		var addr = i && i['ipv4-address'] && i['ipv4-address'][0];
		return E('tr', { 'class': 'tr' }, [
			E('td', { 'class': 'td' }, [ d[1] + ' (' + d[0] + ')' ]),
			E('td', { 'class': 'td' }, [ i ? badge(i.up ? _('up') : _('down'), i.up) : badge(_('not configured'), false) ]),
			E('td', { 'class': 'td' }, [ addr ? addr.address + '/' + addr.mask : '-' ]),
			E('td', { 'class': 'td' }, [ i && i.metric != null ? String(i.metric) : '-' ])
		]);
	});
	box.replaceChildren(E('table', { 'class': 'table' }, [
		E('tr', { 'class': 'tr table-titles' }, [ _('Uplink'), _('State'), _('Address'), _('Metric') ].map(function(h) {
			return E('th', { 'class': 'th' }, [ h ]);
		}))
	].concat(rows)));
}

return view.extend({
	load: function() {
		return Promise.all([ uci.load('ethwan'), L.resolveDefault(ifDump(), []) ]);
	},

	render: function(data) {
		var m, s, o;

		m = new form.Map('ethwan', _('Ethernet WAN'),
			_('Use the second LAN port as an internet uplink (cable modem, fibre ONT, another router) with automatic failover to 5G. ' +
			  'Failover is done by mwan3 (Network > MultiWAN Manager). The uplink protocol (DHCP by default, static, PPPoE) ' +
			  'is set on Network > Interfaces > ethwan once the mode is enabled.'));

		s = m.section(form.NamedSection, 'main', 'ethwan', _('Port mode'));

		o = s.option(form.ListValue, 'mode', _('Mode'));
		o.value('lan', _('LAN port (default)'));
		o.value('failover', _('Internet uplink with 5G failover'));
		o.default = 'lan';

		o = s.option(form.ListValue, 'primary', _('Primary uplink'),
			_('The other uplink takes over when the primary stops answering pings.'));
		o.value('ethwan', _('Ethernet, 5G as backup'));
		o.value('wan', _('5G, Ethernet as backup'));
		o.default = 'ethwan';
		o.depends('mode', 'failover');

		o = s.option(form.ListValue, 'device', _('Port'),
			_('Switch VLAN of the port. eth0.2 is the port next to the default LAN port (stock LAN/WAN port).'));
		o.value('eth0.2', 'eth0.2');
		o.value('eth0.3', 'eth0.3');
		o.value('eth0.4', 'eth0.4');
		o.default = 'eth0.2';
		o.depends('mode', 'failover');

		var box = E('div', { 'class': 'cbi-section-node' });
		renderStatus(box, data[1]);
		poll.add(function() {
			return L.resolveDefault(ifDump(), []).then(function(r) { renderStatus(box, r); });
		}, 5);

		return m.render().then(function(node) {
			node.appendChild(E('div', { 'class': 'cbi-section' }, [ E('h3', _('Uplinks')), box ]));
			return node;
		});
	}
});
