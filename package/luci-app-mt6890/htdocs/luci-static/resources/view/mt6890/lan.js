'use strict';
'require view';
'require rpc';
'require uci';
'require ui';
'require fs';
'require poll';
'require validation';

/*
 * Network > Home network (fork addition): the router's address and address
 * range, and every device seen on the home network with what can be done to
 * it - a name, a fixed address, no internet. Changes are uci edits applied
 * with LuCI's checked apply (rolled back if the router stops answering).
 *
 * Storage: name / fixed address = a dhcp "host" section per device (mac,
 * name, ip; option label keeps the name as typed); blocking = a firewall
 * rule lan -> wan for the device's MAC named "mt6890-block <MAC>".
 */

var callClients = rpc.declare({ object: 'luci.mt6890', method: 'clients', expect: { clients: [] } });
var callLeases = rpc.declare({ object: 'luci-rpc', method: 'getDHCPLeases', expect: { dhcp_leases: [] } });
var callHints = rpc.declare({ object: 'luci-rpc', method: 'getHostHints', expect: { '': {} } });
var callIwDevices = rpc.declare({ object: 'iwinfo', method: 'devices', expect: { devices: [] } });
var callIwInfo = rpc.declare({ object: 'iwinfo', method: 'info', params: [ 'device' ] });
var callAssoc = rpc.declare({ object: 'iwinfo', method: 'assoclist', params: [ 'device' ], expect: { results: [] } });

var BLOCK = 'mt6890-block ';

var CSS = [
	'.hn-top{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px;margin:4px 0 6px}',
	'.hn-k{font-size:12px;color:var(--u-text-3,#6b7686);text-transform:uppercase;letter-spacing:.04em}',
	'.hn-v{font-size:17px;font-weight:600;margin-top:2px}',
	'.hn-bar{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:4px 0 10px}',
	'.hn-bar input{max-width:16em}',
	'.hn-name{font-weight:600}.hn-sub{font-size:12px;color:var(--u-text-3,#6b7686)}',
	'.hn-dot{display:inline-block;width:8px;height:8px;border-radius:50%;background:#c3c9d2;margin-right:6px;vertical-align:middle}',
	'.hn-dot.on{background:#2fb565}',
	'.hn-tag{display:inline-block;font-size:11.5px;line-height:17px;padding:0 7px;border-radius:9px;background:var(--u-surface-2,#eef1f5);color:var(--u-text-2,#4b5563);margin-right:4px}',
	'.hn-tag.fix{background:#e8f0fe;color:#1d6fd1}.hn-tag.blk{background:#fde8e8;color:#c0262d}',
	'.hn-off td{opacity:.6}',
	'.hn-sig{display:inline-flex;gap:2px;align-items:flex-end;height:12px;margin-left:6px;vertical-align:middle}',
	'.hn-sig i{width:3px;background:#c3c9d2;border-radius:1px}.hn-sig i.f{background:#2fb565}',
	'.hn-m{display:none}',
	'@media (max-width:640px){.hn-t th:nth-child(2),.hn-t th:nth-child(3),.hn-t th:nth-child(4),.hn-t td:nth-child(2),.hn-t td:nth-child(3),.hn-t td:nth-child(4){display:none}.hn-m{display:block;font-size:12.5px;margin-top:2px}}'
].join('\n');

function macNorm(m) { return (m || '').toUpperCase(); }

/* locally administered = randomised "private Wi-Fi address" */
function isPrivateMac(m) { return /^.[26AE]/i.test(m || ''); }

function ip2n(ip) { return ip.split('.').reduce(function(a, b) { return a * 256 + (+b); }, 0); }
function n2ip(n) { return [ n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255 ].join('.'); }

function sigBars(dbm) {
	var n = dbm >= -55 ? 4 : dbm >= -65 ? 3 : dbm >= -75 ? 2 : 1;
	return E('span', { 'class': 'hn-sig', 'title': dbm + ' dBm' }, [ 3, 6, 9, 12 ].map(function(h, i) {
		return E('i', { 'class': i < n ? 'f' : '', 'style': 'height:' + h + 'px' });
	}));
}

/* dhcp host sections by MAC (a host may list several MACs) */
function hostByMac() {
	var map = {};
	uci.sections('dhcp', 'host').forEach(function(s) {
		var macs = L.toArray(s.mac).join(' ').split(/\s+/);
		macs.forEach(function(m) { if (m) map[macNorm(m)] = s; });
	});
	return map;
}

function blockByMac() {
	var map = {};
	uci.sections('firewall', 'rule').forEach(function(s) {
		if ((s.name || '').indexOf(BLOCK) === 0 && s.enabled !== '0')
			L.toArray(s.src_mac).forEach(function(m) { map[macNorm(m)] = s; });
	});
	return map;
}

function hostname(label) {
	return (label || '').normalize('NFKD').replace(/[^A-Za-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').substring(0, 63);
}

return view.extend({
	load: function() {
		return Promise.all([ uci.load('network'), uci.load('dhcp'), uci.load('firewall') ]);
	},

	gather: function() {
		return Promise.all([
			L.resolveDefault(callClients(), []),
			L.resolveDefault(callLeases(), []),
			L.resolveDefault(callHints(), {}),
			L.resolveDefault(callIwDevices(), []).then(function(devs) {
				devs = devs.filter(function(d) { return !/^apcli/.test(d); });
				return Promise.all(devs.map(function(d) {
					return Promise.all([ L.resolveDefault(callIwInfo(d), {}), L.resolveDefault(callAssoc(d), []) ])
						.then(function(r) { return { dev: d, info: r[0], assoc: r[1] }; });
				}));
			})
		]);
	},

	/* one row per MAC: neighbours (online now), leases, fixed hosts, Wi-Fi */
	devices: function(r) {
		var by = {}, hosts = hostByMac(), blocks = blockByMac();
		var get = function(mac) { mac = macNorm(mac); return by[mac] || (by[mac] = { mac: mac }); };
		r[0].forEach(function(c) {
			var d = get(c.mac); d.ip = d.ip || c.ip;
			if (c.state != 'STALE') d.online = true;
			d.seen = true;
		});
		r[1].forEach(function(l) {
			if (!l.macaddr) return;
			var d = get(l.macaddr); d.ip = d.ip || l.ipaddr; d.hostname = l.hostname; d.lease = l.expires;
		});
		Object.keys(r[2] || {}).forEach(function(m) {
			var h = r[2][m]; if (!by[macNorm(m)]) return;
			var d = by[macNorm(m)]; d.hostname = d.hostname || h.name; d.ip = d.ip || (h.ipaddrs || h.ipv4 || [])[0];
		});
		r[3].forEach(function(w) {
			var band = (w.info.frequency || 0) > 4000 ? '5 GHz' : '2.4 GHz';
			(w.assoc || []).forEach(function(a) {
				var d = get(a.mac); d.wifi = band; d.ssid = w.info.ssid; d.signal = a.signal; d.online = true;
				d.since = a.connected_time;
			});
		});
		Object.keys(hosts).forEach(function(m) {
			var d = get(m), h = hosts[m];
			d.host = h; d.label = h.label || h.name; d.fixed = h.ip;
			if (!d.ip && h.ip) d.ip = h.ip;
		});
		Object.keys(blocks).forEach(function(m) { get(m).block = blocks[m]; });
		return Object.keys(by).map(function(k) { return by[k]; }).filter(function(d) {
			return d.seen || d.lease || d.wifi || d.host || d.block;
		}).sort(function(a, b) {
			if (!!b.online - !!a.online) return !!b.online - !!a.online;
			return (a.ip ? ip2n(a.ip) : 1e10) - (b.ip ? ip2n(b.ip) : 1e10);
		});
	},

	lan: function() {
		var n = uci.get('network', 'lan') || {}, h = uci.get('dhcp', 'lan') || {};
		var ip = n.ipaddr || '192.168.1.1', mask = n.netmask || '255.255.255.0';
		if (/\//.test(ip)) { var p = ip.split('/'); ip = p[0]; mask = n2ip((0xffffffff << (32 - p[1])) >>> 0); }
		var net = (ip2n(ip) & ip2n(mask)) >>> 0, start = +(h.start || 100), limit = +(h.limit || 150);
		return { ip: ip, mask: mask, net: net, start: start, limit: limit, lease: h.leasetime || '12h',
			first: n2ip(net + start), last: n2ip(net + start + limit - 1), dhcp: h.ignore != '1' };
	},

	apply: function() {
		return uci.save().then(function() { return ui.changes.apply(true); });
	},

	editRouter: function() {
		var self = this, l = this.lan();
		var ip = E('input', { 'class': 'cbi-input-text', 'value': l.ip });
		var first = E('input', { 'class': 'cbi-input-text', 'value': l.first });
		var last = E('input', { 'class': 'cbi-input-text', 'value': l.last });
		var lease = E('select', { 'class': 'cbi-input-select' }, [ '1h', '6h', '12h', '24h', '7d' ].map(function(v) {
			return E('option', { 'value': v, 'selected': v == l.lease ? '' : null }, [ v ]);
		}));
		var err = E('p', { 'style': 'color:#c0262d' });
		var row = function(t, w, d) {
			return E('div', { 'class': 'cbi-value' }, [ E('label', { 'class': 'cbi-value-title' }, [ t ]),
				E('div', { 'class': 'cbi-value-field' }, [ w, d ? E('div', { 'class': 'cbi-value-description' }, [ d ]) : '' ]) ]);
		};
		ui.showModal(_('Router address'), [
			row(_('Router address'), ip, _('Network mask stays %s. Changing the address moves you to the new address; reconnect devices afterwards.').format(l.mask)),
			row(_('First address given out'), first),
			row(_('Last address given out'), last),
			row(_('Address kept for'), lease, _('How long a device keeps its address when it is away.')),
			err,
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, [ _('Cancel') ]), ' ',
				E('button', { 'class': 'btn cbi-button-positive', 'click': function() {
					var v4 = /^(\d{1,3}\.){3}\d{1,3}$/, m = ip2n(l.mask);
					if (![ ip.value, first.value, last.value ].every(function(x) { return v4.test(x) && x.split('.').every(function(o) { return +o <= 255; }); }))
						return err.textContent = _('Addresses must look like 192.168.70.1');
					var nip = ip2n(ip.value), net = (nip & m) >>> 0, f = ip2n(first.value), t = ip2n(last.value);
					if (((f & m) >>> 0) != net || ((t & m) >>> 0) != net)
						return err.textContent = _('The range must be in the same network as the router (%s).').format(n2ip(net) + '/' + l.mask);
					if (t < f) return err.textContent = _('The last address is before the first one.');
					if (nip >= f && nip <= t) return err.textContent = _('The router address must be outside the range.');
					uci.set('dhcp', 'lan', 'start', String(f - net));
					uci.set('dhcp', 'lan', 'limit', String(t - f + 1));
					uci.set('dhcp', 'lan', 'leasetime', lease.value);
					var moved = ip.value != l.ip;
					if (moved) uci.set('network', 'lan', 'ipaddr', ip.value);
					ui.hideModal();
					if (!moved) return self.apply();
					/* the browser loses the old address: apply unchecked, then go */
					return uci.save().then(function() { return ui.changes.apply(false); }).then(function() {
						ui.showModal(_('Router moved'), [ E('p', [ _('Open the router at '), E('a', { 'href': 'http://' + ip.value + '/' }, [ 'http://' + ip.value + '/' ]), _(' once your device has a new address (reconnect Wi-Fi or cable).') ]) ]);
					});
				} }, [ _('Save') ])
			])
		]);
	},

	editDevice: function(d) {
		var self = this, l = this.lan();
		var name = E('input', { 'class': 'cbi-input-text', 'value': d.label || d.hostname || '', 'placeholder': _('e.g. Living room TV') });
		var fix = E('input', { 'type': 'checkbox', 'checked': d.fixed ? '' : null });
		var ip = E('input', { 'class': 'cbi-input-text', 'value': d.fixed || d.ip || '' });
		var blk = E('input', { 'type': 'checkbox', 'checked': d.block ? '' : null });
		var err = E('p', { 'style': 'color:#c0262d' });
		var row = function(t, w, desc) {
			return E('div', { 'class': 'cbi-value' }, [ E('label', { 'class': 'cbi-value-title' }, [ t ]),
				E('div', { 'class': 'cbi-value-field' }, [ w, desc ? E('div', { 'class': 'cbi-value-description' }, [ desc ]) : '' ]) ]);
		};
		ui.showModal(_('Device %s').format(d.label || d.hostname || d.mac), [
			E('p', { 'class': 'hn-sub' }, [ 'MAC ', d.mac, isPrivateMac(d.mac) ? ' · ' + _('private Wi-Fi address: the phone may change it per network') : '' ]),
			row(_('Name'), name, _('Shown here and used as its network name.')),
			row(_('Fixed address'), E('label', [ fix, ' ', _('always give this device the same address') ])),
			row(_('Address'), ip, _('Router network: %s.').format(n2ip(l.net) + '/' + l.mask)),
			row(_('Internet'), E('label', [ blk, ' ', _('block internet for this device') ]),
				_('It still reaches the router and other home devices.')),
			err,
			E('div', { 'class': 'right' }, [
				d.host ? E('button', { 'class': 'btn cbi-button-negative', 'style': 'float:left', 'click': function() {
					uci.remove('dhcp', d.host['.name']);
					ui.hideModal(); return self.apply();
				} }, [ _('Forget name and address') ]) : '',
				E('button', { 'class': 'btn cbi-button-action', 'title': _('Wake-on-LAN: switch on a computer that is asleep or off (wired, WoL enabled in its settings)'), 'click': function(ev) {
					var b = ev.currentTarget; b.disabled = true;
					return fs.exec('/usr/bin/etherwake', [ '-D', '-i', 'br-lan', d.mac ]).then(function(r) {
						ui.addNotification(null, E('p', [ r && r.code == 0 ? _('Wake-up packet sent to %s.').format(d.label || d.hostname || d.mac) : _('Could not send the wake-up packet.') ]), r && r.code == 0 ? 'info' : 'error');
					}).finally(function() { b.disabled = false; });
				} }, [ _('Wake up') ]), ' ',
				E('button', { 'class': 'btn', 'click': ui.hideModal }, [ _('Cancel') ]), ' ',
				E('button', { 'class': 'btn cbi-button-positive', 'click': function() {
					var label = name.value.trim(), m = ip2n(l.mask);
					if (fix.checked) {
						if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(ip.value)) return err.textContent = _('Enter an address like %s').format(n2ip(l.net + 50));
						if (((ip2n(ip.value) & m) >>> 0) != l.net) return err.textContent = _('Use an address of the router network.');
						if (ip.value == l.ip) return err.textContent = _('That is the router address.');
						var taken = uci.sections('dhcp', 'host').filter(function(s) {
							return s.ip == ip.value && (!d.host || s['.name'] != d.host['.name']);
						})[0];
						if (taken) return err.textContent = _('%s is already fixed for another device.').format(ip.value);
					}
					var sid = d.host ? d.host['.name'] : null;
					if (label || fix.checked) {
						if (!sid) { sid = uci.add('dhcp', 'host'); uci.set('dhcp', sid, 'mac', d.mac); }
						var hn = hostname(label);
						uci.set('dhcp', sid, 'name', hn || null);
						uci.set('dhcp', sid, 'label', label && label != hn ? label : null);
						uci.set('dhcp', sid, 'ip', fix.checked ? ip.value : null);
						uci.set('dhcp', sid, 'dns', hn ? '1' : null);
					} else if (sid) {
						uci.remove('dhcp', sid);
					}
					if (blk.checked && !d.block) {
						var r = uci.add('firewall', 'rule');
						uci.set('firewall', r, 'name', BLOCK + d.mac);
						uci.set('firewall', r, 'src', 'lan');
						uci.set('firewall', r, 'dest', 'wan');
						uci.set('firewall', r, 'src_mac', d.mac);
						uci.set('firewall', r, 'proto', 'all');
						uci.set('firewall', r, 'target', 'REJECT');
					} else if (!blk.checked && d.block) {
						uci.remove('firewall', d.block['.name']);
					}
					ui.hideModal();
					return self.apply();
				} }, [ _('Save') ])
			])
		]);
	},

	renderTop: function() {
		var l = this.lan();
		return E('div', { 'class': 'cbi-section' }, [
			E('div', { 'style': 'display:flex;justify-content:space-between;align-items:center' }, [
				E('h3', { 'style': 'margin:0' }, [ _('Router') ]),
				E('button', { 'class': 'btn cbi-button-action', 'click': ui.createHandlerFn(this, 'editRouter') }, [ _('Edit') ])
			]),
			E('div', { 'class': 'hn-top' }, [
				E('div', [ E('div', { 'class': 'hn-k' }, [ _('Router address') ]), E('div', { 'class': 'hn-v' }, [ l.ip ]) ]),
				E('div', [ E('div', { 'class': 'hn-k' }, [ _('Addresses given out') ]), E('div', { 'class': 'hn-v' }, [ l.dhcp ? l.first + ' – ' + l.last.split('.').pop() : _('off') ]) ]),
				E('div', [ E('div', { 'class': 'hn-k' }, [ _('Address kept for') ]), E('div', { 'class': 'hn-v' }, [ l.lease ]) ]),
				E('div', [ E('div', { 'class': 'hn-k' }, [ _('Network') ]), E('div', { 'class': 'hn-v' }, [ n2ip(l.net) + '/' + (ip2n(l.mask).toString(2).replace(/0/g, '').length) ]) ])
			])
		]);
	},

	renderDevices: function(list, filter) {
		var self = this, q = (filter.q || '').toLowerCase();
		var rows = list.filter(function(d) {
			if (filter.online && !d.online) return false;
			if (!q) return true;
			return [ d.label, d.hostname, d.ip, d.mac ].join(' ').toLowerCase().indexOf(q) >= 0;
		}).map(function(d) {
			var conn = d.wifi ? E('span', [ 'Wi‑Fi ', d.wifi, d.signal ? sigBars(d.signal) : '' ])
				: (d.online ? _('Cable') : '—');
			var tags = [];
			if (d.fixed) tags.push(E('span', { 'class': 'hn-tag fix' }, [ _('fixed address') ]));
			if (d.block) tags.push(E('span', { 'class': 'hn-tag blk' }, [ _('no internet') ]));
			if (isPrivateMac(d.mac)) tags.push(E('span', { 'class': 'hn-tag' }, [ _('private address') ]));
			return E('tr', { 'class': 'tr' + (d.online ? '' : ' hn-off') }, [
				E('td', { 'class': 'td' }, [
					E('div', { 'class': 'hn-name' }, [ E('i', { 'class': 'hn-dot' + (d.online ? ' on' : '') }), d.label || d.hostname || _('Unknown device') ]),
					E('div', { 'class': 'hn-m' }, [ d.ip || '—', ' · ', conn.cloneNode ? conn.cloneNode(true) : conn ]),
					E('div', { 'class': 'hn-sub' }, [ d.mac ]),
					tags.length ? E('div', { 'style': 'margin-top:3px' }, tags) : ''
				]),
				E('td', { 'class': 'td' }, [ d.ip || '—' ]),
				E('td', { 'class': 'td' }, [ conn ]),
				E('td', { 'class': 'td' }, [ d.online ? _('online') : _('offline') ]),
				E('td', { 'class': 'td right' }, [ E('button', { 'class': 'btn cbi-button-action', 'click': function() { self.editDevice(d); } }, [ _('Edit') ]) ])
			]);
		});
		return E('table', { 'class': 'table hn-t' }, [
			E('tr', { 'class': 'tr table-titles' }, [ _('Device'), _('Address'), _('Connection'), _('State'), '' ].map(function(t) {
				return E('th', { 'class': 'th' }, [ t ]);
			}))
		].concat(rows.length ? rows : [ E('tr', { 'class': 'tr placeholder' }, [ E('td', { 'class': 'td' }, [ _('No devices.') ]) ]) ]));
	},

	render: function() {
		var self = this, box = E('div'), count = E('span', { 'class': 'hn-sub' }), last = [];
		var filter = { online: false, q: '' };
		var paint = function() {
			box.replaceChildren(self.renderDevices(last, filter));
			var on = last.filter(function(d) { return d.online; }).length;
			count.textContent = _('%d online, %d known').format(on, last.length);
		};
		var refresh = function() {
			return self.gather().then(function(r) { last = self.devices(r); paint(); });
		};
		poll.add(function() { if (!document.querySelector('.modal')) return refresh(); }, 10);

		var search = E('input', { 'class': 'cbi-input-text', 'placeholder': _('Search name, address, MAC'),
			'input': function() { filter.q = this.value; paint(); } });
		var onlyOn = E('label', [ E('input', { 'type': 'checkbox', 'change': function() { filter.online = this.checked; paint(); } }), ' ', _('online only') ]);

		return refresh().then(function() {
			return E([], [
				E('style', [ CSS ]),
				E('h2', [ _('Home network') ]),
				E('div', { 'class': 'cbi-map-descr' }, [ _('Your router and the devices connected to it. Give devices names, keep their address fixed, or take away their internet.') ]),
				self.renderTop(),
				E('div', { 'class': 'cbi-section' }, [
					E('h3', [ _('Devices') ]),
					E('div', { 'class': 'hn-bar' }, [ search, onlyOn, count ]),
					box
				])
			]);
		});
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
