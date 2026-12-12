'use strict';
'require view';
'require form';
'require poll';
'require rpc';
'require uci';

/*
 * Internet > Ethernet WAN: the two ports on the case. LAN1 is always the
 * home network; LAN2/WAN (switch port 1, eth0.2 - the stock LAN/WAN port)
 * is either a second LAN port or a cable internet uplink with 5G as the
 * backup. /etc/config/ethwan is applied by /etc/init.d/mt6890-ethwan;
 * the cable connection type lives in network.ethwan.
 * NOT IN STOCK (original work).
 */

var callPorts = rpc.declare({ object: 'luci.mt6890', method: 'ports', expect: { ports: [] } });
var ifDump = rpc.declare({ object: 'network.interface', method: 'dump', expect: { 'interface': [] } });

var CSS = [
	'.ew-panel{display:flex;gap:18px;align-items:stretch;flex-wrap:wrap;background:linear-gradient(180deg,#2b2f36,#1f2329);border-radius:12px;padding:18px 22px;margin:4px 0 18px;color:#e5e7eb}',
	'.ew-port{display:flex;gap:14px;align-items:center;min-width:240px;flex:1}',
	'.ew-jack{flex:none;width:58px;height:50px;border-radius:6px;background:#0f1114;border:2px solid #4b5563;position:relative}',
	'.ew-jack:before{content:"";position:absolute;left:14px;right:14px;bottom:6px;height:22px;background:#2a2f36;border-radius:2px 2px 0 0}',
	'.ew-jack:after{content:"";position:absolute;left:22px;right:22px;bottom:28px;height:6px;background:#2a2f36}',
	'.ew-led{position:absolute;top:5px;width:8px;height:5px;border-radius:1px;background:#3a3f47}',
	'.ew-led.l{left:6px}.ew-led.r{right:6px}',
	'.ew-jack.up .ew-led.l{background:#3fe07a;box-shadow:0 0 6px #3fe07a}.ew-jack.up .ew-led.r{background:#f5b83d;box-shadow:0 0 6px #f5b83d}',
	'.ew-port b{display:block;font-size:16px;color:#fff}.ew-port small{display:block;color:#9ca3af;font-size:12.5px;line-height:18px}',
	'.ew-role{display:inline-block;margin-top:4px;padding:1px 8px;border-radius:9px;font-size:12px;background:#374151;color:#e5e7eb}',
	'.ew-role.inet{background:#1d6fd1;color:#fff}',
	'.ew-five{border-left:1px solid #3a3f47;padding-left:18px}',
	'.ew-five .ew-jack{border-color:#1d6fd1}',
	'.ew-up{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px}',
	'.ew-up>div{border:1px solid var(--u-line,#dde3ec);border-radius:8px;padding:10px 14px}',
	'.ew-up b{display:block}.ew-up small{color:var(--u-text-3,#6b7686)}',
	'.ew-pill{display:inline-block;padding:0 8px;border-radius:10px;font-size:12px;line-height:19px;background:var(--u-surface-2,#eef1f5);color:var(--u-text-2,#4b5563);margin-left:6px}',
	'.ew-pill.ok{background:#e3f6ea;color:#16794a}.ew-pill.err{background:#fde7e7;color:#b42318}'
].join('\n');

function pill(t, s) { return E('span', { 'class': 'ew-pill ' + (s || '') }, [ t ]); }

function speed(p) {
	if (!p || !p.up) return _('no cable');
	return (p.speed >= 1000 ? (p.speed / 1000) + ' Gbit/s' : p.speed + ' Mbit/s') + (p.duplex == 'half' ? ', ' + _('half duplex') : '');
}

return view.extend({
	load: function() {
		return Promise.all([
			uci.load('ethwan'),
			uci.load('network'),
			L.resolveDefault(callPorts(), []),
			L.resolveDefault(ifDump(), [])
		]);
	},

	paintPanel: function(ports) {
		var inet = (uci.get('ethwan', 'main', 'mode') == 'failover');
		var p = {};
		(ports || []).forEach(function(x) { p[x.port] = x; });
		var jack = function(up) { return E('div', { 'class': 'ew-jack' + (up ? ' up' : '') }, [ E('i', { 'class': 'ew-led l' }), E('i', { 'class': 'ew-led r' }) ]); };
		this.panel.replaceChildren(
			E('div', { 'class': 'ew-port' }, [ jack(p[0] && p[0].up), E('div', [
				E('b', [ 'LAN1' ]), E('small', [ speed(p[0]) ]), E('span', { 'class': 'ew-role' }, [ _('Home network') ]) ]) ]),
			E('div', { 'class': 'ew-port' }, [ jack(p[1] && p[1].up), E('div', [
				E('b', [ 'LAN2/WAN' ]), E('small', [ speed(p[1]) ]),
				E('span', { 'class': 'ew-role' + (inet ? ' inet' : '') }, [ inet ? _('Internet by cable') : _('Home network') ]) ]) ]),
			E('div', { 'class': 'ew-port ew-five' }, [ E('div', { 'class': 'ew-jack up' }, [ E('i', { 'class': 'ew-led l' }), E('i', { 'class': 'ew-led r' }) ]), E('div', [
				E('b', [ '5G' ]), E('small', [ _('built-in modem') ]),
				E('span', { 'class': 'ew-role inet' }, [ inet ? (uci.get('ethwan', 'main', 'primary') == 'wan' ? _('Internet, main') : _('Internet, backup')) : _('Internet') ]) ]) ])
		);
	},

	paintUplinks: function(ifaces) {
		var rows = [ [ 'ethwan', _('Cable (LAN2/WAN)') ], [ 'wan', _('5G') ] ].map(function(d) {
			var i = (ifaces || []).filter(function(x) { return x.interface == d[0]; })[0];
			var a = i && i['ipv4-address'] && i['ipv4-address'][0];
			return E('div', [
				E('b', [ d[1], i ? pill(i.up ? _('connected') : _('down'), i.up ? 'ok' : 'err') : pill(_('not used')) ]),
				E('small', [ a ? a.address + '/' + a.mask : '-', i && i.route && i.route[0] ? ' · ' + _('gateway') + ' ' + i.route[0].nexthop : '' ])
			]);
		});
		this.uplinks.replaceChildren.apply(this.uplinks, rows);
	},

	render: function(data) {
		var self = this, m, s, o;

		this.panel = E('div', { 'class': 'ew-panel' });
		this.uplinks = E('div', { 'class': 'ew-up' });
		this.paintPanel(data[2]);
		this.paintUplinks(data[3]);
		poll.add(function() {
			return Promise.all([ L.resolveDefault(callPorts(), []), L.resolveDefault(ifDump(), []) ]).then(function(r) {
				self.paintPanel(r[0]); self.paintUplinks(r[1]);
			});
		}, 5);

		m = new form.Map('ethwan');
		m.chain('network');

		s = m.section(form.NamedSection, 'main', 'ethwan');

		o = s.option(form.ListValue, 'mode', _('LAN2/WAN port'));
		o.widget = 'radio';
		o.orientation = 'vertical';
		o.value('lan', _('Home network port, like LAN1'));
		o.value('failover', _('Internet by cable (fibre ONT, cable modem, another router), 5G as backup'));
		o.default = 'lan';

		o = s.option(form.ListValue, 'primary', _('Which internet goes first'));
		o.widget = 'radio';
		o.orientation = 'vertical';
		o.value('ethwan', _('Cable first, 5G takes over when the cable fails'));
		o.value('wan', _('5G first, cable takes over when 5G fails'));
		o.default = 'ethwan';
		o.depends('mode', 'failover');

		/* the cable connection: network.ethwan (created on demand) */
		var net = function(cls, name, title) {
			var opt = s.option(cls, '_net_' + name, title);
			opt.cfgvalue = function() { return uci.get('network', 'ethwan', name); };
			opt.write = function(sid, v) {
				if (!uci.get('network', 'ethwan')) {
					uci.add('network', 'interface', 'ethwan');
					uci.set('network', 'ethwan', 'device', uci.get('ethwan', 'main', 'device') || 'eth0.2');
				}
				uci.set('network', 'ethwan', name, v);
			};
			opt.remove = function() { if (uci.get('network', 'ethwan')) uci.unset('network', 'ethwan', name); };
			return opt;
		};

		o = net(form.ListValue, 'proto', _('Connection type'));
		o.value('dhcp', _('Automatic (DHCP) - most fibre ONTs and modems'));
		o.value('static', _('Static IP address from the provider'));
		o.value('pppoe', _('PPPoE login and password'));
		o.default = 'dhcp';
		o.rmempty = false;
		o.depends('mode', 'failover');

		var dep = function(opt, proto) { opt.depends({ mode: 'failover', _net_proto: proto }); return opt; };

		o = dep(net(form.Value, 'ipaddr', _('IP address')), 'static');
		o.datatype = 'ip4addr("nomask")';
		o = dep(net(form.Value, 'netmask', _('Subnet mask')), 'static');
		o.datatype = 'ip4addr("nomask")';
		o.placeholder = '255.255.255.0';
		o = dep(net(form.Value, 'gateway', _('Gateway')), 'static');
		o.datatype = 'ip4addr("nomask")';
		o = dep(net(form.DynamicList, 'dns', _('DNS servers')), 'static');
		o.datatype = 'ip4addr("nomask")';
		o.placeholder = '1.1.1.1';
		o = dep(net(form.Value, 'username', _('PPPoE login')), 'pppoe');
		o = dep(net(form.Value, 'password', _('PPPoE password')), 'pppoe');
		o.password = true;

		return m.render().then(function(node) {
			node.id = 'ew-form';
			return E([], [
				E('style', [ CSS ]),
				E('h2', [ _('Ports and cable internet') ]),
				E('p', { 'class': 'cbi-map-descr' }, [
					_('The router has two Ethernet ports. LAN1 is always the home network. LAN2/WAN is a second home port, or a cable internet connection with automatic switch-over to 5G when one of them stops working.') ]),
				self.panel,
				node,
				E('div', { 'class': 'cbi-section' }, [ E('h3', [ _('Internet connections') ]), self.uplinks ])
			]);
		});
	}
});
