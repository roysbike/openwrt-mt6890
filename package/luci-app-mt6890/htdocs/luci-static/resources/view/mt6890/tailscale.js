'use strict';
'require view';
'require rpc';
'require ui';
'require poll';

// Network > Tailscale (fork addition): on/off, LAN access, exit node,
// login link and the devices of the tailnet.

var callStatus = rpc.declare({ object: 'luci.tailscale', method: 'status' });
var callSave = rpc.declare({ object: 'luci.tailscale', method: 'save', params: [ 'enabled', 'lan_access', 'exit_node' ] });
var callLogin = rpc.declare({ object: 'luci.tailscale', method: 'login' });
var callLogout = rpc.declare({ object: 'luci.tailscale', method: 'logout' });

var CSS = '.ts-card{border:1px solid rgba(128,128,128,.25);border-radius:10px;padding:14px 16px;margin:0 0 14px}' +
	'.ts-pill{display:inline-block;border-radius:999px;padding:2px 10px;font-size:12px;margin-left:10px;vertical-align:middle}' +
	'.ts-ok{background:rgba(40,167,69,.15);color:#1e7e34}.ts-warn{background:rgba(255,193,7,.18);color:#8a6d00}.ts-off{background:rgba(128,128,128,.15);color:inherit}' +
	'.ts-row{display:flex;gap:10px;align-items:flex-start;padding:8px 0}.ts-row small{display:block;opacity:.7}' +
	'.ts-tbl{width:100%;border-collapse:collapse}.ts-tbl td,.ts-tbl th{padding:6px 8px;border-bottom:1px solid rgba(128,128,128,.15);text-align:left}' +
	'.ts-dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:6px}';

function state(st) {
	var ts = st.ts || {};
	if (!st.installed) return [ _('Not installed'), 'ts-off' ];
	if (!st.enabled) return [ _('Off'), 'ts-off' ];
	if (!st.running) return [ _('Starting…'), 'ts-warn' ];
	if (ts.BackendState == 'Running') return [ _('Connected'), 'ts-ok' ];
	if (ts.BackendState == 'NeedsLogin') return [ _('Needs login'), 'ts-warn' ];
	if (ts.BackendState == 'NeedsMachineAuth') return [ _('Waiting for approval in the admin console'), 'ts-warn' ];
	return [ ts.BackendState || _('Starting…'), 'ts-warn' ];
}

return view.extend({
	load: function() { return callStatus(); },

	render: function(st) {
		var self = this;
		this.root = E('div', {}, [ E('style', [ CSS ]), E('h2', [ _('Tailscale') ]),
			E('p', { 'class': 'cbi-section-descr' }, [ _('Reach this router and the devices on its LAN from anywhere through your tailnet, or use the router as an exit node. No public IP or port forwarding needed.') ]),
			E('div', { 'id': 'ts-body' }) ]);
		this.paint(st);
		poll.add(function() { return callStatus().then(function(s) { self.paint(s); }); }, 5);
		return this.root;
	},

	paint: function(st) {
		var self = this, body = this.root.querySelector('#ts-body'), ts = st.ts || {}, s = state(st);
		if (this.editing) return;   /* do not redraw under the user's hands */
		var en = E('input', { 'type': 'checkbox', 'checked': st.enabled ? '' : null });
		var lan = E('input', { 'type': 'checkbox', 'checked': st.lan_access ? '' : null });
		var ex = E('input', { 'type': 'checkbox', 'checked': st.exit_node ? '' : null });
		[ en, lan, ex ].forEach(function(c) { c.addEventListener('change', function() { self.editing = true; }); });

		var self_ = ts.Self || {}, ips = (self_.TailscaleIPs || []).filter(function(a) { return a.indexOf(':') < 0; });
		var peers = Object.keys(ts.Peer || {}).map(function(k) { return ts.Peer[k]; })
			.sort(function(a, b) { return (b.Online ? 1 : 0) - (a.Online ? 1 : 0) || (a.HostName || '').localeCompare(b.HostName || ''); });

		var card = E('div', { 'class': 'ts-card' }, [
			E('h4', { 'style': 'margin:0 0 6px' }, [ _('Status'), E('span', { 'class': 'ts-pill ' + s[1] }, [ s[0] ]) ]),
			!st.installed ? E('p', [ _('The tailscaled binary is not on this router (/usr/lib/mt6890-tailscale/tailscaled.xz). Install it with scripts/install-tailscale.sh from the firmware repository.') ]) : '',
			ts.BackendState == 'Running' ? E('div', [
				E('div', [ _('This router'), ': ', E('strong', [ self_.HostName || '?' ]), ips.length ? ' · ' + ips.join(', ') : '' ]),
				ts.CurrentTailnet ? E('div', { 'style': 'opacity:.75' }, [ _('Tailnet'), ': ', ts.CurrentTailnet.Name || '' ]) : ''
			]) : '',
			ts.AuthURL ? E('p', [ E('a', { 'class': 'btn cbi-button-action', 'href': ts.AuthURL, 'target': '_blank', 'rel': 'noopener' }, [ _('Log in to Tailscale') ]),
				' ', E('small', [ _('Opens the Tailscale login; this page updates once the router is added.') ]) ]) : '',
			st.enabled && st.running && ts.BackendState == 'NeedsLogin' && !ts.AuthURL ? E('p', [
				E('button', { 'class': 'btn cbi-button-action', 'click': function(ev) {
					ev.target.disabled = true;
					return callLogin().then(function() { ui.addNotification(null, E('p', [ _('Getting a login link…') ]), 'info'); });
				} }, [ _('Get a login link') ]) ]) : ''
		]);

		var settings = E('div', { 'class': 'ts-card' }, [
			E('h4', { 'style': 'margin:0 0 6px' }, [ _('Settings') ]),
			E('label', { 'class': 'ts-row' }, [ en, E('span', [ _('Enable Tailscale'), E('small', [ _('Runs tailscaled (about 60 MB of RAM).') ]) ]) ]),
			E('label', { 'class': 'ts-row' }, [ lan, E('span', [ _('Access to the home network'), E('small', [ _('Offer the LAN (router, phones, computers) to your tailnet. Approve the route once in the Tailscale admin console: Machines → this router → Edit route settings.') ]) ]) ]),
			E('label', { 'class': 'ts-row' }, [ ex, E('span', [ _('Exit node'), E('small', [ _('Let your phone or laptop go online through this router. Approve it in the admin console, then pick the router as exit node in the Tailscale app.') ]) ]) ]),
			E('div', { 'style': 'display:flex;gap:8px;margin-top:6px' }, [
				E('button', { 'class': 'btn cbi-button-save', 'click': function(ev) {
					ev.target.disabled = true;
					return callSave(en.checked, lan.checked, ex.checked).then(function() {
						self.editing = false;
						ui.addNotification(null, E('p', [ _('Saved. Applying…') ]), 'info');
					});
				} }, [ _('Save & apply') ]),
				ts.BackendState == 'Running' ? E('button', { 'class': 'btn cbi-button-negative', 'click': function() {
					if (!confirm(_('Log this router out of the tailnet?'))) return;
					return callLogout().then(function() { self.editing = false; });
				} }, [ _('Log out') ]) : ''
			])
		]);

		var devices = peers.length ? E('div', { 'class': 'ts-card' }, [
			E('h4', { 'style': 'margin:0 0 6px' }, [ _('Devices in the tailnet') ]),
			E('table', { 'class': 'ts-tbl' }, [
				E('tr', [ E('th', [ _('Name') ]), E('th', [ _('Address') ]), E('th', [ _('System') ]), E('th', [ _('Status') ]) ])
			].concat(peers.map(function(p) {
				var a = (p.TailscaleIPs || []).filter(function(x) { return x.indexOf(':') < 0; })[0] || '';
				return E('tr', [ E('td', [ p.HostName || p.DNSName || '?', p.ExitNodeOption ? E('small', { 'style': 'opacity:.7' }, [ ' · ' + _('exit node') ]) : '' ]),
					E('td', [ a ]), E('td', [ p.OS || '' ]),
					E('td', [ E('span', { 'class': 'ts-dot', 'style': 'background:' + (p.Online ? '#28a745' : '#999') }), p.Online ? _('online') : _('offline') ]) ]);
			})))
		]) : '';

		body.innerHTML = '';
		body.appendChild(card);
		body.appendChild(settings);
		if (devices) body.appendChild(devices);
	},

	handleSave: null, handleSaveApply: null, handleReset: null
});
