'use strict';
'require view';
'require form';
'require poll';
'require rpc';
'require uci';

/*
 * Internet > Traffic classes: which traffic goes first on the 5G uplink.
 * /etc/config/mt6890-qos (classes) + /etc/config/sqm (link speeds), applied
 * by /etc/init.d/mt6890-qos and sqm on Save & Apply (reload triggers).
 * simple.qos HTB classes: 1:11 priority, 1:12 normal, 1:13 background.
 * NOT IN STOCK (original work).
 */

var callQos = rpc.declare({ object: 'luci.mt6890', method: 'qos', expect: { '': {} } });
var callHosts = rpc.declare({ object: 'luci-rpc', method: 'getHostHints', expect: { '': {} } });

var CLASSES = {
	'1:11': [ _('Priority'), _('calls, SIP, SSH, DNS, priority devices'), 'ok' ],
	'1:12': [ _('Normal'), _('everything else'), '' ],
	'1:13': [ _('Background'), _('big uploads, background devices'), 'warn' ]
};

var APPS = [
	[ 'sip', _('SIP / this router\'s telephony (Asterisk)') ],
	[ 'whatsapp', _('WhatsApp, Telegram, Signal calls (STUN/TURN)') ],
	[ 'facetime', _('FaceTime') ],
	[ 'zoom', _('Zoom') ],
	[ 'meet', _('Google Meet') ],
	[ 'teams', _('Microsoft Teams') ],
	[ 'wifi_calling', _('Wi-Fi calling (IPsec 500/4500): also catches VPNs, which are then capped') ]
];

var CSS = [
	'.qos-cls{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px;margin:6px 0 18px}',
	'.qos-cls>div{border:1px solid #dde3ec;border-radius:8px;padding:12px 14px;background:#fff}',
	'.qos-cls b{font-size:15px}.qos-cls small{display:block;color:#6b7686;margin:2px 0 8px}',
	'.qos-cls .rate{font-size:20px;font-weight:600;color:#1f2937}',
	'.qos-cls .meta{color:#6b7686;font-size:12px;margin-top:4px}',
	'.qos-pill{display:inline-block;padding:0 8px;border-radius:10px;font-size:12px;line-height:19px;background:#eef1f5;color:#4b5563;margin-left:6px}',
	'.qos-pill.ok{background:#e3f6ea;color:#16794a}.qos-pill.warn{background:#fff4d6;color:#8a6100}.qos-pill.err{background:#fde7e7;color:#b42318}',
	'.qos-state{margin:4px 0 10px;color:#4b5563}'
].join('\n');

function pill(text, state) {
	return E('span', { 'class': 'qos-pill ' + (state || '') }, [ text ]);
}

function mbit(bps) {
	return bps >= 1e6 ? (bps / 1e6).toFixed(1) + ' Mbit/s' : (bps / 1e3).toFixed(0) + ' kbit/s';
}

return view.extend({
	load: function() {
		return Promise.all([
			L.resolveDefault(callQos(), {}),
			L.resolveDefault(callHosts(), {})
		]);
	},

	renderStatus: function(q) {
		var now = Date.now(), prev = this.prev || {}, self = this;
		var state = [];
		if (!q.sqm)
			state.push(pill(_('SQM is off: classes have no effect'), 'err'));
		else
			state.push(pill(_('SQM on %s').format(q.device || '?'), 'ok'));
		state.push(pill(q.rules ? _('class rules active') : _('class rules not loaded'), q.rules ? 'ok' : 'warn'));

		var cards = (q.classes || []).slice().sort(function(a, b) { return a.id < b.id ? -1 : 1; }).map(function(c) {
			var meta = CLASSES[c.id] || [ c.id, '', '' ];
			var p = prev[c.id], rate = '-';
			if (p && now > p.t && c.bytes >= p.bytes)
				rate = mbit((c.bytes - p.bytes) * 8000 / (now - p.t));
			self.prev = self.prev || {};
			self.prev[c.id] = { t: now, bytes: c.bytes };
			return E('div', [
				E('b', [ meta[0] ]), pill(c.id, meta[2]),
				E('small', [ meta[1] ]),
				E('div', { 'class': 'rate' }, [ rate ]),
				E('div', { 'class': 'meta' }, [
					_('up to %s').format(c.ceil || '-'), ' · ',
					'%1024.1mB'.format(c.bytes), ' · ',
					_('%d dropped').format(c.dropped || 0)
				])
			]);
		});

		this.statusBox.replaceChildren(
			E('div', { 'class': 'qos-state' }, state),
			cards.length ? E('div', { 'class': 'qos-cls' }, cards)
				: E('p', { 'class': 'cbi-section-descr' }, [ _('No shaper classes on the WAN yet (SQM off or not started).') ])
		);
	},

	render: function(data) {
		var self = this, hosts = data[1] || {}, m, s, o;

		this.statusBox = E('div');
		this.renderStatus(data[0] || {});
		poll.add(function() {
			return L.resolveDefault(callQos(), {}).then(L.bind(self.renderStatus, self));
		}, 5);

		m = new form.Map('mt6890-qos');
		m.chain('sqm');

		s = m.section(form.NamedSection, 'main', 'qos');
		s.tab('speed', _('Link'));
		s.tab('apps', _('Calls and apps'));
		s.tab('rules', _('Ports and uploads'));

		var sqmOpt = function(cls, name, title, toUi, toCfg) {
			var opt = s.taboption('speed', cls, '_sqm_' + name, title);
			opt.cfgvalue = function() { var v = uci.get('sqm', 'wan', name); return toUi ? toUi(v) : v; };
			opt.write = function(sid, v) { uci.set('sqm', 'wan', name, toCfg ? toCfg(v) : v); };
			opt.remove = function() { uci.set('sqm', 'wan', name, cls == form.Flag ? '0' : ''); };
			return opt;
		};

		o = sqmOpt(form.Flag, 'enabled', _('Shape the 5G link (SQM)'));
		o.rmempty = false;
		o.description = _('Without it the modem buffers fill up and calls stutter during uploads.');

		var toMbit = function(v) { return v ? String(Math.round(+v / 1000)) : ''; };
		var toKbit = function(v) { return String(Math.round(+v * 1000)); };
		o = sqmOpt(form.Value, 'download', _('Download speed, Mbit/s'), toMbit, toKbit);
		o.datatype = 'range(1,2000)';
		o.description = _('About 85-90% of the measured speed. Measured here: ~250 Mbit/s.');
		o = sqmOpt(form.Value, 'upload', _('Upload speed, Mbit/s'), toMbit, toKbit);
		o.datatype = 'range(1,1000)';
		o.description = _('This one matters most for calls. Measured here: ~47 Mbit/s.');

		o = s.taboption('speed', form.Flag, 'enabled', _('Use traffic classes'));
		o.rmempty = false;
		o.description = _('Keeps flows on the CPU (HW NAT bind threshold raised) so the shaper sees them, and marks the classes below.');

		o = s.taboption('speed', form.Value, 'hnat_threshold', _('HW NAT bind threshold, packets/s'));
		o.datatype = 'range(30,65535)';
		o.placeholder = '65535';
		o.description = _('Flows faster than this are offloaded to hardware and bypass the shaper. 65535 = never (default); stock firmware: 30.');

		o = s.taboption('apps', form.MultiValue, 'voice_app', _('Priority for calls from'));
		APPS.forEach(function(a) { o.value(a[0], a[1]); });
		o.display_size = APPS.length;
		o.description = _('Their UDP media ports are marked EF and go to the priority class.');

		o = s.taboption('apps', form.DynamicList, 'voice_udp', _('More UDP ports for calls'));
		o.datatype = 'portrange';
		o.placeholder = '40000-40100';
		o.description = _('A port or a range (a-b), either direction.');

		o = s.taboption('rules', form.DynamicList, 'interactive_tcp', _('Priority TCP ports'));
		o.datatype = 'port';
		o.placeholder = '22';
		o.description = _('Small interactive connections: SSH (22), SIP over TLS (5061), remote desktop (3389).');

		o = s.taboption('rules', form.Value, 'bulk_mb', _('Background after, MB uploaded'));
		o.datatype = 'range(0,100000)';
		o.placeholder = '10';
		o.description = _('A TCP connection that has sent more than this goes to the background class (cloud backups, photo uploads). 0 = off.');

		s = m.section(form.GridSection, 'device', _('Devices'),
			_('Give one device priority (all its traffic, at most a third of the upload) or put it in the background (cameras, TV boxes, backup NAS). Calls from a background device still get priority.'));
		s.anonymous = true;
		s.addremove = true;
		s.nodescriptions = true;

		o = s.option(form.Value, 'name', _('Name'));
		o.rmempty = true;

		o = s.option(form.Value, 'mac', _('Device'));
		o.datatype = 'macaddr';
		o.rmempty = false;
		Object.keys(hosts).sort().forEach(function(mac) {
			var h = hosts[mac], ip = (h.ipaddrs || [])[0];
			o.value(mac, (h.name ? h.name.replace(/\.lan$/, '') : mac) + (ip ? ' (' + ip + ')' : ''));
		});

		o = s.option(form.ListValue, 'class', _('Class'));
		o.value('priority', _('Priority'));
		o.value('background', _('Background'));
		o.default = 'background';

		return m.render().then(function(node) {
			return E([], [
				E('style', [ CSS ]),
				E('h2', [ _('Traffic classes') ]),
				E('p', { 'class': 'cbi-map-descr' }, [
					_('Calls and other latency-sensitive traffic go first on the 5G uplink, big uploads go last. ' +
					  'Works together with SQM: the link speeds below are the SQM limits, set them a little below the real speed of the line.') ]),
				E('div', { 'class': 'cbi-section' }, [ E('h3', [ _('Now on the uplink') ]), self.statusBox ]),
				node
			]);
		});
	}
});
