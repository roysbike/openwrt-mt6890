// VLESS tunnels for VPN routing (fork addition).
//   ucode gen.uc parse <file>   subscription body -> /etc/mt6890-vless/servers.json
//   ucode gen.uc config         servers.json + VPN routing tunnels of type
//                               'vless' -> /tmp/mt6890-vless/config.json
// A subscription is either a sing-box JSON config (Remnawave answers that to
// a sing-box User-Agent) or a list of vless:// / trojan:// links, plain or
// base64. Each tunnel gets its own TUN device (sb_<tunnel>); with several
// servers chosen it is a urltest group: the fastest one that answers is used
// and a dead one is left within a minute.

import * as fs from 'fs';
import { cursor } from 'uci';

const SERVERS = '/etc/mt6890-vless/servers.json';
const RUN = '/tmp/mt6890-vless';
const KINDS = { vless: 1, trojan: 1, vmess: 1, shadowsocks: 1, hysteria2: 1 };

function unb64(s) {
	s = replace(s, /[\r\n\t ]/g, '');
	s = replace(replace(s, /-/g, '+'), /_/g, '/');
	while (length(s) % 4) s += '=';
	return (s == '') ? null : b64dec(s);
}

/* the location a server belongs to: its name without the trailing number
   or NEW, e.g. '🇩🇪 Germany 3' -> '🇩🇪 Germany', '🏳️ Reserve [TOP] 2' -> '🏳️ Reserve [TOP]'.
   A tunnel that picks a location keeps using whatever servers the panel
   lists for it after the nightly refresh. */
function groupOf(n) {
	let g = trim(replace(n ?? '', /([ \t]+(#?[0-9]+|NEW|New|new|\(?[0-9]+\)?))+[ \t]*$/, ''));
	return g == '' ? n : g;
}

/* servers of a tunnel: every server of its locations plus single ones */
function tunnelServers(t, byName, order) {
	let cs = t.country ?? [], ss = t.server ?? [];
	if (type(cs) != 'array') cs = [ cs ];
	if (type(ss) != 'array') ss = [ ss ];
	return filter(order, n => byName[n] && (index(cs, groupOf(n)) >= 0 || index(ss, n) >= 0));
}

function tryjson(s) {
	try { return json(s); } catch (e) { return null; }
}

function urldec(s) {
	return replace(s ?? '', /%([0-9A-Fa-f]{2})/g, (m, h) => chr(hex(h)));
}

function query(q) {
	let r = {};
	for (let kv in split(q ?? '', '&')) {
		if (kv == '') continue;
		let i = index(kv, '=');
		if (i < 0) r[urldec(kv)] = '';
		else r[urldec(substr(kv, 0, i))] = urldec(substr(kv, i + 1));
	}
	return r;
}

function transport(q) {
	let t = q.type ?? 'tcp';
	if (t == 'tcp' || t == 'raw' || t == '') return null;
	if (t == 'ws') return { type: 'ws', path: q.path || '/', headers: q.host ? { Host: q.host } : null };
	if (t == 'grpc') return { type: 'grpc', service_name: q.serviceName || '' };
	if (t == 'http' || t == 'h2') return { type: 'http', path: q.path || '/', host: q.host ? [ q.host ] : null };
	if (t == 'httpupgrade') return { type: 'httpupgrade', path: q.path || '/', host: q.host || null };
	return false;   /* xhttp, kcp, quic: not in sing-box */
}

function tls(q, host) {
	let sec = q.security ?? '';
	if (sec != 'tls' && sec != 'reality') return null;
	let t = { enabled: true, server_name: q.sni || q.peer || host,
		utls: { enabled: true, fingerprint: q.fp || 'chrome' } };
	if (q.alpn) t.alpn = split(q.alpn, ',');
	if (q.allowInsecure == '1' || q.insecure == '1') t.insecure = true;
	if (sec == 'reality')
		t.reality = { enabled: true, public_key: q.pbk || '', short_id: q.sid || '' };
	return t;
}

/* hysteria2://auth@host:port/?sni=&insecure=&obfs=salamander&obfs-password=&mport=#name */
function hy2(m, q) {
	let o = { type: 'hysteria2', server: m[3], server_port: +m[4], password: urldec(m[2]),
		_name: urldec(substr(m[6] ?? '#', 1)),
		tls: { enabled: true, server_name: q.sni || q.peer || m[3], alpn: [ 'h3' ] } };
	if (q.insecure == '1' || q.allowInsecure == '1') o.tls.insecure = true;
	if (q.obfs == 'salamander') o.obfs = { type: 'salamander', password: q['obfs-password'] || '' };
	if (q.mport && match(q.mport, /^[0-9,-]+$/))
		o.server_ports = map(split(q.mport, ','), r => replace(r, '-', ':'));
	return o;
}

/* vless://uuid@host:port?params#name, trojan://pass@host:port?params#name */
function link(l) {
	let m = match(l, /^(vless|trojan|hysteria2|hy2):\/\/([^@]+)@\[?([^\]\/?#]+?)\]?:([0-9]+)\/?(\?[^#]*)?(#.*)?$/);
	if (!m) return null;
	let q = query(substr(m[5] ?? '?', 1));
	if (m[1] == 'hysteria2' || m[1] == 'hy2') return hy2(m, q);
	let o = { type: m[1], server: m[3], server_port: +m[4], _name: urldec(substr(m[6] ?? '#', 1)) };
	if (m[1] == 'vless') {
		o.uuid = urldec(m[2]);
		if (q.flow) o.flow = q.flow;
		o.packet_encoding = 'xudp';
	} else o.password = urldec(m[2]);
	let tr = transport(q);
	if (tr === false) { o._unsupported = 'transport ' + q.type; return o; }
	if (tr) o.transport = tr;
	let t = tls(q, m[3]);
	if (t) o.tls = t; else if (m[1] == 'trojan') o.tls = { enabled: true, server_name: q.sni || m[3] };
	return o;
}

function parse(file) {
	let body = fs.readfile(file) ?? '';
	let list = [], bad = [];
	let j = tryjson(body);
	if (type(j) == 'object' && type(j.outbounds) == 'array') {
		for (let o in j.outbounds)
			if (KINDS[o.type] && o.server) { o._name = o.tag; delete o.tag; delete o.detour; push(list, o); }
	} else {
		let txt = body;
		if (!match(txt, /:\/\//)) txt = unb64(txt) ?? '';
		for (let l in split(txt, '\n')) {
			l = trim(l);
			if (!match(l, /^[a-z0-9]+:\/\//)) continue;
			let o = link(l);
			if (!o) { push(bad, substr(l, 0, index(l, ':'))); continue; }
			push(list, o);
		}
	}
	let seen = {}, out = [];
	for (let o in list) {
		let n = o._name || (o.server + ':' + o.server_port), k = n, i = 2;
		while (seen[k]) k = n + ' ' + (i++);
		seen[k] = 1;
		o._name = k;
		push(out, o);
	}
	if (!length(out)) { warn('no servers in the subscription\n'); exit(1); }
	fs.mkdir('/etc/mt6890-vless');
	let tmp = SERVERS + '.tmp';
	fs.writefile(tmp, sprintf('%J', { updated: time(), servers: out, skipped: bad }));
	fs.rename(tmp, SERVERS);
	print(sprintf('%d servers\n', length(out)));
}

function config() {
	let sv = tryjson(fs.readfile(SERVERS) ?? 'null');
	let byName = {}, order = [];
	for (let o in (sv?.servers ?? [])) if (!o._unsupported) { byName[o._name] = o; push(order, o._name); }
	let u = cursor();
	let tunnels = [];
	u.foreach('mt6890-vpnroute', 'tunnel', (s) => {
		if (s.type == 'vless' && match(s['.name'], /^[a-z0-9_]{1,12}$/)) push(tunnels, s);
	});
	let cfg = {
		log: { level: 'warn', timestamp: false },
		dns: { servers: [ { type: 'local', tag: 'local' } ] },
		inbounds: [], outbounds: [ { type: 'direct', tag: 'direct' } ],
		/* default_mark 0x100000: VPN routing leaves these connections alone
		   (no loop when a server's address is on one of its lists) */
		route: { rules: [], final: 'direct', auto_detect_interface: true, default_domain_resolver: 'local',
			default_mark: 1048576 },
		experimental: { clash_api: { external_controller: '127.0.0.1:9095', secret: '' } }
	};
	let used = {}, n = 0, active = 0, per = {};
	for (let t in tunnels) {
		n++;
		let names = tunnelServers(t, byName, order);
		per[t['.name']] = names;
		if (!length(names)) continue;
		let tag = 'in-' + t['.name'];
		push(cfg.inbounds, { type: 'tun', tag: tag, interface_name: 'sb_' + t['.name'],
			address: [ sprintf('172.19.%d.1/30', 100 + n) ], mtu: 1400,
			auto_route: false, stack: 'system' });
		let outs = [];
		for (let x in names) {
			let id = 'srv-' + (used[x] ??= length(keys(used)) + 1);
			push(outs, id);
		}
		let target;
		if (length(outs) == 1) target = outs[0];
		else {
			target = 'auto-' + t['.name'];
			push(cfg.outbounds, { type: 'urltest', tag: target, outbounds: outs,
				url: 'https://www.gstatic.com/generate_204', interval: '1m',
				tolerance: 80, idle_timeout: '30m', interrupt_exist_connections: true });
		}
		push(cfg.route.rules, { inbound: [ tag ], outbound: target });
		active++;
	}
	for (let x, i in used) {
		let o = { ...byName[x] };
		for (let k in keys(o)) if (substr(k, 0, 1) == '_') delete o[k];
		o.tag = 'srv-' + i;
		push(cfg.outbounds, o);
	}
	fs.mkdir(RUN);
	let tmp = RUN + '/config.json.tmp';
	fs.writefile(tmp, sprintf('%.J', cfg));
	fs.rename(tmp, RUN + '/config.json');
	/* tag -> server name, for the status page */
	let names = {};
	for (let x, i in used) names['srv-' + i] = x;
	fs.writefile(RUN + '/names.json', sprintf('%J', { tags: names, tunnels: per }));
	print(sprintf('%d tunnels\n', active));
	exit(active ? 0 : 2);
}

/* for the VPN routing page: servers, and per tunnel the server in use and
   the last delay of each (Clash API of the running sing-box) */
function status() {
	let sv = tryjson(fs.readfile(SERVERS) ?? 'null') ?? {};
	let nj = tryjson(fs.readfile(RUN + '/names.json') ?? 'null') ?? {};
	let names = nj.tags ?? {}, per = nj.tunnels ?? {};
	let px = null, p = fs.popen('curl -s -m 3 http://127.0.0.1:9095/proxies 2>/dev/null', 'r');
	if (p) { px = tryjson(p.read('all')); p.close(); }
	px = px?.proxies ?? {};
	let delay = (tag) => {
		let h = px[tag]?.history ?? [];
		return length(h) ? h[-1].delay : null;
	};
	let groups = {}, gorder = [];
	for (let o in (sv.servers ?? [])) {
		if (o._unsupported) continue;
		let g = groupOf(o._name);
		if (!groups[g]) { groups[g] = 0; push(gorder, g); }
		groups[g]++;
	}
	let r = { running: !!length(keys(px)), updated: sv.updated ?? 0,
		servers: map(sv.servers ?? [], o => ({ name: o._name, type: o.type, group: groupOf(o._name),
			unsupported: o._unsupported ?? null })),
		groups: map(gorder, g => ({ name: g, servers: groups[g] })),
		skipped: sv.skipped ?? [], tunnels: {} };
	let u = cursor();
	u.foreach('mt6890-vpnroute', 'tunnel', (s) => {
		if (s.type != 'vless') return;
		let t = s['.name'], g = px['auto-' + t], now = null, d = {}, mine = per[t] ?? [];
		for (let tag, n in names) if (index(mine, n) >= 0) d[n] = delay(tag);
		if (g) now = names[g.now] ?? g.now;
		else for (let tag, n in names) if (index(mine, n) >= 0 && px[tag]) now = n;
		r.tunnels[t] = { device: 'sb_' + t, servers: length(mine),
			up: fs.access('/sys/class/net/sb_' + t) ? true : false, now: now, delay: d };
	});
	print(sprintf('%J\n', r));
}

if (ARGV[0] == 'parse') parse(ARGV[1]);
else if (ARGV[0] == 'config') config();
else if (ARGV[0] == 'status') status();
else { warn('usage: gen.uc parse <file> | config | status\n'); exit(1); }
