'use strict';
'require view';
'require rpc';
'require uci';
'require ui';
'require poll';

/*
 * Network > Wi-Fi (fork addition): one card per band with the settings
 * people change - name, password, security, hidden, channel and width.
 * Values are the ones the mtwifi netifd script understands
 * (/lib/netifd/wireless/mtwifi.sh: encryption none/psk2/sae/sae-mixed,
 * htmode HT20..VHT160, channel auto or a number). Saved with LuCI's checked
 * apply: the radio restarts, devices reconnect within a few seconds.
 */

var callIwInfo = rpc.declare({ object: 'iwinfo', method: 'info', params: [ 'device' ] });
var callAssoc = rpc.declare({ object: 'iwinfo', method: 'assoclist', params: [ 'device' ], expect: { results: [] } });

var SECURITY = [
	[ 'sae-mixed', _('WPA2/WPA3 (recommended)') ],
	[ 'sae', _('WPA3 only') ],
	[ 'psk2', _('WPA2 only (older devices)') ],
	[ 'none', _('Open, no password') ]
];
var CH = {
	'2g': [ 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13 ],
	'5g': [ 36, 40, 44, 48, 52, 56, 60, 64, 100, 104, 108, 112, 116, 120, 124, 128, 132, 136, 140, 149, 153, 157, 161, 165 ]
};
var WIDTH = { '2g': [ 20, 40 ], '5g': [ 20, 40, 80, 160 ] };

var CSS = [
	'.wf-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:16px}',
	'.wf-card{margin:0!important}',
	'.wf-head{display:flex;justify-content:space-between;align-items:center;gap:8px}',
	'.wf-ssid{font-size:20px;font-weight:600;margin:6px 0 2px;word-break:break-all}',
	'.wf-sub{font-size:12.5px;color:var(--u-text-3,#6b7686)}',
	'.wf-kv{display:grid;grid-template-columns:auto 1fr;gap:6px 16px;margin-top:12px;font-size:13.5px}',
	'.wf-kv div:nth-child(odd){color:var(--u-text-3,#6b7686)}',
	'.wf-pw{font-family:monospace}',
	'.wf-on{color:#2fb565;font-weight:600}.wf-off{color:#c0262d;font-weight:600}'
].join('\n');

function bandName(b) { return b == '5g' ? '5 GHz' : b == '6g' ? '6 GHz' : '2.4 GHz'; }
function widthOf(ht) { var m = /(\d+)$/.exec(ht || ''); return m ? +m[1] : 0; }
function htFor(band, w, cur) {
	var fam = /^HE/.test(cur || '') ? 'HE' : (band == '2g' ? 'HT' : 'VHT');
	if (band == '2g' && fam != 'HE') fam = 'HT';
	return fam + w;
}
function secName(e) {
	var s = SECURITY.filter(function(x) { return x[0] == e; })[0];
	return s ? s[1] : (e || 'none');
}

return view.extend({
	load: function() { return uci.load('wireless'); },

	radios: function() {
		return uci.sections('wireless', 'wifi-device').map(function(d) {
			var ifs = uci.sections('wireless', 'wifi-iface').filter(function(i) { return i.device == d['.name'] && (i.mode || 'ap') == 'ap'; });
			return { dev: d, iface: ifs[0], band: d.band || (/a$/.test(d.hwmode || '') ? '5g' : '2g') };
		}).filter(function(r) { return r.iface; });
	},

	live: function(rs) {
		return Promise.all(rs.map(function(r) {
			var n = r.dev.main_ifname || r.iface.ifname;
			if (!n) return Promise.resolve({});
			return Promise.all([ L.resolveDefault(callIwInfo(n), {}), L.resolveDefault(callAssoc(n), []) ])
				.then(function(x) { return { info: x[0], clients: x[1].length }; });
		}));
	},

	edit: function(r) {
		var self = this, i = r.iface, d = r.dev;
		var ssid = E('input', { 'class': 'cbi-input-text', 'value': i.ssid || '', 'maxlength': 32 });
		var key = E('input', { 'class': 'cbi-input-password', 'type': 'password', 'value': i.key || '', 'maxlength': 64 });
		var show = E('label', [ E('input', { 'type': 'checkbox', 'change': function() { key.type = this.checked ? 'text' : 'password'; } }), ' ', _('show') ]);
		var sec = E('select', { 'class': 'cbi-input-select' }, SECURITY.map(function(s) {
			return E('option', { 'value': s[0], 'selected': (i.encryption || 'none') == s[0] ? '' : null }, [ s[1] ]);
		}));
		var hid = E('input', { 'type': 'checkbox', 'checked': i.hidden == '1' ? '' : null });
		var ch = E('select', { 'class': 'cbi-input-select' }, [ E('option', { 'value': 'auto' }, [ _('Automatic') ]) ].concat((CH[r.band] || []).map(function(c) {
			return E('option', { 'value': String(c), 'selected': String(d.channel) == String(c) ? '' : null }, [ String(c) ]);
		})));
		var w = E('select', { 'class': 'cbi-input-select' }, (WIDTH[r.band] || [ 20 ]).map(function(x) {
			return E('option', { 'value': String(x), 'selected': widthOf(d.htmode) == x ? '' : null }, [ x + ' MHz' ]);
		}));
		var others = this.radios().filter(function(o) { return o.dev['.name'] != d['.name']; });
		var both = others.length ? E('label', [ E('input', { 'type': 'checkbox' }), ' ', _('use the same password and security on %s').format(others.map(function(o) { return bandName(o.band); }).join(', ')) ]) : '';
		var err = E('p', { 'style': 'color:#c0262d' });
		var row = function(t, wdg, desc) {
			return E('div', { 'class': 'cbi-value' }, [ E('label', { 'class': 'cbi-value-title' }, [ t ]),
				E('div', { 'class': 'cbi-value-field' }, [ wdg, desc ? E('div', { 'class': 'cbi-value-description' }, [ desc ]) : '' ]) ]);
		};
		var keyRow = row(_('Password'), E('span', [ key, ' ', show ]), _('8 to 63 characters.'));
		var sync = function() { keyRow.style.display = sec.value == 'none' ? 'none' : ''; };
		sec.addEventListener('change', sync); sync();

		ui.showModal(_('Wi-Fi %s').format(bandName(r.band)), [
			row(_('Network name'), ssid),
			keyRow,
			row(_('Security'), sec),
			row(_('Hidden'), E('label', [ hid, ' ', _('do not show the name; devices must type it') ])),
			row(_('Channel'), ch, _('Automatic picks the least busy channel when the radio starts.')),
			row(_('Channel width'), w, r.band == '2g' ? _('20 MHz is the most reliable in busy buildings.') : _('Wider is faster, narrower reaches further.')),
			both ? row('', both) : '',
			err,
			E('p', { 'class': 'wf-sub' }, [ _('Saving restarts this radio: devices on it reconnect within a few seconds.') ]),
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, [ _('Cancel') ]), ' ',
				E('button', { 'class': 'btn cbi-button-positive', 'click': function() {
					var s = ssid.value, k = key.value;
					if (!s || new TextEncoder().encode(s).length > 32) return err.textContent = _('The name must be 1 to 32 bytes.');
					if (sec.value != 'none' && !(k.length >= 8 && k.length <= 63 || /^[0-9a-fA-F]{64}$/.test(k)))
						return err.textContent = _('The password must be 8 to 63 characters.');
					var set = function(sid, o, v) { if ((uci.get('wireless', sid, o) || '') !== (v || '')) uci.set('wireless', sid, o, v || null); };
					set(i['.name'], 'ssid', s);
					set(i['.name'], 'encryption', sec.value);
					set(i['.name'], 'key', sec.value == 'none' ? '' : k);
					set(i['.name'], 'hidden', hid.checked ? '1' : '');
					set(d['.name'], 'channel', ch.value);
					set(d['.name'], 'htmode', htFor(r.band, w.value, d.htmode));
					if (both && both.firstChild.checked) others.forEach(function(o) {
						set(o.iface['.name'], 'encryption', sec.value);
						set(o.iface['.name'], 'key', sec.value == 'none' ? '' : k);
					});
					ui.hideModal();
					return uci.save().then(function() { return ui.changes.apply(true); });
				} }, [ _('Save') ])
			])
		]);
	},

	card: function(r, live) {
		var self = this, i = r.iface, d = r.dev, on = d.disabled != '1' && i.disabled != '1';
		var now = live && live.info && live.info.channel ? live.info.channel : null;
		var pw = E('span', { 'class': 'wf-pw' }, [ i.key ? '••••••••' : '—' ]);
		var reveal = i.key ? E('a', { 'href': '#', 'style': 'margin-left:8px;font-size:12px', 'click': function(ev) {
			ev.preventDefault(); var h = pw.textContent.charAt(0) == '•'; pw.textContent = h ? i.key : '••••••••'; this.textContent = h ? _('hide') : _('show');
		} }, [ _('show') ]) : '';
		return E('div', { 'class': 'cbi-section wf-card' }, [
			E('div', { 'class': 'wf-head' }, [
				E('h3', { 'style': 'margin:0' }, [ 'Wi‑Fi ', bandName(r.band) ]),
				E('button', { 'class': 'btn cbi-button-action', 'click': function() { self.edit(r); } }, [ _('Edit') ])
			]),
			E('div', { 'class': 'wf-ssid' }, [ i.ssid || '—' ]),
			E('div', { 'class': 'wf-sub' }, [
				E('span', { 'class': on ? 'wf-on' : 'wf-off' }, [ on ? _('On') : _('Off') ]),
				live && live.clients != null ? ' · ' + _('%d devices').format(live.clients) : ''
			]),
			E('div', { 'class': 'wf-kv' }, [
				E('div', [ _('Password') ]), E('div', [ pw, reveal ]),
				E('div', [ _('Security') ]), E('div', [ secName(i.encryption) ]),
				E('div', [ _('Hidden') ]), E('div', [ i.hidden == '1' ? _('yes') : _('no') ]),
				E('div', [ _('Channel') ]), E('div', [ (d.channel == 'auto' || !d.channel) ? _('Automatic') + (now ? ' (' + _('now %d').format(now) + ')' : '') : String(d.channel) ]),
				E('div', [ _('Channel width') ]), E('div', [ widthOf(d.htmode) ? widthOf(d.htmode) + ' MHz' : _('default') ])
			])
		]);
	},

	render: function() {
		var self = this, rs = this.radios(), grid = E('div', { 'class': 'wf-grid' });
		var paint = function() {
			return self.live(rs).then(function(l) { grid.replaceChildren.apply(grid, rs.map(function(r, k) { return self.card(r, l[k]); })); });
		};
		poll.add(function() { if (!document.querySelector('.modal')) return paint(); }, 10);
		return paint().then(function() {
			return E([], [
				E('style', [ CSS ]),
				E('h2', [ 'Wi‑Fi' ]),
				E('div', { 'class': 'cbi-map-descr' }, [ _('Network names, passwords and radio settings. Devices see each band as its own network; give both the same name and password to let them pick the band themselves.') ]),
				rs.length ? grid : E('p', [ _('No Wi-Fi radio found.') ])
			]);
		});
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
