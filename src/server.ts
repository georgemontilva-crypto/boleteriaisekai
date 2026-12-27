import { buildApp } from './app.ts';
import { makeDeps } from './deps.ts';
import { waitForSchema } from './ready.ts';

const d = makeDeps();
await waitForSchema(d.db);
const app = await buildApp(d, { logger: true });
await app.listen({ port: d.cfg.PORT, host: '0.0.0.0' });
for (const s of ['SIGTERM', 'SIGINT'] as const) process.once(s, async () => { await app.close(); await d.db.pool.end(); process.exit(0); });
