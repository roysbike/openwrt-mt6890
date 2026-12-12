'use strict';
'require view';
'require form';
'require rpc';
'require uci';
'require ui';

/*
 * Notifications > Telegram (fork addition): forward new SMS, missed calls and
 * new voicemail to a Telegram chat through your own bot. The router polls
 * (no inbound connection needed, works behind carrier NAT).
 */

var callTest = rpc.declare({ object: 'luci.telegram', method: 'test' });
var callChats = rpc.declare({ object: 'luci.telegram', method: 'chats' });
var callReport = rpc.declare({ object: 'luci.telegram', method: 'report' });

return view.extend({
	load: function() { return uci.load('mt6890-telegram'); },

	saved: function() {
		var c = uci.get('mt6890-telegram', 'main') || {};
		return { token: !!c.token, chat: !!c.chat_id, on: c.enabled == '1', changed: Object.keys(uci.changes || {}).length > 0 };
	},

	findChats: function(btn, chatOpt) {
		btn.disabled = true;
		return callChats().then(function(r) {
			btn.disabled = false;
			if (!r || !r.ok) return ui.addNotification(null, E('p', [ _('Telegram: %s').format((r && r.error) || _('no answer')) ]), 'error');
			if (!r.chats.length) return ui.addNotification(null, E('p', [ _('No chats yet. Open your bot in Telegram, press Start (or send any message), or add the bot to a group or channel, then try again.') ]), 'warning');
			ui.showModal(_('Pick a chat'), [
				E('p', [ _('Chats that wrote to the bot recently:') ]),
				E('div', {}, r.chats.map(function(c) {
					return E('div', { 'style': 'display:flex;justify-content:space-between;align-items:center;padding:6px 0;border-bottom:1px solid #eee' }, [
						E('span', [ E('strong', [ c.title || c.id ]), ' ', E('small', [ '(', c.type, ', ', c.id, ')' ]) ]),
						E('button', { 'class': 'btn cbi-button-action', 'click': function() {
							var inp = document.querySelector('[data-name="chat_id"] input') || document.getElementById('widget.cbid.mt6890-telegram.main.chat_id');
							if (inp) { inp.value = c.id; inp.dispatchEvent(new Event('input', { bubbles: true })); inp.dispatchEvent(new Event('change', { bubbles: true })); }
							ui.hideModal();
							ui.addNotification(null, E('p', [ _('Chat set. Press Save & Apply.') ]), 'info');
						} }, [ _('Use') ])
					]);
				})),
				E('div', { 'class': 'right', 'style': 'margin-top:12px' }, [ E('button', { 'class': 'btn', 'click': ui.hideModal }, [ _('Close') ]) ])
			]);
		});
	},

	render: function() {
		var self = this, m, s, o;
		m = new form.Map('mt6890-telegram', _('Telegram notifications'),
			_('The router reports to Telegram through your own bot: new SMS, missed calls and voicemail for now, more router events later. Nothing leaves the router except these messages to api.telegram.org.'));

		s = m.section(form.NamedSection, 'main', 'telegram');
		s.tab('bot', _('Bot'));
		s.tab('what', _('What to send'));

		o = s.taboption('bot', form.Flag, 'enabled', _('Enabled'),
			_('Off: nothing is forwarded. "Send a test message" works either way.'));
		o.rmempty = false;

		o = s.taboption('bot', form.Value, 'token', _('Bot token'),
			_('In Telegram, message @BotFather, send /newbot and copy the token it gives (looks like 123456789:AA…).'));
		o.password = true;
		o.validate = function(id, v) { return (!v || /^[0-9]+:[A-Za-z0-9_-]{20,}$/.test(v)) ? true : _('This does not look like a bot token'); };

		o = s.taboption('bot', form.Value, 'chat_id', _('Chat'),
			_('Your chat id, a group id (starts with -) or @channelname. Easiest: save the token, press Start in your bot, then "Find my chat".'));
		o.validate = function(id, v) { return (!v || /^-?[0-9]+$|^@[A-Za-z0-9_]{4,}$/.test(v)) ? true : _('A number like 123456789, -100… for groups, or @channel'); };

		o = s.taboption('bot', form.Button, '_find', _('Find my chat'));
		o.inputtitle = _('Find my chat');
		o.inputstyle = 'action';
		o.onclick = function(ev) {
			if (!self.saved().token) return ui.addNotification(null, E('p', [ _('Save & Apply the bot token first.') ]), 'warning');
			return self.findChats(ev.currentTarget);
		};

		o = s.taboption('bot', form.Button, '_test', _('Test'));
		o.inputtitle = _('Send a test message');
		o.inputstyle = 'apply';
		o.onclick = function(ev) {
			var st = self.saved();
			if (!st.token || !st.chat) return ui.addNotification(null, E('p', [ _('Save & Apply the token and the chat first.') ]), 'warning');
			var b = ev.currentTarget; b.disabled = true;
			return callTest().then(function(r) {
				b.disabled = false;
				if (r && r.ok && !st.on)
					return ui.addNotification(null, E('p', [ _('Test sent, but forwarding is off: tick "Enabled" and press Save & Apply, or nothing else will arrive.') ]), 'warning');
				ui.addNotification(null, E('p', [ r && r.ok ? _('Sent. Check Telegram.') : _('Telegram: %s').format((r && r.error) || _('no answer')) ]), r && r.ok ? 'info' : 'error');
			});
		};

		o = s.taboption('bot', form.Value, 'label', _('Router name in messages'));
		o.placeholder = 'D-Link DWR-2000M';

		o = s.taboption('what', form.Flag, 'sms', _('SMS'), _('Each new SMS, long messages joined.'));
		o.default = '1';
		o = s.taboption('what', form.Flag, 'delete_sms', _('Delete SMS after sending'),
			_('Keeps the SIM storage from filling up. The message is then only in Telegram.'));
		o.depends('sms', '1');
		o = s.taboption('what', form.Flag, 'missed', _('Missed calls'), _('Calls from your VoIP providers nobody answered.'));
		o.default = '1';
		o = s.taboption('what', form.Flag, 'voicemail', _('Voicemail'), _('A note for each new message in the voicemail box.'));
		o.default = '1';
		o = s.taboption('what', form.Flag, 'voicemail_audio', _('Attach the recording'), _('Sent as a Telegram voice message you can play in the chat.'));
		o.default = '1';
		o.depends('voicemail', '1');
		o = s.taboption('what', form.Flag, 'events', _('Router events'), _('Data plan warnings (80% used, used up, renewed).'));
		o.default = '1';
		o = s.taboption('what', form.ListValue, 'report', _('Status report'),
			_('5G data used, connection and signal, calls, ad blocking and uptime.'));
		o.value('off', _('Off'));
		o.value('daily', _('Every day'));
		o.value('weekly', _('Every Monday'));
		o.default = 'off';
		o = s.taboption('what', form.ListValue, 'report_hour', _('Report at'));
		for (var h = 0; h < 24; h++) o.value(String(h), (h < 10 ? '0' : '') + h + ':00');
		o.default = '9';
		o.depends('report', 'daily');
		o.depends('report', 'weekly');
		o = s.taboption('what', form.Button, '_report', _('Report now'));
		o.inputtitle = _('Send a report now');
		o.inputstyle = 'action';
		o.onclick = function(ev) {
			var st = self.saved();
			if (!st.token || !st.chat) return ui.addNotification(null, E('p', [ _('Save & Apply the token and the chat first.') ]), 'warning');
			var b = ev.currentTarget; b.disabled = true;
			return callReport().then(function(r) {
				b.disabled = false;
				ui.addNotification(null, E('p', [ r && r.ok ? _('Report sent.') : _('Telegram: %s').format((r && r.error) || _('no answer')) ]), r && r.ok ? 'info' : 'error');
			});
		};

		o = s.taboption('what', form.ListValue, 'interval', _('Check every'));
		[ [ '15', _('15 seconds') ], [ '30', _('30 seconds') ], [ '60', _('1 minute') ], [ '300', _('5 minutes') ] ].forEach(function(x) { o.value(x[0], x[1]); });
		o.default = '30';

		return m.render().then(function(node) {
			return E([], [ node, E('p', { 'class': 'cbi-section-descr' }, [
				_('Already stored messages are not sent: forwarding starts from the moment it is switched on.') ]) ]);
		});
	}
});
