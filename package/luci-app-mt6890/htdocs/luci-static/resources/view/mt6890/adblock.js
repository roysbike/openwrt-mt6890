'use strict';
'require view';
'require rpc';
'require uci';
'require ui';
'require fs';
'require poll';

/*
 * Network > Ad blocking (fork addition): a plain page over adblock 4.x.
 * On/off, a protection level (which block lists), a few extra switches, sites
 * that must never / always be blocked, and "is this site blocked?". Lists are
 * fetched after the internet comes up and refreshed daily at 04:30; the full
 * adblock page stays under Advanced (Services > Adblock).
 */

var callStatus = rpc.declare({ object: 'luci.adblocksimple', method: 'status', expect: { '': {} } });
var callAction = rpc.declare({ object: 'luci.adblocksimple', method: 'action', params: [ 'do' ] });
var callCheck = rpc.declare({ object: 'luci.adblocksimple', method: 'check', params: [ 'domain' ] });

var ALLOW = '/etc/adblock/adblock.allowlist', BLOCK = '/etc/adblock/adblock.blocklist';

/* block lists per level; the extras below are added on top */
var LEVELS = {
	light: { t: _('Light'), d: _('Ads only. Almost never breaks a site.'), f: [ 'adguard' ] },
	standard: { t: _('Standard'), d: _('Ads, trackers and phishing/malware sites. Recommended.'), f: [ 'adguard', 'adguard_tracking', 'certpl' ] },
	strict: { t: _('Strict'), d: _('Also phone, TV and Windows telemetry and more trackers. A login or video page may need an exception now and then.'),
		f: [ 'adguard', 'adguard_tracking', 'easyprivacy', 'certpl', 'phishing_army', 'android_tracking', 'smarttv_tracking', 'winspy' ] }
};
var EXTRAS = [
	[ 'reg_ru', _('Russian ad networks'), _('Ads on Russian sites (Yandex, VK and others).') ],
	[ 'oisd_nsfw_small', _('Adult sites'), _('Blocks porn sites for everyone at home.') ],
	[ 'doh_blocklist', _('Stop apps bypassing the router DNS'), _('Blocks public "DNS over HTTPS" servers, so browsers and apps cannot skip the blocking.') ]
];

var CSS = [
	'.ab-top{display:flex;gap:20px;align-items:center;flex-wrap:wrap}',
	'.ab-num{font-size:30px;font-weight:700;line-height:1}',
	'.ab-sub{font-size:12.5px;color:var(--u-text-3,#6b7686);margin-top:4px}',
	'.ab-pill{display:inline-block;font-size:12px;font-weight:600;padding:2px 10px;border-radius:10px}',
	'.ab-on{background:#e6f6ec;color:#1f8a4c}.ab-off{background:#eef1f5;color:#4b5563}.ab-warn{background:#fff4e0;color:#a35b00}',
	'.ab-lv{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px;margin:8px 0 4px}',
	'.ab-lv label{display:block;border:1px solid var(--u-line,#e5e7eb);border-radius:10px;padding:10px 12px;cursor:pointer}',
	'.ab-lv label.sel{border-color:var(--u-accent,#2563eb);box-shadow:0 0 0 1px var(--u-accent,#2563eb)}',
	'.ab-lv strong{display:block;margin-bottom:3px}.ab-lv span{font-size:12.5px;color:var(--u-text-3,#6b7686)}',
	'.ab-x{display:flex;gap:10px;align-items:flex-start;padding:8px 0;border-bottom:1px solid var(--u-line-2,#f0f0f0)}',
	'.ab-x:last-child{border-bottom:0}.ab-x small{display:block;color:var(--u-text-3,#6b7686)}',
	'.ab-lists{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:16px}',
	'.ab-lists textarea{width:100%;min-height:130px;font-family:monospace;font-size:13px}'
].join('\n');

function levelOf(feeds) {
	var core = feeds.filter(function(f) { return !EXTRAS.some(function(e) { return e[0] == f; }); }).sort().join(' ');
	return Object.keys(LEVELS).filter(function(k) { return LEVELS[k].f.slice().sort().join(' ') == core; })[0] || null;
}
function cleanList(text) {
	var out = [];
	text.split(/[\s,]+/).forEach(function(d) {
		d = d.trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/[\/:].*$/, '').replace(/^\*\./, '');
		if (/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(d) && out.indexOf(d) < 0) out.push(d);
	});
	return out;
}

return view.extend({
	load: function() {
		return Promise.all([
			uci.load('adblock'),
			L.resolveDefault(callStatus(), {}),
			L.resolveDefault(fs.read(ALLOW), ''),
			L.resolveDefault(fs.read(BLOCK), '')
		]);
	},

	statusBox: function(st) {
		var on = uci.get('adblock', 'global', 'adb_enabled') == '1', s = st.adblock_status;
		var n = String(st.blocked_domains || '0').replace(/\s/g, ''), last = /(\d{4}-\d\d-\d\dT\d\d:\d\d)/.exec(st.last_run || '');
		var pill = !on ? [ _('Off'), 'ab-off' ] : s == 'paused' ? [ _('Paused'), 'ab-warn' ] : s == 'running' ? [ _('Updating lists…'), 'ab-warn' ]
			: (+n > 0 ? [ _('Blocking'), 'ab-on' ] : [ _('Waiting for lists'), 'ab-warn' ]);
		return E('div', { 'class': 'ab-top' }, [
			E('div', [ E('div', { 'class': 'ab-num' }, [ (+n).toLocaleString() ]), E('div', { 'class': 'ab-sub' }, [ _('ad and tracker domains blocked') ]) ]),
			E('div', [ E('span', { 'class': 'ab-pill ' + pill[1] }, [ pill[0] ]),
				E('div', { 'class': 'ab-sub' }, [ last ? _('Lists updated %s').format(last[1].replace('T', ' ')) : _('Lists not loaded yet') ]) ])
		]);
	},

	act: function(what, btn) {
		btn.disabled = true;
		return callAction(what).then(function() {
			ui.addNotification(null, E('p', [ what == 'reload' ? _('Updating the lists, this takes about 20 seconds.') : what == 'suspend' ? _('Ad blocking paused.') : _('Ad blocking resumed.') ]), 'info');
			window.setTimeout(function() { btn.disabled = false; }, 4000);
		});
	},

	render: function(data) {
		var self = this, st = data[1] || {};
		var feeds = L.toArray(uci.get('adblock', 'global', 'adb_feed'));
		var level = levelOf(feeds) || (feeds.length ? 'custom' : 'standard');
		var on = E('input', { 'type': 'checkbox', 'checked': uci.get('adblock', 'global', 'adb_enabled') == '1' ? '' : null });
		var safe = E('input', { 'type': 'checkbox', 'checked': uci.get('adblock', 'global', 'adb_safesearch') == '1' ? '' : null });
		var force = E('input', { 'type': 'checkbox', 'checked': uci.get('adblock', 'global', 'adb_dnsforce') == '1' ? '' : null });
		var extras = {};
		EXTRAS.forEach(function(e) { extras[e[0]] = E('input', { 'type': 'checkbox', 'checked': feeds.indexOf(e[0]) >= 0 ? '' : null }); });

		var lvBox = E('div', { 'class': 'ab-lv' });
		var paintLv = function() {
			lvBox.replaceChildren.apply(lvBox, Object.keys(LEVELS).map(function(k) {
				return E('label', { 'class': level == k ? 'sel' : '' }, [
					E('input', { 'type': 'radio', 'name': 'ab-level', 'style': 'display:none', 'checked': level == k ? '' : null,
						'change': function() { level = k; paintLv(); } }),
					E('strong', [ LEVELS[k].t ]), E('span', [ LEVELS[k].d ])
				]);
			}).concat(level == 'custom' ? [ E('label', { 'class': 'sel' }, [ E('strong', [ _('Custom') ]), E('span', [ _('Set on the advanced Adblock page. Pick a level to replace it.') ]) ]) ] : []));
		};
		paintLv();

		var allowTa = E('textarea', { 'placeholder': 'example.com' }, [ (data[2] || '').trim() ]);
		var blockTa = E('textarea', { 'placeholder': 'ads.example.com' }, [ (data[3] || '').trim() ]);

		var box = E('div', [ this.statusBox(st) ]);
		poll.add(function() { return L.resolveDefault(callStatus(), {}).then(function(r) { box.replaceChildren(self.statusBox(r)); }); }, 10);

		var chkIn = E('input', { 'class': 'cbi-input-text', 'placeholder': 'doubleclick.net', 'style': 'width:16em' });
		var chkOut = E('span', { 'style': 'margin-left:10px' });
		var doCheck = function() {
			chkOut.textContent = '…';
			return callCheck(chkIn.value).then(function(r) {
				if (!r || r.error) return chkOut.replaceChildren(E('span', { 'class': 'ab-pill ab-warn' }, [ _('Type a site name, e.g. example.com') ]));
				chkOut.replaceChildren(r.blocked ? E('span', { 'class': 'ab-pill ab-warn' }, [ (r.by && r.by != r.domain ? _('%s is blocked (rule for %s)').format(r.domain, r.by) : _('%s is blocked').format(r.domain)) ])
					: E('span', { 'class': 'ab-pill ab-on' }, [ r.why == 'allowlist' ? _('%s is allowed (exception)').format(r.domain) : _('%s is not blocked').format(r.domain) ]));
			});
		};
		chkIn.addEventListener('keydown', function(ev) { if (ev.key == 'Enter') doCheck(); });

		var save = function() {
			var f = (level == 'custom' ? feeds.filter(function(x) { return !extras[x]; }) : LEVELS[level].f.slice());
			EXTRAS.forEach(function(e) { if (extras[e[0]].checked) f.push(e[0]); });
			uci.set('adblock', 'global', 'adb_enabled', on.checked ? '1' : '0');
			uci.set('adblock', 'global', 'adb_feed', f);
			uci.set('adblock', 'global', 'adb_safesearch', safe.checked ? '1' : '0');
			uci.set('adblock', 'global', 'adb_dnsforce', force.checked ? '1' : '0');
			var a = cleanList(allowTa.value), b = cleanList(blockTa.value);
			return Promise.all([
				fs.write(ALLOW, a.join('\n') + (a.length ? '\n' : '')),
				fs.write(BLOCK, b.join('\n') + (b.length ? '\n' : ''))
			]).then(function() { return uci.save(); }).then(function() {
				/* the router restarts adblock a few seconds after the commit:
				   new lists and exceptions take effect then */
				return callAction('apply');
			}).then(function() {
				return ui.changes.apply(true);
			});
		};

		var row = function(inp, t, d) { return E('label', { 'class': 'ab-x' }, [ inp, E('span', [ E('strong', [ t ]), d ? E('small', [ d ]) : '' ]) ]); };

		return E([], [
			E('style', [ CSS ]),
			E('h2', [ _('Ad blocking') ]),
			E('div', { 'class': 'cbi-map-descr' }, [ _('The router answers name lookups for every device at home and drops known ad, tracker and scam sites, so ads disappear on phones, TVs and apps too, without installing anything.') ]),
			E('div', { 'class': 'cbi-section' }, [
				box,
				E('div', { 'style': 'margin-top:14px;display:flex;gap:8px;flex-wrap:wrap' }, [
					E('button', { 'class': 'btn cbi-button-action', 'click': function(ev) { return self.act('reload', ev.currentTarget); } }, [ _('Update lists now') ]),
					E('button', { 'class': 'btn', 'click': function(ev) { return self.act(st.adblock_status == 'paused' ? 'resume' : 'suspend', ev.currentTarget); } },
						[ st.adblock_status == 'paused' ? _('Resume') : _('Pause') ])
				])
			]),
			E('div', { 'class': 'cbi-section' }, [
				E('h3', [ _('Settings') ]),
				row(on, _('Block ads'), _('Turns ad blocking on for every device.')),
				E('div', { 'style': 'margin-top:10px;font-weight:600' }, [ _('Protection level') ]),
				lvBox,
				E('div', { 'style': 'margin-top:10px' }, EXTRAS.map(function(e) { return row(extras[e[0]], e[1], e[2]); }).concat([
					row(safe, _('Safe search'), _('Forces Google, Bing, DuckDuckGo and YouTube into safe/restricted mode.')),
					row(force, _('Force the router DNS'), _('Devices that use their own DNS (e.g. 8.8.8.8) are sent to the router anyway, so blocking applies to them too.'))
				]))
			]),
			E('div', { 'class': 'cbi-section' }, [
				E('h3', [ _('Exceptions') ]),
				E('div', { 'class': 'ab-lists' }, [
					E('div', [ E('strong', [ _('Never block') ]), E('div', { 'class': 'ab-sub', 'style': 'margin-bottom:6px' }, [ _('One site per line. Use it when a site or app stops working.') ]), allowTa ]),
					E('div', [ E('strong', [ _('Always block') ]), E('div', { 'class': 'ab-sub', 'style': 'margin-bottom:6px' }, [ _('One site per line, e.g. a game or social site.') ]), blockTa ])
				])
			]),
			E('div', { 'class': 'cbi-section' }, [
				E('h3', [ _('Is a site blocked?') ]),
				E('div', [ chkIn, ' ', E('button', { 'class': 'btn cbi-button-action', 'click': doCheck }, [ _('Check') ]), chkOut ])
			]),
			E('div', { 'class': 'cbi-page-actions' }, [
				E('button', { 'class': 'btn cbi-button-apply', 'click': ui.createHandlerFn(this, save) }, [ _('Save & Apply') ])
			])
		]);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
