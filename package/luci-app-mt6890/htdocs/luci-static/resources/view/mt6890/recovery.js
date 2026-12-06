'use strict';
'require view';
'require uci';
'require ui';

/*
 * System > Auto-recovery (fork addition): a plain page over watchcat. When
 * the internet has been unreachable for a while, the router restarts itself
 * (the 5G modem comes back up with it). Off = no watchcat section at all.
 */

var PERIODS = [ [ '15m', _('15 minutes') ], [ '30m', _('30 minutes') ], [ '1h', _('1 hour') ], [ '3h', _('3 hours') ], [ '6h', _('6 hours') ] ];
var HOSTS = [ [ '8.8.8.8 1.1.1.1', _('Google and Cloudflare (recommended)') ], [ '8.8.8.8', _('Google only') ], [ '1.1.1.1', _('Cloudflare only') ] ];

return view.extend({
	load: function() { return uci.load('watchcat'); },

	render: function() {
		var sec = uci.sections('watchcat', 'watchcat').filter(function(s) { return (s.mode || 'ping_reboot') == 'ping_reboot'; })[0];
		var period = sec ? (sec.period || '2m') : '30m', hosts = sec ? (sec.pinghosts || '8.8.8.8') : '8.8.8.8 1.1.1.1';
		var on = E('input', { 'type': 'checkbox', 'checked': sec ? '' : null });
		var sel = function(list, cur) {
			var known = list.some(function(x) { return x[0] == cur; });
			return E('select', { 'class': 'cbi-input-select' }, (known ? [] : [ [ cur, cur ] ]).concat(list).map(function(x) {
				return E('option', { 'value': x[0], 'selected': x[0] == cur ? '' : null }, [ x[1] ]);
			}));
		};
		var per = sel(PERIODS, period), hst = sel(HOSTS, hosts);
		var row = function(t, w, d) {
			return E('div', { 'class': 'cbi-value' }, [ E('label', { 'class': 'cbi-value-title' }, [ t ]),
				E('div', { 'class': 'cbi-value-field' }, [ w, d ? E('div', { 'class': 'cbi-value-description' }, [ d ]) : '' ]) ]);
		};

		var save = function() {
			uci.sections('watchcat', 'watchcat').forEach(function(s) {
				if ((s.mode || 'ping_reboot') == 'ping_reboot') uci.remove('watchcat', s['.name']);
			});
			if (on.checked) {
				var s = uci.add('watchcat', 'watchcat');
				uci.set('watchcat', s, 'mode', 'ping_reboot');
				uci.set('watchcat', s, 'period', per.value);
				uci.set('watchcat', s, 'pinghosts', hst.value);
				uci.set('watchcat', s, 'forcedelay', '30');
				uci.set('watchcat', s, 'pingperiod', '60');
			}
			return uci.save().then(function() { return ui.changes.apply(true); });
		};

		return E([], [
			E('h2', [ _('Auto-recovery') ]),
			E('div', { 'class': 'cbi-map-descr' }, [ _('If the internet stays unreachable, the router restarts by itself. This clears a stuck 5G connection when nobody is at home to do it.') ]),
			E('div', { 'class': 'cbi-section' }, [
				row(_('Restart when offline'), E('label', [ on, ' ', _('on') ])),
				row(_('Offline for'), per, _('Short drops are normal on mobile networks; the router waits this long before restarting.')),
				row(_('Checked against'), hst, _('The router pings these once a minute; it is offline when none of them answers.'))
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
