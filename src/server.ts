import { buildApp } from './app.ts';
import { makeDeps } from './deps.ts';
import { waitForSchema } from './ready.ts';

const d = makeDeps();
let app: Awaited<ReturnType<typeof buildApp>> | undefined;
// Desde el principio: también debe apagarse a la primera si todavía está esperando a la base
for (const s of ['SIGTERM', 'SIGINT'] as const) process.once(s, async () => { await app?.close(); if (app) await d.db.pool.end(); process.exit(0); });
await waitForSchema(d.db);
app = await buildApp(d, { logger: true });
await app.listen({ port: d.cfg.PORT, host: '0.0.0.0' });
