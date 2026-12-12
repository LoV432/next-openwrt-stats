// Creates/migrates drizzle/db/local.db and registers the mock routers from
// data.mjs (replacing any routers already in the DB).
//
// Usage: node dev/mock-router/seed.mjs

import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { drizzle } from 'drizzle-orm/libsql';
import { migrate } from 'drizzle-orm/libsql/migrator';
import { ROUTERS, USERNAME, PASSWORD } from './data.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const dbDir = path.join(root, 'drizzle/db');
mkdirSync(dbDir, { recursive: true });

const client = createClient({ url: `file:${path.join(dbDir, 'local.db')}` });
await migrate(drizzle(client), { migrationsFolder: path.join(root, 'drizzle/migrations') });

await client.execute('DELETE FROM routers');
for (const router of ROUTERS) {
	await client.execute({
		sql: 'INSERT INTO routers (displayName, routerIP, username, password, session, lastAccessed, isPrimary) VALUES (?, ?, ?, ?, ?, 0, ?)',
		args: [router.name, `http://127.0.0.1:${router.port}`, USERNAME, PASSWORD, '', router.isPrimary ? 1 : 0]
	});
}
console.log(`Seeded ${ROUTERS.length} mock routers into drizzle/db/local.db:`);
for (const r of ROUTERS) console.log(`  ${r.isPrimary ? '*' : ' '} ${r.name} -> http://127.0.0.1:${r.port}`);
client.close();
