import dns from 'node:dns';
import { createServer } from 'node:http';
import { createRailwayContext, project } from 'railway/iac';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import infra from '../.railway/railway.ts';
import { makeDb } from '../src/db.ts';
import { deliver } from '../src/notify.ts';
import { waitForSchema } from '../src/ready.ts';
import { checkStorage, firstAdmin } from '../src/setup.ts';
import { makeStorage } from '../src/storage.ts';
import { key, saleOf, world, type World } from './harness.ts';

let w: World;
beforeAll(async () => { w = await world(); });
afterAll(() => w.close());

describe('Arranque', () => {
  it('espera a que estén todas las migraciones y no arranca sin ellas', async () => {
    await waitForSchema(w.db, { timeoutMs: 1000 });
    await w.owner.query(`DELETE FROM schema_migrations WHERE name LIKE '004%'`);
    await expect(waitForSchema(w.db, { timeoutMs: 60, everyMs: 20 })).rejects.toThrow('004_boleto_digital.sql');
    const late = waitForSchema(w.db, { timeoutMs: 5000, everyMs: 30 }); setTimeout(() => w.owner.query(`INSERT INTO schema_migrations (name) VALUES ('004_boleto_digital.sql')`), 120); await late;
    const down = makeDb('postgres://nadie:x@127.0.0.1:1/x'); await expect(waitForSchema(down, { timeoutMs: 60, everyMs: 20 })).rejects.toThrow('no responde'); await down.pool.end();
  });
  it('vuelve a invitar al primer administrador solo si nunca entró', async () => {
    const run = (mail: string) => w.db.tx('none', (t) => firstAdmin(t, w.d, mail, 'Jorge'));
    expect(await run('jorge@test.co')).toBeNull(); // el del entorno de pruebas ya tiene su cuenta
    await w.owner.query(`UPDATE users SET status = 'invited' WHERE email = 'jorge@test.co'`);
    const a = await run('jorge@test.co'), b = await run(' JORGE@test.co '); expect(a).toMatch(/\/invitacion#/); expect(b).not.toBe(a);
    expect((await new w.Client().post('/auth/invite/accept', { token: a!.split('#')[1], password: 'otra clave larga más' })).body.error).toBe('invite_invalid');
    await expect(run('otro@test.co')).rejects.toThrow('otro correo');
    await w.owner.query(`UPDATE users SET status = 'active' WHERE email = 'jorge@test.co'`);
  });
  it('salud no depende de la base; disponibilidad, sí', async () => {
    const c = new w.Client(); expect((await c.get('/health')).body).toEqual({ ok: true }); expect((await c.get('/ready')).body).toEqual({ ok: true });
  });
});

describe('Registros del servidor', () => {
  it('no guardan búsquedas, cookies, claves ni correos', async () => {
    let log = ''; const { buildApp } = await import('../src/app.ts'), app = await buildApp(w.d, { rateLimit: false, logger: { stream: { write: (s) => { log += s; } } } }), h = { origin: w.d.cfg.APP_ORIGIN, cookie: w.root.cookie, 'x-csrf-token': w.root.csrf };
    await app.inject({ url: '/api/v1/sales?q=12345678', headers: h }); await app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: h, payload: { email: 'persona@secreta.co', password: 'clave-secreta' } }); await app.close();
    expect(log).toContain('/api/v1/sales'); for (const x of ['12345678', 'persona@secreta', 'clave-secreta', w.root.cookie.split('=')[1]!, w.root.csrf]) expect(log, x).not.toContain(x);
  });
});

describe('Detrás de Railway', () => {
  it('toma la IP de la cabecera del proxy y nunca de X-Forwarded-For', async () => {
    const seen = async (headers: Record<string, string>) => { await new w.Client().post('/auth/login', { email: 'jorge@test.co', password: 'mala clave' }, headers); return (await w.owner.query(`SELECT host(ip::inet) AS ip FROM audit_logs WHERE action = 'login.failed' ORDER BY id DESC LIMIT 1`)).rows[0].ip; };
    expect(await seen({ 'x-real-ip': '203.0.113.7' })).toBe('127.0.0.1'); // sin configurar, no se cree a nadie
    let log = ''; const { buildApp } = await import('../src/app.ts'), app = await buildApp({ ...w.d, cfg: { ...w.d.cfg, CLIENT_IP_HEADER: 'x-real-ip' } }, { rateLimit: false, logger: { stream: { write: (s) => { log += s; } } } });
    const via = async (headers: Record<string, string>) => { await app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: { origin: w.d.cfg.APP_ORIGIN, ...headers }, payload: { email: 'jorge@test.co', password: 'mala clave' } }); return (await w.owner.query(`SELECT host(ip::inet) AS ip FROM audit_logs WHERE action = 'login.failed' ORDER BY id DESC LIMIT 1`)).rows[0].ip; };
    expect(await via({ 'x-real-ip': '203.0.113.7', 'x-forwarded-for': '9.9.9.9, 8.8.8.8' })).toBe('203.0.113.7'); expect(log).toContain('"ip":"203.0.113.7"'); expect(log).not.toContain('9.9.9.9'); expect(await via({ 'x-forwarded-for': '9.9.9.9' })).toBe('127.0.0.1'); expect(await via({ 'x-real-ip': 'no-es-una-ip' })).toBe('127.0.0.1');
    await app.close(); await w.owner.query('UPDATE users SET failed_logins = 0, locked_until = NULL').catch(() => {});
  });
  it('guarda en un almacén que usa subdominio, como el de Railway', async () => {
    const files = new Map<string, Buffer>(), hosts = new Set<string>();
    const srv = createServer((q, s) => { const c: Buffer[] = []; hosts.add(q.headers.host!); q.on('data', (x) => c.push(x)); q.on('end', () => { const p = q.url!.split('?')[0]!; if (q.method === 'PUT') { files.set(p, Buffer.concat(c)); return s.writeHead(200).end(); } s.writeHead(200).end(files.get(p)); }); });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r)); const port = (srv.address() as any).port;
    const spy = vi.spyOn(dns, 'lookup').mockImplementation(((_h: string, o: any, cb: any) => { cb ??= o; return o?.all ? cb(null, [{ address: '127.0.0.1', family: 4 }]) : cb(null, '127.0.0.1', 4); }) as any);
    const cfg = { ...w.d.cfg, STORAGE_DRIVER: 's3' as const, S3_PATH_STYLE: false, S3_ENDPOINT: `http://almacen.prueba:${port}`, S3_BUCKET: 'boletos-x1', S3_ACCESS_KEY_ID: 'a', S3_SECRET_ACCESS_KEY: 's' };
    await checkStorage({ ...w.d, cfg, storage: makeStorage(cfg, w.d.crypto) }); spy.mockRestore(); srv.close();
    expect([...hosts]).toEqual([`boletos-x1.almacen.prueba:${port}`]); expect([...files.keys()]).toEqual(['/sistema/prueba']);
  });
  it('la infraestructura es coherente: sin secretos escritos y con la conexión de dueño fuera de la web', async () => {
    const def = await (infra as any)(createRailwayContext({}), project), all = def.resources.flat(), at = (n: string) => all.find((x: any) => x.type === 'service' && x.name === n), text = JSON.stringify(def);
    const vars = (n: string) => at(n).variables, web = JSON.stringify(vars('web')), jobs = JSON.stringify(vars('correos'));
    expect(web).toContain('CLIENT_IP_HEADER'); for (const k of ['MIGRATION_DATABASE_URL', 'RESEND_API_KEY', 'ADMIN_EMAIL', 'STANDS_KEY']) { expect(web).not.toContain(k); expect(jobs).toContain(k); }
    for (const k of ['ENC_KEYS', 'HASH_KEY', 'DATABASE_URL', 'APP_ORIGIN', 'S3_BUCKET', 'S3_ENDPOINT']) { expect(web).toContain(k); expect(jobs).toContain(k); }
    for (const n of ['web', 'correos']) for (const [k, v] of Object.entries<any>(vars(n))) if (/KEY|PASSWORD|SECRET/.test(k)) expect(v.type, `${n}.${k}`).not.toBe('literal'); expect(text.match(/"generator"/g)).toHaveLength(4); // cada clave se genera una vez y la web la toma prestada
    expect(all.map((x: any) => x.type).sort()).toEqual(['bucket', 'database', 'service', 'service']);
  });
});

describe('Correos que fallan', () => {
  it('el panel los avisa y administración los vuelve a poner en cola', async () => {
    const t = await w.open(), s = await w.shop('Kaito'), ana = await w.user('gremio', [s.id]); await w.batch(t.general_2!, 5); w.must(await ana.post('/sales', saleOf(t.general_2!), key()));
    for (let i = 0; i < 9; i++) { await deliver(w.d, async () => { throw new Error('caído'); }, 500); w.clock.now = new Date(w.clock.now.getTime() + 30_000 * 2 ** (i + 1)); }
    const sum = async () => (await w.owner.query(`SELECT count(*) FILTER (WHERE status = 'failed')::int f FROM notifications`)).rows[0].f; expect(await sum()).toBeGreaterThan(0);
    await w.owner.query(`UPDATE sessions SET last_seen_at = $1, mfa_at = $1, expires_at = $1::timestamptz + interval '12 hours'`, [w.clock.now]);
    expect((await w.root.get('/reports/summary')).body.mailFailed).toBe(await sum()); expect((await ana.post('/notifications/retry')).status).toBe(403);
    w.must(await w.root.post('/notifications/retry')); let ok = 0; await deliver(w.d, async () => { ok++; }, 500); expect(ok).toBeGreaterThan(0); expect(await sum()).toBe(0);
  });
});
