# Next.js OpenWrt Stats

A web dashboard for monitoring and managing all your OpenWrt APs from a single place.

## Features

### 🌐 Network Monitoring
- **Real-time Traffic Monitoring**: Live upload/download speeds with interactive charts
- **Network Interface Information**: Detailed status of all network interfaces
- **Router Information**: System stats including uptime, load average, and memory usage
- **DHCP Client Management**: View all connected devices with IP/MAC addresses and lease times

### 📡 WiFi Management
- **Access Point Control**: View and manage all WiFi APs across your network
- **WiFi Client Monitoring**: Real-time traffic stats for connected wireless clients
- **Signal Strength Monitoring**: View signal quality, noise levels, and connection details
- **Client Presence Tracking**: Monitor WiFi client connection/disconnection history with detailed event logs including:
  - **Event Detection**: Automatically detects when clients connect, disconnect, or move between APs/routers
  - **Historical Timeline**: View detailed connection history for each client
  - **Change Tracking**: Monitors when clients switch between WiFi networks, routers, or frequency bands

### 🔄 System Management
- **Update Manager**: Check for and install OpenWrt firmware updates across all routers
  - **Version Checking**: Automatically detect available firmware updates
  - **Custom Packages**: Edit and customize packages to include in the firmware build
  - **Configuration Backup**: Download backups before updating

### 🔒 VPN & Security
- **WireGuard Management**: WireGuard VPN interface and peer management
- **Policy Based Routing (PBR)**: Manage OpenWrt's PBR package through the web interface

### 🔍 Device Monitor (optional)
- **Live Packet Capture**: Watch a single client's traffic in real time, captured on the primary router and dissected with tshark
- **Readable Packet Details**: Protocol, source/destination, ports, DNS queries, TLS server names (SNI) and HTTP hosts for each packet
- **Safe by Default**: Captures stop on their own after a time and packet limit, and when the monitor window is closed


## Screenshots

### Main Dashboard
![Main Page](preview/Main%20Page.png)

### Router Management
![Routers Manager](preview/Routers%20Manager.png)

### Clients
![Clients](preview/Clients.png)

### WiFi Management
![Wifi Details](preview/Wifi%20Details.png)

### Client Presence Tracking

| | |
|---|---|
| ![Presence 1](preview/Presence%201.png) | ![Presence 2](preview/Presence%202.png) |

### Policy Based Routing
![PBR 2](preview/PBR%202.png)

### WireGuard VPN
![Wireguard](preview/Wireguard.png)

### System Logs
![Logs](preview/Logs.png)

### Update Manager
![Update Manager](preview/Update%20Manager.png)

## Quick Start (Docker Compose)

1. **Create Docker Compose configuration**
   ```yaml
   # docker-compose.yaml
   services:
     openwrtstats:
       image: lov432/openwrt-stats:latest
       # image: lov432/openwrt-stats:latest-tshark # Use this if you have MONITOR_ENABLED=true
       container_name: openwrtstats
       volumes:
         - ./db/:/app/drizzle/db/
       environment:
         - MAX_TRAFFIC=100 # Maximum traffic threshold for charts (in Mbps)
         - PBR_ENABLED=false # Enable Policy Based Routing UI (requires OpenWrt pbr package)
         - PRESENCE_ENABLED=false # Enable WiFi client presence tracking and history
         - MONITOR_ENABLED=false # Enable per-device live traffic capture (requires the -tshark image, see Device Monitor below)
         # - MONITOR_MAX_SECONDS=300 # Maximum number of seconds to capture (300 or less)
         # - MONITOR_MAX_PACKETS=50000 # Maximum number of packets to capture (50k or less)
       ports:
         - 3000:3000
       restart: unless-stopped
   ```

3. **Start the application**
   ```bash
   docker-compose up -d
   ```

4. **Access the dashboard**
   Open your browser and navigate to `http://localhost:3000`

5. **Register your network devices**
    - On first launch, you'll be redirected to the registration page
    - Register your primary OpenWrt router first (main router that manages the network)
    - Add additional access points as needed - these are APs running OpenWrt, not separate networks

## Configuration

### OpenWrt RPC Configuration

**Required Setup Step**: On your primary OpenWrt router and all access points, create the following ACL file:

```bash
# Create the ACL file
vi /usr/share/rpcd/acl.d/openwrt-stats.json
```

Add this content to the file:

```json
{
        "openwrt-stats": {
                "description": "Grant UCI access to OpenwrtStats",
                "write": {
                        "ubus": {
                                "uci": [
                                        "set", "commit", "revert"
                                ],
                                "hostapd.*": ["get_clients"]
                        }
                }
        }
}
```

After creating the file, restart the rpcd service:

```bash
/etc/init.d/rpcd restart
```

### Device Monitor (tshark)

The Device Monitor (the pulse button on each client card) captures a client's packets on your **primary router** with `tcpdump`, streams them over SSH, and dissects them with `tshark` inside the container. It is off by default.

1. **Use the tshark image and enable the monitor**

   ```yaml
   image: lov432/openwrt-stats:latest-tshark
   environment:
     - MONITOR_ENABLED=true
   ```

   The regular `latest` image does not include tshark.

2. **Install tcpdump on the primary router**

   ```bash
   # OpenWrt 24.10 and older
   opkg update && opkg install tcpdump-mini
   # OpenWrt 25.x and newer
   apk update && apk add tcpdump-mini
   ```

   The full `tcpdump` package works too.

3. **Allow SSH to the primary router**

   The monitor logs in over SSH (port 22) as the same user you registered the router with. By default it uses that user's password. To use key-based login instead, paste an SSH private key when registering the router, or later under router management. Leave it empty to keep using the password.

Optional limits:

| Variable | Default | Description |
|---|---|---|
| `MONITOR_MAX_SECONDS` | `300` | Stop a capture after this many seconds (300 at most) |
| `MONITOR_MAX_PACKETS` | `50000` | Stop a capture after this many packets (50,000 at most) |
| `MONITOR_TSHARK_UID` / `MONITOR_TSHARK_GID` | `65534` | User/group tshark runs as when the container runs as root |

Notes:
- Captures run on the primary router only, so you see the client's traffic that passes through it (for example internet traffic), not traffic that stays inside an access point.
- Up to 3 captures can run at the same time. SSH traffic (port 22) is excluded from captures.
- With software flow offloading enabled on the router, long-lived connections may appear incomplete.

## License

[MIT](LICENSE)
