import { createPublicKey, randomBytes, verify } from 'node:crypto';
import { createServer } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { applyStands, fetchStands, publicKey, signedHeaders, syncStands, type Stand } from '../src/stands.ts';
import { saleOf, key, world, type World } from './harness.ts';

let w: World, n = 0, t: Record<string, string>;
beforeAll(async () => { w = await world(); t = await w.open(); await w.batch(t.general_2!, 50); });
afterAll(() => w.close());
beforeEach(() => w.up());
type Paid = Extract<Stand, { paid: true }>;
const stand = (o: Partial<Paid> = {}): Paid => { const id = ++n; return { id, paid: true, stand: 'G-' + id, plan: 'gremio', business: 'Negocio ' + id, contact: 'Persona ' + id, email: `tienda${id}@test.co`, ...o }; };
const apply = (...s: Stand[]) => w.db.tx('none', (x) => applyStands(x, w.d, s));
const list = async () => w.must(await w.root.get('/stands')).stands as any[];
const find = async (s: { id: number }) => { const id = (await w.owner.query('SELECT id FROM stand_requests WHERE source_id = $1', [s.id])).rows[0]?.id; return (await list()).find((x) => x.id === id); };
const approve = async (s: Paid) => w.root.post(`/stands/${(await find(s)).id}/approve`, { plan: s.plan, email: s.email });
const shopOf = async (name: string) => (w.must(await w.root.get('/shops')) as any[]).find((x) => x.name === name);

describe('Acceso de un stand pagado', () => {
  it('la web solo deja una solicitud: sin aprobación no hay tienda, cuenta ni correo', async () => {
    const s = stand(); await apply(s); await apply(s);
    expect(await find(s)).toMatchObject({ state: 'pending', review: true, quota: 240 }); expect(await shopOf(s.business)).toBeUndefined();
    expect((await w.owner.query('SELECT 1 FROM users WHERE email = $1', [s.email])).rowCount).toBe(0); expect((await w.owner.query('SELECT 1 FROM notifications WHERE recipient = $1', [s.email])).rowCount).toBe(0);
    expect(w.must(await w.root.get('/reports/summary')).standsToReview).toBe(1);
  });
  it('al aprobar crea la tienda con las condiciones de su plan, y la persona entra y vende', async () => {
    const s = stand({ plan: 'gran_gremio' }); await apply(s); const r = w.must(await approve(s));
    expect(await shopOf(s.business)).toMatchObject({ category: 'gran_gremio', canSell: true, canGrantXp: true, ticketQuota: 539, commissionUsd: 1 });
    const c = new w.Client(); await c.accept(r.inviteUrl); w.must(await c.post('/sales', saleOf(t.general_2!), key()));
    expect((await c.get('/stands')).status).toBe(403); expect((await approve(s)).body.error).toBe('stand_done'); expect(await find(s)).toMatchObject({ state: 'approved', joined: true, review: false });
  });
  it('un Mercader no vende boletos', async () => {
    const s = stand({ plan: 'mercader' }); await apply(s); const c = new w.Client(); await c.accept(w.must(await approve(s)).inviteUrl);
    expect(await shopOf(s.business)).toMatchObject({ canSell: false, canGrantXp: true, ticketQuota: null }); expect((await c.post('/sales', saleOf(t.general_2!), key())).status).toBe(403);
  });
  it('dos stands del mismo correo son dos tiendas y una cuenta, sin tocar su contraseña', async () => {
    const a = stand({ plan: 'mercader' }), b = stand({ email: a.email, business: a.business }); await apply(a, b); const c = new w.Client(); await c.accept(w.must(await approve(a)).inviteUrl);
    await w.up(); expect(w.must(await approve(b)).inviteUrl).toBeNull(); expect(await shopOf(`${a.business} (${b.stand})`)).toBeTruthy();
    const u = (w.must(await w.root.get('/users')) as any[]).find((x) => x.email === a.email); expect(u).toMatchObject({ roles: ['gremio'], status: 'active' }); expect(u.shops).toHaveLength(2);
  });
  it('se aprueba lo que se vio: si la web lo cambió, se rechaza', async () => {
    const s = stand(); await apply(s); const x = await find(s); await apply({ ...s, email: 'intruso@test.co' });
    expect((await w.root.post(`/stands/${x.id}/approve`, { plan: s.plan, email: s.email })).body.error).toBe('stand_changed');
  });
  it('no convierte en tienda a alguien del equipo ni a un administrador', async () => {
    const staff = await w.user('staff'), a = stand({ email: 'jorge@test.co' }), b = stand({ email: staff.email }); await apply(a, b); await w.up();
    for (const s of [a, b]) { expect((await approve(s)).body.error).toBe('email_in_use'); expect(await shopOf(s.business)).toBeUndefined(); }
  });
  it('sin correo válido no se puede aprobar; descartado no vuelve a aparecer hasta recuperarlo', async () => {
    const s = stand({ email: null as any }); await apply(s); const x = await find(s);
    expect((await w.root.post(`/stands/${x.id}/approve`, { plan: 'gremio', email: '' })).body.error).toBe('stand_email');
    w.must(await w.root.post(`/stands/${x.id}/dismiss`)); await apply(s); expect(await find(s)).toMatchObject({ state: 'dismissed', review: false }); w.must(await w.root.post(`/stands/${x.id}/restore`)); expect(await find(s)).toMatchObject({ state: 'pending' });
  });
  it('solo administración ve y decide, y aprobar pide el segundo factor', async () => {
    const s = stand(); await apply(s); const x = await find(s), shop = await w.shop('Otra ' + n), g = await w.user('gremio', [shop.id]);
    for (const p of ['approve', 'dismiss', 'block', 'restore']) expect((await g.post(`/stands/${x.id}/${p}`, { plan: s.plan, email: s.email })).status).toBe(403);
    w.clock.now = new Date(w.clock.now.getTime() + 11 * 60_000); expect((await approve(s)).body.error).toBe('step_up_required');
  });
});

describe('Cambios en la web después de aprobar', () => {
  const ready = async (o: Partial<Paid> = {}) => { const s = stand(o); await apply(s); await w.up(); const c = new w.Client(); await c.accept(w.must(await approve(s)).inviteUrl); return { s, c }; };
  it('anular el stand bloquea la tienda; pagarlo otra vez pide aprobación de nuevo', async () => {
    const { s, c } = await ready(); expect(await apply({ id: s.id, paid: false })).toMatchObject({ blocked: 1 });
    expect((await c.post('/sales', saleOf(t.general_2!), key())).body.error).toBe('shop_blocked'); await apply(s); expect(await find(s)).toMatchObject({ state: 'pending', review: true }); expect((await shopOf(s.business)).status).toBe('blocked');
    await w.up(); w.must(await approve(s)); expect((await shopOf(s.business)).status).toBe('active'); w.must(await c.post('/sales', saleOf(t.general_2!), key()));
  });
  it('un plan o un correo distintos no se aplican solos', async () => {
    const { s, c } = await ready(), now = { ...s, plan: 'gran_gremio' as const, email: `nuevo${s.id}@test.co` }; await apply(now);
    expect((await shopOf(s.business)).ticketQuota).toBe(240); expect(await find(s)).toMatchObject({ review: true, change: 'data', approvedEmail: s.email }); w.must(await c.post('/sales', saleOf(t.general_2!), key()));
    const x = await find(s); w.must(await w.root.post(`/stands/${x.id}/dismiss`)); await apply(now); expect((await find(s)).review).toBe(false);
    await apply({ ...now, plan: 'mercader' }); expect((await find(s)).review).toBe(true); await apply(now); await w.up(); w.must(await approve(now));
    expect(await shopOf(s.business)).toMatchObject({ ticketQuota: 539, soldCount: 1 }); expect((await c.post('/sales', saleOf(t.general_2!), key())).status).toBe(409); // la cuenta anterior ya no tiene tienda
  });
  it('una lista vacía o incompleta no bloquea a nadie', async () => { const { s } = await ready(); await apply(); await apply(stand()); expect((await shopOf(s.business)).status).toBe('active'); });
  it('muchas anulaciones juntas, o goteando, esperan al administrador', async () => {
    await w.owner.query("UPDATE stand_requests SET decided_at = decided_at - interval '2 hours' WHERE state = 'cancelled'");
    const all = []; for (let i = 0; i < 6; i++) all.push((await ready()).s); const off = (l: Paid[]) => l.map((s) => ({ id: s.id, paid: false as const }));
    expect(await apply(...off(all.slice(0, 4)))).toMatchObject({ blocked: 0, held: 4 }); expect(await apply(...off(all.slice(0, 4)))).toMatchObject({ blocked: 0, held: 0 }); for (const s of all) expect((await shopOf(s.business)).status).toBe('active');
    expect(await find(all[0]!)).toMatchObject({ review: true, change: 'cancelled' }); await w.up(); w.must(await w.root.post(`/stands/${(await find(all[0]!)).id}/block`)); expect((await shopOf(all[0]!.business)).status).toBe('blocked');
    const more = []; for (let i = 0; i < 3; i++) { const s = (await ready()).s; more.push(s); expect(await apply(...off([s]))).toMatchObject({ blocked: 1 }); } expect(await apply(...off([all[5]!]))).toMatchObject({ blocked: 0, held: 1 });
  });
});

describe('La conversación con la web', () => {
  const seed = randomBytes(32).toString('base64');
  const serve = async (reply: (q: any, s: any) => void) => { const srv = createServer(reply); await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r)); return { url: `http://127.0.0.1:${(srv.address() as any).port}/`, close: () => srv.close() }; };
  it('la pregunta va firmada y se comprueba solo con la parte pública', () => {
    const now = new Date(), h = signedHeaders(seed, now), pub = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: publicKey(seed) }, format: 'jwk' }), ok = (time: string) => verify(null, Buffer.from(`isekai-boleteria/stands/v1\n${time}`), pub, Buffer.from(h['x-boleteria-signature'], 'base64url'));
    expect(ok(h['x-boleteria-time'])).toBe(true); expect(ok(String(now.getTime() + 1))).toBe(false); expect(publicKey(seed)).not.toBe(seed);
  });
  it('limpia lo que recibe y rechaza lo que no cumple el formato', async () => {
    let body: any = { v: 1, stands: [{ id: 5, paid: true, stand: 'G-05', plan: 'gremio', business: '  Tienda\n\u202E rara ', contact: 'Ana', email: ' ANA@Test.co ', quota: 99999, precio: 1 }, { id: 6, paid: true, stand: 'M-01', plan: 'mercader', business: 'X', contact: 'Y', email: 'no es correo' }, { id: 7, paid: false, business: 'sobra' }] };
    const s = await serve((_q, r) => r.end(typeof body === 'string' ? body : JSON.stringify(body))), ask = () => fetchStands(s.url, seed, new Date());
    expect(await ask()).toEqual([{ id: 5, paid: true, stand: 'G-05', plan: 'gremio', business: 'Tienda rara', contact: 'Ana', email: 'ana@test.co' }, { id: 6, paid: true, stand: 'M-01', plan: 'mercader', business: 'X', contact: 'Y', email: null }, { id: 7, paid: false }]);
    for (const b of ['<html>', '', { v: 2, stands: [] }, { v: 1, stands: [{ id: 1, paid: true, plan: 'dios' }] }, { v: 1, stands: [{ id: 1, paid: false }, { id: 1, paid: false }] }, 'x'.repeat(1_200_000)]) { body = b; await expect(ask()).rejects.toThrow(/web/); }
    s.close();
  });
  it('no sigue redirecciones y, si la web falla, no cambia nada y lo avisa', async () => {
    const before = await list(), s = await serve((_q, r) => r.writeHead(302, { location: 'http://127.0.0.1:1/' }).end()), sync = () => syncStands(w.d, () => fetchStands(s.url, seed, w.d.now()));
    await expect(sync()).rejects.toThrow('No se pudo conectar'); s.close(); await expect(sync()).rejects.toThrow('No se pudo conectar'); expect(await list()).toEqual(before);
    expect(w.must(await w.root.get('/stands')).sync.lastError).toMatch(/conectar/); expect(w.must(await w.root.get('/reports/summary')).standsStale).toBe(true);
    await syncStands(w.d, async () => []); expect(w.must(await w.root.get('/stands')).sync.lastError).toBeNull(); expect(w.must(await w.root.get('/reports/summary')).standsStale).toBe(false);
  });
  it('la configuración exige las dos piezas y https en producción', () => {
    const base = { DATABASE_URL: 'x', APP_ORIGIN: 'https://a.co', ENC_KEYS: seed, HASH_KEY: seed };
    expect(() => loadConfig({ ...base, STANDS_URL: 'https://b.co' })).toThrow('van juntas'); expect(() => loadConfig({ ...base, NODE_ENV: 'production', ALLOW_LOCAL_STORAGE: 'true', STANDS_KEY: seed, STANDS_URL: 'http://b.co' })).toThrow('https'); expect(loadConfig({ ...base, STANDS_KEY: seed, STANDS_URL: 'https://b.co' }).STANDS_URL).toBe('https://b.co');
  });
});
