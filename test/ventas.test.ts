import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buyer, key, person, saleOf, world, type World } from './harness.ts';

let w: World, t: Record<string, string>, kaito: any, nebula: any, ana: any, leo: any;
beforeAll(async () => {
  w = await world(); t = await w.open();
  kaito = await w.shop('Kaito Store', { ticketQuota: 240 }); nebula = await w.shop('Nébula Manga', { category: 'gran_gremio' });
  ana = await w.user('gremio', [kaito.id]); leo = await w.user('gran_gremio', [nebula.id]);
  await w.batch(t.general_2!, 1000, 'General 2 días'); await w.batch(t.general_1!, 20); await w.batch(t.fan_box!, 10);
});
afterAll(() => w.close());
const count = async (q: string) => Number((await w.owner.query(q)).rows[0].count);

describe('Boletería', () => {
  it('caso 1 y 2: genera un lote de 1.000 boletos, todos con código único', async () => {
    const r = await w.owner.query(`SELECT count(*)::int n, count(DISTINCT k.code)::int u FROM tickets k JOIN ticket_batches b ON b.id = k.batch_id WHERE b.name = 'General 2 días'`);
    expect(r.rows[0]).toEqual({ n: 1000, u: 1000 });
  });
  it('respeta el cupo del tipo y no deja bajar de lo generado', async () => {
    expect((await w.root.post('/tickets/batches', { ticketTypeId: t.vip_2, quantity: 21, name: 'VIP' })).body.error).toBe('quota_exceeded');
    expect((await w.root.patch('/tickets/types/' + t.fan_box, { quota: 5 })).body.error).toBe('quota_below_generated');
  });
  it('desactiva solo los no vendidos y la descarga del lote no contiene ningún QR', async () => {
    const b = await w.batch(t.general_1!, 5, 'Para desactivar');
    const csv = await w.root.get(`/tickets/batches/${b.id}/codes.csv`);
    expect(csv.raw.body).toContain('LT-'); expect(csv.raw.body).not.toContain('IW1.');
    expect((await w.root.post(`/tickets/batches/${b.id}/disable`, {})).body.disabled).toBe(5);
  });
});

describe('Venta', () => {
  it('caso 5: el comprador es el asistente y no se piden sus datos otra vez', async () => {
    const r = await ana.post('/sales', saleOf(t.general_2!), key());
    expect(r.status).toBe(201);
    expect(r.body.entries).toHaveLength(1);
    expect(r.body.entries[0].attendee.name).toBe(r.body.buyer.name);
    expect(r.body.entries[0].qr).toMatch(/^IW1\.[\w-]{43}$/);
    expect(r.body.entries[0].days).toEqual(['2027-08-14', '2027-08-15']);
  });
  it('casos 6 y 7: para un tercero, el QR queda a nombre del asistente y se guarda la relación', async () => {
    const r = await ana.post('/sales', saleOf(t.general_2!, { forBuyer: false, attendees: [person('Luis', 'Fernández')] }), key());
    expect(r.body.buyer.name).toBe('María Fernández'); expect(r.body.entries[0].attendee.name).toBe('Luis Fernández');
    const q = await w.owner.query(`SELECT b.first_name AS buyer, p.first_name AS attendee, a.reason FROM sales s JOIN people b ON b.id = s.buyer_id JOIN ticket_entitlements e ON e.sale_id = s.id JOIN people p ON p.id = e.person_id JOIN ticket_assignments a ON a.entitlement_id = e.id WHERE s.id = $1`, [r.body.id]);
    expect(q.rows[0]).toEqual({ buyer: 'María', attendee: 'Luis', reason: 'Venta' });
  });
  it('exige los datos del asistente cuando no es para el comprador', async () => {
    expect((await ana.post('/sales', saleOf(t.general_2!, { forBuyer: false }), key())).body.error).toBe('attendees');
    expect((await ana.post('/sales', saleOf(t.general_2!, { buyer: buyer({ email: undefined }) }), key())).status).toBe(400);
  });
  it('un boleto de un día exige elegir el día', async () => {
    expect((await ana.post('/sales', saleOf(t.general_1!), key())).body.error).toBe('day_required');
    expect((await ana.post('/sales', saleOf(t.general_1!, { day: '2027-08-15' }), key())).body.entries[0].days).toEqual(['2027-08-15']);
  });
  it('Fan Box: una compra, dos entradas con QR, código y asistente propios', async () => {
    const r = await ana.post('/sales', saleOf(t.fan_box!, { attendees: [person('Andrea', 'Rojas')] }), key());
    expect(r.body.entries.map((e: any) => e.attendee.name)).toEqual(['María Fernández', 'Andrea Rojas']);
    expect(new Set(r.body.entries.map((e: any) => e.qr)).size).toBe(2);
    expect(r.body.entries[0].type).toBe('General 2 días');
    expect((await ana.post('/sales', saleOf(t.fan_box!), key())).body.error).toBe('attendees');
  });
  it('no vende un tipo apagado ni uno sin precio', async () => {
    const vip = () => ana.post('/sales', saleOf(t.vip_1!, { day: '2027-08-14' }), key());
    expect((await vip()).body.error).toBe('type_unavailable');   // la zona VIP es solo de 2 días
    expect((await w.root.patch('/tickets/types/' + t.vip_1, { active: true })).status).toBe(200);
    expect((await vip()).body.error).toBe('price_missing');
    await w.root.patch('/tickets/types/' + t.vip_1, { active: false });
  });
  it('repetir la misma petición devuelve la misma venta; con otros datos, la rechaza', async () => {
    const k = key(), b = saleOf(t.general_2!), before = await count('SELECT count(*) FROM sales');
    const all = await Promise.all(Array.from({ length: 5 }, () => ana.post('/sales', b, k)));
    expect(new Set(all.map((x) => x.body.id)).size).toBe(1);
    expect(all[0]!.body.entries[0].qr).toBe(all[4]!.body.entries[0].qr);
    expect(await count('SELECT count(*) FROM sales')).toBe(before + 1);
    expect((await ana.post('/sales', saleOf(t.general_2!), k)).body.error).toBe('idempotency_mismatch');
  });
  it('un menor sin cédula necesita representante', async () => {
    const kid = person('Tomás', 'Rivas', { document: { type: 'M', number: '12345678' } });
    expect((await ana.post('/sales', saleOf(t.general_2!, { forBuyer: false, attendees: [kid] }), key())).status).toBe(400);
    expect((await ana.post('/sales', saleOf(t.general_2!, { forBuyer: false, attendees: [{ ...kid, guardianName: 'Elena Rivas' }] }), key())).body.entries[0].attendee.guardian).toBe('Elena Rivas');
  });
});

describe('Caso 3: el mismo boleto nunca se vende dos veces', () => {
  it('60 ventas simultáneas sobre 10 boletos: exactamente 10 se confirman', async () => {
    // Tres tiendas distintas: dentro de una misma tienda, su cupo ya pone las ventas en fila y no se probaría nada
    const many: any[] = []; for (const n of ['A', 'B', 'C']) many.push(await w.user('gremio', [(await w.shop('Tienda ' + n)).id]));
    await w.batch(t.vip_2!, 10, 'VIP escaso');
    const seen: any[] = [];
    // Un rechazo puede ser momentáneo si otra venta tiene tomado el último boleto: se reintenta como haría una persona
    const res = await Promise.all(Array.from({ length: 60 }, async (_, i) => { let r; for (let n = 0; n < 3; n++) { r = await many[i % 3].post('/sales', saleOf(t.vip_2!), key()); seen.push(r.body.error); if (r.status === 201) break; } return r!; }));
    expect(res.filter((r) => r.status === 201)).toHaveLength(10);
    expect(seen.filter((e) => e && e !== 'sold_out')).toEqual([]); // dos ventas nunca llegan a pelear por el mismo boleto
    expect(res.filter((r) => r.status !== 201).every((r) => r.body.error === 'sold_out')).toBe(true);
    expect(await count(`SELECT count(*) FROM sales WHERE ticket_type_id = '${t.vip_2}'`)).toBe(10);
    expect(await count(`SELECT count(*) FROM (SELECT sale_id FROM tickets WHERE sale_id IS NOT NULL GROUP BY sale_id HAVING count(*) > 1) x`)).toBe(0);
  });
  it('el cupo de una tienda no se rebasa con ventas simultáneas', async () => {
    const s = await w.shop('Cupo de 5', { ticketQuota: 5 }), u = await w.user('gremio', [s.id]);
    const res = await Promise.all(Array.from({ length: 20 }, () => u.post('/sales', saleOf(t.general_2!), key())));
    expect(res.filter((r) => r.status === 201)).toHaveLength(5);
    expect(res.filter((r) => r.body.error === 'shop_quota')).toHaveLength(15);
  });
  it('si algo falla a mitad de la venta, no queda nada guardado', async () => {
    const tables = ['sales', 'payments', 'people', 'ticket_entitlements', 'participant_profiles', 'notifications'], snap = async () => { const o = []; for (const q of [...tables.map((x) => `SELECT count(*) FROM ${x}`), `SELECT count(*) FROM tickets WHERE status = 'sold'`, `SELECT sum(sold_count) AS count FROM shops`]) o.push(await count(q)); return o; };
    await w.owner.query(`CREATE FUNCTION boom() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RAISE EXCEPTION ''fallo simulado''; END'; CREATE TRIGGER boom BEFORE INSERT ON notifications FOR EACH ROW EXECUTE FUNCTION boom()`);
    const before = await snap(), err = console.error; console.error = () => {};
    const r = await ana.post('/sales', saleOf(t.general_2!), key());
    console.error = err;
    await w.owner.query('DROP TRIGGER boom ON notifications');
    expect(r.status).toBe(500); expect(JSON.stringify(r.body)).not.toContain('simulado');
    expect(await snap()).toEqual(before);
  });
});

describe('Pago y comprobante', () => {
  it('muestra las cuentas y calcula el monto en bolívares y el recargo de Cashea', async () => {
    const o = (await ana.get('/sales/options')).body, g2 = o.types.find((x: any) => x.name === 'General 2 días'), g1 = o.types.find((x: any) => x.name === 'General 1 día');
    expect(o.methods.find((m: any) => m.key === 'pago_movil').account[0]).toEqual({ label: 'Banco', value: 'Banco de prueba' });
    expect(g2.payments).toEqual(expect.arrayContaining([{ method: 'pago_movil', usd: 25, bs: 10000, allowed: true }, { method: 'cashea', usd: 27, bs: null, allowed: true }]));
    expect(g1.payments.find((p: any) => p.method === 'cashea').allowed).toBe(false);
  });
  it('exige referencia y comprobante, y el administrador ve la foto en la venta', async () => {
    const base = { method: 'pago_movil' };
    expect((await ana.post('/sales', saleOf(t.general_2!, { payment: base }), key())).body.error).toBe('reference_required');
    expect((await ana.post('/sales', saleOf(t.general_2!, { payment: { ...base, reference: '004512' } }), key())).body.error).toBe('receipt_required');
    const f = await ana.photo(); expect(f.status).toBe(201);
    const r = await ana.post('/sales', saleOf(t.general_2!, { payment: { ...base, reference: '004512', receiptId: f.body.id } }), key());
    expect(r.body.payment).toMatchObject({ amountUsd: 25, amountBs: 10000, bsPerUsd: 400, hasReceipt: true, warnings: [] });
    const img = await w.root.get(`/sales/${r.body.id}/receipt`);
    expect(img.raw.headers['content-type']).toBe('image/jpeg'); expect(img.raw.rawPayload.subarray(0, 3).toString('hex')).toBe('ffd8ff');
    // El comprobante de otra tienda no se ve, ni se puede volver a usar
    expect((await leo.get(`/sales/${r.body.id}/receipt`)).status).toBe(404);
    expect((await ana.post('/sales', saleOf(t.general_2!, { payment: { ...base, reference: '9', receiptId: f.body.id } }), key())).body.error).toBe('receipt_used');
    const g = await ana.photo();
    expect((await leo.post('/sales', saleOf(t.general_2!, { payment: { ...base, reference: '9', receiptId: g.body.id } }), key())).body.error).toBe('receipt_invalid');
  });
  it('marca para revisión una referencia repetida, aunque sea de otra tienda', async () => {
    const f = await leo.photo(), r = await leo.post('/sales', saleOf(t.general_2!, { payment: { method: 'pago_movil', reference: '004512', receiptId: f.body.id } }), key());
    expect(r.status).toBe(201); expect(r.body.payment.warnings).toEqual(['reference_repeated']);
    expect((await w.root.get('/sales?warnings=1')).body.items.map((x: any) => x.opCode)).toEqual([r.body.opCode]);
    expect((await leo.get('/sales')).body.total).toBe(1); // y sigue sin ver las de otras tiendas
  });
  it('rechaza archivos que no son fotos y guarda la foto cifrada', async () => {
    expect((await ana.upload(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).body.error).toBe('file_type');
    expect((await ana.upload(Buffer.concat([Buffer.from('ffd8ff', 'hex'), Buffer.alloc(100)]))).body.error).toBe('file_broken');
    const { readdirSync, readFileSync } = await import('node:fs'), dir = w.d.cfg.STORAGE_DIR;
    for (const f of readdirSync(dir)) expect(readFileSync(dir + '/' + f).includes(Buffer.from('ffd8ff', 'hex'))).toBe(false);
  });
  it('rechazar un pago bloquea la entrada', async () => {
    const r = await ana.post('/sales', saleOf(t.general_2!), key());
    expect((await ana.post(`/sales/${r.body.id}/payment`, { status: 'verified' })).status).toBe(403);
    w.must(await w.root.post(`/sales/${r.body.id}/payment`, { status: 'rejected', reason: 'El dinero no llegó' }));
    expect((await w.root.get('/sales/' + r.body.id)).body.entries[0].status).toBe('blocked');
  });
  it('los números de cuenta están cifrados en la base y no aparecen en la auditoría', async () => {
    const m = (await w.owner.query(`SELECT details_enc FROM payment_methods WHERE key = 'pago_movil'`)).rows[0].details_enc;
    expect(m.toString('latin1')).not.toContain('0400');
    expect(JSON.stringify((await w.root.get('/audit?action=payment_method.changed')).body)).not.toContain('0400-0000000');
  });
});

describe('Correcciones', () => {
  it('anular devuelve el cupo, revoca las entradas y no se puede repetir', async () => {
    const r = await ana.post('/sales', saleOf(t.general_2!), key()), sold = (await ana.get('/sales/summary')).body.sold;
    expect((await ana.post(`/sales/${r.body.id}/void`, { reason: 'Error del vendedor' })).status).toBe(403);
    await w.up();
    w.must(await w.root.post(`/sales/${r.body.id}/void`, { reason: 'Error del vendedor' }));
    expect((await w.root.post(`/sales/${r.body.id}/void`, { reason: 'Error del vendedor' })).body.error).toBe('already_voided');
    expect((await ana.get('/sales/summary')).body.sold).toBe(sold - 1);
    expect((await ana.get('/sales/' + r.body.id)).body).toMatchObject({ status: 'voided', entries: [{ status: 'revoked' }] });
  });
  it('acciones delicadas piden confirmar el segundo factor', async () => {
    w.clock.now = new Date(w.clock.now.getTime() + 11 * 60_000);
    expect((await w.root.post(`/sales/${randomUUID()}/void`, { reason: 'Prueba de motivo' })).body.error).toBe('step_up_required');
  });
});
