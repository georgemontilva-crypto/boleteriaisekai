import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { makeCrypto, totpAt, verifyTotp } from '../src/crypto.ts';
import { deliver } from '../src/notify.ts';
import { makeStorage } from '../src/storage.ts';
import { ORIGIN, PASSWORD, SATURDAY, buyer, key, person, saleOf, world, type World } from './harness.ts';

let w: World, t: Record<string, string>, kaito: any, nebula: any, ana: any, leo: any, dani: any, rafa: any, saleA: any;
beforeAll(async () => {
  w = await world(); t = await w.open();
  kaito = await w.shop('Kaito Store'); nebula = await w.shop('Nébula Manga');
  const sponsor = await w.shop('Energía Nova', { category: 'patrocinador', canSell: false });
  ana = await w.user('gremio', [kaito.id]); leo = await w.user('gremio', [nebula.id]); dani = await w.user('staff', [], [{ day: '2027-08-14', gate: 'P1' }]); rafa = await w.user('patrocinador', [sponsor.id]);
  await w.batch(t.general_2!, 50); await w.batch(t.general_1!, 5);
  saleA = w.must(await ana.post('/sales', saleOf(t.general_2!), key()));
});
afterAll(() => w.close());

describe('Permisos', () => {
  it('caso 4: quien no tiene permiso, tienda autorizada o ventana abierta no vende', async () => {
    for (const u of [dani, rafa]) expect((await u.post('/sales', saleOf(t.general_2!), key())).status).toBe(403);
    await w.root.patch('/shops/' + nebula.id, { canSell: false });
    expect((await leo.post('/sales', saleOf(t.general_2!), key())).body.error).toBe('shop_function_off');
    await w.root.patch('/shops/' + nebula.id, { canSell: true, status: 'blocked' });
    expect((await leo.post('/sales', saleOf(t.general_2!), key())).body.error).toBe('shop_blocked');
    await w.root.patch('/shops/' + nebula.id, { status: 'active' });
    w.must(await w.root.post('/schedule/sales/suspend'));
    expect((await ana.post('/sales', saleOf(t.general_2!), key())).body.error).toBe('module_suspended');
    await w.up(); w.must(await w.root.put('/schedule/sales', { opensAt: '2027-03-01T14:00:00Z', closesAt: '2027-08-15T18:00:00Z', suspended: false }));
  });
  it('caso 17: una tienda no ve ni opera los datos de otra', async () => {
    expect((await leo.get('/sales/' + saleA.id)).status).toBe(404);
    expect((await leo.get('/sales')).body).toEqual({ items: [], total: 0 });
    expect((await leo.get('/sales?shopId=' + kaito.id)).body.total).toBe(0);
    expect((await leo.get('/sales/summary?shopId=' + kaito.id)).status).toBe(403);
    expect((await leo.post('/sales', saleOf(t.general_2!, { shopId: kaito.id }), key())).status).toBe(403);
    expect((await ana.get('/sales/' + saleA.id)).body.entries[0].attendee.document).toMatch(/^V-•••••\d{3}$/);
  });
  it('caso 18: nadie sin permiso cambia fechas', async () => {
    for (const u of [ana, dani, rafa]) expect((await u.put('/schedule/sales', { opensAt: '2020-01-01T00:00:00Z', closesAt: '2030-01-01T00:00:00Z', suspended: false })).status).toBe(403);
  });
  it('matriz completa: cada ruta rechaza a quien no corresponde', async () => {
    // Recorre la especificación real, así que una ruta nueva entra sola en esta prueba
    const paths = (await w.root.get('/openapi.json')).body.paths as Record<string, Record<string, unknown>>;
    const open = new Set(['POST /auth/login', 'POST /auth/logout', 'POST /auth/invite/accept', 'POST /auth/participant/request-code', 'POST /auth/participant/verify', 'POST /auth/participant/link', 'GET /events/current', 'GET /ranks', 'GET /auth/session', 'GET /ticket-art/{id}', 'GET /public/catalog', 'POST /public/orders', 'POST /public/orders/status']);
    const shop = ['GET /sales/options', 'POST /receipts', 'POST /sales', 'GET /sales', 'GET /sales/{id}', 'GET /sales/{id}/receipt', 'GET /sales/{id}/ticket.pdf', 'GET /sales/summary'], xp = ['POST /level-pass/lookup', 'POST /experience/award', 'GET /experience', 'GET /missions', 'POST /missions/propose'];
    const own = ['GET /auth/me', 'POST /auth/step-up', 'POST /auth/totp/enroll', 'POST /auth/totp/confirm'], allowed = { gremio: new Set([...own, ...shop, ...xp]), patrocinador: new Set([...own, ...xp]), staff: new Set([...own, 'POST /check-in/scan', 'POST /check-in/confirm', 'GET /check-in/history']) };
    const anon = new w.Client(); let n = 0;
    for (const [p, ms] of Object.entries(paths)) for (const m of Object.keys(ms)) {
      const id = `${m.toUpperCase()} ${p.replace('/api/v1', '')}`, url = p.replace('/api/v1', '').replace('{id}', saleA.id).replace('{module}', 'sales').replace('{key}', 'x1').replace('{name}', 'xp.csv'), body = m === 'get' ? undefined : {};
      if (open.has(id)) continue;
      n++;
      expect((await anon.req(m.toUpperCase(), url, body)).status, 'anónimo ' + id).toBe(401);
      for (const [role, u] of [['gremio', ana], ['patrocinador', rafa], ['staff', dani]] as const) {
        const s = (await u.req(m.toUpperCase(), url, body)).status;
        if (allowed[role].has(id)) expect(s, `${role} ${id}`).not.toBe(403); else expect(s, `${role} ${id}`).toBe(403);
      }
    }
    expect(n).toBeGreaterThan(55);
  });
  it('nadie se da permisos que no tiene ni toca a un super administrador', async () => {
    await w.up(); const boss = await w.user('gremio', [kaito.id]);
    await w.up(); w.must(await w.root.put(`/users/${boss.id}/access`, { role: 'gremio', shopIds: [kaito.id], permissions: [{ key: 'users.manage', allowed: true }] }));
    await boss.enroll();
    const rootId = (await w.root.get('/auth/me')).body.id;
    expect((await boss.post('/users', { email: 'x@test.co', name: 'X', role: 'super_admin' })).status).toBe(403);
    expect((await boss.put(`/users/${ana.id}/access`, { role: 'gremio', shopIds: [], permissions: [{ key: 'audit.read', allowed: true }] })).status).toBe(403);
    expect((await boss.put(`/users/${boss.id}/access`, { role: 'super_admin', shopIds: [] })).body.error).toBe('self');
    expect((await boss.patch('/users/' + rootId, { status: 'blocked' })).status).toBe(403);
    expect((await boss.post(`/users/${rootId}/invite`)).status).toBe(403);
  });
  it('quitar un permiso o bloquear a alguien surte efecto al instante', async () => {
    const x = await w.user('gremio', [kaito.id]);
    expect((await x.get('/sales')).status).toBe(200);
    await w.up(); w.must(await w.root.put(`/users/${x.id}/access`, { role: 'gremio', shopIds: [kaito.id], permissions: [{ key: 'sales.read', allowed: false }] }));
    expect((await x.get('/sales')).status).toBe(403);
    w.must(await w.root.patch('/users/' + x.id, { status: 'blocked' }));
    expect((await x.get('/auth/me')).status).toBe(401);
  });
});

describe('Caso 15: manipulación desde el navegador', () => {
  it('ignora o rechaza precio, estado, XP y propietario enviados por el cliente', async () => {
    const r = await ana.post('/sales', { ...saleOf(t.general_2!), priceUsd: 0.01, amountUsd: 0.01, status: 'verified', sellerId: leo.id, qr: 'IW1.mio' }, key());
    expect(r.body).toMatchObject({ priceUsd: 25, payment: { amountUsd: 25, status: 'reported' } }); expect(r.body.entries[0].qr).not.toContain('mio');
    expect((await ana.post('/sales', saleOf(t.general_1!, { day: '2027-08-20' }), key())).body.error).toBe('day_required');
    expect((await ana.post('/sales', saleOf(t.general_2!, { acceptsPrivacy: false }), key())).status).toBe(400);
  });
  it('la inyección SQL llega como texto y no como código', async () => {
    const evil = "'; DROP TABLE sales; --";
    const r = await ana.post('/sales', saleOf(t.general_2!, { buyer: buyer({ firstName: evil }) }), key());
    expect(r.body.buyer.name).toContain('DROP TABLE');
    expect((await w.root.get('/sales?q=' + encodeURIComponent(evil))).body.total).toBe(1);
    expect((await w.root.get('/sales?q=%25')).body.total).toBe(0); // el comodín no se interpreta
  });
  it('rechaza peticiones de otro origen o sin el sello de la sesión (CSRF)', async () => {
    expect((await ana.post('/sales', saleOf(t.general_2!), { ...key(), origin: 'https://malo.example' })).body.error).toBe('bad_origin');
    expect((await ana.post('/sales', saleOf(t.general_2!), { ...key(), 'x-csrf-token': 'otro' })).body.error).toBe('bad_csrf');
  });
  it('la cookie es HttpOnly, Secure y SameSite, y la respuesta lleva cabeceras de protección', async () => {
    const c = new w.Client(), r = await c.post('/auth/login', { email: ana.email, password: PASSWORD }), set = String(r.raw.headers['set-cookie']);
    expect(set).toMatch(/^__Host-iw_session=/); for (const x of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/']) expect(set).toContain(x);
    expect(r.raw.headers).toMatchObject({ 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' }); expect(r.raw.headers['strict-transport-security']).toBeTruthy();
    w.must(await c.post('/auth/logout')); expect((await c.get('/auth/me')).status).toBe(401);
  });
});

describe('Acceso', () => {
  it('bloquea la cuenta tras 5 intentos, aun con la clave correcta, y responde igual si el correo no existe', async () => {
    const u = await w.user('staff'), c = new w.Client();
    const a = await c.post('/auth/login', { email: u.email, password: 'mala' }), b = await c.post('/auth/login', { email: 'nadie@test.co', password: 'mala' });
    expect([a.status, a.body]).toEqual([b.status, b.body]);
    for (let i = 0; i < 4; i++) await c.post('/auth/login', { email: u.email, password: 'mala' });
    expect((await c.post('/auth/login', { email: u.email, password: PASSWORD })).status).toBe(429);
    w.clock.now = new Date(w.clock.now.getTime() + 16 * 60_000);
    expect((await c.post('/auth/login', { email: u.email, password: PASSWORD })).status).toBe(200);
  });
  it('el administrador necesita segundo factor y un código no sirve dos veces', async () => {
    const c = new w.Client(), cred = { email: 'jorge@test.co', password: PASSWORD };
    expect((await c.post('/auth/login', cred)).body.error).toBe('totp_required');
    w.clock.now = new Date(w.clock.now.getTime() + 60_000); const totp = w.root.totp();
    expect((await c.post('/auth/login', { ...cred, totp })).status).toBe(200);
    expect((await new w.Client().post('/auth/login', { ...cred, totp })).body.error).toBe('totp_invalid');
    await w.up(); const r = w.must(await w.root.post('/users', { email: 'otro@test.co', name: 'Otro', role: 'super_admin' })), n = await new w.Client().accept(r.inviteUrl);
    expect((await n.get('/users')).body.error).toBe('mfa_enrollment_required');
    expect((await new w.Client().post('/auth/invite/accept', { token: r.inviteUrl.split('#')[1], password: PASSWORD })).body.error).toBe('invite_invalid');
  });
  it('TOTP coincide con los valores oficiales de la RFC 6238', () => {
    const k = Buffer.from('12345678901234567890');
    for (const [s, v] of [[59, '287082'], [1111111109, '081804'], [1234567890, '005924'], [20000000000, '353130']] as const) expect(totpAt(k, Math.floor(s / 30))).toBe(v);
    expect(verifyTotp(k, '287082', new Date(59_000), 1)).toBe(null);
  });
  it('comprar con la cédula de otra persona no da acceso a sus boletos', async () => {
    const victim = person('Víctima', 'Real', { email: 'victima@ejemplo.com' });
    const s = w.must(await ana.post('/sales', saleOf(t.general_2!, { buyer: victim }), key()));
    w.must(await ana.post('/sales', saleOf(t.general_2!, { buyer: { ...victim, email: 'atacante@ejemplo.com' } }), key()));
    const send: any[] = []; await deliver(w.d, async (m) => { send.push(m); }, 500);
    const url = /mi-boleto#([\w-]+)/.exec(send.find((m) => m.to === 'atacante@ejemplo.com').html)![1], c = new w.Client();
    w.must(await c.post('/auth/participant/link', { token: url }));
    const seen = (await c.get('/participant/me')).body.entries; expect(seen).toHaveLength(1); expect(seen[0].code).not.toBe(s.entries[0].code);
    // Y por correo, cada quien ve solo lo comprado con el suyo
    const v = new w.Client(), who = { email: 'victima@ejemplo.com', document: victim.document };
    await v.post('/auth/participant/request-code', who); send.length = 0; await deliver(w.d, async (m) => { send.push(m); });
    const code = /\d{6}/.exec(send[0].subject)![0];
    expect((await v.post('/auth/participant/verify', { ...who, code: code === '000000' ? '000001' : '000000' })).status).toBe(401);
    w.must(await v.post('/auth/participant/verify', { ...who, code }));
    expect((await v.get('/participant/me')).body.entries.map((e: any) => e.code)).toEqual([s.entries[0].code]);
    expect((await new w.Client().post('/auth/participant/verify', { ...who, code })).status).toBe(401);
    expect((await v.get('/sales')).status).toBe(403);
  });
  it('pedir un código responde igual exista o no el boleto', async () => {
    const c = new w.Client(), a = await c.post('/auth/participant/request-code', { email: 'nadie@x.co', document: { type: 'V', number: '99999999' } });
    expect(a.body.message).toContain('Si los datos coinciden');
  });
});

describe('La base de datos se defiende sola', () => {
  const app = (q: string, scope = 'all') => w.db.tx(scope as any, async (x) => x.run(new (w.sql`x`.constructor as any)([q], [])));
  it('los historiales no se editan ni se borran', async () => {
    for (const q of ['UPDATE audit_logs SET action = \'x\'', 'DELETE FROM audit_logs', 'TRUNCATE audit_logs']) { await expect(app(q)).rejects.toThrow(/permission denied|permiso/); await expect(w.owner.query(q)).rejects.toThrow('historial'); }
    await expect(app('DELETE FROM sales')).rejects.toThrow(/permission denied/);
    await expect(app('UPDATE sales SET price_usd = 1')).rejects.toThrow('no se edita');
    await expect(app(`UPDATE payments SET amount_usd = 1`)).rejects.toThrow('no se editan');
    await expect(app('ALTER TABLE sales DISABLE ROW LEVEL SECURITY')).rejects.toThrow(/owner/);
    await expect(app(`UPDATE role_permissions SET role_key = 'staff'`)).rejects.toThrow(/permission denied/);
  });
  it('sin una tienda declarada no se ve ninguna venta, aunque la API olvidara filtrar', async () => {
    const see = (s: any) => w.db.tx(s, async (x) => (await x.one(w.sql`SELECT count(*)::int AS n FROM sales`))!.n);
    expect(await see('none')).toBe(0); expect(await see({ shops: [nebula.id] })).toBe(0); expect(await see({ shops: [kaito.id] })).toBeGreaterThan(0);
  });
  it('un ingreso en un día no incluido es imposible incluso escribiendo en la base', async () => {
    const s = w.must(await ana.post('/sales', saleOf(t.general_1!, { day: '2027-08-15' }), key()));
    await expect(w.owner.query(`INSERT INTO check_ins (entitlement_id, event_day_id, staff_id, session_id, gate, created_at) SELECT $1, (SELECT id FROM event_days WHERE day = '2027-08-14'), $2, (SELECT id FROM sessions LIMIT 1), 'x', now()`, [s.entries[0].id, dani.id])).rejects.toThrow(/foreign key/);
  });
  it('quien robe la base no obtiene QR, cédulas, teléfonos ni sesiones', async () => {
    const p = person('Secreta', 'Persona', { email: 's@ejemplo.com', phone: '0416-7778899' }), s = w.must(await ana.post('/sales', saleOf(t.general_2!, { buyer: p }), key())); let dump = '';
    for (const { tablename: x } of (await w.owner.query(`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`)).rows) for (const r of (await w.owner.query(`SELECT * FROM ${x}`)).rows) dump += JSON.stringify(r, (_k, v) => v?.type === 'Buffer' ? Buffer.from(v.data).toString('latin1') : v);
    for (const secret of [s.entries[0].qr.slice(4), p.document.number, '7778899', ana.cookie.split('=')[1], PASSWORD]) expect(dump.includes(secret), secret).toBe(false);
  });
});

describe('Piezas', () => {
  it('el cifrado detecta alteraciones y permite rotar la clave', () => {
    const k = () => randomBytes(32), a = k(), b = k(), HASH_KEY = k().toString('base64'), old = makeCrypto({ ENC_KEYS: [{ id: 1, key: a }], HASH_KEY }), now = makeCrypto({ ENC_KEYS: [{ id: 2, key: b }, { id: 1, key: a }], HASH_KEY });
    const x = old.encrypt('hola'); expect(now.decrypt(x)).toBe('hola'); expect(now.encrypt('hola')[0]).toBe(2);
    x[x.length - 1]! ^= 1; expect(() => old.decrypt(x)).toThrow();
  });
  it('la configuración insegura no arranca', () => {
    const ok = { NODE_ENV: 'production', DATABASE_URL: 'x', APP_ORIGIN: 'https://a.co', ENC_KEYS: '1:' + randomBytes(32).toString('base64'), HASH_KEY: randomBytes(32).toString('base64'), STORAGE_DRIVER: 's3', S3_ENDPOINT: 'https://x.co', S3_BUCKET: 'b', S3_ACCESS_KEY_ID: 'a', S3_SECRET_ACCESS_KEY: 's' };
    expect(() => loadConfig(ok)).not.toThrow(); expect(loadConfig({ ...ok, ENC_KEYS: ok.HASH_KEY.slice(0, 43) }).ENC_KEYS).toMatchObject([{ id: 1 }]); expect(() => loadConfig({ ...ok, ENC_KEYS: `${ok.ENC_KEYS},${ok.ENC_KEYS}` })).toThrow();
    for (const bad of [{ APP_ORIGIN: 'http://a.co' }, { HASH_KEY: 'corta' }, { ENC_KEYS: '1:corta' }, { S3_BUCKET: undefined }, { STORAGE_DRIVER: 'local' }, { APP_ORIGIN: 'https://a.co/' }]) expect(() => loadConfig({ ...ok, ...bad })).toThrow('Configuración inválida');
  });
  it('guarda y recupera cifrado en un almacén compatible con S3', async () => {
    const files = new Map<string, Buffer>(), srv = createServer((q, s) => { const c: Buffer[] = []; q.on('data', (x) => c.push(x)); q.on('end', () => { const p = q.url!.split('?')[0]!; if (!q.headers.authorization?.startsWith('AWS4-HMAC-SHA256')) return s.writeHead(403).end(); if (q.method === 'PUT') { files.set(p, Buffer.concat(c)); return s.writeHead(200).end(); } s.writeHead(200).end(files.get(p)); }); });
    await new Promise<void>((r) => srv.listen(0, r));
    const cfg = { ...w.d.cfg, STORAGE_DRIVER: 's3' as const, S3_PATH_STYLE: true, S3_ENDPOINT: `http://127.0.0.1:${(srv.address() as any).port}`, S3_BUCKET: 'b', S3_ACCESS_KEY_ID: 'a', S3_SECRET_ACCESS_KEY: 's' }, st = makeStorage(cfg, w.d.crypto);
    await st.put('receipts/1', Buffer.from('foto')); expect((await st.get('receipts/1')).toString()).toBe('foto'); expect([...files.values()][0]!.includes('foto')).toBe(false);
    srv.close();
  });
  it('un correo que falla se reintenta más tarde y no se pierde', async () => {
    w.must(await ana.post('/sales', saleOf(t.general_2!), key())); let n = 0;
    await deliver(w.d, async () => { throw new Error('caído'); }, 500); await deliver(w.d, async () => { n++; }, 500); expect(n).toBe(0);
    w.clock.now = new Date(w.clock.now.getTime() + 31_000); await deliver(w.d, async () => { n++; }, 500); expect(n).toBeGreaterThan(0);
  });
  it('el límite de quien opera es por sesión: un teléfono desbocado no detiene a los demás del mismo wifi', async () => {
    const x = await world({ rateLimit: true }), a = await x.user('staff'), b = await x.user('staff'); let last: any;
    for (let i = 0; i < 21; i++) last = await a.post('/auth/step-up', { totp: '000000' });
    const other = await b.post('/auth/step-up', { totp: '000000' }); await x.close();
    expect(last.status).toBe(429); expect(other.status).not.toBe(429);
  });
  it('las rutas de acceso limitan los intentos por conexión', async () => {
    const x = await world({ rateLimit: true }), c = new x.Client(); let last: any;
    for (let i = 0; i < 121; i++) last = await c.post('/auth/login', { email: 'nadie@test.co', password: 'mala' });
    await x.close(); expect(last.status).toBe(429); expect(last.body.error).toBe('too_many_requests');
  });
});
void ORIGIN; void SATURDAY;
