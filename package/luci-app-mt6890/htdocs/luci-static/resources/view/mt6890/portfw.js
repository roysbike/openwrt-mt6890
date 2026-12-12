'use strict';
'require view';
'require rpc';
'require uci';
'require ui';

/*
 * Network > Port forwarding (fork addition): "service -> device -> port"
 * table over firewall redirect sections (src wan, target DNAT). Warns when
 * the internet address is a carrier-NAT / private one: then nothing from the
 * internet reaches the router and forwards cannot work.
 */

var callLeases = rpc.declare({ object: 'luci-rpc', method: 'getDHCPLeases', expect: { dhcp_leases: [] } });
var callIfaces = rpc.declare({ object: 'network.interface', method: 'dump', expect: { interface: [] } });

var PRESETS = [
	[ '', _('Custom'), '', '' ],
	[ 'Web server', 'HTTP', 'tcp', '80' ],
	[ 'Secure web', 'HTTPS', 'tcp', '443' ],
	[ 'SSH', 'SSH', 'tcp', '22' ],
	[ 'Remote desktop', 'RDP', 'tcp', '3389' ],
	[ 'Plex', 'Plex', 'tcp', '32400' ],
	[ 'Minecraft', 'Minecraft', 'tcp', '25565' ],
	[ 'WireGuard', 'WireGuard', 'udp', '51820' ]
];

function isPrivate(ip) {
	return /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|169\.254\.)/.test(ip || '');
}
function portOk(v) {
	var m = /^(\d{1,5})(?:-(\d{1,5}))?$/.exec(v || '');
	return m && +m[1] >= 1 && +m[1] <= 65535 && (!m[2] || (+m[2] >= +m[1] && +m[2] <= 65535));
}
function protoName(p) { p = L.toArray(p).join(' '); return p == 'tcp udp' || p == 'udp tcp' || p == 'tcpudp' ? 'TCP+UDP' : (p || 'tcp udp').toUpperCase().replace(' ', '+'); }

return view.extend({
	load: function() {
		return Promise.all([ uci.load('firewall'), uci.load('dhcp'), L.resolveDefault(callLeases(), []), L.resolveDefault(callIfaces(), []) ]);
	},

	devices: function(leases) {
		var by = {};
		uci.sections('dhcp', 'host').forEach(function(h) { if (h.ip) by[h.ip] = h.label || h.name || h.ip; });
		leases.forEach(function(l) { if (l.ipaddr && !by[l.ipaddr]) by[l.ipaddr] = l.hostname || l.ipaddr; });
		return Object.keys(by).sort(function(a, b) {
			return a.split('.').map(Number).reduce(function(x, y) { return x * 256 + y; }, 0) - b.split('.').map(Number).reduce(function(x, y) { return x * 256 + y; }, 0);
		}).map(function(ip) { return [ ip, by[ip] ]; });
	},

	rules: function() {
		return uci.sections('firewall', 'redirect').filter(function(s) {
			return (s.target || 'DNAT') == 'DNAT' && (s.src || 'wan') == 'wan';
		});
	},

	edit: function(s, devs) {
		var self = this, isNew = !s;
		s = s || {};
		var preset = E('select', { 'class': 'cbi-input-select', 'change': function() {
			var p = PRESETS[this.selectedIndex];
			if (!p[0]) return;
			name.value = p[1]; proto.value = p[2]; ext.value = p[3]; int.value = p[3];
		} }, PRESETS.map(function(p) { return E('option', [ p[0] ? p[0] + ' (' + p[2].toUpperCase() + ' ' + p[3] + ')' : p[1] ]); }));
		var name = E('input', { 'class': 'cbi-input-text', 'value': s.name || '', 'placeholder': _('e.g. Home camera') });
		var proto = E('select', { 'class': 'cbi-input-select' }, [ [ 'tcp', 'TCP' ], [ 'udp', 'UDP' ], [ 'tcp udp', 'TCP+UDP' ] ].map(function(p) {
			return E('option', { 'value': p[0], 'selected': L.toArray(s.proto).join(' ') == p[0] ? '' : null }, [ p[1] ]);
		}));
		var ext = E('input', { 'class': 'cbi-input-text', 'value': s.src_dport || '', 'placeholder': '8080' });
		var dev = E('select', { 'class': 'cbi-input-select' }, devs.map(function(d) {
			return E('option', { 'value': d[0], 'selected': s.dest_ip == d[0] ? '' : null }, [ d[1] == d[0] ? d[0] : d[1] + ' (' + d[0] + ')' ]);
		}).concat([ E('option', { 'value': '' , 'selected': s.dest_ip && !devs.some(function(d) { return d[0] == s.dest_ip; }) ? '' : null }, [ _('Other address…') ]) ]));
		var other = E('input', { 'class': 'cbi-input-text', 'value': s.dest_ip || '', 'placeholder': '192.168.70.50' });
		var int = E('input', { 'class': 'cbi-input-text', 'value': s.dest_port || '', 'placeholder': _('same as outside') });
		var on = E('input', { 'type': 'checkbox', 'checked': s.enabled == '0' ? null : '' });
		var err = E('p', { 'style': 'color:#c0262d' });
		var row = function(t, w, d) {
			return E('div', { 'class': 'cbi-value' }, [ E('label', { 'class': 'cbi-value-title' }, [ t ]),
				E('div', { 'class': 'cbi-value-field' }, [ w, d ? E('div', { 'class': 'cbi-value-description' }, [ d ]) : '' ]) ]);
		};
		var otherRow = row(_('Address'), other);
		var sync = function() { otherRow.style.display = dev.value ? 'none' : ''; };
		dev.addEventListener('change', sync); sync();
		ui.showModal(isNew ? _('New port forward') : _('Port forward'), [
			isNew ? row(_('Service'), preset) : '',
			row(_('Name'), name),
			row(_('Protocol'), proto),
			row(_('Outside port'), ext, _('Port on the internet address; a range like 5000-5010 is fine.')),
			row(_('Device'), dev, _('Give the device a fixed address on Home network so the forward keeps working.')),
			otherRow,
			row(_('Device port'), int, _('Empty: the same as the outside port.')),
			row(_('Active'), E('label', [ on, ' ', _('forward now') ])),
			err,
			E('div', { 'class': 'right' }, [
				!isNew ? E('button', { 'class': 'btn cbi-button-negative', 'style': 'float:left', 'click': function() {
					uci.remove('firewall', s['.name']); ui.hideModal();
					return uci.save().then(function() { return ui.changes.apply(true); });
				} }, [ _('Delete') ]) : '',
				E('button', { 'class': 'btn', 'click': ui.hideModal }, [ _('Cancel') ]), ' ',
				E('button', { 'class': 'btn cbi-button-positive', 'click': function() {
					var ip = dev.value || other.value.trim();
					if (!name.value.trim()) return err.textContent = _('Give it a name.');
					if (!portOk(ext.value)) return err.textContent = _('Outside port: a number 1-65535 or a range.');
					if (int.value && !portOk(int.value)) return err.textContent = _('Device port: a number 1-65535 or a range.');
					if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(ip)) return err.textContent = _('Pick a device or type its address.');
					var clash = self.rules().filter(function(r) {
						return r['.name'] != s['.name'] && r.src_dport == ext.value && r.enabled != '0' &&
							L.toArray(r.proto).join(' ').split(' ').some(function(p) { return proto.value.split(' ').indexOf(p) >= 0; });
					})[0];
					if (clash && on.checked) return err.textContent = _('Port %s is already forwarded by "%s".').format(ext.value, clash.name);
					var sid = s['.name'] || uci.add('firewall', 'redirect');
					uci.set('firewall', sid, 'name', name.value.trim());
					uci.set('firewall', sid, 'src', 'wan');
					uci.set('firewall', sid, 'dest', 'lan');
					uci.set('firewall', sid, 'target', 'DNAT');
					uci.set('firewall', sid, 'proto', proto.value);
					uci.set('firewall', sid, 'src_dport', ext.value);
					uci.set('firewall', sid, 'dest_ip', ip);
					uci.set('firewall', sid, 'dest_port', int.value || null);
					uci.set('firewall', sid, 'enabled', on.checked ? null : '0');
					ui.hideModal();
					return uci.save().then(function() { return ui.changes.apply(true); });
				} }, [ _('Save') ])
			])
		]);
	},

	render: function(data) {
		var self = this, devs = this.devices(data[2]);
		var wanIps = [];
		data[3].forEach(function(i) {
			if (/^wan/.test(i.interface) && i.up) (i['ipv4-address'] || []).forEach(function(a) { wanIps.push(a.address); });
		});
		var cgnat = wanIps.length && wanIps.every(isPrivate);
		var names = {}; devs.forEach(function(d) { names[d[0]] = d[1]; });

		var rows = this.rules().map(function(s) {
			var off = s.enabled == '0';
			return E('tr', { 'class': 'tr', 'style': off ? 'opacity:.55' : '' }, [
				E('td', { 'class': 'td' }, [ E('strong', [ s.name || _('Unnamed') ]), off ? E('div', { 'style': 'font-size:12px' }, [ _('paused') ]) : '' ]),
				E('td', { 'class': 'td' }, [ protoName(s.proto) + ' ' + (s.src_dport || _('all')) ]),
				E('td', { 'class': 'td' }, [ (names[s.dest_ip] && names[s.dest_ip] != s.dest_ip ? names[s.dest_ip] + ' · ' : '') + (s.dest_ip || '?') + ':' + (s.dest_port || s.src_dport || '') ]),
				E('td', { 'class': 'td right' }, [ E('button', { 'class': 'btn cbi-button-action', 'click': function() { self.edit(s, devs); } }, [ _('Edit') ]) ])
			]);
		});

		return E([], [
			E('h2', [ _('Port forwarding') ]),
			E('div', { 'class': 'cbi-map-descr' }, [ _('Open a port on your internet address and pass it to a device at home, e.g. a camera, a game server or remote desktop.') ]),
			cgnat ? E('div', { 'class': 'alert-message warning' }, [
				E('strong', [ _('Your internet address %s is not public.').format(wanIps.join(', ')) ]), ' ',
				_('The mobile operator shares one address between many customers (carrier NAT), so connections from the internet do not reach this router and port forwards will not work over 5G. Ask the operator for a public IP, use the cable internet port, or reach home through a VPN instead.')
			]) : '',
			E('div', { 'class': 'cbi-section' }, [
				E('div', { 'style': 'display:flex;justify-content:space-between;align-items:center' }, [
					E('h3', { 'style': 'margin:0' }, [ _('Forwards') ]),
					E('button', { 'class': 'btn cbi-button-add', 'click': function() { self.edit(null, devs); } }, [ _('Add') ])
				]),
				E('table', { 'class': 'table' }, [
					E('tr', { 'class': 'tr table-titles' }, [ _('Name'), _('Outside'), _('To device'), '' ].map(function(t) { return E('th', { 'class': 'th' }, [ t ]); }))
				].concat(rows.length ? rows : [ E('tr', { 'class': 'tr placeholder' }, [ E('td', { 'class': 'td' }, [ _('No port forwards.') ]) ]) ]))
			])
		]);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
