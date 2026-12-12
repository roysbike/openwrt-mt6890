'use strict';
'require view';
'require rpc';
'require uci';
'require ui';
'require poll';

/*
 * Network > VPN routing (fork addition): send chosen services through VPNs,
 * each group through its own VPN (e.g. Russian sites via a VPN in Russia,
 * Telegram/WhatsApp calls via a VPN where calls are not blocked); everything
 * else stays direct. Engine: /usr/sbin/mt6890-vpnroute. Ready-made groups
 * come from public GitHub databases (ipverse/rir-ip, itdoginfo/allow-domains)
 * and RIPEstat ASN prefixes, refreshed weekly.
 */

var callStatus = rpc.declare({ object: 'luci.vpnroute', method: 'status', expect: { '': {} } });
var callUpdate = rpc.declare({ object: 'luci.vpnroute', method: 'update' });
var callSave = rpc.declare({ object: 'luci.vpnroute', method: 'ovpn_save', params: [ 'tunnel', 'config', 'user', 'pass' ] });
var callRemove = rpc.declare({ object: 'luci.vpnroute', method: 'ovpn_remove', params: [ 'tunnel' ] });
var callVless = rpc.declare({ object: 'luci.vpnroute', method: 'vless_status', expect: { '': {} } });
var callVlessUpdate = rpc.declare({ object: 'luci.vpnroute', method: 'vless_update' });

var CONF = 'mt6890-vpnroute';

var CSS = [
	'.vr-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:14px}',
	'.vr-card{border:1px solid var(--u-line,#e5e7eb);border-radius:10px;padding:14px 16px;background:var(--u-surface,#fff)}',
	'.vr-card h4{margin:0 0 6px;display:flex;align-items:center;gap:8px;font-size:15px}',
	'.vr-card h4 input{flex:1;font-weight:600}',
	'.vr-big{font-size:20px;font-weight:650}',
	'.vr-sub{font-size:12.5px;color:var(--u-text-3,#6b7686);margin-top:3px}',
	'.vr-pill{display:inline-block;font-size:11.5px;font-weight:600;padding:2px 9px;border-radius:10px;white-space:nowrap}',
	'.vr-ok{background:#e6f6ec;color:#1f8a4c}.vr-off{background:#eef1f5;color:#4b5563}.vr-bad{background:#fde8e8;color:#c0262d}.vr-warn{background:#fff4e0;color:#a35b00}',
	'[data-theme="dark"] .vr-ok{background:#16351f;color:#6fdc98}[data-theme="dark"] .vr-off{background:#2a2f37;color:#aab3bf}[data-theme="dark"] .vr-bad{background:#3d1c1e;color:#ff8f8f}[data-theme="dark"] .vr-warn{background:#3b2c12;color:#ffc061}',
	'.vr-nums{display:flex;gap:22px;margin:8px 0}',
	'.vr-row{display:flex;gap:10px;align-items:center;padding:9px 0;border-bottom:1px solid var(--u-line-2,#f0f0f0)}',
	'.vr-row:last-child{border-bottom:0}.vr-row small{display:block;color:var(--u-text-3,#6b7686);font-size:12px}',
	'.vr-row .vr-name{flex:1;min-width:0}.vr-row select{width:auto;min-width:170px}',
	'.vr-row .vr-n{font-size:12px;color:var(--u-text-3,#6b7686);white-space:nowrap;min-width:120px;text-align:right}',
	'.vr-group{margin:16px 0 2px;font-size:12px;font-weight:650;letter-spacing:.04em;text-transform:uppercase;color:var(--u-text-3,#6b7686)}',
	'.vr-ta{width:100%;min-height:80px;font-family:monospace;font-size:12.5px}',
	'.vr-card details{margin-top:8px}.vr-card summary{cursor:pointer;font-size:13px;color:var(--u-accent,#1677ff)}',
	'.vr-srv{display:flex;align-items:center;gap:8px;padding:5px 0;font-size:13px}',
	'.vr-srv span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
	'.vr-srv em{font-style:normal;font-size:12px;color:var(--u-text-3,#6b7686);white-space:nowrap}',
	'.vr-srv.vr-now span{font-weight:650}.vr-srv.vr-na{opacity:.5}',
	'.vr-type{display:flex;gap:6px;margin:4px 0 8px}.vr-type button{flex:1}',
	'@media(max-width:640px){.vr-row{flex-wrap:wrap}.vr-row .vr-n{text-align:left;min-width:0}.vr-row select{min-width:0;width:100%}}'
].join('\n');

function ago(ts) {
	if (!ts) return '';
	var h = Math.round((Date.now() / 1000 - ts) / 3600);
	return h < 1 ? _('just now') : h < 48 ? _('%dh ago').format(h) : _('%d days ago').format(Math.round(h / 24));
}

function freeDevice() {
	var used = {};
	uci.sections(CONF, 'tunnel').forEach(function(t) { used[t.device] = true; });
	for (var i = 10; i < 40; i++) if (!used['tun' + i]) return 'tun' + i;
	return 'tun99';
}

return view.extend({
	load: function() {
		return Promise.all([ uci.load(CONF), L.resolveDefault(callStatus(), {}), L.resolveDefault(callVless(), {}) ]);
	},

	/* locations of the subscription (servers grouped by name: '🇩🇪 Germany 1…5'
	   -> '🇩🇪 Germany'), plus single servers; the tunnel uses every server of
	   the ticked locations, so servers added or removed in the panel follow */
	vlessBox: function(t, vl) {
		var id = t['.name'], cs = L.toArray(t.country), picked = L.toArray(t.server), ts = (vl.tunnels || {})[id] || {};
		var srv = vl.servers || [], groups = vl.groups || [];
		if (!srv.length)
			return E('div', { 'class': 'vr-sub' }, [ _('No servers yet: paste the subscription link under "VLESS subscription" below and press Fetch servers.') ]);
		var now = E('div', { 'class': 'vr-sub vr-vnow', 'style': 'margin:2px 0 6px' }, [ this.nowText(ts) ]);
		var locs = groups.map(function(g) {
			return E('label', { 'class': 'vr-srv', 'data-group': g.name }, [
				E('input', { 'type': 'checkbox', 'value': g.name, 'checked': cs.indexOf(g.name) >= 0 ? '' : null, 'data-vless-country': id }),
				E('span', { 'title': g.name }, [ g.name ]),
				E('em', [ this.groupText(g, srv, ts) ]) ]);
		}, this);
		var singles = srv.map(function(o) {
			var d = (ts.delay || {})[o.name];
			return E('label', { 'class': 'vr-srv' + (ts.now == o.name ? ' vr-now' : '') + (o.unsupported ? ' vr-na' : ''), 'data-name': o.name }, [
				E('input', { 'type': 'checkbox', 'value': o.name, 'checked': picked.indexOf(o.name) >= 0 ? '' : null,
					'disabled': o.unsupported ? '' : null, 'data-vless-server': id }),
				E('span', { 'title': o.name }, [ o.name ]),
				E('em', [ o.unsupported ? _('not supported (%s)').format(o.unsupported) : this.delayText(d, ts.now == o.name) ]) ]);
		}, this);
		return E('div', { 'class': 'vr-srvlist', 'data-vless': id }, [
			now,
			E('div', { 'class': 'vr-sub', 'style': 'margin-bottom:4px' }, [ _('Tick locations: every server of a location is used, the fastest one that answers is picked, and a server that stops answering is left within a minute. Servers the panel adds to a location later are used too.') ])
		].concat(locs, [
			E('details', { 'open': picked.length ? '' : null }, [ E('summary', [ _('Single servers and their delays') ]) ].concat(singles))
		]));
	},

	/* '6 servers · avg 365 ms' over the servers of the location that answered
	   the last check (only known for locations this VPN uses) */
	groupText: function(g, srv, ts) {
		var sum = 0, n = 0;
		srv.forEach(function(o) {
			var d = (ts.delay || {})[o.name];
			if (o.group == g.name && d > 0) { sum += d; n++; }
		});
		return _('%d servers').format(g.servers) + (n ? ' · ' + _('avg %d ms').format(Math.round(sum / n)) : '');
	},

	delayText: function(d, inUse) {
		var x = d ? d + ' ms' : (d === 0 ? _('no answer') : '');
		return inUse ? _('in use') + (x ? ' · ' + x : '') : x;
	},

	nowText: function(ts) {
		if (!ts.servers) return _('No server picked yet.');
		if (!ts.now) return _('%d servers, starting…').format(ts.servers);
		var d = (ts.delay || {})[ts.now];
		return _('In use: %s').format(ts.now) + (d ? ' · ' + d + ' ms' : '') + (ts.servers > 1 ? ' · ' + _('%d servers in reserve').format(ts.servers - 1) : '');
	},

	tunnelState: function(t, st) {
		var on = uci.get(CONF, 'main', 'enabled') == '1';
		var used = t['default'] == '1' || uci.sections(CONF, 'service').some(function(s) { return s.enabled == '1' && s.tunnel == t['.name']; });
		if (st.up && st.healthy === false && on && used)
			return t.killswitch == '1' ? [ _('No server answers: its services blocked'), 'vr-bad' ] : [ _('No server answers: its traffic goes direct'), 'vr-warn' ];
		if (st.up) return on && used ? [ _('Connected, in use'), 'vr-ok' ] : [ _('Connected, unused'), 'vr-off' ];
		if (st.ovpn_running) return [ _('Connecting…'), 'vr-warn' ];
		if (!on || !used) return [ _('Not used'), 'vr-off' ];
		return t.killswitch == '1' ? [ _('Down: its services blocked'), 'vr-bad' ] : [ _('Down: its services go direct'), 'vr-warn' ];
	},

	tunnelCard: function(t, st, vl) {
		var self = this, id = t['.name'], isV = t.type == 'vless';
		st = st || {}; vl = vl || {};
		var state = this.tunnelState(t, st);
		var name = E('input', { 'class': 'cbi-input-text', 'value': t.name || id, 'data-tunnel': id, 'data-field': 'name' });
		var dev = E('input', { 'class': 'cbi-input-text', 'style': 'width:7em', 'value': t.device || '', 'data-tunnel': id, 'data-field': 'device' });
		var ks = E('input', { 'type': 'checkbox', 'checked': t.killswitch == '1' ? '' : null, 'data-tunnel': id, 'data-field': 'killswitch' });
		var def = E('input', { 'type': 'checkbox', 'checked': t['default'] == '1' ? '' : null, 'data-tunnel': id, 'data-field': 'default' });
		var conf = E('textarea', { 'class': 'vr-ta', 'placeholder': 'client\nremote vpn.example.com 1194\n<ca>\n…\n</ca>' });
		var user = E('input', { 'class': 'cbi-input-text', 'placeholder': _('login, if given') });
		var pass = E('input', { 'class': 'cbi-input-password', 'type': 'password', 'placeholder': _('password') });
		var file = E('input', { 'type': 'file', 'accept': '.ovpn,.conf,text/plain', 'change': function(ev) {
			var f = ev.target.files[0]; if (!f) return;
			var r = new FileReader(); r.onload = function() { conf.value = r.result; }; r.readAsText(f);
		} });

		return E('div', { 'class': 'vr-card' }, [
			E('h4', [ name, E('span', { 'class': 'vr-pill ' + state[1] }, [ state[0] ]) ]),
			E('div', { 'class': 'vr-nums' }, [
				E('div', [ E('div', { 'class': 'vr-big' }, [ String((st.networks || 0) + (st.addresses || 0)) ]), E('div', { 'class': 'vr-sub' }, [ _('destinations') ]) ]),
				E('div', [ E('div', { 'class': 'vr-big' }, [ String(st.packets || 0) ]), E('div', { 'class': 'vr-sub' }, [ _('packets sent') ]) ])
			]),
			E('div', { 'class': 'vr-type' }, [
				E('button', { 'class': 'btn ' + (isV ? '' : 'cbi-button-action'), 'click': function(ev) { ev.preventDefault(); self.setType(id, ''); } }, [ _('OpenVPN / other') ]),
				E('button', { 'class': 'btn ' + (isV ? 'cbi-button-action' : ''), 'click': function(ev) { ev.preventDefault(); self.setType(id, 'vless'); } }, [ _('VLESS (subscription)') ])
			]),
			isV ? this.vlessBox(t, vl) : '',
			isV ? '' : E('div', { 'class': 'vr-sub' }, [ st.ovpn ? _('OpenVPN to %s, device %s').format(st.remote || '?', t.device) : _('No VPN yet: add an OpenVPN config, or set the device of a VPN made under Advanced.') ]),
			!isV && st.log ? E('pre', { 'style': 'font-size:11px;white-space:pre-wrap;margin:6px 0 0;opacity:.75' }, [ st.log ]) : '',
			isV ? '' : E('details', { 'open': st.ovpn ? null : '' }, [
				E('summary', [ st.ovpn ? _('Replace the OpenVPN config') : _('Add an OpenVPN config (.ovpn)') ]),
				E('div', { 'style': 'margin-top:8px' }, [ file ]),
				E('div', { 'style': 'margin-top:6px' }, [ conf ]),
				E('div', { 'style': 'display:flex;gap:8px;margin-top:6px' }, [ user, pass ]),
				E('div', { 'style': 'margin-top:8px;display:flex;gap:8px' }, [
					E('button', { 'class': 'btn cbi-button-positive', 'click': function(ev) {
						if (!/^\s*remote\s+/m.test(conf.value)) return ui.addNotification(null, E('p', [ _('This does not look like an OpenVPN client config (no "remote" line).') ]), 'warning');
						if (!/^tun\d+$/.test(t.device || '') || dev.value.trim() != t.device)
							return ui.addNotification(null, E('p', [ _('Set the device to a free tunNN (e.g. %s) and Save & Apply first.').format(freeDevice()) ]), 'warning');
						ev.currentTarget.disabled = true;
						return callSave(id, conf.value, user.value.trim(), pass.value).then(function(r) {
							if (!r || !r.ok) { ev.target.disabled = false; return ui.addNotification(null, E('p', [ (r && r.error) || _('Could not save') ]), 'error'); }
							ui.addNotification(null, E('p', [ _('Saved, connecting…') ]), 'info');
							window.setTimeout(function() { location.reload(); }, 6000);
						});
					} }, [ _('Save connection') ]),
					st.ovpn ? E('button', { 'class': 'btn cbi-button-negative', 'click': function() {
						if (!confirm(_('Remove the OpenVPN connection of "%s"?').format(t.name || id))) return;
						return callRemove(id).then(function() { location.reload(); });
					} }, [ _('Remove config') ]) : ''
				])
			]),
			E('details', [ E('summary', [ _('Settings') ]),
				isV ? '' : E('div', { 'class': 'vr-row' }, [ E('span', { 'class': 'vr-name' }, [ _('Device'), E('small', [ _('tunNN for the OpenVPN config here; wg0, tun0… for a VPN set up under Advanced.') ]) ]), dev ]),
				E('label', { 'class': 'vr-row' }, [ def, E('span', { 'class': 'vr-name' }, [ _('All other traffic'), E('small', [ _('Also send every site that no service below matches through this VPN (devices on the LAN only; services set to "direct" stay direct).') ]) ]) ]),
				E('label', { 'class': 'vr-row' }, [ ks, E('span', { 'class': 'vr-name' }, [ _('Kill switch'), E('small', [ _('Block its services while this VPN is down, instead of sending them direct.') ]) ]) ]),
				E('button', { 'class': 'btn cbi-button-negative', 'style': 'margin-top:6px', 'click': function() {
					if (!confirm(_('Delete the VPN "%s"? Its services are switched off.').format(t.name || id))) return;
					return (st.ovpn ? callRemove(id) : Promise.resolve()).then(function() {
						uci.sections(CONF, 'service').forEach(function(s) { if (s.tunnel == id) { uci.set(CONF, s['.name'], 'tunnel', ''); uci.set(CONF, s['.name'], 'enabled', '0'); } });
						uci.remove(CONF, id);
						return uci.save();
					}).then(function() { return ui.changes.apply(true); });
				} }, [ _('Delete this VPN') ])
			])
		]);
	},

	serviceRow: function(s, svcSt, tunnels) {
		var id = s['.name'], l = svcSt[id];
		var cb = E('input', { 'type': 'checkbox', 'checked': s.enabled == '1' ? '' : null, 'data-service': id, 'data-field': 'enabled' });
		var sel = E('select', { 'class': 'cbi-input-select', 'data-service': id, 'data-field': 'tunnel' },
			(s.tunnel && (s.tunnel == 'direct' || tunnels.some(function(t) { return t['.name'] == s.tunnel; })) ? [] : [ E('option', { 'value': '' }, [ _('choose a VPN') ]) ]).concat(
			tunnels.map(function(t) { return E('option', { 'value': t['.name'], 'selected': t['.name'] == s.tunnel ? '' : null }, [ _('via %s').format(t.name || t['.name']) ]); }),
			[ E('option', { 'value': 'direct', 'selected': s.tunnel == 'direct' ? '' : null }, [ _('direct (no VPN)') ]) ]));
		var src = [];
		var repos = L.toArray(s.url).concat(L.toArray(s.domain_url)).map(function(u) {
			var m = u.match(/githubusercontent\.com\/([^/]+\/[^/]+)/); return m ? m[1] : u.replace(/^https?:\/\//, '').split('/')[0];
		}).filter(function(v, i, a) { return a.indexOf(v) == i; });
		if (repos.length) src.push(repos.join(', '));
		var mine = id == 'custom' || s.custom == '1';
		if (s.asn && !mine) src.push(L.toArray(s.asn).join(' '));
		var n = l ? [ l.networks ? _('%d networks').format(l.networks) : '', l.names ? _('%d names').format(l.names) : '' ].filter(Boolean).join(', ') + ' · ' + ago(l.updated)
			: (s.enabled == '1' ? _('not downloaded yet') : '');
		var row = E('label', { 'class': 'vr-row' }, [ cb, E('span', { 'class': 'vr-name' }, [ E('strong', [ s.name || id ]),
			E('small', [ src.join(' · ') || (mine ? _('ASNs, networks and domain names, one per line') : '') ]) ]),
			E('span', { 'class': 'vr-n' }, [ n ]), sel ]);
		if (!mine) return row;
		var custom = E('textarea', { 'class': 'vr-ta', 'data-service': id, 'data-field': 'custom', 'placeholder': 'AS62041\n91.108.4.0/22\nexample.ru' },
			[ L.toArray(s.asn).concat(L.toArray(s.prefix), L.toArray(s.domain)).join('\n') ]);
		return E('div', [ row, custom, s.custom == '1' ? E('button', { 'class': 'btn cbi-button-negative', 'style': 'margin:6px 0 4px', 'click': function(ev) {
			ev.preventDefault();
			if (!confirm(_('Delete the group "%s"?').format(s.name || id))) return;
			uci.remove(CONF, id);
			return uci.save().then(function() { return ui.changes.apply(true); });
		} }, [ _('Delete this group') ]) : '' ]);
	},

	/* a group of the user's own: name, then networks / ASNs / names and a VPN */
	addGroup: function() {
		var n = prompt(_('Name of the new group, e.g. "Work servers" or "Bank"'));
		if (!n || !n.trim()) return;
		this.collect();
		var i = 1;
		while (uci.get(CONF, 'my' + i)) i++;
		var id = 'my' + i;
		uci.add(CONF, 'service', id);
		uci.set(CONF, id, 'group', _('My groups'));
		uci.set(CONF, id, 'name', n.trim());
		uci.set(CONF, id, 'custom', '1');
		uci.set(CONF, id, 'enabled', '1');
		return uci.save().then(function() { return ui.changes.apply(true); });
	},

	/* switch a tunnel between OpenVPN/other device and VLESS: keeps the
	   other inputs, saves and applies */
	setType: function(id, ty) {
		if ((uci.get(CONF, id, 'type') || '') == ty) return;
		this.collect();
		uci.set(CONF, id, 'type', ty || null);
		return uci.save().then(function() { return ui.changes.apply(true); });
	},

	/* inputs -> uci, then apply; the router downloads new lists a few
	   seconds after the commit and applies the routing */
	saveAll: function() {
		this.collect();
		return uci.save().then(function() { return callUpdate(); }).then(function() { return ui.changes.apply(true); });
	},

	collect: function() {
		var root = document.getElementById('vr-root');
		var sub = root.querySelector('#vr-sub');
		if (sub) uci.set(CONF, 'main', 'vless_sub', sub.value.trim() || null);
		root.querySelectorAll('[data-vless]').forEach(function(box) {
			var picked = [], cs = [];
			box.querySelectorAll('[data-vless-server]').forEach(function(cb) { if (cb.checked) picked.push(cb.value); });
			box.querySelectorAll('[data-vless-country]').forEach(function(cb) { if (cb.checked) cs.push(cb.value); });
			uci.set(CONF, box.dataset.vless, 'server', picked.length ? picked : null);
			uci.set(CONF, box.dataset.vless, 'country', cs.length ? cs : null);
		});
		uci.set(CONF, 'main', 'enabled', root.querySelector('#vr-on').checked ? '1' : '0');
		root.querySelectorAll('[data-tunnel]').forEach(function(el) {
			var v = el.type == 'checkbox' ? (el.checked ? '1' : '0') : el.value.trim();
			if (el.dataset.field == 'device' && !/^[A-Za-z0-9_.-]{1,15}$/.test(v)) return;
			if (el.dataset.field == 'name' && !v) return;
			uci.set(CONF, el.dataset.tunnel, el.dataset.field, v);
		});
		root.querySelectorAll('[data-service]').forEach(function(el) {
			var id = el.dataset.service;
			if (el.dataset.field == 'enabled') uci.set(CONF, id, 'enabled', el.checked ? '1' : '0');
			else if (el.dataset.field == 'tunnel') uci.set(CONF, id, 'tunnel', el.value);
			else if (el.dataset.field == 'custom') {
				var asn = [], net = [], dom = [];
				el.value.split(/[\s,]+/).forEach(function(x) {
					x = x.trim(); if (!x) return;
					if (/^(as)?\d+$/i.test(x)) asn.push('AS' + x.replace(/^as/i, ''));
					else if (/^\d{1,3}(\.\d{1,3}){3}(\/\d{1,2})?$/.test(x)) net.push(x);
					else if (/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(x)) dom.push(x.toLowerCase());
				});
				uci.set(CONF, id, 'asn', asn.length ? asn : null);
				uci.set(CONF, id, 'prefix', net.length ? net : null);
				uci.set(CONF, id, 'domain', dom.length ? dom : null);
			}
		});
	},

	vlessSection: function(vl) {
		var self = this, url = uci.get(CONF, 'main', 'vless_sub') || '';
		var inp = E('input', { 'class': 'cbi-input-password', 'type': 'password', 'id': 'vr-sub', 'style': 'flex:1;min-width:0',
			'value': url, 'placeholder': 'https://panel.example.com/sub/…', 'autocomplete': 'off' });
		var n = (vl.servers || []).length, bad = (vl.servers || []).filter(function(o) { return o.unsupported; }).length;
		return E('div', { 'class': 'cbi-section' }, [
			E('h3', { 'style': 'margin:0 0 6px' }, [ _('VLESS subscription') ]),
			E('div', { 'class': 'vr-sub', 'style': 'margin-bottom:8px' }, [ _('Subscription link from Remnawave (or any panel that gives vless:// / trojan:// links or a sing-box config). The router fetches the servers and refreshes them every night; pick servers for each VLESS connection above.') ]),
			E('div', { 'style': 'display:flex;gap:8px;align-items:center' }, [ inp,
				E('button', { 'class': 'btn', 'click': function(ev) { ev.preventDefault(); inp.type = inp.type == 'password' ? 'text' : 'password'; } }, [ _('Show') ]),
				E('button', { 'class': 'btn cbi-button-action', 'click': function(ev) {
					if (!/^https?:\/\//.test(inp.value.trim())) return ui.addNotification(null, E('p', [ _('Paste the subscription link (https://…) first.') ]), 'warning');
					ev.currentTarget.disabled = true;
					self.collect();
					return uci.save().then(function() { return callVlessUpdate(); }).then(function() {
						ui.addNotification(null, E('p', [ _('Fetching the servers; the page reloads in a few seconds.') ]), 'info');
						return ui.changes.apply(true);
					});
				} }, [ _('Fetch servers') ])
			]),
			E('div', { 'class': 'vr-sub', 'style': 'margin-top:6px' }, [ n
				? _('%d servers, updated %s').format(n, ago(vl.updated)) + (bad ? ' · ' + _('%d not supported by the router (xhttp etc.)').format(bad) : '') + (vl.running ? ' · ' + _('sing-box running') : '')
				: url ? _('No servers fetched yet.') : '' ])
		]);
	},

	render: function(data) {
		var self = this, st = data[1] || {}, vl = data[2] || {};
		var tunnels = uci.sections(CONF, 'tunnel');
		var tst = st.tunnels || {}, sst = st.services || {};

		var on = E('input', { 'type': 'checkbox', 'id': 'vr-on', 'checked': uci.get(CONF, 'main', 'enabled') == '1' ? '' : null });
		var grid = E('div', { 'class': 'vr-grid' }, tunnels.map(function(t) { return self.tunnelCard(t, tst[t['.name']], vl); }));

		poll.add(function() {
			return L.resolveDefault(callStatus(), {}).then(function(r) {
				var ts = r.tunnels || {};
				grid.querySelectorAll('.vr-card').forEach(function(card, i) {
					var t = tunnels[i]; if (!t || !ts[t['.name']]) return;
					var s = ts[t['.name']], state = self.tunnelState(t, s);
					var pill = card.querySelector('.vr-pill'); pill.className = 'vr-pill ' + state[1]; pill.textContent = state[0];
					var big = card.querySelectorAll('.vr-big');
					big[0].textContent = String((s.networks || 0) + (s.addresses || 0)); big[1].textContent = String(s.packets || 0);
				});
			}).then(function() { return L.resolveDefault(callVless(), null); }).then(function(v) {
				if (!v || !v.tunnels) return;
				/* a subscription fetched in the background since the page was drawn */
				if ((v.updated || 0) != (vl.updated || 0) && (v.servers || []).length) return location.reload();
				grid.querySelectorAll('[data-vless]').forEach(function(box) {
					var ts = v.tunnels[box.dataset.vless] || {};
					box.querySelector('.vr-vnow').textContent = self.nowText(ts);
					box.querySelectorAll('.vr-srv[data-group]').forEach(function(row) {
						var g = (v.groups || []).filter(function(x) { return x.name == row.dataset.group; })[0];
						if (g) row.querySelector('em').textContent = self.groupText(g, v.servers || [], ts);
					});
					box.querySelectorAll('.vr-srv[data-name]').forEach(function(row) {
						var n = row.dataset.name, now = ts.now == n;
						if (row.classList.contains('vr-na')) return;
						row.classList.toggle('vr-now', now);
						row.querySelector('em').textContent = self.delayText((ts.delay || {})[n], now);
					});
				});
			});
		}, 5);

		var groups = {}, order = [];
		uci.sections(CONF, 'service').forEach(function(s) {
			var g = s.group || _('Other');
			if (!groups[g]) { groups[g] = []; order.push(g); }
			groups[g].push(s);
		});
		var svc = [];
		order.forEach(function(g) {
			svc.push(E('div', { 'class': 'vr-group' }, [ g ]));
			groups[g].forEach(function(s) { svc.push(self.serviceRow(s, sst, tunnels)); });
		});

		return E('div', { 'id': 'vr-root' }, [
			E('style', [ CSS ]),
			E('h2', [ _('VPN routing') ]),
			E('div', { 'class': 'cbi-map-descr' }, [ _('Send chosen services through a VPN, each group through its own: e.g. Russian sites through a VPN in Russia, Telegram and WhatsApp calls through a VPN where calls are not blocked. Everything else stays on the normal, faster connection.') ]),
			E('div', { 'class': 'cbi-section' }, [
				E('label', { 'class': 'vr-row', 'style': 'border:0;padding:0' }, [ on, E('span', { 'class': 'vr-name' }, [ E('strong', [ _('Use VPN routing') ]),
					E('small', [ _('Off: all traffic goes direct; connected VPNs stay up but carry nothing.') ]) ]) ])
			]),
			E('div', { 'class': 'cbi-section' }, [
				E('div', { 'style': 'display:flex;justify-content:space-between;align-items:center;margin-bottom:10px' }, [
					E('h3', { 'style': 'margin:0' }, [ _('VPN connections') ]),
					E('button', { 'class': 'btn cbi-button-add', 'click': function() {
						var n = prompt(_('Name of the new VPN, e.g. "Germany"'));
						if (!n || !n.trim()) return;
						var id = 'vpn' + (uci.sections(CONF, 'tunnel').length + 1);
						while (uci.get(CONF, id)) id += 'x';
						uci.add(CONF, 'tunnel', id);
						uci.set(CONF, id, 'name', n.trim());
						uci.set(CONF, id, 'device', freeDevice());
						uci.set(CONF, id, 'killswitch', '0');
						return uci.save().then(function() { return ui.changes.apply(true); });
					} }, [ _('Add VPN…') ])
				]),
				grid,
				E('p', { 'class': 'vr-sub', 'style': 'margin-top:10px' }, [ _('A VPN is either an OpenVPN config (.ovpn) or servers from a VLESS subscription. The router uses each VPN only for the services sent to it, never for all traffic.') ])
			]),
			this.vlessSection(vl),
			E('div', { 'class': 'cbi-section' }, [
				E('div', { 'style': 'display:flex;justify-content:space-between;align-items:center' }, [
					E('h3', { 'style': 'margin:0' }, [ _('What goes where') ]),
					E('span', { 'style': 'display:flex;gap:8px' }, [
					E('button', { 'class': 'btn cbi-button-add', 'click': ui.createHandlerFn(this, 'addGroup') }, [ _('Add my group…') ]),
					E('button', { 'class': 'btn cbi-button-action', 'click': function(ev) {
						ev.currentTarget.disabled = true;
						return callUpdate().then(function() { ui.addNotification(null, E('p', [ _('Downloading the lists; this takes up to a minute.') ]), 'info'); });
					} }, [ _('Update lists now') ]) ])
				]),
				E('div', { 'class': 'vr-sub', 'style': 'margin:6px 0' }, [ _('Ready-made groups from public databases (ipverse/rir-ip and itdoginfo/allow-domains on GitHub, RIPEstat for ASNs), refreshed every Sunday. A service is matched before a whole country, so Telegram keeps its own VPN even if its networks are on the country list.') ])
			].concat(svc)),
			E('div', { 'class': 'cbi-page-actions' }, [
				E('button', { 'class': 'btn cbi-button-apply', 'click': ui.createHandlerFn(this, 'saveAll') }, [ _('Save & Apply') ])
			])
		]);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
