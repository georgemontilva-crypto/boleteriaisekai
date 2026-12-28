import { randomBytes, randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { buyer, ORIGIN, person, world, type World } from './harness.ts';

let w: World, t: Record<string, string>;
beforeAll(async () => { w = await world(); t = await w.open(); await w.batch(t.general_2!, 200); await w.batch(t.general_1!, 20); await w.batch(t.fan_box!, 10); });
afterAll(() => w.close());
beforeEach(async () => { await w.up(); });
const photo = () => sharp({ create: { width: 600, height: 900, channels: 3, background: '#345' } }).composite([{ input: randomBytes(300), raw: { width: 10, height: 10, channels: 3 } }]).jpeg().toBuffer();
let ref = 1000;
const body = (o: Record<string, any> = {}): any => ({ ticketTypeId: t.general_2, quantity: 1, buyer: buyer(), forBuyer: true, attendees: [], payment: { method: 'pago_movil', reference: 'R' + ++ref }, acceptsPrivacy: true, ...o });
async function order(o: unknown, x: { key?: string; img?: Buffer | null; origin?: string } = {}) {
  const b = 'x' + randomBytes(8).toString('hex'), img = x.img === undefined ? await photo() : x.img;
  const payload = Buffer.concat([Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="order"\r\n\r\n${typeof o === 'string' ? o : JSON.stringify(o)}\r\n`), ...(img ? [Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="file"; filename="c.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`), img, Buffer.from('\r\n')] : []), Buffer.from(`--${b}--\r\n`)]);
  const r = await w.app.inject({ method: 'POST', url: '/api/v1/public/orders', headers: { origin: x.origin ?? ORIGIN, 'idempotency-key': x.key ?? randomUUID(), 'content-type': 'multipart/form-data; boundary=' + b }, payload });
  return { status: r.statusCode, body: r.json() };
}
const one = async (q: string, v: unknown[] = []) => (await w.owner.query(q, v)).rows[0];
const find = async (code: string, status = 'pending') => (w.must(await w.root.get(`/web-orders?limit=200&status=${status}`)).items as any[]).find((x) => x.opCode === code);
const anon = () => new w.Client();
const status = async (token: string) => anon().post('/public/orders/status', { token });
const held = async () => (await one(`SELECT count(*)::int n FROM tickets WHERE status = 'held'`)).n;

describe('Catálogo público', () => {
  it('muestra precios y cuentas sin sesión, y solo métodos que se pagan a distancia', async () => {
    const c = w.must(await anon().get('/public/catalog'));
    expect(c.state).toBe('active'); expect(c.types.map((x: any) => x.name)).not.toContain('VIP 1 día'); // sin precio no aparece
    // Cashea no tiene cuenta cargada y el efectivo no se puede comprobar: ninguno se ofrece
    expect(c.methods.map((m: any) => m.key)).toEqual(['pago_movil']); expect(c.methods[0].account).toHaveLength(2);
    expect(c.types.find((x: any) => x.id === t.general_2).payments[0]).toMatchObject({ usd: 25, bs: 10000, allowed: true });
  });
  it('antes de abrir enseña los precios y la fecha, sin cuentas, y no acepta pedidos', async () => {
    w.must(await w.root.put('/schedule/sales', { opensAt: '2027-06-01T14:00:00Z', closesAt: '2027-08-15T18:00:00Z', suspended: false })); w.clock.now = new Date(w.clock.now.getTime() + 3000);
    const c = w.must(await anon().get('/public/catalog')); expect(c).toMatchObject({ state: 'scheduled', opensAt: '2027-06-01T14:00:00.000Z', methods: [] }); expect(c.types.length).toBeGreaterThan(0);
    expect((await order(body())).body.error).toBe('module_scheduled'); await w.up(); w.must(await w.root.put('/schedule/sales', { opensAt: '2027-03-01T14:00:00Z', closesAt: '2027-08-15T18:00:00Z', suspended: false }));
  });
  it('se puede pausar solo la venta en la web', async () => {
    w.must(await w.root.put('/web-sales', { paused: true })); expect((await order(body())).body.error).toBe('web_sales_paused'); expect((await anon().get('/public/catalog')).body.state).toBe('suspended');
    w.must(await w.root.put('/web-sales', { paused: false })); expect(w.must(await w.root.get('/web-sales'))).toMatchObject({ paused: false, window: 'active', methods: 1, rateMissing: false, stock: true, url: ORIGIN + '/comprar' });
  });
});

describe('Pedido', () => {
  it('aparta el boleto y no crea venta ni QR hasta que se confirma el pago', async () => {
    const b = body(), r = await order(b); expect(r.status).toBe(201);
    expect(await one('SELECT count(*)::int n FROM sales WHERE web_order_id = (SELECT id FROM web_orders WHERE op_code = $1)', [r.body.opCode])).toEqual({ n: 0 }); expect(await held()).toBe(1);
    const s = w.must(await status(r.body.token)); expect(s).toMatchObject({ status: 'pending', totalUsd: 25, totalBs: 10000 }); expect(JSON.stringify(s)).not.toContain(b.buyer.document.number); expect(JSON.stringify(s)).not.toContain('IW1.');
    const x = await find(r.body.opCode); w.must(await w.root.post(`/web-orders/${x.id}/approve`)); expect(w.must(await status(r.body.token)).status).toBe('approved'); expect(await held()).toBe(0);
    const sale = await one('SELECT s.*, p.status AS pay, p.reviewed_by, c.sha256 FROM sales s JOIN payments p ON p.sale_id = s.id JOIN payment_receipts c ON c.id = p.receipt_id WHERE s.web_order_id = $1', [x.id]); expect(sale).toMatchObject({ pay: 'verified', price_usd: 25, commission_usd: 0 });
    const mails = (await w.owner.query('SELECT kind, payload_enc FROM notifications WHERE recipient = $1 ORDER BY id', [b.buyer.email])).rows; expect(mails.map((m) => m.kind)).toEqual(['order_received', 'ticket']);
    const link = JSON.parse(w.d.crypto.decrypt(mails[1].payload_enc)).entries[0].url as string, me = anon(); w.must(await me.post('/auth/participant/link', { token: link.split('#')[1] })); expect((await me.get('/me/tickets')).status).not.toBe(401);
    expect((await w.root.get(`/sales/${sale.id}/receipt`)).raw.headers['content-type']).toBe('image/jpeg');
  });
  it('varios boletos en un pago: una venta, un comprobante y un asistente por boleto', async () => {
    const r = w.must(await order(body({ quantity: 3, attendees: [person('Luis', 'Uno'), person('Eva', 'Dos')] }))), x = await find(r.opCode); expect(x).toMatchObject({ quantity: 3, totalUsd: 75 }); expect(x.attendees).toHaveLength(3); expect(await held()).toBe(3);
    w.must(await w.root.post(`/web-orders/${x.id}/approve`)); const q = await one(`SELECT count(DISTINCT s.id)::int sales, count(DISTINCT p.receipt_id)::int photos, count(DISTINCT e.person_id)::int people, bool_and(e.seq = 1) AS ok FROM sales s JOIN payments p ON p.sale_id = s.id JOIN ticket_entitlements e ON e.sale_id = s.id WHERE s.web_order_id = $1`, [x.id]);
    expect(q).toEqual({ sales: 3, photos: 3, people: 3, ok: true }); expect((await one(`SELECT payment_receipts.id FROM payment_receipts JOIN payments p ON p.receipt_id = payment_receipts.id JOIN sales s ON s.id = p.sale_id WHERE s.web_order_id = $1 AND p.warnings <> '{}'`, [x.id]))).toBeUndefined();
  });
  it('dos Fan Box son cuatro entradas, y faltan datos si no están los cuatro', async () => {
    expect((await order(body({ ticketTypeId: t.fan_box, quantity: 2, attendees: [person()] }))).body.error).toBe('attendees');
    const r = w.must(await order(body({ ticketTypeId: t.fan_box, quantity: 2, attendees: [person('A', 'Uno'), person('B', 'Dos'), person('C', 'Tres')] }))), x = await find(r.opCode); w.must(await w.root.post(`/web-orders/${x.id}/approve`));
    expect((await one('SELECT count(*)::int n, count(DISTINCT sale_id)::int s FROM ticket_entitlements WHERE sale_id IN (SELECT id FROM sales WHERE web_order_id = $1)', [x.id]))).toEqual({ n: 4, s: 2 });
  });
  it('un boleto de un día exige el día y lo respeta', async () => {
    expect((await order(body({ ticketTypeId: t.general_1 }))).body.error).toBe('day_required'); const r = w.must(await order(body({ ticketTypeId: t.general_1, day: '2027-08-15' }))), x = await find(r.opCode); w.must(await w.root.post(`/web-orders/${x.id}/approve`));
    expect((await one('SELECT v.day::text FROM entitlement_days e JOIN event_days v ON v.id = e.event_day_id JOIN ticket_entitlements k ON k.id = e.entitlement_id JOIN sales s ON s.id = k.sale_id WHERE s.web_order_id = $1', [x.id])).day).toBe('2027-08-15');
  });
  it('rechazar libera los boletos, avisa con el motivo y no se puede deshacer ni repetir', async () => {
    const b = body({ quantity: 2, attendees: [person()] }), r = w.must(await order(b)), x = await find(r.opCode), before = await held(); expect((await w.root.post(`/web-orders/${x.id}/reject`, { reason: 'no' })).status).toBe(400);
    w.must(await w.root.post(`/web-orders/${x.id}/reject`, { reason: 'La transferencia no aparece en el banco' })); expect(await held()).toBe(before - 2); expect(w.must(await status(r.token))).toMatchObject({ status: 'rejected', reason: 'La transferencia no aparece en el banco' });
    for (const p of ['approve', 'reject']) expect((await w.root.post(`/web-orders/${x.id}/${p}`, { reason: 'otra vez no' })).body.error).toBe('order_decided'); expect((await one('SELECT count(*)::int n FROM notifications WHERE recipient = $1 AND kind = $2', [b.buyer.email, 'order_rejected'])).n).toBe(1);
  });
  it('aprobar dos veces a la vez entrega una sola vez', async () => {
    const r = w.must(await order(body())), x = await find(r.opCode), all = await Promise.all([1, 2, 3].map(() => w.root.post(`/web-orders/${x.id}/approve`))); expect(all.filter((y) => y.status === 200)).toHaveLength(1);
    expect((await one('SELECT count(*)::int n FROM sales WHERE web_order_id = $1', [x.id])).n).toBe(1);
  });
  it('reintentar por mala señal devuelve el mismo pedido; con otros datos, lo rechaza', async () => {
    const key = randomUUID(), b = body(), n = await held(), all = await Promise.all([1, 2, 3, 4].map(() => order(b, { key }))); expect(new Set(all.map((x) => x.body.opCode + x.body.token)).size).toBe(1); expect(await held()).toBe(n + 1);
    expect((await order(body(), { key })).body.error).toBe('idempotency_mismatch');
  });
  it('nunca aparta más boletos de los que hay, y ninguna tienda vende uno apartado', async () => {
    const s = w.must(await w.root.post('/tickets/types', { key: 'raro', name: 'Raro', priceUsd: 10, accessMode: 'all_days' })); await w.batch(s.id, 10);
    const all = await Promise.all(Array.from({ length: 30 }, () => order(body({ ticketTypeId: s.id })))); expect(all.filter((x) => x.status === 201)).toHaveLength(10); expect(all.filter((x) => x.body.error === 'sold_out')).toHaveLength(20);
    expect(await one(`SELECT count(*)::int n FROM tickets WHERE ticket_type_id = $1 AND status = 'held'`, [s.id])).toEqual({ n: 10 });
    const k = await w.shop('Tienda ' + ref); expect((await w.root.post('/sales', { shopId: k.id, ...body({ ticketTypeId: s.id, payment: { method: 'efectivo' } }) }, { 'idempotency-key': randomUUID() })).body.error).toBe('sold_out');
  });
});

describe('Abuso', () => {
  it('una persona no acapara: tres pedidos en revisión como mucho, aunque lleguen a la vez', async () => {
    const who = buyer() as any, all = await Promise.all(Array.from({ length: 6 }, () => order(body({ buyer: who })))); expect(all.filter((x) => x.status === 201)).toHaveLength(3); expect(all.filter((x) => x.body.error === 'too_many_pending')).toHaveLength(3);
    expect((await order(body({ buyer: buyer({ email: who.email }) }))).body.error).toBe('too_many_pending'); expect((await order(body({ quantity: 7 }))).status).toBe(400);
  });
  it('no confía en lo que manda el navegador', async () => {
    expect((await order('{mal')).body.error).toBe('order_missing'); expect((await order(body({ payment: { method: 'efectivo' } }))).body.error).toBe('payment_method'); expect((await order(body({ payment: { method: 'cashea', reference: '1' } }))).body.error).toBe('payment_method');
    expect((await order(body(), { img: null })).body.error).toBe('receipt_required'); expect((await order(body(), { img: Buffer.from('<svg onload=alert(1)>') })).body.error).toBe('file_type'); expect((await order(body({ payment: { method: 'pago_movil' } }))).body.error).toBe('reference_required');
    expect((await order(body(), { origin: 'https://otra.web' })).status).toBe(403); expect((await order({ ...body(), acceptsPrivacy: false })).status).toBe(400);
    const r = w.must(await order({ ...body(), price: 1, unit_usd: 1, status: 'approved' })); expect(w.must(await status(r.token))).toMatchObject({ status: 'pending', totalUsd: 25 });
  });
  it('un comprobante o una referencia repetidos quedan marcados', async () => {
    const img = await photo(), p = { method: 'pago_movil', reference: 'ABC777' }; w.must(await order(body({ payment: p }), { img })); const b = w.must(await order(body({ payment: { ...p, reference: 'abc777' } }), { img })); expect((await find(b.opCode)).warnings).toEqual(['reference_repeated', 'receipt_repeated']);
  });
  it('sin el enlace no hay pedido, y una tienda no ve los pedidos de la web', async () => {
    expect((await status(randomBytes(32).toString('base64url'))).status).toBe(404); const k = await w.shop('Otra ' + ref), g = await w.user('gremio', [k.id]); const x = (w.must(await w.root.get('/web-orders')).items as any[])[0];
    for (const r of [await g.get('/web-orders'), await g.get(`/web-orders/${x.id}/receipt`), await g.post(`/web-orders/${x.id}/approve`), await g.post(`/web-orders/${x.id}/reject`, { reason: 'porque quiero' }), await g.put('/web-sales', { paused: true })]) expect(r.status).toBe(403);
    expect(await w.db.tx({ shops: [k.id] }, (q) => q.rows(w.sql`SELECT 1 FROM web_orders`))).toEqual([]);
  });
  it('la base impide editar un pedido, y desde la tienda de la web no se vende a mano', async () => {
    const o = await one(`SELECT id, shop_id FROM web_orders WHERE status = 'approved' LIMIT 1`); await expect(w.db.tx('all', (q) => q.run(w.sql`UPDATE web_orders SET status = 'pending', decided_by = NULL, decided_at = NULL WHERE id = ${o.id}`))).rejects.toThrow(); await expect(w.db.tx('all', (q) => q.run(w.sql`UPDATE web_orders SET unit_usd = 1 WHERE status = 'pending'`))).rejects.toThrow();
    expect((await w.root.patch('/shops/' + o.shop_id, { canSell: true })).body.error).toBe('web_shop'); expect((await w.root.post('/sales', { shopId: o.shop_id, ...body({ payment: { method: 'efectivo' } }) }, { 'idempotency-key': randomUUID() })).status).toBe(403);
  });
});

describe('Cambio de dirección', () => {
  it('una página de la dirección vieja lleva a la nueva; la API y los archivos no se mueven, y no sirve para mandar a otra web', async () => {
    const app = await buildApp({ ...w.d, cfg: { ...w.d.cfg, OLD_HOSTS: ['vieja.test'] } }, { rateLimit: false }), go = (url: string, host = 'vieja.test') => app.inject({ url, headers: { host } });
    expect((await go('/comprar?x=1')).headers.location).toBe(ORIGIN + '/comprar?x=1'); expect((await go('//malo.test/x')).headers.location ?? ORIGIN + '/').toMatch(new RegExp('^' + ORIGIN + '/')); expect((await go('//malo/x')).headers.location).toMatch(new RegExp('^' + ORIGIN + '/'));
    for (const r of [await go('/api/v1/health'), await go('/assets/a.js'), await go('/sw.js'), await go('/comprar', 'boletos.test')]) expect(r.statusCode).not.toBe(302);
    await app.close();
  });
});
