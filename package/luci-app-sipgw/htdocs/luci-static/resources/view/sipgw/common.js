'use strict';
'require baseclass';
'require rpc';
'require uci';

/* Shared helpers for the Telephony pages (luci-app-sipgw). */

var callStatus = rpc.declare({ object: 'luci.sipgw', method: 'status' });
var callHistory = rpc.declare({ object: 'luci.sipgw', method: 'history', params: [ 'n' ], expect: { lines: [] } });

/* Provider presets: choosing one fills the account form. */
var PRESETS = {
	zadarma: {
		label: 'Zadarma', host: 'pbx.zadarma.com', port: '5061', transport: 'tls',
		srtp: 'required', from_domain: '', codec: [ 'alaw', 'ulaw' ],
		login: '123456-101',
		hint: _('Login of a virtual PBX extension: <account>-<extension> (My PBX → Extensions). For a plain SIP number use server sip.zadarma.com.')
	},
	novofon: {
		label: 'Novofon', host: 'sip.novofon.ru', port: '5061', transport: 'tls',
		srtp: 'required', from_domain: 'sip.novofon.ru', codec: [ 'alaw', 'ulaw' ],
		login: '12345-101',
		hint: _('Login of a virtual PBX extension: <account>-<extension>. Novofon only places calls from Russian IP addresses.')
	},
	du: {
		label: 'du business SIP trunk', host: '', port: '5060', transport: 'udp', role: 'provider', mode: 'peer',
		srtp: 'none', from_domain: '', codec: [ 'alaw', 'ulaw' ], login: '',
		hint: _('du gives the trunk as IP-to-IP (their SBC address) or with a login. Enter the SBC address du sent; add more of their addresses under Advanced > Also accept from. Often it runs on a dedicated APN/VPN: the SBC must be reachable from the router.')
	},
	etisalat: {
		label: 'Etisalat (e&) business SIP trunk', host: '', port: '5060', transport: 'udp', role: 'provider', mode: 'peer',
		srtp: 'none', from_domain: '', codec: [ 'alaw', 'ulaw' ], login: '',
		hint: _('Etisalat SIP trunk: IP-to-IP to their SBC, or registration with the login they issued (choose "Router logs in"). Use the SBC address from the provisioning letter.')
	},
	freepbx: {
		label: 'FreePBX / Asterisk (main PBX)', host: '', port: '5060', transport: 'udp', role: 'pbx', mode: 'peer',
		srtp: 'none', from_domain: '', codec: [ 'alaw', 'ulaw' ], login: '',
		hint: _('In FreePBX: Connectivity > Trunks > Add SIP (chan_pjsip) trunk, SIP server = this router, port 5060, no registration, authentication none; then an outbound route to it and an inbound route for the numbers it delivers.')
	},
	mikopbx: {
		label: 'MikoPBX (main PBX)', host: '', port: '5060', transport: 'udp', role: 'pbx', mode: 'peer',
		srtp: 'none', from_domain: '', codec: [ 'alaw', 'ulaw' ], login: '',
		hint: _('In MikoPBX: Providers > Add SIP provider, type "No registration" (or "Inbound registration" with the login shown here), host = this router, port 5060.')
	},
	custom: {
		label: _('Other provider'), host: '', port: '5061', transport: 'tls',
		srtp: 'required', from_domain: '', codec: [ 'alaw', 'ulaw' ],
		login: '',
		hint: _('Take server, login and password from the SIP settings page of your provider. Prefer TLS.')
	}
};

var REGIONS = {
	ae: _('United Arab Emirates'),
	ru: _('Russia'),
	eu: _('Europe (ETSI)'),
	us: _('USA / Canada')
};

function badge(text, state) {
	var colors = { ok: '#2e7d32', warn: '#ef6c00', err: '#c62828', off: '#757575' };
	return E('span', {
		'class': 'label',
		'style': 'background:' + (colors[state] || colors.off) + ';color:#fff;padding:2px 7px;border-radius:3px;white-space:nowrap'
	}, [ text ]);
}

function table(head, rows, empty) {
	return E('table', { 'class': 'table' }, [
		E('tr', { 'class': 'tr table-titles' }, head.map(function(h) {
			return E('th', { 'class': 'th' }, [ h ]);
		}))
	].concat(rows.length ? rows.map(function(r) {
		return E('tr', { 'class': 'tr' }, r.map(function(c) {
			return E('td', { 'class': 'td' }, [ c ]);
		}));
	}) : [ E('tr', { 'class': 'tr placeholder' }, [
		E('td', { 'class': 'td', 'colspan': head.length }, [ E('em', empty || _('None')) ])
	]) ]));
}

function trunkLabel(id) {
	var t = uci.get('sipgw', id);
	return t ? (t.label || id) : id;
}

/* every extension a call can ring: SIP phones + the analog phone */
function phones() {
	var out = [];
	uci.sections('sipgw', 'phone').forEach(function(p) {
		if (p.ext && p.enabled != '0')
			out.push({ ext: p.ext, name: p.name || p.ext, kind: 'sip', sid: p['.name'] });
	});
	var f = uci.get('sipgw', 'fxs');
	if (f && f.enabled == '1' && f.ext)
		out.push({ ext: f.ext, name: f.name || _('Analog phone'), kind: 'fxs', sid: 'fxs' });
	return out;
}

/* SIM card of the 5G modem, shown next to the SIP providers (read-only) */
var NETWORKS = { '42402': 'e&', '42403': 'du' };
function simInfo(st) {
	var s = st && st.sim;
	if (!s || (!s.number && !s.operator)) return null;
	var net = NETWORKS[s.plmn];
	return {
		name: s.operator || net || s.plmn || _('SIM card'),
		network: net && net != s.operator ? _('%s network').format(net) : '',
		number: s.number ? (s.number.charAt(0) == '+' ? s.number : '+' + s.number) : '',
		act: s.act || '',
		voice: !!s.voice,
		state: s.voice ? [ _('voice ready'), 'ok' ] : [ _('data only, no voice'), 'off' ]
	};
}

/* the trunk's SIP contact: status Avail/Unavail and round-trip time (ms) */
function trunkContact(st, id) {
	return ((st && st.contacts) || []).filter(function(x) { return x.aor == 'trunk-' + id; })[0] || null;
}

function regState(st, id) {
	var r = ((st && st.registrations) || []).filter(function(x) { return x.name == id; })[0];
	var t = uci.get('sipgw', id) || {};
	if (t.enabled != '1') return [ _('disabled'), 'off' ];
	if (!st || !st.running) return [ _('PBX stopped'), 'err' ];
	var mode = t.mode || 'register';
	if (mode != 'register') {
		/* IP trunk / the other side logs in: judged by SIP OPTIONS (qualify) */
		var c = trunkContact(st, id);
		if (!c) return mode == 'account' ? [ _('waiting for login'), 'warn' ] : [ _('checking…'), 'warn' ];
		if (c.status == 'Avail') return [ mode == 'account' ? _('logged in') : _('reachable'), 'ok' ];
		if (c.status == 'Unavail') return [ _('unreachable'), 'err' ];
		return [ String(c.status || '').toLowerCase() || _('unknown'), 'warn' ];
	}
	if (!r) return [ _('not registered'), 'err' ];
	if (r.status == 'Registered') return [ _('online'), 'ok' ];
	if (r.status == 'Rejected') return [ _('login rejected'), 'err' ];
	return [ r.status.toLowerCase(), 'warn' ];
}

var FXS_STATES = {
	idle: [ 'ready', 'ok' ], ringing: [ 'ringing', 'ok' ], dialtone: [ 'handset lifted', 'ok' ],
	dialing: [ 'dialling', 'ok' ], calling: [ 'calling', 'ok' ], talk: [ 'in a call', 'ok' ], busy: [ 'busy tone', 'warn' ]
};

function phoneState(st, ext) {
	var c = ((st && st.contacts) || []).filter(function(x) { return x.aor == ext; })[0];
	var f = uci.get('sipgw', 'fxs');
	if (!st || !st.running) return { text: _('PBX stopped'), state: 'err' };
	if (f && f.enabled == '1' && f.ext == ext) {
		var fx = st.fxs || {};
		if (!fx.installed) return { text: _('bridge not installed'), state: 'warn' };
		if (!fx.running) return { text: _('bridge not running'), state: 'err' };
		var m = FXS_STATES[fx.state] || [ 'starting', 'warn' ];
		return { text: _(m[0]), state: m[1], from: _('FXS port'), busy: fx.state && fx.state != 'idle' };
	}
	if (!c) return { text: _('offline'), state: 'off' };
	return {
		text: _('online'), state: 'ok',
		from: c.uri.replace(/^sip:[^@]*@/, '').replace(/;.*$/, ''),
		rtt: (c.rtt && c.rtt != 'nan') ? c.rtt + ' ms' : null
	};
}

/* Human description of the numbers a route matches. */
function routeNumbers(r) {
	var p = r.prefix || '';
	if (r.length) {
		var x = p;
		while (x.length < +r.length) x += 'X';
		return _('%s (%d-digit short numbers)').format(x, +r.length);
	}
	if (!p) return _('all other numbers');
	return _('numbers starting with +%s').format(p);
}

/* Mirror of the generated dialplan (generate.sh): what happens to a number
   dialled on a phone. Returns {kind, text, ...}. */
function simulate(dial) {
	var g = uci.get('sipgw', 'general') || {};
	var echo = g.echo_ext || '*43', ru8 = g.ru_8_prefix != '0';
	var routes = uci.sections('sipgw', 'route');
	var d = String(dial || '').replace(/[\s().-]/g, '');

	if (!d) return null;
	if (d == echo) return { kind: 'echo', text: _('Echo test: you hear yourself.') };
	var vm = uci.get('sipgw', 'voicemail') || {};
	if (vm.enabled == '1' && String(vm.access || '*97 500').trim().split(/\s+/).indexOf(d) >= 0)
		return { kind: 'voicemail', text: _('Voicemail: listen to your messages.') };

	var ph = phones().filter(function(p) { return p.ext == d; })[0];
	if (ph) return { kind: 'local', text: _('Rings the local phone %s (%s).').format(ph.ext, ph.name) };

	function via(r, number) {
		var t = uci.get('sipgw', r.trunk) || {}, fb = r.fallback && uci.get('sipgw', r.fallback);
		var strip = +(r.strip || 0), sent = (r.prepend || '') + number.substr(strip);
		var res = { kind: 'route', route: r, sent: sent, trunk: r.trunk, fallback: r.fallback };
		if (t.enabled != '1' && !(fb && fb.enabled == '1')) {
			res.kind = 'blocked';
			res.text = _('Route "%s": provider %s is disabled, the call is rejected.').format(r.name || '-', trunkLabel(r.trunk));
			return res;
		}
		var main = t.enabled == '1' ? r.trunk : r.fallback;
		res.text = _('Route "%s" → %s, sent as %s').format(r.name || '-', trunkLabel(main), sent) +
			((t.enabled == '1' && fb && fb.enabled == '1') ? ' ' + _('(fallback: %s)').format(trunkLabel(r.fallback)) : '');
		return res;
	}

	var short = routes.filter(function(r) {
		return r.length && /^[0-9]+$/.test(d) && d.length == +r.length && d.indexOf(r.prefix || '') == 0;
	})[0];
	if (short) return via(short, d);

	var n = null;
	if (/^\+[0-9]+$/.test(d)) n = d.substr(1);
	else if (/^00[0-9]+$/.test(d)) n = d.substr(2);
	else if (ru8 && /^8[0-9]{10}$/.test(d)) n = '7' + d.substr(1);
	else if (/^[0-9]{5,}$/.test(d)) n = d;
	if (n == null || n.length < 2)
		return { kind: 'none', text: _('No route: not a local phone, a short-number route or a full number (5+ digits).') };

	var best = null;
	routes.forEach(function(r) {
		if (r.length) return;
		var p = r.prefix || '';
		if (n.indexOf(p) == 0 && (!best || p.length > (best.prefix || '').length)) best = r;
	});
	if (!best) return { kind: 'none', text: _('No route matches %s.').format('+' + n) };
	var res = via(best, n);
	res.normalised = n;
	return res;
}

/* --- call history (cdr_csv, usegmtime=yes) --------------------------------- */
function parseCsvLine(l) {
	var out = [], cur = '', q = false;
	for (var i = 0; i < l.length; i++) {
		var c = l.charAt(i);
		if (q) {
			if (c == '"' && l.charAt(i + 1) == '"') { cur += '"'; i++; }
			else if (c == '"') q = false;
			else cur += c;
		} else if (c == '"') q = true;
		else if (c == ',') { out.push(cur); cur = ''; }
		else cur += c;
	}
	out.push(cur);
	return out;
}

/* accountcode,src,dst,dcontext,clid,channel,dstchannel,lastapp,lastdata,
   start,answer,end,duration,billsec,disposition,amaflags[,uniqueid,userfield] */
function parseHistory(lines) {
	var calls = (lines || []).map(function(l) {
		var f = parseCsvLine(l);
		if (f.length < 15) return null;
		var ctx = f[3], chan = f[5], dchan = f[6], c = { src: f[1], dst: f[2], disposition: f[14],
			billsec: +f[13] || 0, start: f[9] ? new Date(f[9].replace(' ', 'T') + 'Z') : null };
		var m = /^sipgw-(?:in|ring)-(.+)$/.exec(ctx);
		var pm = /^sipgw-from-(.+)$/.exec(ctx);
		var tm = /PJSIP\/trunk-([A-Za-z0-9_]+)-/.exec(dchan);
		c.answered = c.disposition == 'ANSWERED';
		c.duration = +f[12] || 0;
		if (m) {
			c.dir = 'in'; c.provider = m[1];
			var to = /^PJSIP\/([0-9]+)-/.exec(dchan);
			c.to = to ? to[1] : (tm ? trunkLabel(tm[1]) : (/VoiceMail/.test(f[7]) ? _('voicemail') : ''));
			c.pbx = tm ? tm[1] : '';
			c.from = f[1];
		} else if (pm) {
			/* placed by the main PBX: out through a provider, or to a local phone */
			c.dir = tm ? 'out' : 'local'; c.provider = tm ? tm[1] : ''; c.pbx = pm[1];
			c.from = trunkLabel(pm[1]) + (f[1] ? ' · ' + f[1] : '');
			c.to = f[2];
		} else {
			c.dir = tm ? 'out' : 'local'; c.provider = tm ? tm[1] : '';
			var fr = /^PJSIP\/([0-9]+)-/.exec(chan);
			c.from = fr ? fr[1] : f[1];
			c.to = f[2];
		}
		return c;
	}).filter(function(c) { return c; });
	return calls.reverse();
}

function fmtDuration(s) {
	if (!s) return '-';
	var m = Math.floor(s / 60);
	return (m ? m + ' min ' : '') + (s % 60) + ' s';
}

function fmtTime(d) {
	if (!d || isNaN(d)) return '-';
	var p = function(n) { return ('0' + n).slice(-2); };
	return p(d.getDate()) + '.' + p(d.getMonth() + 1) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

function genSecret() {
	var a = new Uint8Array(12), s = '';
	(window.crypto || window.msCrypto).getRandomValues(a);
	for (var i = 0; i < a.length; i++) s += ('0' + a[i].toString(16)).slice(-2);
	return s;
}

return baseclass.extend({
	status: function() { return L.resolveDefault(callStatus(), null); },
	history: function(n) { return L.resolveDefault(callHistory(n), []); },
	PRESETS: PRESETS,
	REGIONS: REGIONS,
	badge: badge,
	table: table,
	trunkLabel: trunkLabel,
	phones: phones,
	regState: regState,
	trunkContact: trunkContact,
	simInfo: simInfo,
	phoneState: phoneState,
	routeNumbers: routeNumbers,
	simulate: simulate,
	parseHistory: parseHistory,
	fmtDuration: fmtDuration,
	fmtTime: fmtTime,
	genSecret: genSecret
});
