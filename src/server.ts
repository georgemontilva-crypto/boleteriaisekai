import { buildApp } from './app.ts';
import { makeDeps } from './deps.ts';

const d = makeDeps(), app = await buildApp(d, { logger: true });
await app.listen({ port: d.cfg.PORT, host: '0.0.0.0' });
for (const s of ['SIGTERM', 'SIGINT'] as const) process.once(s, async () => { await app.close(); await d.db.pool.end(); process.exit(0); });
