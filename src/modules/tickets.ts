import { z } from 'zod';
import { audit, currentEvent, type App, type Deps } from '../context.ts';
import { newCode } from '../crypto.ts';
import { toCsv } from '../csv.ts';
import { sql } from '../db.ts';
import { bad, conflict, notFound } from '../errors.ts';
import { idParam, id, instant, text } from '../inputs.ts';

const price = z.number().min(0.01).max(100_000).multipleOf(0.01);
const tag = { tags: ['tickets'] };

export function ticketRoutes(app: App, d: Deps) {
  const typeView = sql`tt.id, tt.key, tt.name, tt.price_usd AS "priceUsd", tt.access_mode AS "accessMode", tt.quota, tt.raffle_eligible AS "raffleEligible", tt.perks, tt.active,
    tt.sale_from AS "saleFrom", tt.sale_to AS "saleTo", coalesce((SELECT sum(quantity)::int FROM ticket_type_components WHERE ticket_type_id = tt.id), 1) AS entries`;
  const counts = sql`(SELECT count(*)::int FROM tickets k WHERE k.ticket_type_id = tt.id AND k.status = 'available') AS available,
    (SELECT count(*)::int FROM tickets k WHERE k.ticket_type_id = tt.id AND k.status = 'sold') AS sold,
    (SELECT count(*)::int FROM tickets k WHERE k.ticket_type_id = tt.id AND k.status = 'held') AS held`;

  app.get('/tickets/types', { config: { access: { perm: 'tickets.manage' } }, schema: tag }, async () => d.db.tx('none', async (t) =>
    t.rows(sql`SELECT ${typeView}, ${counts} FROM ticket_types tt WHERE event_id = ${(await currentEvent(t)).id} ORDER BY sort, name`)));

  const typeBody = z.object({ name: text(120), priceUsd: price.nullable(), quota: z.number().int().min(1).max(100_000).nullable(), raffleEligible: z.boolean(), perks: text(1000).nullable(), saleFrom: instant.nullable(), saleTo: instant.nullable(), active: z.boolean(), sort: z.number().int().min(0).max(1000) });
  app.post('/tickets/types', {
    config: { access: { perm: 'tickets.manage' } },
    schema: { ...tag, body: typeBody.partial().required({ name: true }).extend({ key: z.string().regex(/^[a-z0-9_]{2,40}$/), accessMode: z.enum(['all_days', 'single_day']), components: z.array(z.object({ ticketTypeId: id, quantity: z.number().int().min(1).max(10) })).max(5).default([]) }) },
  }, async (r, reply) => d.db.tx('none', async (t) => {
    const ev = await currentEvent(t), b = r.body;
    const k = await t.one(sql`INSERT INTO ticket_types (event_id, key, name, price_usd, access_mode, quota, raffle_eligible, perks, sale_from, sale_to, active, sort)
      VALUES (${ev.id}, ${b.key}, ${b.name}, ${b.priceUsd ?? null}, ${b.accessMode}, ${b.quota ?? null}, ${b.raffleEligible ?? false}, ${b.perks ?? null}, ${b.saleFrom ?? null}, ${b.saleTo ?? null}, ${b.active ?? true}, ${b.sort ?? 0})
      ON CONFLICT (event_id, key) DO NOTHING RETURNING id`);
    if (!k) throw conflict('type_exists', 'Ya hay un tipo con esa clave');
    for (const c of b.components) {
      // Un paquete solo contiene entradas simples con el mismo modo de acceso
      const ok = await t.run(sql`INSERT INTO ticket_type_components SELECT ${k.id}, x.id, ${c.quantity} FROM ticket_types x WHERE x.id = ${c.ticketTypeId} AND x.event_id = ${ev.id} AND x.access_mode = ${b.accessMode}
        AND NOT EXISTS (SELECT 1 FROM ticket_type_components WHERE ticket_type_id = x.id)`);
      if (!ok) throw bad('component_invalid', 'El paquete solo puede incluir entradas simples con el mismo tipo de acceso');
    }
    await audit(t, d, r, 'ticket_type.created', { entity: 'ticket_type', id: k.id, eventId: ev.id, detail: b });
    reply.status(201);
    return t.one(sql`SELECT ${typeView} FROM ticket_types tt WHERE id = ${k.id}`);
  }));
  app.patch('/tickets/types/:id', { config: { access: { perm: 'tickets.manage' } }, schema: { ...tag, params: idParam, body: typeBody.partial() } }, async (r) => d.db.tx('none', async (t) => {
    const o = await t.one(sql`SELECT * FROM ticket_types WHERE id = ${r.params.id} FOR UPDATE`), b = r.body;
    if (!o) throw notFound();
    const pick = <T>(v: T | undefined, old: T) => v === undefined ? old : v;
    if (b.quota) {
      const n = (await t.one(sql`SELECT count(*)::int AS n FROM tickets WHERE ticket_type_id = ${o.id} AND status IN ('available','held','sold')`))!.n;
      if (n > b.quota) throw conflict('quota_below_generated', `Ya hay ${n} boletos generados: desactiva los que sobran antes de bajar el cupo`);
    }
    await t.run(sql`UPDATE ticket_types SET name = ${pick(b.name, o.name)}, price_usd = ${pick(b.priceUsd, o.price_usd)}, quota = ${pick(b.quota, o.quota)}, raffle_eligible = ${pick(b.raffleEligible, o.raffle_eligible)},
      perks = ${pick(b.perks, o.perks)}, sale_from = ${pick(b.saleFrom, o.sale_from)}, sale_to = ${pick(b.saleTo, o.sale_to)}, active = ${pick(b.active, o.active)}, sort = ${pick(b.sort, o.sort)} WHERE id = ${o.id}`);
    await audit(t, d, r, 'ticket_type.updated', { entity: 'ticket_type', id: o.id, eventId: o.event_id, detail: { before: { priceUsd: o.price_usd, quota: o.quota, active: o.active }, after: b } });
    return t.one(sql`SELECT ${typeView}, ${counts} FROM ticket_types tt WHERE id = ${o.id}`);
  }));

  // ───────── Lotes
  app.post('/tickets/batches', {
    config: { access: { perm: 'tickets.manage' } },
    schema: { ...tag, body: z.object({ ticketTypeId: id, name: text(120), quantity: z.number().int().min(1).max(20_000), validFrom: instant.optional(), validTo: instant.optional() }) },
  }, async (r, reply) => d.db.tx('none', async (t) => {
    const ev = await currentEvent(t), b = r.body;
    const tt = await t.one(sql`SELECT * FROM ticket_types WHERE id = ${b.ticketTypeId} AND event_id = ${ev.id} FOR UPDATE`);
    if (!tt) throw notFound('Ese tipo de boleto no existe');
    if (tt.quota) {
      const n = (await t.one(sql`SELECT count(*)::int AS n FROM tickets WHERE ticket_type_id = ${tt.id} AND status IN ('available','held','sold')`))!.n;
      if (n + b.quantity > tt.quota) throw conflict('quota_exceeded', `El cupo de «${tt.name}» es ${tt.quota} y ya hay ${n} generados`);
    }
    const batch = (await t.one(sql`INSERT INTO ticket_batches (event_id, ticket_type_id, name, quantity, valid_from, valid_to, created_by)
      VALUES (${ev.id}, ${tt.id}, ${b.name}, ${b.quantity}, ${b.validFrom ?? null}, ${b.validTo ?? null}, ${r.staffer!.id}) RETURNING id`))!;
    // La unicidad global la garantiza la base; si un código choca, se generan más
    let made = 0;
    while (made < b.quantity) {
      const codes = Array.from({ length: b.quantity - made }, () => newCode('LT', 10));
      made += await t.run(sql`INSERT INTO tickets (event_id, batch_id, ticket_type_id, code) SELECT ${ev.id}, ${batch.id}, ${tt.id}, c FROM unnest(${codes}::text[]) c ON CONFLICT (code) DO NOTHING`);
    }
    await audit(t, d, r, 'batch.created', { entity: 'batch', id: batch.id, eventId: ev.id, detail: b });
    reply.status(201);
    return { id: batch.id, quantity: made };
  }));
  app.get('/tickets/batches', { config: { access: { perm: 'tickets.manage' } }, schema: tag }, async () => d.db.tx('none', async (t) => t.rows(sql`
    SELECT b.id, b.name, tt.name AS type, b.quantity AS generated, b.valid_from AS "validFrom", b.valid_to AS "validTo", b.created_at AS "createdAt",
      count(*) FILTER (WHERE k.status = 'available')::int AS available, count(*) FILTER (WHERE k.status = 'sold')::int AS sold, count(*) FILTER (WHERE k.status = 'held')::int AS held,
      count(*) FILTER (WHERE k.status = 'disabled')::int AS disabled, count(*) FILTER (WHERE k.status = 'void')::int AS voided,
      (SELECT count(DISTINCT c.entitlement_id)::int FROM check_ins c JOIN ticket_entitlements e ON e.id = c.entitlement_id JOIN tickets k2 ON k2.id = e.ticket_id WHERE k2.batch_id = b.id) AS used
    FROM ticket_batches b JOIN ticket_types tt ON tt.id = b.ticket_type_id LEFT JOIN tickets k ON k.batch_id = b.id
    WHERE b.event_id = ${(await currentEvent(t)).id} GROUP BY b.id, tt.name ORDER BY b.created_at DESC`)));
  app.get('/tickets/batches/:id/codes.csv', { config: { access: { perm: 'tickets.manage' } }, schema: { ...tag, params: idParam } }, async (r, reply) => {
    const rows = await d.db.tx('none', async (t) => {
      const list = await t.rows(sql`SELECT code AS "Código de lote", status AS "Estado" FROM tickets WHERE batch_id = ${r.params.id} ORDER BY code`);
      if (!list.length) throw notFound();
      await audit(t, d, r, 'batch.exported', { entity: 'batch', id: r.params.id, detail: { rows: list.length } });
      return list;
    });
    // Son códigos de inventario: el QR de acceso se crea al vender, así que este archivo no abre la puerta
    return reply.type('text/csv; charset=utf-8').header('content-disposition', 'attachment; filename="lote.csv"').send(toCsv(rows));
  });
  app.post('/tickets/batches/:id/disable', { config: { access: { perm: 'tickets.manage' } }, schema: { ...tag, params: idParam, body: z.object({ quantity: z.number().int().min(1).max(20_000).optional() }) } }, async (r) => d.db.tx('none', async (t) => {
    const n = await t.run(sql`UPDATE tickets SET status = 'disabled' WHERE id IN (SELECT id FROM tickets WHERE batch_id = ${r.params.id} AND status = 'available' LIMIT ${r.body.quantity ?? null} FOR UPDATE SKIP LOCKED)`);
    await audit(t, d, r, 'batch.disabled', { entity: 'batch', id: r.params.id, detail: { disabled: n } });
    return { disabled: n };
  }));
}
