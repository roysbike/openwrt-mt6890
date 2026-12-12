'use strict';
'require view';
'require rpc';
'require ui';
'require poll';

/* SMS page. Backend: rpcd plugin luci.sms (raw PDUs from AT+CMGL=4,
   send through the stock stoneoim_sms). PDUs are decoded here. */
var callInfo = rpc.declare({ object: 'luci.sms', method: 'info' });
var callList = rpc.declare({ object: 'luci.sms', method: 'list' });
var callSent = rpc.declare({ object: 'luci.sms', method: 'sent' });
var callDelete = rpc.declare({ object: 'luci.sms', method: 'delete', params: [ 'index' ] });
var callSend = rpc.declare({ object: 'luci.sms', method: 'send', params: [ 'number', 'text' ] });
var callClearSent = rpc.declare({ object: 'luci.sms', method: 'clear_sent' });

/* --- PDU decoding (3GPP TS 23.040 / 23.038) ------------------------- */
var GSM7 = '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞ\x1bÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?' +
	'¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';
var GSM7_EXT = { 10: '\f', 20: '^', 40: '{', 41: '}', 47: '\\', 60: '[', 61: '~', 62: ']', 64: '|', 101: '€' };

function hexBytes(h) {
	var b = [];
	for (var i = 0; i + 1 < h.length; i += 2)
		b.push(parseInt(h.substr(i, 2), 16));
	return b;
}

function semiOctets(bytes) {
	var s = '';
	bytes.forEach(function(b) {
		s += (b & 0x0f).toString(16) + ((b >> 4) & 0x0f).toString(16);
	});
	return s.replace(/f$/i, '');
}

function unpack7(bytes, septets, skipBits) {
	var out = [], bit = skipBits || 0;
	for (var i = 0; i < septets; i++) {
		var byteIdx = bit >> 3, shift = bit & 7;
		var v = (bytes[byteIdx] >> shift) | ((bytes[byteIdx + 1] || 0) << (8 - shift));
		out.push(v & 0x7f);
		bit += 7;
	}
	return out;
}

function gsm7ToText(septets) {
	var s = '';
	for (var i = 0; i < septets.length; i++) {
		if (septets[i] == 0x1b && i + 1 < septets.length) {
			s += GSM7_EXT[septets[++i]] || ' ';
		} else {
			s += GSM7.charAt(septets[i]);
		}
	}
	return s;
}

function ucs2ToText(bytes) {
	var s = '';
	for (var i = 0; i + 1 < bytes.length; i += 2)
		s += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
	return s;
}

function alphabet(dcs) {
	if ((dcs & 0xc0) == 0x00) return (dcs >> 2) & 3;          /* 0 gsm7, 1 8bit, 2 ucs2 */
	if ((dcs & 0xf0) == 0xf0) return (dcs & 0x04) ? 1 : 0;
	if ((dcs & 0xf0) == 0xe0) return 2;
	if ((dcs & 0xf0) == 0xc0 || (dcs & 0xf0) == 0xd0) return 0;
	return 1;
}

function decodeAddress(b, p) { /* returns [text, next pos] */
	var digits = b[p], toa = b[p + 1], n = Math.ceil(digits / 2);
	var raw = b.slice(p + 2, p + 2 + n), text;
	if ((toa & 0x70) == 0x50)
		text = gsm7ToText(unpack7(raw, Math.floor(digits * 4 / 7)));
	else
		text = ((toa & 0x70) == 0x10 ? '+' : '') + semiOctets(raw).substr(0, digits);
	return [ text, p + 2 + n ];
}

function decodeTime(b) {
	var d = b.map(function(x) { return ((x & 0x0f) * 10) + (x >> 4); });
	var tzq = ((b[6] & 0x07) * 10) + (b[6] >> 4), sign = (b[6] & 0x08) ? -1 : 1;
	var utc = Date.UTC((d[0] < 70 ? 2000 : 1900) + d[0], d[1] - 1, d[2], d[3], d[4], d[5]) - sign * tzq * 15 * 60000;
	return new Date(utc);
}

function decodePdu(hex) {
	var b = hexBytes(hex), p = b[0] + 1, fo = b[p++], m = { concat: null };
	var mti = fo & 3, udhi = fo & 0x40, a;
	if (mti == 0) {                       /* SMS-DELIVER */
		a = decodeAddress(b, p); m.from = a[0]; p = a[1];
		p++;                                /* PID */
		m.dcs = b[p++];
		m.time = decodeTime(b.slice(p, p + 7)); p += 7;
	} else if (mti == 1) {                /* SMS-SUBMIT stored on SIM */
		p++;                                /* MR */
		a = decodeAddress(b, p); m.from = a[0]; p = a[1];
		p++;
		m.dcs = b[p++];
		var vpf = (fo >> 3) & 3;
		p += (vpf == 2) ? 1 : (vpf ? 7 : 0);
		m.time = null;
		m.outgoing = true;
	} else {
		return { from: '?', text: _('(status report or unsupported PDU)'), time: null };
	}
	var udl = b[p++], ud = b.slice(p), alpha = alphabet(m.dcs), hdrLen = 0;
	if (udhi) {
		hdrLen = ud[0] + 1;
		for (var i = 1; i < hdrLen; ) {
			var iei = ud[i], iel = ud[i + 1], v = ud.slice(i + 2, i + 2 + iel);
			if (iei == 0x00 && iel == 3) m.concat = { ref: v[0], total: v[1], seq: v[2] };
			if (iei == 0x08 && iel == 4) m.concat = { ref: (v[0] << 8) | v[1], total: v[2], seq: v[3] };
			i += 2 + iel;
		}
	}
	if (alpha == 0) {
		var skipSeptets = Math.ceil(hdrLen * 8 / 7);
		m.text = gsm7ToText(unpack7(ud, udl, 0).slice(skipSeptets));
	} else if (alpha == 2) {
		m.text = ucs2ToText(ud.slice(hdrLen, udl));
	} else {
		m.text = ud.slice(hdrLen, udl).map(function(x) {
			return ('0' + x.toString(16)).slice(-2);
		}).join(' ');
		m.binary = true;
	}
	return m;
}

/* join multipart messages; each result keeps the SIM indices of its parts */
function groupMessages(list) {
	var out = [], parts = {};
	list.forEach(function(raw) {
		var m;
		try { m = decodePdu(raw.pdu); } catch (e) { m = { from: '?', text: _('(cannot decode)'), time: null }; }
		m.indices = [ raw.index ];
		m.unread = (raw.stat == 0);
		if (!m.concat) { out.push(m); return; }
		var key = m.from + '/' + m.concat.ref + '/' + m.concat.total;
		(parts[key] = parts[key] || []).push(m);
	});
	Object.keys(parts).forEach(function(k) {
		var ps = parts[k].sort(function(a, b) { return a.concat.seq - b.concat.seq; });
		var total = ps[0].concat.total, text = '';
		for (var s = 1; s <= total; s++) {
			var part = ps.filter(function(x) { return x.concat.seq == s; })[0];
			text += part ? part.text : ' […] ';
		}
		out.push({
			from: ps[0].from, time: ps[0].time, text: text, outgoing: ps[0].outgoing,
			unread: ps.some(function(x) { return x.unread; }),
			indices: ps.reduce(function(a, x) { return a.concat(x.indices); }, []),
			partial: ps.length < total
		});
	});
	return out.sort(function(a, b) { return (b.time || 0) - (a.time || 0); });
}

/* parts needed to send a text: GSM-7 160/153, UCS-2 70/67 */
function smsParts(text) {
	var ext = '^{}\\[~]|€\f', gsm = true, len = 0;
	for (var i = 0; i < text.length; i++) {
		var c = text.charAt(i);
		if (ext.indexOf(c) >= 0) len += 2;
		else if (GSM7.indexOf(c) >= 0 && c != '\x1b') len += 1;
		else { gsm = false; break; }
	}
	if (!gsm) len = text.length;
	var single = gsm ? 160 : 70, multi = gsm ? 153 : 67;
	return { gsm: gsm, len: len, parts: len <= single ? 1 : Math.ceil(len / multi) };
}

function fmtTime(d) {
	if (!d) return '-';
	var p = function(n) { return ('0' + n).slice(-2); };
	return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

function textCell(t) {
	return E('div', { 'style': 'white-space:pre-wrap;word-break:break-word;max-width:40em' }, [ t ]);
}

return view.extend({
	load: function() {
		return Promise.all([
			L.resolveDefault(callInfo(), {}),
			L.resolveDefault(callList(), { messages: [] }),
			L.resolveDefault(callSent(), { sent: [] })
		]);
	},

	renderInbox: function(box, list) {
		var self = this, msgs = groupMessages((list && list.messages) || []);
		var rows = msgs.map(function(m) {
			return E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td' }, [ fmtTime(m.time) ]),
				E('td', { 'class': 'td' }, [ (m.outgoing ? '→ ' : '') + m.from, m.unread ? E('em', ' ' + _('new')) : '' ]),
				E('td', { 'class': 'td' }, [ textCell(m.text + (m.partial ? ' ' + _('(parts missing)') : '')) ]),
				E('td', { 'class': 'td cbi-section-actions' }, [
					E('button', { 'class': 'btn cbi-button-action', 'click': function() {
						document.querySelector('#sms-number').value = m.from.replace(/[^+0-9]/g, '');
						document.querySelector('#sms-text').focus();
					} }, [ _('Reply') ]), ' ',
					E('button', { 'class': 'btn cbi-button-remove', 'click': ui.createHandlerFn(self, function() {
						if (!confirm(_('Delete this message from the SIM?'))) return;
						return m.indices.reduce(function(pr, i) {
							return pr.then(function() { return callDelete(i); });
						}, Promise.resolve()).then(function() { return self.refresh(); });
					}) }, [ _('Delete') ])
				])
			]);
		});
		box.replaceChildren(E('table', { 'class': 'table' }, [
			E('tr', { 'class': 'tr table-titles' }, [ _('Time'), _('From'), _('Message'), '' ].map(function(h) {
				return E('th', { 'class': 'th' }, [ h ]);
			}))
		].concat(rows.length ? rows : [ E('tr', { 'class': 'tr placeholder' }, [
			E('td', { 'class': 'td', 'colspan': 4 }, [ E('em', _('No messages')) ]) ]) ])));
	},

	renderSent: function(box, sent) {
		var rows = ((sent && sent.sent) || []).slice().reverse().map(function(s) {
			return E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td' }, [ fmtTime(new Date(s.time * 1000)) ]),
				E('td', { 'class': 'td' }, [ s.number ]),
				E('td', { 'class': 'td' }, [ textCell(s.text) ]),
				E('td', { 'class': 'td' }, [ s.ok ? _('sent') : E('span', { 'style': 'color:#c62828' }, _('failed')) ])
			]);
		});
		box.replaceChildren(E('table', { 'class': 'table' }, [
			E('tr', { 'class': 'tr table-titles' }, [ _('Time'), _('To'), _('Message'), _('Status') ].map(function(h) {
				return E('th', { 'class': 'th' }, [ h ]);
			}))
		].concat(rows.length ? rows : [ E('tr', { 'class': 'tr placeholder' }, [
			E('td', { 'class': 'td', 'colspan': 4 }, [ E('em', _('Nothing sent yet')) ]) ]) ])));
	},

	renderInfo: function(box, info) {
		box.replaceChildren(E('p', [
			_('Number') + ': ', E('strong', [ info.number || '-' ]), ' · ',
			_('SMS centre') + ': ' + (info.smsc || '-') + ' · ',
			_('SIM storage') + ': ' + (info.used || 0) + ' / ' + (info.total || 0),
			info.used && info.total && info.used >= info.total
				? E('strong', { 'style': 'color:#c62828' }, ' ' + _('full — new messages are not received'))
				: ''
		]));
	},

	refresh: function() {
		var self = this;
		return Promise.all([
			L.resolveDefault(callInfo(), {}),
			L.resolveDefault(callList(), { messages: [] }),
			L.resolveDefault(callSent(), { sent: [] })
		]).then(function(d) {
			self.renderInfo(self.infoBox, d[0]);
			self.renderInbox(self.inboxBox, d[1]);
			self.renderSent(self.sentBox, d[2]);
		});
	},

	render: function(data) {
		var self = this;
		this.infoBox = E('div');
		this.inboxBox = E('div');
		this.sentBox = E('div');
		this.renderInfo(this.infoBox, data[0]);
		this.renderInbox(this.inboxBox, data[1]);
		this.renderSent(this.sentBox, data[2]);

		var counter = E('span', { 'class': 'cbi-value-description' }, [ '0' ]);
		var number = E('input', { 'id': 'sms-number', 'class': 'cbi-input-text', 'type': 'text',
			'placeholder': '+971501234567', 'style': 'width:16em' });
		var text = E('textarea', { 'id': 'sms-text', 'class': 'cbi-input-textarea', 'rows': 4,
			'style': 'width:100%;max-width:40em', 'input': function() {
				var c = smsParts(text.value);
				counter.textContent = _('%d characters, %d SMS (%s)').format(c.len, c.parts, c.gsm ? 'GSM-7' : 'UCS-2');
			} });

		var sendBtn = E('button', { 'class': 'btn cbi-button-positive', 'click': ui.createHandlerFn(this, function() {
			var n = number.value.trim().replace(/[\s()-]/g, ''), t = text.value;
			if (!/^\+?[0-9]{3,20}$/.test(n)) { ui.addNotification(null, E('p', _('Enter a number: digits, optional +'))); return; }
			if (!t) { ui.addNotification(null, E('p', _('Enter a message'))); return; }
			return callSend(n, t).then(function(r) {
				if (r && r.ok) { text.value = ''; counter.textContent = '0'; ui.addNotification(null, E('p', _('SMS sent')), 'info'); }
				else ui.addNotification(null, E('p', _('Sending failed') + ': ' + ((r && (r.error || r.output)) || '?')), 'error');
				return self.refresh();
			});
		}) }, [ _('Send') ]);

		poll.add(function() { return self.refresh(); }, 30);

		return E([], [
			E('h2', _('SMS')),
			E('div', { 'class': 'cbi-map-descr' }, [ _('Messages stored on the SIM card. Refreshed every 30 s.') ]),
			this.infoBox,
			E('div', { 'class': 'cbi-section' }, [
				E('h3', _('New message')),
				E('div', { 'class': 'cbi-value' }, [ E('label', { 'class': 'cbi-value-title' }, _('To')),
					E('div', { 'class': 'cbi-value-field' }, [ number ]) ]),
				E('div', { 'class': 'cbi-value' }, [ E('label', { 'class': 'cbi-value-title' }, _('Text')),
					E('div', { 'class': 'cbi-value-field' }, [ text, E('br'), counter ]) ]),
				E('div', { 'class': 'cbi-page-actions' }, [ sendBtn ])
			]),
			E('div', { 'class': 'cbi-section' }, [ E('h3', _('Inbox')), this.inboxBox ]),
			E('div', { 'class': 'cbi-section' }, [
				E('h3', _('Sent')), this.sentBox,
				E('button', { 'class': 'btn cbi-button-remove', 'click': ui.createHandlerFn(this, function() {
					if (confirm(_('Clear the sent log?'))) return callClearSent().then(function() { return self.refresh(); });
				}) }, [ _('Clear sent log') ])
			])
		]);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
