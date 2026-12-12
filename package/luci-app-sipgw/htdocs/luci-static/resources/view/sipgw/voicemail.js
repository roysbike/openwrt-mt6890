'use strict';
'require view';
'require form';
'require uci';
'require rpc';
'require fs';
'require ui';
'require poll';
'require view.sipgw.common as common';

/* Telephony > Voicemail: messages of the shared box (play, delete) and its
   settings. Calls nobody answers go to the box; phones dial the access
   number to listen; the analog phone shows a message lamp. */

var callList = rpc.declare({ object: 'luci.sipgw', method: 'vm_list' });
var callPlay = rpc.declare({ object: 'luci.sipgw', method: 'vm_play', params: [ 'folder', 'msg' ] });
var callDelete = rpc.declare({ object: 'luci.sipgw', method: 'vm_delete', params: [ 'folder', 'msg' ] });

/* "Name" <number> -> [name, number] */
function splitCid(c) {
	var m = /^"?([^"<]*)"?\s*<([^>]*)>/.exec(c || '');
	if (!m) return [ '', c || _('unknown') ];
	var name = m[1].trim(), num = m[2].trim();
	return [ name && name != num ? name : '', num || _('unknown') ];
}

return view.extend({
	load: function() {
		return Promise.all([ uci.load('sipgw'), L.resolveDefault(callList(), { messages: [] }) ]);
	},

	playMsg: function(m, cell, refresh) {
		cell.replaceChildren(E('em', [ _('loading…') ]));
		return callPlay(m.folder, m.msg).then(function(r) {
			if (!r || !r.path) throw new Error((r && r.error) || 'no file');
			return fs.read_direct(r.path, 'blob');
		}).then(function(blob) {
			var a = E('audio', { 'controls': '', 'autoplay': '', 'style': 'height:32px;max-width:260px' });
			a.src = URL.createObjectURL(blob);
			cell.replaceChildren(a);
			refresh(true);
		}).catch(function(e) {
			cell.replaceChildren(common.badge(_('cannot play'), 'err'));
			ui.addNotification(null, E('p', [ _('Playback failed: %s').format(e.message || e) ]), 'error');
		});
	},

	deleteMsg: function(m, refresh) {
		if (!confirm(_('Delete this message?'))) return;
		return callDelete(m.folder, m.msg).then(function() { refresh(); });
	},

	renderList: function(res, refresh) {
		var self = this, list = (res && res.messages) || [];
		if (res && res.enabled === false)
			return E('p', [ common.badge(_('Voicemail is off'), 'off'), ' ', _('Turn it on below and press Save & Apply.') ]);
		list.sort(function(a, b) { return b.time - a.time; });
		var rows = list.map(function(m) {
			var c = splitCid(m.callerid);
			return [
				common.fmtTime(new Date(m.time * 1000)),
				E('span', [ E('strong', [ c[1] ]), c[0] ? E('div', { 'style': 'font-size:12px;opacity:.75' }, [ c[0] ]) : '' ]),
				common.fmtDuration(m.duration),
				m.folder == 'INBOX' ? common.badge(_('new'), 'ok') : common.badge(_('heard'), 'off'),
				E('span', { 'style': 'display:flex;gap:6px;align-items:center;flex-wrap:wrap' }, [
					E('button', {
						'class': 'cbi-button cbi-button-action',
						'click': function(ev) {
							var btn = ev.currentTarget;
							self.playMsg(m, btn.parentNode.querySelector('.vm-p'), refresh);
							btn.remove();
						}
					}, [ '▶ ', _('Play') ]),
					E('span', { 'class': 'vm-p' }),
					E('button', { 'class': 'cbi-button cbi-button-remove', 'click': function() { self.deleteMsg(m, refresh); } }, [ _('Delete') ])
				])
			];
		});
		return common.table([ _('Received'), _('From'), _('Length'), _('State'), '' ], rows,
			_('No messages.'));
	},

	render: function(data) {
		var self = this, box = E('div'), playing = false;
		var refresh = function(keepPlayer) {
			if (keepPlayer) { playing = true; return; }  /* do not drop a running player */
			playing = false;
			return L.resolveDefault(callList(), null).then(function(r) { box.replaceChildren(self.renderList(r, refresh)); });
		};
		box.appendChild(this.renderList(data[1], refresh));
		poll.add(function() { if (!playing) return refresh(); }, 15);

		var g = uci.get('sipgw', 'voicemail') || {};
		var m = new form.Map('sipgw', null), s, o;
		s = m.section(form.NamedSection, 'voicemail', 'voicemail', _('Voicemail settings'));
		s.addremove = false;

		o = s.option(form.Flag, 'enabled', _('Voicemail on'),
			_('Calls from your providers that nobody answers go to the voicemail box.'));
		o.rmempty = false;

		o = s.option(form.Value, 'ring_seconds', _('Ring before voicemail'), _('Seconds the phones ring first.'));
		o.datatype = 'range(5,120)';
		o.placeholder = '25';

		o = s.option(form.Value, 'access', _('Listen numbers'),
			_('Dial one on any phone to hear the messages; several numbers separated by spaces. In the menu: 0 > 2 records your own greeting. Tip: store it as the network mailbox number on the phone, then the message key dials it.'));
		o.placeholder = '*97 500';
		o.validate = function(id, v) { return (!v || /^[0-9*#]+( +[0-9*#]+)*$/.test(v.trim())) ? true : _('Digits, * and # only, separated by spaces'); };

		o = s.option(form.Value, 'pin', _('PIN'),
			_('Asked when dialling the listen number. Empty: phones on this network open the box directly.'));
		o.password = true;
		o.validate = function(id, v) { return (!v || /^[0-9]{4,8}$/.test(v)) ? true : _('4 to 8 digits'); };

		o = s.option(form.Value, 'max_messages', _('Messages kept'), _('When full, new callers cannot leave a message.'));
		o.datatype = 'range(1,100)';
		o.placeholder = '20';

		o = s.option(form.Value, 'max_seconds', _('Longest message (s)'));
		o.datatype = 'range(10,600)';
		o.placeholder = '120';

		if (uci.get('sipgw', 'fxs')) {
			s = m.section(form.NamedSection, 'fxs', 'fxs', _('Analog phone'));
			o = s.option(form.DummyValue, '_stutter', _('New messages'));
			o.cfgvalue = function() { return _('The dial tone stutters for 2 seconds when you lift the handset.'); };
			o = s.option(form.Flag, 'mwi_lamp', _('Message lamp'),
				_('Also light the message indicator on the phone. The phone line hardware rings the phone briefly every time the lamp changes, so it is off by default.'));
			o.default = '0';
		}

		return m.render().then(function(form) {
			return E([], [
				E('h2', _('Voicemail')),
				E('div', { 'class': 'cbi-map-descr' }, [
					_('Messages are stored on the router (about 100 kB per minute) and kept across reboots. The analog phone shows a message lamp while there are new messages; SIP phones get the usual voicemail indicator.')
				]),
				E('div', { 'class': 'cbi-section' }, [ E('h3', _('Messages')), box,
					E('p', { 'class': 'cbi-section-descr' }, [ _('Listen on a phone: dial %s.').format((g.access || '*97 500').trim().split(/ +/).join(' ' + _('or') + ' ')) ]) ]),
				form
			]);
		});
	}
});
