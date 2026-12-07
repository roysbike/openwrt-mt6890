#!/usr/bin/ucode
// Telegram notifications for the DWR-2000M (fork addition).
//   tg.uc run     forward new SMS, missed calls, new voicemail (one pass)
//   tg.uc test    send a test message
//   tg.uc chats   chats that wrote to the bot (getUpdates) -> JSON
// Config: /etc/config/mt6890-telegram (section main). State in
// /etc/mt6890-telegram/state.json: what was already forwarded. The first
// pass only records what exists, so old messages are never flooded.
'use strict';

import * as fs from 'fs';
import { cursor } from 'uci';
import * as ubus_mod from 'ubus';

const STATE_DIR = '/etc/mt6890-telegram';
const STATE = STATE_DIR + '/state.json';
const CDR = '/var/log/asterisk/cdr-csv/Master.csv';
const VM_INBOX = '/var/spool/asterisk/voicemail/sipgw/1/INBOX';

const uci = cursor();
const cfg = uci.get_all('mt6890-telegram', 'main') || {};
const token = cfg.token || '';
const chat = cfg.chat_id || '';
const label = cfg.label || trim(fs.readfile('/proc/sys/kernel/hostname') || '') || 'Router';
const lanip = uci.get('network', 'lan', 'ipaddr') || '';

/* every message: what happened + which router, fields in bold (HTML mode) */
function esc(t) { return replace(replace(replace('' + t, '&', '&amp;'), '<', '&lt;'), '>', '&gt;'); }
function msg(icon, title, fields, body) {
	let out = sprintf('%s <b>%s</b> · %s', icon, esc(title), esc(label));
	for (let f in fields) if (f[1] != null && f[1] !== '') out += sprintf('\n<b>%s:</b> %s', esc(f[0]), esc(f[1]));
	if (body) out += '\n\n' + esc(body);
	return out;
}

function die(msg) { print(sprintf('%J\n', { ok: false, error: msg })); exit(0); }


/* --- HTTP via uclient-fetch (body in a temp file, token checked above) --- */
function api(method, body) {
	let f = sprintf('/tmp/.tg.%d.json', time());
	fs.writefile(f, sprintf('%J', body || {}));
	let p = fs.popen(sprintf("uclient-fetch -q -T 20 -O - --header='Content-Type: application/json' --post-file='%s' 'https://api.telegram.org/bot%s/%s' 2>/dev/null", f, token, method), 'r');
	let out = p ? p.read('all') : null;
	if (p) p.close();
	fs.unlink(f);
	let j = null;
	try { j = json(out || ''); } catch (e) {}
	return j || { ok: false, description: 'no answer from api.telegram.org' };
}

/* sendVoice: multipart upload of an Ogg Opus file, caption in HTML.
   curl, not uclient-fetch: uclient-fetch stalls on HTTPS uploads > ~50 KB. */
function send_voice(file, caption, secs) {
	if (!match(chat, /^-?[0-9]+$|^@[A-Za-z0-9_]{4,}$/)) return { ok: false, description: 'chat id missing' };
	if (!fs.stat('/usr/bin/curl')) return { ok: false, description: 'curl missing' };
	let cap = sprintf('/tmp/.tg.%d.cap', time());
	fs.writefile(cap, caption);
	let p = fs.popen(sprintf("curl -s --http1.1 --retry 2 -m 120 -F 'chat_id=%s' -F 'parse_mode=HTML' -F 'duration=%d' -F 'caption=<%s' -F 'voice=@%s;type=audio/ogg;filename=voicemail.ogg' 'https://api.telegram.org/bot%s/sendVoice' 2>/dev/null",
		chat, +secs || 0, cap, file, token), 'r');
	let out = p ? p.read('all') : null;
	if (p) p.close();
	fs.unlink(cap);
	let j = null;
	try { j = json(out || ''); } catch (e) {}
	return j || { ok: false, description: 'no answer from api.telegram.org' };
}

/* voicemail recording -> Ogg Opus through Asterisk; null when that fails */
function vm_opus(txt) {
	let src = replace(txt, /\.txt$/, '.gsm');
	if (!fs.stat(src)) src = replace(txt, /\.txt$/, '.wav');
	if (!fs.stat(src)) return null;
	let out = '/tmp/.tg-vm.opus';
	fs.unlink(out);
	system(sprintf("asterisk -rx 'file convert %s %s' >/dev/null 2>&1", src, out));
	let s = fs.stat(out);
	return (s && s.size > 100 && s.size < 20 * 1024 * 1024) ? out : null;
}

function send(text) {
	if (!match(chat, /^-?[0-9]+$|^@[A-Za-z0-9_]{4,}$/)) return { ok: false, description: 'chat id missing' };
	return api('sendMessage', { chat_id: chat, text: text, parse_mode: 'HTML', disable_web_page_preview: true });
}

/* --- SMS PDU decoding (port of the LuCI view's decoder) --- */
const GSM7 = [ 64,163,36,165,232,233,249,236,242,199,10,216,248,13,197,229,916,95,934,915,923,937,928,936,931,920,926,27,198,230,223,201,
	32,33,34,35,164,37,38,39,40,41,42,43,44,45,46,47,48,49,50,51,52,53,54,55,56,57,58,59,60,61,62,63,
	161,65,66,67,68,69,70,71,72,73,74,75,76,77,78,79,80,81,82,83,84,85,86,87,88,89,90,196,214,209,220,167,
	191,97,98,99,100,101,102,103,104,105,106,107,108,109,110,111,112,113,114,115,116,117,118,119,120,121,122,228,246,241,252,224 ];
const GSM7_EXT = { '10': 12, '20': 94, '40': 123, '41': 125, '47': 92, '60': 91, '61': 126, '62': 93, '64': 124, '101': 8364 };

function utf8(cp) {
	if (cp < 0x80) return chr(cp);
	if (cp < 0x800) return chr(0xc0 | (cp >> 6), 0x80 | (cp & 63));
	if (cp < 0x10000) return chr(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
	return chr(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
}
function bytes(h) { let b = []; for (let i = 0; i + 1 < length(h); i += 2) push(b, hex(substr(h, i, 2))); return b; }
function unpack7(b, n) {
	let out = [], bit = 0;
	for (let i = 0; i < n; i++) {
		let bi = bit >> 3, sh = bit & 7;
		push(out, ((b[bi] >> sh) | ((b[bi + 1] || 0) << (8 - sh))) & 0x7f);
		bit += 7;
	}
	return out;
}
function gsm7(s) {
	let t = '';
	for (let i = 0; i < length(s); i++) {
		if (s[i] == 27 && i + 1 < length(s)) t += utf8(GSM7_EXT['' + s[++i]] || 32);
		else t += utf8(GSM7[s[i]]);
	}
	return t;
}
function ucs2(b) {
	let t = '';
	for (let i = 0; i + 1 < length(b); i += 2) {
		let c = (b[i] << 8) | b[i + 1];
		if (c >= 0xd800 && c < 0xdc00 && i + 3 < length(b)) {
			let lo = (b[i + 2] << 8) | b[i + 3];
			c = 0x10000 + ((c - 0xd800) << 10) + (lo - 0xdc00); i += 2;
		}
		t += utf8(c);
	}
	return t;
}
function alphabet(d) {
	if ((d & 0xc0) == 0) return (d >> 2) & 3;
	if ((d & 0xf0) == 0xf0) return (d & 4) ? 1 : 0;
	if ((d & 0xf0) == 0xe0) return 2;
	if ((d & 0xf0) == 0xc0 || (d & 0xf0) == 0xd0) return 0;
	return 1;
}
function semi(b) { let s = ''; for (let x in b) s += sprintf('%x%x', x & 15, (x >> 4) & 15); return replace(s, /f$/, ''); }
function pdu(h) {
	let b = bytes(h), p = b[0] + 1, fo = b[p++], m = { concat: null };
	if ((fo & 3) != 0) return null;                 /* only received SMS */
	let digits = b[p], toa = b[p + 1], n = int((digits + 1) / 2), raw = slice(b, p + 2, p + 2 + n);
	m.from = ((toa & 0x70) == 0x50) ? gsm7(unpack7(raw, int(digits * 4 / 7)))
		: (((toa & 0x70) == 0x10) ? '+' : '') + substr(semi(raw), 0, digits);
	p += 2 + n;
	p++;
	m.dcs = b[p++];
	let t = map(slice(b, p, p + 7), x => (x & 15) * 10 + (x >> 4));
	let tzq = ((b[p + 6] & 7) * 10 + (b[p + 6] >> 4)) * 15, neg = !!(b[p + 6] & 8);
	m.time = sprintf('20%02d-%02d-%02d %02d:%02d (UTC%s%d:%02d)', t[0], t[1], t[2], t[3], t[4], neg ? '-' : '+', int(tzq / 60), tzq % 60);
	p += 7;
	let udl = b[p++], ud = slice(b, p), a = alphabet(m.dcs), hl = 0;
	if (fo & 0x40) {
		hl = ud[0] + 1;
		for (let i = 1; i < hl; ) {
			let iei = ud[i], iel = ud[i + 1], v = slice(ud, i + 2, i + 2 + iel);
			if (iei == 0 && iel == 3) m.concat = { ref: v[0], total: v[1], seq: v[2] };
			if (iei == 8 && iel == 4) m.concat = { ref: (v[0] << 8) | v[1], total: v[2], seq: v[3] };
			i += 2 + iel;
		}
	}
	if (a == 0) m.text = gsm7(slice(unpack7(ud, udl), int((hl * 8 + 6) / 7)));
	else if (a == 2) m.text = ucs2(slice(ud, hl, udl));
	else m.text = '(binary message)';
	return m;
}

function sms_messages() {
	let conn = ubus_mod.connect(null, 60);
	let r = conn ? conn.call('luci.sms', 'list', {}) : null;
	if (!r || !r.messages) return null;
	let single = [], parts = {};
	for (let raw in r.messages) {
		let m = null;
		try { m = pdu(raw.pdu); } catch (e) {}
		if (!m) continue;
		m.idx = [ raw.index ];
		if (!m.concat) { push(single, m); continue; }
		let k = m.from + '/' + m.concat.ref + '/' + m.concat.total;
		parts[k] = parts[k] || [];
		push(parts[k], m);
	}
	for (let k, ps in parts) {
		ps = sort(ps, (x, y) => x.concat.seq - y.concat.seq);
		let total = ps[0].concat.total, txt = '';
		for (let s = 1; s <= total; s++) {
			let part = filter(ps, x => x.concat.seq == s)[0];
			txt += part ? part.text : ' [...] ';
		}
		push(single, { from: ps[0].from, time: ps[0].time, text: txt, partial: length(ps) < total,
			idx: map(ps, x => x.idx[0]), key: k });
	}
	return single;
}

/* --- missed calls from the CDR, new voicemail from the spool --- */
function csv(line) {
	let out = [], cur = '', q = false;
	for (let i = 0; i < length(line); i++) {
		let c = substr(line, i, 1);
		if (q) { if (c == '"') { if (substr(line, i + 1, 1) == '"') { cur += '"'; i++; } else q = false; } else cur += c; }
		else if (c == '"') q = true;
		else if (c == ',') { push(out, cur); cur = ''; }
		else cur += c;
	}
	push(out, cur);
	return out;
}

function missed_calls(since_size) {
	let st = fs.stat(CDR);
	if (!st) return { size: 0, calls: [] };
	if (since_size > st.size) since_size = 0;   /* rotated */
	let f = fs.open(CDR, 'r'), calls = [];
	f.seek(since_size);
	let data = f.read('all') || '';
	f.close();
	for (let l in split(data, '\n')) {
		if (!l) continue;
		let c = csv(l);
		/* accountcode,src,dst,dcontext,clid,channel,dstchannel,lastapp,lastdata,start,answer,end,duration,billsec,disposition,... */
		/* inbound = the calling channel is a provider trunk */
		let tr = match(c[5] || '', /^PJSIP\/trunk-([a-z0-9_]+)-/);
		if (!tr || c[14] == 'ANSWERED' || c[7] == 'VoiceMail') continue;   /* voicemail is reported apart */
		push(calls, { from: c[4] || c[1], via: uci.get('sipgw', tr[1], 'label') || tr[1], at: c[9] });
	}
	return { size: st.size, calls: calls };
}

function voicemails() {
	let out = [];
	for (let f in (fs.glob(VM_INBOX + '/msg*.txt') || [])) {
		let t = fs.readfile(f) || '', m = {};
		for (let l in split(t, '\n')) { let kv = match(l, /^([a-z_]+)=(.*)$/); if (kv) m[kv[1]] = kv[2]; }
		push(out, { key: m.msg_id || f, file: f, from: m.callerid || '?', at: m.origdate || '', duration: +(m.duration || 0) });
	}
	return out;
}

/* --- state --- */
function load_state() { let s = null; try { s = json(fs.readfile(STATE) || ''); } catch (e) {} return s; }
function save_state(s) {
	fs.mkdir(STATE_DIR);
	for (let k in [ 'sms', 'vm' ]) if (length(s[k]) > 300) s[k] = slice(s[k], -300);
	fs.writefile(STATE + '.tmp', sprintf('%J', s));
	fs.rename(STATE + '.tmp', STATE);
}
function smskey(m) { return m.key ? m.key : m.from + '|' + m.time + '|' + substr(m.text, 0, 40); }

const mode = ARGV[0] || 'run';

/* local check of the SMS decoder (CLI only, needs no token) */
if (mode == 'pdu') { print(sprintf('%J\n', pdu(ARGV[1]))); exit(0); }
if (mode == 'decode') { print(sprintf('%.2J\n', sms_messages())); exit(0); }

if (!match(token, /^[0-9]+:[A-Za-z0-9_-]{20,}$/)) die('bot token missing or malformed');

if (mode == 'chats') {
	let r = api('getUpdates', { timeout: 0, allowed_updates: [ 'message', 'channel_post', 'my_chat_member' ] });
	if (!r.ok) die(r.description || 'telegram error');
	let seen = {}, chats = [];
	for (let u in r.result) {
		let c = (u.message || u.channel_post || u.my_chat_member || {}).chat;
		if (!c || seen[c.id]) continue;
		seen[c.id] = true;
		push(chats, { id: '' + c.id, type: c.type, title: c.title || trim((c.first_name || '') + ' ' + (c.last_name || '')) || c.username || '' });
	}
	print(sprintf('%J\n', { ok: true, chats: chats }));
	exit(0);
}

/* --- periodic report: 5G data, network, calls, ad blocking, uptime --- */
function gbs(b) { b = +b || 0; return b >= 1e9 ? sprintf('%.1f GB', b / 1e9) : sprintf('%d MB', b / 1e6); }
function sh(cmd) { let p = fs.popen(cmd, 'r'); let o = p ? p.read('all') : ''; if (p) p.close(); return o || ''; }
function build_report(since) {
	let f = [];
	let cap = null;
	try { cap = json(sh('/usr/sbin/mt6890-datacap status 2>/dev/null')); } catch (e) {}
	if (cap && cap.period_start) {
		let q = cap.limited && +cap.quota_gb ? +cap.quota_gb * 1e9 : 0;
		push(f, [ '5G data', q ? sprintf('%s of %s GB (%d%%), renews %s', gbs(cap.used), cap.quota_gb, +cap.used * 100 / q, cap.end_date)
			: sprintf('%s since %s (unlimited)', gbs(cap.used), cap.start_date) ]);
	}
	let conn = ubus_mod.connect(null, 30);
	if (conn) {
		let c = conn.call('luci.mt6890', 'status') || {};
		let net = { 'NR-SA': '5G SA', 'NR-NSA': '5G NSA', 'LTE': '4G' }[c.act] || c.act;
		if (c.wan_up != null) push(f, [ 'Internet', c.wan_up ? sprintf('online, %s%s', net || 'mobile', c.signal && c.signal.rsrp != null ? sprintf(', RSRP %d dBm', c.signal.rsrp) : '') : 'DOWN' ]);
		let si = conn.call('system', 'info') || {};
		if (si.uptime) push(f, [ 'Uptime', sprintf('%dd %dh', si.uptime / 86400, (si.uptime % 86400) / 3600) ]);
		if (si.memory) push(f, [ 'Memory', sprintf('%d%% used', 100 - (si.memory.available || si.memory.free) * 100 / si.memory.total) ]);
		conn.disconnect();
	}
	/* calls since the last report */
	let calls = 0, ans = 0, missed = 0;
	for (let l in split(fs.readfile(CDR) || '', '\n')) {
		let c = csv(l);
		if (length(c) < 15) continue;
		let t = 0;
		let m = match(c[9], /^(\d+)-(\d+)-(\d+) (\d+):(\d+):(\d+)$/);
		if (m) t = timegm({ year: +m[1], mon: +m[2], mday: +m[3], hour: +m[4], min: +m[5], sec: +m[6] });   /* CDR times are UTC */
		if (t < since || !match(c[5] + c[6], /trunk-/)) continue;
		calls++;
		if (c[14] == 'ANSWERED') ans++; else if (match(c[3], /^sipgw-(in|ring)-/)) missed++;
	}
	push(f, [ 'Calls', calls ? sprintf('%d (%d answered, %d missed)', calls, ans, missed) : 'none' ]);
	let ab = null;
	try { ab = json(fs.readfile('/var/run/adb_runtime.json') || ''); } catch (e) {}
	if (ab && ab.blocked_domains) push(f, [ 'Ad blocking', sprintf('%s, %s domains', ab.adblock_status, ab.blocked_domains) ]);
	return f;
}

if (mode == 'report') {
	let st = load_state() || {};
	let r = send(msg('📊', 'Report', build_report(st.report_at || (time() - 86400))));
	if (r.ok) { st.report_at = time(); save_state(st); }
	print(sprintf('%J\n', { ok: !!r.ok, error: r.ok ? null : (r.description || 'error') }));
	exit(0);
}

if (mode == 'test') {
	let r = send(msg('✅', 'Telegram notifications work', [ [ 'Router', label ], [ 'Address', lanip ? 'http://' + lanip : null ] ]));
	print(sprintf('%J\n', { ok: !!r.ok, error: r.ok ? null : (r.description || 'error') }));
	exit(0);
}

/* vmtest <msgNNNN.txt>: send one stored voicemail with its recording */
if (mode == 'vmtest') {
	let f = ARGV[1] || '', m = {};
	if (!match(f, /^\/var\/spool\/asterisk\/voicemail\/[A-Za-z0-9_\/]+\/msg[0-9]+\.txt$/)) die('expects a voicemail msgNNNN.txt path');
	for (let l in split(fs.readfile(f) || '', '\n')) { let kv = match(l, /^([a-z_]+)=(.*)$/); if (kv) m[kv[1]] = kv[2]; }
	let text = msg('📼', 'Voicemail (test)', [ [ 'From', m.callerid || '?' ], [ 'Length', (m.duration || 0) + ' s' ], [ 'Time', m.origdate ] ], 'Or dial 500 on a phone.');
	let ogg = vm_opus(f), r = ogg ? send_voice(ogg, text, +m.duration) : { ok: false, description: 'could not convert the recording' };
	if (ogg) fs.unlink(ogg);
	print(sprintf('%J\n', { ok: !!r.ok, audio: !!ogg, error: r.ok ? null : (r.description || 'error') }));
	exit(0);
}

/* say <title> <text>: a router event (data plan, ...), only when enabled
   and the "router events" switch is not off */
if (mode == 'say') {
	if (cfg.enabled != '1' || cfg.events == '0') exit(0);
	let r = send(msg('📶', ARGV[1] || 'Router', [], ARGV[2] || ''));
	print(sprintf('%J\n', { ok: !!r.ok }));
	exit(0);
}

/* run: one forwarding pass */
let st = load_state(), first = !st;
st = st || { sms: [], vm: [], cdr: 0 };
let before = sprintf('%J', st);
let sent = 0;

if (cfg.sms != '0') {
	let msgs = sms_messages();
	if (msgs) for (let m in msgs) {
		let k = smskey(m);
		if (index(st.sms, k) >= 0) continue;
		if (m.partial) continue;                        /* wait for the rest */
		if (!first) {
			let r = send(msg('💬', 'SMS', [ [ 'From', m.from ], [ 'Received', m.time ] ], m.text));
			if (!r.ok) break;                           /* retry next pass */
			sent++;
			if (cfg.delete_sms == '1') {
				let conn = ubus_mod.connect(null, 30);
				for (let i in m.idx) conn.call('luci.sms', 'delete', { index: +i });
			}
		}
		push(st.sms, k);
	}
}

if (cfg.missed != '0') {
	let mc = missed_calls(first ? 2147483647 : (st.cdr || 0));
	if (!first) for (let c in mc.calls) {
		let r = send(msg('📵', 'Missed call', [ [ 'From', c.from ], [ 'Line', c.via ], [ 'Time', c.at ] ]));
		if (r.ok) sent++;
	}
	st.cdr = mc.size;
}

if (cfg.voicemail != '0') {
	for (let v in voicemails()) {
		if (index(st.vm, v.key) >= 0) continue;
		if (!first) {
			let text = msg('📼', 'Voicemail', [ [ 'From', v.from ], [ 'Length', v.duration + ' s' ], [ 'Time', v.at ] ], 'Or dial 500 on a phone.');
			let r = null, ogg = (cfg.voicemail_audio != '0') ? vm_opus(v.file) : null;
			if (ogg) { r = send_voice(ogg, text, v.duration); fs.unlink(ogg); }
			if (!r || !r.ok) r = send(text);         /* no audio: the note alone */
			if (!r.ok) break;
			sent++;
		}
		push(st.vm, v.key);
	}
}

/* scheduled report: report = daily | weekly (Mondays), at report_hour */
if (cfg.report == 'daily' || cfg.report == 'weekly') {
	let lt = localtime(), today = sprintf('%04d-%02d-%02d', lt.year, lt.mon, lt.mday);
	let hour = +(cfg.report_hour || 9);
	if (lt.hour == hour && st.report_day != today && (cfg.report == 'daily' || lt.wday == 1)) {
		let r = send(msg('📊', cfg.report == 'weekly' ? 'Weekly report' : 'Daily report', build_report(st.report_at || (time() - 86400))));
		if (r.ok) { st.report_day = today; st.report_at = time(); sent++; }
	}
}

if (first || sprintf('%J', st) != before) save_state(st);   /* spare the flash */
print(sprintf('%J\n', { ok: true, sent: sent, first: first }));
