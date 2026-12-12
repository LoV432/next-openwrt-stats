# Mock OpenWrt routers

Run the dashboard locally with no real hardware. `server.mjs` emulates the
ubus JSON-RPC API (`POST /ubus`) for two fake routers. `data.mjs` defines
those routers and their clients.

```sh
npm run mock:seed     # create/migrate drizzle/db/local.db and register the mock routers
npm run mock:router   # start the mock routers (Main Router :8101, Living Room AP :8102)
PBR_ENABLED=true PRESENCE_ENABLED=true npm run dev
```

- Login for every mock router: `root` / `password`.
- `mock:seed` replaces any routers already in the local DB.
- uci state (WiFi, WireGuard, PBR edits) is held in memory and resets when the mock restarts.
- Traffic and wifi clients change over time. `pixel-phone` roams between APs every 3 minutes,
  and `tablet` and `guest-phone` drop off periodically, which generates presence events.
  Presence is only collected when something calls `GET /api/presence`, either
  `node presence-cron.js` (every minute) or a manual request.
- Unknown ubus calls are logged as `unhandled ubus call ...`; add a case in `handle()`.
- Not mocked: the Device Monitor (tshark), which needs SSH on port 22 and a local `tshark`.
