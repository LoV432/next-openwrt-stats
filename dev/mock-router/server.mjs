// Mock OpenWrt ubus JSON-RPC server for local development.
//
// Emulates every ubus object/method next-openwrt-stats calls, for a couple of
// fake routers (one HTTP port per router). State (uci config) lives in memory
// and resets on restart. Traffic counters, wifi clients and roaming are driven
// by wall-clock time so the dashboard looks alive.
//
// Usage: node dev/mock-router/server.mjs
// Login for every mock router: root / password

import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { ROUTERS, CLIENTS, USERNAME, PASSWORD } from './data.mjs';

const BOOT_TIME = Date.now() - 3 * 86400_000 - 4 * 3600_000; // "up 3 days"

// ---------------------------------------------------------------------------
// helpers

const hash = (str) => {
	let h = 2166136261;
	for (const c of str) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
	return (h >>> 0) / 2 ** 32;
};
// Smooth pseudo-random value in [0,1) for a given key and time (seconds).
const wobble = (key, t) =>
	0.5 +
	0.25 * Math.sin(t / 7 + hash(key) * 10) +
	0.15 * Math.sin(t / 23 + hash(key + 'b') * 10) +
	0.1 * Math.sin(t / 61 + hash(key + 'c') * 10);

const b64key = () => randomBytes(32).toString('base64');
const hex = (n) => randomBytes(n).toString('hex');

// Monotonic byte counters: integrate a smooth rate (bytes/sec) over time.
const counters = new Map();
function counter(key, rateFn) {
	const now = Math.floor(Date.now() / 1000);
	let c = counters.get(key);
	if (!c) {
		c = { t: now - 120, total: Math.floor(hash(key) * 5e10) };
		counters.set(key, c);
	}
	while (c.t < now) {
		c.t++;
		c.total += Math.max(0, Math.floor(rateFn(c.t)));
		c.history = c.history || [];
		c.history.push([c.t, c.total]);
		if (c.history.length > 120) c.history.shift();
	}
	return c;
}

// Which router/interface each wifi client is on right now (or null = offline).
function clientLocation(client) {
	const t = Date.now() / 1000;
	if (client.roams) {
		// Alternate between locations every `roams.period` seconds.
		const slot = Math.floor(t / client.roams.period) % client.roams.at.length;
		return client.roams.at[slot];
	}
	if (client.flaky) {
		// Offline for `flaky.off` seconds out of every `flaky.period`.
		if (t % client.flaky.period < client.flaky.off) return null;
	}
	return client.wifi ?? null;
}

const wifiClientsOn = (routerId, ifname) =>
	CLIENTS.filter((c) => {
		const loc = clientLocation(c);
		return loc && loc.router === routerId && loc.ifname === ifname;
	});

// ---------------------------------------------------------------------------
// uci

function uciAnnotate(config) {
	const out = {};
	Object.entries(config).forEach(([name, section], index) => {
		const { _anonymous, ...values } = section;
		out[name] = {
			'.anonymous': !!_anonymous,
			'.type': values['.type'],
			'.name': name,
			'.index': index,
			...values
		};
	});
	return out;
}

function uci(router, method, args) {
	const configs = router.state.uci;
	const config = configs[args.config];
	switch (method) {
		case 'get': {
			if (!config) return [4];
			const annotated = uciAnnotate(config);
			if (args.section) {
				const section = annotated[args.section];
				if (!section) return [4];
				if (args.option) return [0, { value: section[args.option] }];
				return [0, { values: section }];
			}
			return [0, { values: annotated }];
		}
		case 'set': {
			const section = config?.[args.section];
			if (!section) return [4];
			Object.assign(section, args.values || {});
			return [0];
		}
		case 'add': {
			if (!config) return [4];
			const name = args.name || `cfg${hex(3)}`;
			config[name] = {
				'.type': args.type,
				_anonymous: !args.name,
				...(args.values || {})
			};
			return [0, { section: name }];
		}
		case 'delete': {
			if (!config || !config[args.section]) return [4];
			const opts = args.options || (args.option ? [args.option] : null);
			if (opts) opts.forEach((o) => delete config[args.section][o]);
			else delete config[args.section];
			return [0];
		}
		case 'commit':
		case 'revert':
		case 'apply':
		case 'confirm':
			return [0];
		case 'changes':
			return [0, { changes: {} }];
		case 'configs':
			return [0, { configs: Object.keys(configs) }];
	}
	return null;
}

// ---------------------------------------------------------------------------
// handlers

function systemInfo(router) {
	const uptime = Math.floor((Date.now() - BOOT_TIME) / 1000);
	const t = Date.now() / 1000;
	const load = [0, 1, 2].map((i) =>
		Math.floor(65536 * router.load * (0.6 + 0.8 * wobble(router.id + 'load' + i, t)))
	);
	const total = router.memoryMB * 1024 * 1024;
	const available = Math.floor(total * (0.55 + 0.1 * wobble(router.id + 'mem', t)));
	return {
		localtime: Math.floor(t),
		uptime,
		load,
		memory: {
			total,
			free: Math.floor(available * 0.8),
			shared: 2_400_000,
			buffered: 0,
			available,
			cached: Math.floor(available * 0.2)
		},
		root: { total: 102400, free: 81200, used: 21200, avail: 77100 },
		tmp: { total: total / 2048, free: total / 2100, used: 4000, avail: total / 2100 },
		swap: { total: 0, free: 0 }
	};
}

function systemBoard(router) {
	return {
		kernel: '6.6.104',
		hostname: router.hostname,
		system: router.system,
		model: router.model,
		board_name: router.boardName,
		rootfs_type: 'squashfs',
		release: {
			distribution: 'OpenWrt',
			version: router.version,
			revision: 'r28959-29397011cc',
			target: router.target,
			description: `OpenWrt ${router.version} r28959-29397011cc`,
			builddate: '1760000000'
		}
	};
}

function realtimeStats(router, device) {
	const key = `${router.id}:${device}`;
	const peak = (router.trafficMbps[device] ?? 5) * 125_000; // Mbps -> bytes/s
	const rx = counter(key + ':rx', (t) => peak * wobble(key + 'rx', t) ** 2);
	const tx = counter(key + ':tx', (t) => peak * 0.25 * wobble(key + 'tx', t) ** 3);
	const result = rx.history.map(([t, rxBytes], i) => [
		t,
		rxBytes,
		Math.floor(rxBytes / 900),
		tx.history[i][1],
		Math.floor(tx.history[i][1] / 600)
	]);
	return { result };
}

function assoclist(router, ifname) {
	const t = Date.now() / 1000;
	const results = wifiClientsOn(router.id, ifname).map((c) => {
		const peak = (c.mbps ?? 2) * 125_000;
		const rx = counter(`wifi:${c.mac}:rx`, (s) => peak * 0.2 * wobble(c.mac + 'r', s) ** 3);
		const tx = counter(`wifi:${c.mac}:tx`, (s) => peak * wobble(c.mac + 't', s) ** 3);
		return {
			mac: c.mac,
			signal: Math.round(c.signal + 6 * (wobble(c.mac + 'sig', t) - 0.5)),
			signal_avg: c.signal,
			noise: -92,
			inactive: 10,
			connected_time: Math.floor(t % 86400) + Math.floor(hash(c.mac) * 3000),
			thr: 0,
			authorized: true,
			authenticated: true,
			preamble: 'long',
			wme: true,
			mfp: false,
			tdls: false,
			'mesh llid': 0,
			'mesh plid': 0,
			'mesh plink': '',
			'mesh local PS': '',
			'mesh peer PS': '',
			'mesh non-peer PS': '',
			// From the AP's point of view: rx = client upload, tx = client download
			rx: { drop_misc: 0, packets: Math.floor(rx.total / 700), bytes: rx.total, rate: 866700, mhz: 80, mcs: 9, vht: true, nss: 2, short_gi: true },
			tx: { failed: 0, retries: 12, packets: Math.floor(tx.total / 1200), bytes: tx.total, rate: 866700, mhz: 80, mcs: 9, vht: true, nss: 2, short_gi: true }
		};
	});
	return { results };
}

function hostapdClients(router, ifname) {
	const clients = {};
	for (const c of wifiClientsOn(router.id, ifname)) {
		const rx = counter(`wifi:${c.mac}:rx`, () => 0);
		const tx = counter(`wifi:${c.mac}:tx`, () => 0);
		clients[c.mac.toLowerCase()] = {
			auth: true,
			assoc: true,
			authorized: true,
			signal: c.signal,
			bytes: { rx: rx.total, tx: tx.total },
			packets: { rx: Math.floor(rx.total / 700), tx: Math.floor(tx.total / 1200) }
		};
	}
	return { freq: 5180, clients };
}

function wirelessDevices(router) {
	const wireless = router.state.uci.wireless;
	const out = {};
	for (const [radioName, radio] of Object.entries(wireless)) {
		if (radio['.type'] !== 'wifi-device') continue;
		const radioUp = radio.disabled !== '1';
		const ifaces = Object.entries(wireless).filter(
			([, s]) => s['.type'] === 'wifi-iface' && s.device === radioName
		);
		out[radioName] = {
			up: radioUp,
			pending: false,
			autostart: true,
			disabled: !radioUp,
			retry_setup_failed: false,
			config: {
				band: radio.band,
				htmode: radio.htmode,
				channel: radio.channel,
				country: radio.country,
				cell_density: 0
			},
			interfaces: ifaces.map(([section, iface], idx) => {
				const ifname = router.ifnames[section] ?? `${radioName}-ap${idx}`;
				const ifaceUp = radioUp && iface.disabled !== '1';
				return {
					section,
					ifname: ifaceUp ? ifname : undefined,
					config: {
						mode: iface.mode,
						ssid: iface.ssid,
						encryption: iface.encryption,
						key: iface.key,
						network: [iface.network]
					},
					vlans: [],
					stations: [],
					iwinfo: ifaceUp
						? {
								ssid: iface.ssid,
								bssid: router.bssids[section] ?? '02:00:00:00:00:01',
								mode: 'Master',
								channel:
									radio.channel === 'auto'
										? radio.band === '2g'
											? 6
											: 36
										: Number(radio.channel),
								frequency: radio.band === '2g' ? 2437 : 5180,
								txpower: Number(radio.txpower) || (radio.band === '2g' ? 20 : 23),
								quality: 70,
								quality_max: 70,
								signal: -40,
								noise: -92,
								bitrate: radio.band === '2g' ? 286700 : 1201000,
								htmode: radio.htmode,
								encryption: { enabled: true, wpa: [2], authentication: ['psk'], ciphers: ['ccmp'] }
							}
						: undefined
				};
			})
		};
	}
	return out;
}

function dhcpLeases(router) {
	if (!router.dhcpServer) return { dhcp_leases: [], dhcp6_leases: [] };
	const now = Date.now() / 1000;
	// Leases outlive connections, so offline clients keep theirs (like real dnsmasq).
	const leases = CLIENTS.filter((c) => c.ip && !c.staticOnly)
		.map((c) => ({
			expires: Math.floor(43200 - ((now + hash(c.mac) * 43200) % 43200)),
			hostname: c.hostname,
			macaddr: c.mac.toLowerCase(),
			ipaddr: c.ip
		}));
	return { dhcp_leases: leases, dhcp6_leases: [] };
}

function wgInstances(router) {
	const network = router.state.uci.network;
	const out = {};
	for (const [name, section] of Object.entries(network)) {
		if (section['.type'] !== 'interface' || section.proto !== 'wireguard') continue;
		const now = Math.floor(Date.now() / 1000);
		const peers = Object.entries(network)
			.filter(([, s]) => s['.type'] === `wireguard_${name}`)
			.map(([sectionName, s]) => {
				const active = !s.disabled || s.disabled === '0';
				const live = active && hash(s.public_key) > 0.3;
				const rx = counter(`wg:${s.public_key}:rx`, (t) => (live ? 20_000 * wobble(s.public_key, t) : 0));
				const tx = counter(`wg:${s.public_key}:tx`, (t) => (live ? 90_000 * wobble(s.public_key + 'x', t) : 0));
				return {
					name: s.description ?? null,
					public_key: s.public_key,
					endpoint: live ? `203.0.113.${10 + Math.floor(hash(sectionName) * 200)}:${40000 + Math.floor(hash(s.public_key) * 20000)}` : '(none)',
					allowed_ips: s.allowed_ips ?? [],
					latest_handshake: live ? String(now - Math.floor(hash(sectionName) * 110)) : '0',
					transfer_rx: String(rx.total),
					transfer_tx: String(tx.total),
					persistent_keepalive: s.persistent_keepalive ?? 'off'
				};
			});
		out[name] = {
			name,
			public_key: router.state.wgPublicKeys[name] ??= b64key(),
			listen_port: section.listen_port ?? '51820',
			fwmark: 'off',
			peers
		};
	}
	return out;
}

function networkDump(router) {
	return {
		interface: router.interfaces.map((i) => ({
			interface: i.name,
			up: true,
			pending: false,
			available: true,
			autostart: true,
			dynamic: false,
			uptime: Math.floor((Date.now() - BOOT_TIME) / 1000) - (i.uptimeOffset ?? 30),
			l3_device: i.device,
			proto: i.proto,
			device: i.device,
			updated: ['addresses'],
			metric: 0,
			dns_metric: 0,
			delegation: true,
			'ipv4-address': i.ipv4.map(([address, mask]) => ({ address, mask })),
			'ipv6-address': [],
			'ipv6-prefix': [],
			'ipv6-prefix-assignment': [],
			route: [],
			'dns-server': i.dns ?? [],
			'dns-search': [],
			neighbors: [],
			inactive: {},
			data: {}
		}))
	};
}

function logRead(router) {
	const now = Date.now();
	const lines = [];
	const templates = [
		[30, 'daemon.info', 'hostapd', (c) => `phy1-ap0: AP-STA-CONNECTED ${c.mac.toLowerCase()} auth_alg=sae`],
		[30, 'daemon.info', 'hostapd', (c) => `phy1-ap0: AP-STA-DISCONNECTED ${c.mac.toLowerCase()}`],
		[30, 'daemon.info', 'dnsmasq-dhcp[1]', (c) => `DHCPACK(br-lan) ${c.ip} ${c.mac.toLowerCase()} ${c.hostname}`],
		[30, 'daemon.info', 'dnsmasq-dhcp[1]', (c) => `DHCPREQUEST(br-lan) ${c.ip} ${c.mac.toLowerCase()}`],
		[29, 'daemon.notice', 'netifd', () => 'Network device \'eth1\' link is up'],
		[28, 'daemon.warn', 'odhcpd[1823]', () => 'No default route present, setting ra_lifetime to 0!'],
		[27, 'daemon.err', 'uhttpd[1490]', () => 'luci: accepted login on /admin/ for root from 192.168.1.50'],
		[30, 'cron.info', 'crond[1612]', () => 'USER root pid 9214 cmd /usr/bin/presence-check'],
		[86, 'authpriv.info', 'dropbear[9120]', () => 'Child connection from 192.168.1.50:51322'],
		[4, 'kern.warn', 'kernel', () => '[260512.551289] mt7915e 0000:01:00.0: Message 000025ed (seq 3) timeout']
	];
	for (let i = 0; i < 300; i++) {
		const time = now - (300 - i) * 47_000;
		const [priority, , source, fn] = templates[Math.floor(hash(router.id + i) * templates.length)];
		const client = CLIENTS[Math.floor(hash('c' + i) * CLIENTS.length)];
		lines.push({ msg: `${source}: ${fn(client)}`, id: 1000 + i, priority, source: 3, time });
	}
	return { log: lines };
}

const timezones = {
	UTC: { tzstring: 'UTC0' },
	'Europe/London': { tzstring: 'GMT0BST,M3.5.0/1,M10.5.0' },
	'Europe/Berlin': { tzstring: 'CET-1CEST,M3.5.0,M10.5.0/3' },
	'America/New_York': { tzstring: 'EST5EDT,M3.2.0,M11.1.0' },
	'Asia/Karachi': { tzstring: 'PKT-5' }
};

function handle(router, objectName, method, args) {
	const key = `${objectName}.${method}`;
	switch (key) {
		case 'system.info':
			return [0, systemInfo(router)];
		case 'system.board':
			return [0, systemBoard(router)];
		case 'system.reboot':
			return [0];
		case 'network.interface.dump':
			return [0, networkDump(router)];
		case 'luci.getRealtimeStats':
			return [0, realtimeStats(router, args.device)];
		case 'luci.getTimezones': {
			const tz = router.state.uci.system?.system?.zonename ?? 'UTC';
			const out = {};
			for (const [k, v] of Object.entries(timezones)) out[k] = { ...v, ...(k === tz ? { active: true } : {}) };
			return [0, out];
		}
		case 'luci-rpc.getWirelessDevices':
			return [0, wirelessDevices(router)];
		case 'luci-rpc.getDHCPLeases':
			return [0, dhcpLeases(router)];
		case 'iwinfo.assoclist':
			return [0, assoclist(router, args.device)];
		case 'iwinfo.freqlist': {
			const radio = router.state.uci.wireless[args.device];
			if (!radio) return [4];
			const channels = radio.band === '2g' ? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] : [36, 40, 44, 48, 52, 56, 60, 64, 100, 104, 108, 112, 149, 153, 157, 161];
			const active = Number(radio.channel);
			return [0, { results: channels.map((channel) => ({ channel, band: radio.band === '2g' ? 2 : 5, mhz: radio.band === '2g' ? 2407 + 5 * channel : 5000 + 5 * channel, restricted: false, active: channel === active })) }];
		}
		case 'iwinfo.txpowerlist': {
			const radio = router.state.uci.wireless[args.device];
			if (!radio) return [4];
			const current = Number(radio.txpower) || 20;
			return [0, { results: Array.from({ length: 24 }, (_, dbm) => ({ dbm, mw: Math.round(10 ** (dbm / 10)), active: dbm === current })) }];
		}
		case 'iwinfo.countrylist': {
			const radio = router.state.uci.wireless[args.device];
			const countries = [['US', 'United States'], ['GB', 'United Kingdom'], ['DE', 'Germany'], ['PK', 'Pakistan'], ['JP', 'Japan'], ['00', 'World']];
			return [0, { results: countries.map(([code, country]) => ({ code, country, active: code === radio?.country })) }];
		}
		case 'luci.wireguard.getWgInstances':
			return [0, wgInstances(router)];
		case 'luci.wireguard.generateKeyPair':
			return [0, { keys: { priv: b64key(), pub: b64key() } }];
		case 'luci.wireguard.generatePsk':
			return [0, { psk: b64key() }];
		case 'luci.pbr.getInterfaces':
			return [0, { pbr: { interfaces: ['wan', 'wg0', 'ignore'] } }];
		case 'file.exec':
			// Old syslog wrapper doesn't exist on modern OpenWrt
			return [4];
		case 'file.stat':
			// Non-EFI system
			return [4];
		case 'log.read':
			return [0, logRead(router)];
		case 'rpc-sys.packagelist':
			return [0, { packages: router.packages }];
	}
	if (objectName === 'uci') return uci(router, method, args);
	const hostapd = objectName.match(/^hostapd\.(.+)$/);
	if (hostapd && method === 'get_clients') return [0, hostapdClients(router, hostapd[1])];
	return null;
}

// ---------------------------------------------------------------------------
// JSON-RPC plumbing

function rpc(router, msg) {
	const base = { jsonrpc: '2.0', id: msg.id ?? null };
	if (msg.method !== 'call' || !Array.isArray(msg.params)) {
		return { ...base, error: { code: -32600, message: 'Invalid request' } };
	}
	const [session, objectName, method, args = {}] = msg.params;

	if (objectName === 'session' && method === 'login') {
		if (args.username !== USERNAME || args.password !== PASSWORD) return { ...base, result: [6] };
		const sid = hex(16);
		router.state.sessions.add(sid);
		return {
			...base,
			result: [0, { ubus_rpc_session: sid, timeout: args.timeout ?? 300, expires: args.timeout ?? 300, acls: {}, data: { username: args.username } }]
		};
	}
	if (!router.state.sessions.has(session)) {
		return { ...base, error: { code: -32002, message: 'Access denied' } };
	}
	let result;
	try {
		result = handle(router, objectName, method, args);
	} catch (err) {
		console.error(`[${router.name}] ${objectName}.${method} threw`, err);
		return { ...base, result: [9] };
	}
	if (!result) {
		console.warn(`[${router.name}] unhandled ubus call ${objectName}.${method}`, JSON.stringify(args));
		return { ...base, error: { code: -32000, message: 'Object not found' } };
	}
	return { ...base, result };
}

for (const router of ROUTERS) {
	router.state = {
		sessions: new Set(),
		uci: structuredClone(router.uci),
		wgPublicKeys: {}
	};
	const server = http.createServer((req, res) => {
		if (req.method !== 'POST' || req.url !== '/ubus') {
			res.writeHead(404).end('mock ubus: POST /ubus only');
			return;
		}
		let body = '';
		req.on('data', (chunk) => (body += chunk));
		req.on('end', () => {
			let payload;
			try {
				payload = JSON.parse(body);
			} catch {
				res.writeHead(200, { 'Content-Type': 'application/json' });
				res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }));
				return;
			}
			const response = Array.isArray(payload) ? payload.map((m) => rpc(router, m)) : rpc(router, payload);
			res.writeHead(200, { 'Content-Type': 'application/json' });
			res.end(JSON.stringify(response));
		});
	});
	server.listen(router.port, '127.0.0.1', () => {
		console.log(`mock router "${router.name}" listening on http://127.0.0.1:${router.port}/ubus`);
	});
}
