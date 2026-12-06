'use strict';
'require view';
'require rpc';
'require uci';
'require ui';
'require poll';

/*
 * Network > VPN routing (fork addition): send only the chosen services
 * (Telegram, WhatsApp, ...) through a VPN; everything else stays direct.
 * Engine: /usr/sbin/mt6890-vpnroute (ipset of the services' networks by ASN,
 * mark + policy route to the VPN device). Connection: a pasted OpenVPN
 * client config becomes /etc/openvpn/vpnroute.ovpn on device tun9, with
 * route-nopull so the VPN never takes all traffic.
 */

var callStatus = rpc.declare({ object: 'luci.vpnroute', method: 'status', expect: { '': {} } });
var callUpdate = rpc.declare({ object: 'luci.vpnroute', method: 'update' });
var callSave = rpc.declare({ object: 'luci.vpnroute', method: 'ovpn_save', params: [ 'config', 'user', 'pass' ] });
var callRemove = rpc.declare({ object: 'luci.vpnroute', method: 'ovpn_remove' });

var CSS = [
	'.vr-top{display:flex;gap:22px;flex-wrap:wrap;align-items:center}',
	'.vr-big{font-size:20px;font-weight:650}',
	'.vr-sub{font-size:12.5px;color:var(--u-text-3,#6b7686);margin-top:3px}',
	'.vr-pill{display:inline-block;font-size:12px;font-weight:600;padding:2px 10px;border-radius:10px}',
	'.vr-ok{background:#e6f6ec;color:#1f8a4c}.vr-off{background:#eef1f5;color:#4b5563}.vr-bad{background:#fde8e8;color:#c0262d}.vr-warn{background:#fff4e0;color:#a35b00}',
	'.vr-svc{display:flex;gap:10px;align-items:flex-start;padding:9px 0;border-bottom:1px solid var(--u-line-2,#f0f0f0)}',
	'.vr-svc:last-child{border-bottom:0}.vr-svc small{display:block;color:var(--u-text-3,#6b7686)}',
	'.vr-svc .n{margin-left:auto;font-size:12.5px;color:var(--u-text-3,#6b7686);white-space:nowrap}',
	'.vr-ta{width:100%;min-height:90px;font-family:monospace;font-size:12.5px}'
].join('\n');

function ago(ts) {
	if (!ts) return '';
	var d = Math.round((Date.now() / 1000 - ts) / 3600);
	return d < 1 ? _('updated just now') : d < 48 ? _('updated %dh ago').format(d) : _('updated %d days ago').format(Math.round(d / 24));
}

return view.extend({
	load: function() {
		return Promise.all([ uci.load('mt6890-vpnroute'), L.resolveDefault(callStatus(), {}) ]);
	},

	statusBox: function(st) {
		var on = uci.get('mt6890-vpnroute', 'main', 'enabled') == '1';
		var pill = !on ? [ _('Off'), 'vr-off' ] : st.vpn_up ? [ _('Routing through VPN'), 'vr-ok' ]
			: uci.get('mt6890-vpnroute', 'main', 'killswitch') == '1' ? [ _('VPN down: services blocked'), 'vr-bad' ] : [ _('VPN down: services go direct'), 'vr-warn' ];
		return E('div', { 'class': 'vr-top' }, [
			E('div', [ E('span', { 'class': 'vr-pill ' + pill[1] }, [ pill[0] ]),
				E('div', { 'class': 'vr-sub' }, [ st.device ? _('VPN device %s: %s').format(st.device, st.vpn_up ? _('up') : _('down')) : _('No VPN device yet') ]) ]),
			E('div', [ E('div', { 'class': 'vr-big' }, [ String(st.networks || 0) ]), E('div', { 'class': 'vr-sub' }, [ _('networks sent through the VPN') ]) ]),
			E('div', [ E('div', { 'class': 'vr-big' }, [ String(st.packets || 0) ]), E('div', { 'class': 'vr-sub' }, [ _('packets routed so far') ]) ])
		]);
	},

	connBox: function(st) {
		var self = this;
		var conf = E('textarea', { 'class': 'vr-ta', 'placeholder': 'client\nremote vpn.example.com 1194\nproto udp\n<ca>\n…\n</ca>' });
		var user = E('input', { 'class': 'cbi-input-text', 'placeholder': _('if the provider gave one') });
		var pass = E('input', { 'class': 'cbi-input-password', 'type': 'password' });
		var file = E('input', { 'type': 'file', 'accept': '.ovpn,.conf,text/plain', 'change': function(ev) {
			var f = ev.target.files[0]; if (!f) return;
			var r = new FileReader(); r.onload = function() { conf.value = r.result; }; r.readAsText(f);
		} });
		var row = function(t, w, d) {
			return E('div', { 'class': 'cbi-value' }, [ E('label', { 'class': 'cbi-value-title' }, [ t ]),
				E('div', { 'class': 'cbi-value-field' }, [ w, d ? E('div', { 'class': 'cbi-value-description' }, [ d ]) : '' ]) ]);
		};
		var cur = st.ovpn_configured ? E('p', [
			E('span', { 'class': 'vr-pill ' + (st.vpn_up ? 'vr-ok' : st.ovpn_running ? 'vr-warn' : 'vr-bad') }, [ st.vpn_up ? _('Connected') : st.ovpn_running ? _('Connecting…') : _('Not running') ]),
			' ', _('OpenVPN to %s').format(st.ovpn_remote || '?'), ' ',
			E('button', { 'class': 'btn cbi-button-negative', 'style': 'margin-left:10px', 'click': function() {
				if (!confirm(_('Remove the VPN connection?'))) return;
				return callRemove().then(function() { location.reload(); });
			} }, [ _('Remove') ]),
			st.ovpn_log ? E('pre', { 'style': 'font-size:11.5px;white-space:pre-wrap;margin-top:8px;opacity:.8' }, [ st.ovpn_log ]) : ''
		]) : '';
		return E('div', { 'class': 'cbi-section' }, [
			E('h3', [ _('VPN connection') ]),
			E('div', { 'class': 'cbi-section-descr' }, [ _('Any OpenVPN service works: open its website, download the OpenVPN config (.ovpn) for a server in a country where these apps work, and load it here. The router keeps the VPN for the chosen services only.') ]),
			cur,
			E('details', { 'open': st.ovpn_configured ? null : '' }, [ E('summary', [ st.ovpn_configured ? _('Replace with another config') : _('Add an OpenVPN config') ]),
				row(_('Config file'), E('div', [ file, E('div', { 'style': 'margin-top:6px' }, [ conf ]) ]), _('Choose the .ovpn file or paste its text.')),
				row(_('Login'), user), row(_('Password'), pass),
				E('div', { 'class': 'right' }, [ E('button', { 'class': 'btn cbi-button-positive', 'click': function(ev) {
					if (!/^\s*remote\s+/m.test(conf.value)) return ui.addNotification(null, E('p', [ _('This does not look like an OpenVPN client config (no "remote" line).') ]), 'warning');
					ev.currentTarget.disabled = true;
					return callSave(conf.value, user.value.trim(), pass.value).then(function(r) {
						if (!r || !r.ok) return ui.addNotification(null, E('p', [ (r && r.error) || _('Could not save') ]), 'error');
						ui.addNotification(null, E('p', [ _('Saved. The VPN is connecting; switch routing on below.') ]), 'info');
						window.setTimeout(function() { location.reload(); }, 4000);
					});
				} }, [ _('Save connection') ]) ])
			]),
			E('p', { 'class': 'vr-sub', 'style': 'margin-top:10px' }, [ _('WireGuard or another VPN set up under Advanced works too: put its device name (wg0, tun0…) in "VPN device" below.') ])
		]);
	},

	render: function(data) {
		var self = this, st = data[1] || {};
		var box = E('div', [ this.statusBox(st) ]);
		poll.add(function() { return L.resolveDefault(callStatus(), {}).then(function(r) { box.replaceChildren(self.statusBox(r)); }); }, 10);

		var main = uci.get('mt6890-vpnroute', 'main') || {};
		var on = E('input', { 'type': 'checkbox', 'checked': main.enabled == '1' ? '' : null });
		var ks = E('input', { 'type': 'checkbox', 'checked': main.killswitch == '1' ? '' : null });
		var dev = E('input', { 'class': 'cbi-input-text', 'style': 'width:9em', 'value': main.device || 'tun9' });
		var lists = st.lists || {};
		var boxes = {}, custom = null;
		var svcRows = uci.sections('mt6890-vpnroute', 'service').map(function(s) {
			var id = s['.name'], l = lists[id];
			boxes[id] = E('input', { 'type': 'checkbox', 'checked': s.enabled == '1' ? '' : null });
			var desc = id == 'custom' ? _('ASNs (AS12345) and/or networks (1.2.3.0/24), one per line.')
				: L.toArray(s.asn).join(', ');
			var r = E('label', { 'class': 'vr-svc' }, [ boxes[id], E('span', [ E('strong', [ s.name || id ]), E('small', [ desc ]) ]),
				E('span', { 'class': 'n' }, [ l ? _('%d networks').format(l.count) + ' · ' + ago(l.updated) : (s.enabled == '1' ? _('not downloaded yet') : '') ]) ]);
			if (id == 'custom') {
				custom = E('textarea', { 'class': 'vr-ta', 'placeholder': 'AS62041\n91.108.4.0/22' }, [ L.toArray(s.asn).concat(L.toArray(s.prefix)).join('\n') ]);
				return E('div', [ r, custom ]);
			}
			return r;
		});

		var save = function() {
			uci.set('mt6890-vpnroute', 'main', 'enabled', on.checked ? '1' : '0');
			uci.set('mt6890-vpnroute', 'main', 'killswitch', ks.checked ? '1' : '0');
			uci.set('mt6890-vpnroute', 'main', 'device', dev.value.trim() || 'tun9');
			Object.keys(boxes).forEach(function(id) { uci.set('mt6890-vpnroute', id, 'enabled', boxes[id].checked ? '1' : '0'); });
			if (custom) {
				var asn = [], net = [];
				custom.value.split(/[\s,]+/).forEach(function(x) {
					x = x.trim(); if (!x) return;
					if (/^(as)?\d+$/i.test(x)) asn.push('AS' + x.replace(/^as/i, ''));
					else if (/^\d{1,3}(\.\d{1,3}){3}\/\d{1,2}$/.test(x)) net.push(x);
				});
				uci.set('mt6890-vpnroute', 'custom', 'asn', asn.length ? asn : null);
				uci.set('mt6890-vpnroute', 'custom', 'prefix', net.length ? net : null);
			}
			/* the router fetches the lists of newly chosen services a few
			   seconds after the commit and applies the routing */
			return uci.save().then(function() { return callUpdate(); }).then(function() { return ui.changes.apply(true); });
		};

		var opt = function(inp, t, d) { return E('label', { 'class': 'vr-svc' }, [ inp, E('span', [ E('strong', [ t ]), d ? E('small', [ d ]) : '' ]) ]); };

		return E([], [
			E('style', [ CSS ]),
			E('h2', [ _('VPN routing') ]),
			E('div', { 'class': 'cbi-map-descr' }, [ _('Send only some apps through a VPN, e.g. Telegram or WhatsApp calls where they are blocked; everything else stays on the normal, faster connection. Apps are recognised by their networks (ASN prefixes, as listed on bgp.he.net), refreshed every week.') ]),
			E('div', { 'class': 'cbi-section' }, [ box,
				E('div', { 'style': 'margin-top:12px' }, [ E('button', { 'class': 'btn cbi-button-action', 'click': function(ev) {
					ev.currentTarget.disabled = true;
					return callUpdate().then(function() { ui.addNotification(null, E('p', [ _('Downloading the lists; this takes a few seconds per service.') ]), 'info'); });
				} }, [ _('Update lists now') ]) ])
			]),
			this.connBox(st),
			E('div', { 'class': 'cbi-section' }, [
				E('h3', [ _('Routing') ]),
				opt(on, _('Use the VPN for the services below')),
				opt(ks, _('Block them while the VPN is down'), _('Otherwise they go out directly until the VPN is back.')),
				E('div', { 'class': 'vr-svc' }, [ E('span', [ E('strong', [ _('VPN device') ]), E('small', [ _('tun9 = the OpenVPN connection above.') ]) ]), E('span', { 'class': 'n' }, [ dev ]) ]),
				E('h4', { 'style': 'margin:16px 0 4px' }, [ _('Services') ])
			].concat(svcRows)),
			E('div', { 'class': 'cbi-page-actions' }, [
				E('button', { 'class': 'btn cbi-button-apply', 'click': ui.createHandlerFn(this, save) }, [ _('Save & Apply') ])
			])
		]);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
