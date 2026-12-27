import { randomBytes, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import sharp from 'sharp';
import { buildApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import type { Deps } from '../src/context.ts';
import { makeCrypto, totpAt } from '../src/crypto.ts';
import { makeDb, sql } from '../src/db.ts';
import { migrate } from '../src/migrate.ts';
import { firstAdmin, seedEvent } from '../src/setup.ts';
import { makeStorage } from '../src/storage.ts';

const OWNER = process.env.TEST_DATABASE_URL ?? 'postgres://isekai_owner:owner@127.0.0.1:5432/postgres';
export const ORIGIN = 'https://boletos.test';
const b32 = (s: string) => { let bits = ''; for (const c of s) bits += 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0'); return Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2))); };
export const SATURDAY = '2027-08-14T15:00:00Z', SUNDAY = '2027-08-15T15:00:00Z'; // 11:00 a. m. en Venezuela
export const PASSWORD = 'una clave larga de prueba';

export type World = Awaited<ReturnType<typeof world>>;
/** Base de datos nueva y real por archivo de pruebas, con el usuario limitado que usará producción. */
export async function world(opts: { rateLimit?: boolean; origin?: string } = {}) {
  const name = 'iw_test_' + randomBytes(5).toString('hex'), admin = new pg.Client({ connectionString: OWNER });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  const at = (u: string, user?: [string, string]) => { const x = new URL(u); x.pathname = '/' + name; if (user) [x.username, x.password] = user; return x.href; };
  const ownerUrl = at(OWNER), appUrl = at(OWNER, ['isekai_app_test', 'solo-pruebas']);
  await migrate(ownerUrl, appUrl);
  const cfg = loadConfig({ NODE_ENV: 'test', DATABASE_URL: appUrl, APP_ORIGIN: opts.origin ?? ORIGIN, ENC_KEYS: '1:' + randomBytes(32).toString('base64'), HASH_KEY: randomBytes(32).toString('base64'), STORAGE_DIR: join(tmpdir(), name) });
  const crypto = makeCrypto(cfg), clock = { now: new Date('2027-05-10T15:00:00Z') };
  const d: Deps = { cfg, crypto, db: makeDb(appUrl, 20), storage: makeStorage(cfg, crypto), now: () => new Date(clock.now) };
  const app = await buildApp(d, { rateLimit: opts.rateLimit ?? false });
  const owner = new pg.Client({ connectionString: ownerUrl });
  await owner.connect();

  class Client {
    cookie = ''; csrf = ''; secret?: Buffer;
    async req(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
      const r = await app.inject({ method: method as 'GET', url: '/api/v1' + url, headers: { origin: opts.origin ?? ORIGIN, ...(this.cookie ? { cookie: this.cookie, 'x-csrf-token': this.csrf } : {}), ...headers }, ...(body === undefined ? {} : { payload: body as object }) });
      const set = r.cookies[0];
      if (set?.value) this.cookie = `${set.name}=${set.value}`;
      const json = String(r.headers['content-type']).includes('json') ? r.json() : undefined;
      if (json?.csrf) this.csrf = json.csrf;
      return { status: r.statusCode, body: json, raw: r };
    }
    get = (u: string) => this.req('GET', u);
    post = (u: string, b: unknown = {}, h?: Record<string, string>) => this.req('POST', u, b, h);
    put = (u: string, b: unknown) => this.req('PUT', u, b);
    patch = (u: string, b: unknown) => this.req('PATCH', u, b);
    /** Renueva el segundo factor: cada código vale una vez, así que el reloj avanza un intervalo */
    async stepUp() { clock.now = new Date(clock.now.getTime() + 60_000); return this.post('/auth/step-up', { totp: totpAt(this.secret!, Math.floor(clock.now.getTime() / 30_000)) }); }
    totp() { return totpAt(this.secret!, Math.floor(clock.now.getTime() / 30_000)); }
    async accept(url: string) { const r = await this.post('/auth/invite/accept', { token: url.split('#')[1], password: PASSWORD }); if (r.status !== 200) throw new Error(JSON.stringify(r.body)); return this; }
    async enroll() {
      const r = await this.post('/auth/totp/enroll', { password: PASSWORD });
      this.secret = b32(r.body.secret);
      const c = await this.post('/auth/totp/confirm', { totp: this.totp() });
      if (c.status !== 200) throw new Error(JSON.stringify(c.body));
      return this;
    }
    async photo(color = '#335577') {
      const img = await sharp({ create: { width: 900, height: 1200, channels: 3, background: color } }).composite([{ input: randomBytes(300), raw: { width: 10, height: 10, channels: 3 } }]).jpeg().toBuffer();
      return this.upload(img);
    }
    async upload(img: Buffer, type = 'image/jpeg') {
      const b = 'x' + randomBytes(8).toString('hex');
      const payload = Buffer.concat([Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="file"; filename="c.jpg"\r\nContent-Type: ${type}\r\n\r\n`), img, Buffer.from(`\r\n--${b}--\r\n`)]);
      const r = await app.inject({ method: 'POST', url: '/api/v1/receipts', headers: { origin: opts.origin ?? ORIGIN, cookie: this.cookie, 'x-csrf-token': this.csrf, 'content-type': 'multipart/form-data; boundary=' + b }, payload });
      return { status: r.statusCode, body: r.json() };
    }
  }

  const root = new Client();
  const { ev, url } = await d.db.tx('none', async (t) => ({ ev: await seedEvent(t), url: await firstAdmin(t, d, 'jorge@test.co', 'Jorge') }));
  await root.accept(url!);
  await root.enroll();
  const must = (r: { status: number; body: any }) => { if (r.status >= 300) throw new Error(r.status + ' ' + JSON.stringify(r.body)); return r.body; };
  const up = async () => { must(await root.stepUp()); };

  /** Deja el evento listo para operar: fechas, cuentas, tasa, precios y lotes. */
  async function open() {
    await up();
    for (const [m, a, b] of [['sales', '2027-03-01T14:00:00Z', '2027-08-15T18:00:00Z'], ['check_in', '2027-08-14T11:00:00Z', '2027-08-16T00:00:00Z'], ['level_pass', '2027-08-14T12:00:00Z', '2027-08-15T22:00:00Z'], ['raffle', '2027-08-15T22:30:00Z', '2027-08-15T23:30:00Z']] as const) must(await root.put('/schedule/' + m, { opensAt: a, closesAt: b, suspended: false }));
    const base = { enabled: true, instructions: null, surchargePct: 0, minUsd: 0, needsReference: true, needsReceipt: true };
    must(await root.put('/payment-methods/pago_movil', { ...base, label: 'Pago Móvil', currency: 'VES', account: [{ label: 'Banco', value: 'Banco de prueba' }, { label: 'Teléfono', value: '0400-0000000' }] }));
    must(await root.put('/payment-methods/cashea', { ...base, label: 'Cashea', currency: 'USD', account: [], surchargePct: 8, minUsd: 25 }));
    must(await root.put('/payment-methods/efectivo', { ...base, label: 'Efectivo', currency: 'USD', account: [], needsReference: false, needsReceipt: false }));
    must(await root.post('/exchange-rates', { bsPerUsd: 400 }));
    const types = Object.fromEntries((must(await root.get('/tickets/types')) as any[]).map((x) => [x.key, x.id])) as Record<string, string>;
    must(await root.patch('/tickets/types/' + types.fan_box, { priceUsd: 79 }));
    return types;
  }
  const batch = async (ticketTypeId: string, quantity: number, name = 'Lote') => must(await root.post('/tickets/batches', { ticketTypeId, quantity, name }));
  const shop = async (name: string, o: object = {}) => must(await root.post('/shops', { name, category: 'gremio', canSell: true, canGrantXp: true, commissionUsd: 1, ...o }));
  let n = 0;
  async function user(role: string, shopIds: string[] = [], days: { day: string; gate: string }[] = []) {
    await up();
    const u = must(await root.post('/users', { email: `u${++n}@test.co`, name: `${role} ${n}`, role, shopIds }));
    if (days.length) must(await root.put(`/users/${u.id}/access`, { role, shopIds, days }));
    const c = new Client();
    await c.accept(u.inviteUrl);
    return Object.assign(c, { id: u.id as string, email: `u${n}@test.co` });
  }
  return { d, db: d.db, app, clock, owner, root, up, must, open, batch, shop, user, ev, Client, sql,
    close: async () => { await app.close(); await d.db.pool.end(); await owner.end(); await admin.query(`DROP DATABASE ${name} WITH (FORCE)`); await admin.end(); } };
}

let doc = 10_000_000;
export const person = (firstName = 'Luis', lastName = 'Fernández', extra: object = {}) => ({ firstName, lastName, document: { type: 'V', number: String(++doc) }, phone: '0414-555 0101', ...extra });
export const buyer = (extra: object = {}) => person('María', 'Fernández', { email: `maria${doc}@ejemplo.com`, ...extra });
export const saleOf = (ticketTypeId: string, o: Record<string, any> = {}) => ({ ticketTypeId, buyer: buyer(), forBuyer: true, attendees: [], payment: { method: 'efectivo' }, acceptsPrivacy: true, ...o });
export const key = () => ({ 'idempotency-key': randomUUID() });
