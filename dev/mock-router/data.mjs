// Fake routers and clients served by server.mjs and inserted by seed.mjs.

export const USERNAME = 'root';
export const PASSWORD = 'password';

const radio = (band, channel, htmode, txpower) => ({
	'.type': 'wifi-device',
	type: 'mac80211',
	path: band === '2g' ? 'platform/soc/18000000.wifi' : 'platform/soc/18000000.wifi+1',
	band,
	channel: String(channel),
	htmode,
	txpower: String(txpower),
	country: 'US',
	cell_density: '0'
});

const iface = (device, ssid, extra = {}) => ({
	'.type': 'wifi-iface',
	device,
	network: 'lan',
	mode: 'ap',
	ssid,
	encryption: 'sae-mixed',
	key: 'correct-horse-battery',
	...extra
});

const PACKAGES = {
	base: '1.0',
	busybox: '1.36.1-r2',
	dnsmasq: '2.90-r4',
	dropbear: '2024.86-r1',
	firewall4: '2024.12.18~18fc0ead-r1',
	'kmod-wireguard': '6.6.104-r1',
	'luci-app-pbr': '1.1.8-r10',
	'luci-app-wireguard': '24.10',
	'luci-ssl': '25.019',
	pbr: '1.1.8-r10',
	tcpdump: '4.99.5-r1',
	'wpad-basic-mbedtls': '2024.09.15~5ace39b0-r2'
};

export const ROUTERS = [
	{
		id: 'main',
		name: 'Main Router',
		port: 8101,
		isPrimary: true,
		hostname: 'OpenWrt-Main',
		model: 'Mock Networks MX-6000',
		system: 'ARMv8 Processor rev 4',
		boardName: 'mock,mx-6000',
		target: 'mediatek/filogic',
		version: '24.10.2',
		memoryMB: 1024,
		load: 0.35,
		dhcpServer: true,
		packages: PACKAGES,
		trafficMbps: { 'br-lan': 180, eth1: 220, wan: 220, wg0: 8 },
		interfaces: [
			{ name: 'loopback', device: 'lo', proto: 'static', ipv4: [['127.0.0.1', 8]] },
			{ name: 'lan', device: 'br-lan', proto: 'static', ipv4: [['192.168.1.1', 24]] },
			{ name: 'wan', device: 'eth1', proto: 'dhcp', ipv4: [['100.72.14.203', 22]], dns: ['1.1.1.1', '9.9.9.9'], uptimeOffset: 3600 },
			{ name: 'wg0', device: 'wg0', proto: 'wireguard', ipv4: [['10.8.0.1', 24]] }
		],
		ifnames: { default_radio0: 'phy0-ap0', default_radio1: 'phy1-ap0', guest_radio0: 'phy0-ap1' },
		bssids: { default_radio0: '02:4D:41:00:00:10', default_radio1: '02:4D:41:00:00:11', guest_radio0: '02:4D:41:00:00:12' },
		uci: {
			wireless: {
				radio0: radio('2g', 6, 'HE20', 20),
				radio1: radio('5g', 36, 'HE80', 23),
				default_radio0: iface('radio0', 'HomeNet'),
				default_radio1: iface('radio1', 'HomeNet'),
				guest_radio0: iface('radio0', 'HomeNet-Guest', { network: 'guest', isolate: '1' })
			},
			dhcp: {
				lan: { '.type': 'dhcp', interface: 'lan', start: '100', limit: '150', leasetime: '12h' },
				cfg_nas: { '.type': 'host', _anonymous: true, name: 'nas', mac: ['02:11:22:33:44:01'], ip: '192.168.1.10', leasetime: 'infinite' },
				cfg_printer: { '.type': 'host', _anonymous: true, name: 'office-printer', mac: ['02:11:22:33:44:02'], ip: '192.168.1.11' }
			},
			network: {
				loopback: { '.type': 'interface', device: 'lo', proto: 'static', ipaddr: '127.0.0.1', netmask: '255.0.0.0' },
				lan: { '.type': 'interface', device: 'br-lan', proto: 'static', ipaddr: '192.168.1.1', netmask: '255.255.255.0' },
				wan: { '.type': 'interface', device: 'eth1', proto: 'dhcp' },
				wg0: { '.type': 'interface', proto: 'wireguard', private_key: 'mock-private-key-not-real=', listen_port: '51820', addresses: ['10.8.0.1/24'] },
				cfg_wg_laptop: { '.type': 'wireguard_wg0', _anonymous: true, description: 'Laptop', public_key: 'Lq3pW1n5zJ8cM2rT6vY9bE4hK7xA0dF3gS6jN9pQ2uU=', allowed_ips: ['10.8.0.2/32'], persistent_keepalive: '25', route_allowed_ips: '1' },
				cfg_wg_phone: { '.type': 'wireguard_wg0', _anonymous: true, description: 'Phone', public_key: 'Pz7mR2kV5xB8nC1wE4tY7uI0oP3aS6dF9gH2jK5lL8Q=', allowed_ips: ['10.8.0.3/32'], persistent_keepalive: '25' },
				cfg_wg_office: { '.type': 'wireguard_wg0', _anonymous: true, description: 'Office', public_key: 'Ok4nT7yU0iO3pA6sD9fG2hJ5kL8zX1cV4bN7mQ0wE3R=', allowed_ips: ['10.8.0.4/32', '10.20.0.0/24'], disabled: '1' }
			},
			pbr: {
				config: { '.type': 'pbr', enabled: '1', verbosity: '2', webui_supported_protocol: ['all', 'tcp', 'udp', 'tcp udp', 'icmp'] },
				cfg_inc: { '.type': 'include', _anonymous: true, path: '/usr/share/pbr/pbr.user.aws', enabled: '0' },
				cfg_p1: { '.type': 'policy', _anonymous: true, name: 'NAS via VPN', src_addr: '192.168.1.10', interface: 'wg0', enabled: '1' },
				cfg_p2: { '.type': 'policy', _anonymous: true, name: 'Streaming direct', dest_addr: 'netflix.com nflxvideo.net', interface: 'wan', enabled: '1' },
				cfg_p3: { '.type': 'policy', _anonymous: true, name: 'Gaming console', src_addr: '192.168.1.120', dest_port: '3074', proto: 'udp', interface: 'wan', enabled: '0' }
			},
			system: {
				system: { '.type': 'system', hostname: 'OpenWrt-Main', zonename: 'UTC', timezone: 'UTC0' }
			}
		}
	},
	{
		id: 'ap',
		name: 'Living Room AP',
		port: 8102,
		isPrimary: false,
		hostname: 'OpenWrt-LivingRoom',
		model: 'Mock Networks AX-1800',
		system: 'ARMv7 Processor rev 1',
		boardName: 'mock,ax-1800',
		target: 'mediatek/mt7622',
		version: '24.10.2',
		memoryMB: 512,
		load: 0.12,
		dhcpServer: false,
		packages: PACKAGES,
		trafficMbps: { 'br-lan': 60 },
		interfaces: [
			{ name: 'loopback', device: 'lo', proto: 'static', ipv4: [['127.0.0.1', 8]] },
			{ name: 'lan', device: 'br-lan', proto: 'static', ipv4: [['192.168.1.2', 24]], dns: ['192.168.1.1'] }
		],
		ifnames: { default_radio0: 'phy0-ap0', default_radio1: 'phy1-ap0' },
		bssids: { default_radio0: '02:4D:41:00:00:20', default_radio1: '02:4D:41:00:00:21' },
		uci: {
			wireless: {
				radio0: radio('2g', 11, 'HE20', 17),
				radio1: radio('5g', 149, 'HE80', 23),
				default_radio0: iface('radio0', 'HomeNet'),
				default_radio1: iface('radio1', 'HomeNet')
			},
			dhcp: {
				lan: { '.type': 'dhcp', interface: 'lan', ignore: '1' }
			},
			network: {
				loopback: { '.type': 'interface', device: 'lo', proto: 'static', ipaddr: '127.0.0.1', netmask: '255.0.0.0' },
				lan: { '.type': 'interface', device: 'br-lan', proto: 'static', ipaddr: '192.168.1.2', netmask: '255.255.255.0' }
			},
			system: {
				system: { '.type': 'system', hostname: 'OpenWrt-LivingRoom', zonename: 'UTC', timezone: 'UTC0' }
			}
		}
	}
];

// `wifi`: where the client is associated ({ router, ifname }); omitted = wired.
// `roams`: alternates between locations every `period` seconds.
// `flaky`: offline for `off` seconds out of every `period`.
// `staticOnly`: only appears via a static DHCP lease (not in the live lease table).
const at = (router, ifname) => ({ router, ifname });

export const CLIENTS = [
	{ mac: '02:11:22:33:44:01', hostname: 'nas', ip: '192.168.1.10' },
	{ mac: '02:11:22:33:44:02', hostname: 'office-printer', ip: '192.168.1.11', staticOnly: true },
	{ mac: '02:11:22:33:44:10', hostname: 'desktop', ip: '192.168.1.50' },
	{ mac: '02:AA:00:00:00:01', hostname: 'pixel-phone', ip: '192.168.1.101', signal: -52, mbps: 40, roams: { period: 180, at: [at('main', 'phy1-ap0'), at('ap', 'phy1-ap0')] } },
	{ mac: '02:AA:00:00:00:02', hostname: 'work-laptop', ip: '192.168.1.102', signal: -48, mbps: 120, wifi: at('main', 'phy1-ap0') },
	{ mac: '02:AA:00:00:00:03', hostname: 'living-room-tv', ip: '192.168.1.103', signal: -61, mbps: 25, wifi: at('ap', 'phy1-ap0') },
	{ mac: '02:AA:00:00:00:04', hostname: 'tablet', ip: '192.168.1.104', signal: -66, mbps: 15, wifi: at('ap', 'phy1-ap0'), flaky: { period: 300, off: 90 } },
	{ mac: '02:AA:00:00:00:05', hostname: 'smart-plug-1', ip: '192.168.1.105', signal: -72, mbps: 0.05, wifi: at('main', 'phy0-ap0') },
	{ mac: '02:AA:00:00:00:06', hostname: 'smart-plug-2', ip: '192.168.1.106', signal: -78, mbps: 0.05, wifi: at('ap', 'phy0-ap0') },
	{ mac: '02:AA:00:00:00:07', hostname: 'thermostat', ip: '192.168.1.107', signal: -69, mbps: 0.1, wifi: at('main', 'phy0-ap0') },
	{ mac: '02:AA:00:00:00:08', hostname: 'game-console', ip: '192.168.1.120', signal: -58, mbps: 60, wifi: at('ap', 'phy1-ap0') },
	{ mac: '02:BB:00:00:00:01', hostname: 'guest-phone', ip: '192.168.1.140', signal: -63, mbps: 5, wifi: at('main', 'phy0-ap1'), flaky: { period: 600, off: 240 } },
	{ mac: '02:BB:00:00:00:02', ip: '192.168.1.141', signal: -80, mbps: 0.2, wifi: at('main', 'phy0-ap1') },
	// Long names without spaces, to exercise card layout.
	{ mac: '02:AA:00:00:00:09', hostname: 'living-room-chromecast-ultra-4k', ip: '192.168.1.109', signal: -57, mbps: 30, wifi: at('ap', 'phy1-ap0') },
	{ mac: '02:11:22:33:44:11', hostname: 'DESKTOP-7QK3N2FHOMEOFFICEWORKSTATION', ip: '192.168.1.51' }
];
