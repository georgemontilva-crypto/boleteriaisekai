/**
 * Medición de carga por HTTP real contra PostgreSQL real: npm run load
 * El generador de carga corre en otro proceso, pero en el mismo equipo: úsalo para comparar versiones,
 * no como garantía de lo que aguantará producción (eso se mide en la Fase 7, en el servidor definitivo).
 */
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { ORIGIN, SATURDAY, saleOf, world } from './harness.ts';

if (process.argv[2]) {
  const { default: autocannon } = await import('autocannon'), { readFileSync } = await import('node:fs');
  const r = await autocannon(JSON.parse(readFileSync(process.argv[2], 'utf8')));
  console.log(JSON.stringify({ rps: r.requests.average, p50: r.latency.p50, p97_5: r.latency.p97_5, p99: r.latency.p99, ok: r['2xx'], bad: r.non2xx, errors: r.errors }));
  process.exit(0);
}
const w = await world(), t = await w.open(), s = await w.shop('Carga'), ana = await w.user('gremio', [s.id]);
await w.batch(t.general_2!, 20_000);
const sold = []; for (let i = 0; i < 300; i++) sold.push(w.must(await ana.post('/sales', saleOf(t.general_2!), { 'idempotency-key': randomUUID() })));
w.clock.now = new Date(SATURDAY); await w.owner.query(`UPDATE users SET totp_last_step = 0`);
await w.owner.query(`UPDATE sessions SET last_seen_at = $1, expires_at = $1::timestamptz + interval '12 hours', mfa_at = $1`, [w.clock.now]);
const dani = await w.user('staff', [], [{ day: '2027-08-14', gate: 'P1' }]);
await w.app.listen({ port: 0, host: '127.0.0.1' });
const url = `http://127.0.0.1:${(w.app.server.address() as { port: number }).port}`, dir = mkdtempSync(join(tmpdir(), 'carga-'));
const as = (c: typeof ana) => ({ origin: ORIGIN, cookie: c.cookie, 'x-csrf-token': c.csrf, 'content-type': 'application/json' });
const run = async (name: string, connections: number, requests: object[], extra: object = { duration: 8 }) => {
  const f = join(dir, randomUUID() + '.json'); writeFileSync(f, JSON.stringify({ url, connections, requests, ...extra }));
  const r = JSON.parse((await promisify(execFile)(process.execPath, ['--import', 'tsx', import.meta.filename, f])).stdout);
  console.log(name.padEnd(34), `${String(connections).padStart(4)} a la vez`, r);
};
const post = (path: string, c: typeof ana, body: object, h = {}) => ({ method: 'POST', path: '/api/v1' + path, headers: { ...as(c), ...h }, body: JSON.stringify(body) });
await run('Estado del evento (público)', 200, [{ method: 'GET', path: '/api/v1/events/current' }]);
await run('Leer un QR en la puerta', 40, sold.map((x) => post('/check-in/scan', dani, { code: x.entries[0].qr })));
await run('Leer un QR en la puerta', 200, sold.map((x) => post('/check-in/scan', dani, { code: x.entries[0].qr })));
// Cada conexión recibe ventas distintas: autocannon reparte la lista completa por conexión, así que se lanza una tanda por proceso
const N = 40, before = Date.now(); let done = 0;
await Promise.all(Array.from({ length: N }, async () => { for (let i = 0; i < 25; i++) { const r = await fetch(url + '/api/v1/sales', { method: 'POST', headers: { ...as(ana), 'idempotency-key': randomUUID() }, body: JSON.stringify(saleOf(t.general_2!)) }); if (r.status === 201) done++; await r.arrayBuffer(); } }));
console.log('Vender un boleto'.padEnd(34), `${String(N).padStart(4)} a la vez`, { confirmadas: done, de: N * 25, porSegundo: Math.round(done / ((Date.now() - before) / 1000)) });
await w.close();
