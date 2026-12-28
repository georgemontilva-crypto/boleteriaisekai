import multipart from '@fastify/multipart';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { z } from 'zod';
import { audit, can, currentEvent, me, requireOpen, requireShop, scopeOf, type App, type Deps } from '../context.ts';
import { newCode, sha256 } from '../crypto.ts';
import { sql, type Row, type Tx } from '../db.ts';
import { createEntry, qrOf, renewEntry } from '../entries.ts';
import { AppError, bad, conflict, forbidden, notFound } from '../errors.ts';
import { day, fullDocument, id, idParam, insertPerson, maskedDocument, page, person, reason, text, type Person } from '../inputs.ts';
import { perSession } from '../session.ts';
import { notify } from '../notify.ts';
import { daysText, designFor, publicDesign, ticketPdf } from '../ticket.ts';

const tag = { tags: ['sales'] };
const cents = (n: number) => Math.round(n * 100) / 100;

const saleBody = z.object({
  shopId: id.optional(), ticketTypeId: id, day: day.optional(),
  buyer: person.refine((p) => p.email, { path: ['email'], message: 'El correo del comprador es obligatorio' }),
  /** «¿Esta boleta es para ti?» */
  forBuyer: z.boolean(),
  /** Quienes usarán las demás entradas (todas, si no es para el comprador) */
  attendees: z.array(person).max(20).default([]),
  payment: z.object({ method: text(40), reference: text(80).optional(), receiptId: id.optional() }),
  acceptsPrivacy: z.literal(true, 'El comprador debe aceptar el aviso de privacidad'),
});
type SaleBody = z.output<typeof saleBody>;

/** Precio final con el recargo del método; en bolívares, con la tasa de este momento. */
export function quote(price: number, m: Row, rate: number | null) {
  const usd = m.surcharge_pct > 0 ? Math.round(price * (1 + m.surcharge_pct / 100)) : price;
  return { usd, bs: m.currency === 'VES' && rate ? cents(usd * rate) : null };
}
export const lastRate = async (t: Tx, eventId: string) => (await t.one(sql`SELECT bs_per_usd FROM exchange_rates WHERE event_id = ${eventId} ORDER BY id DESC LIMIT 1`))?.bs_per_usd ?? null;

export const tooLarge = () => { throw new AppError(413, 'file_too_large', 'La imagen pesa más de 10 MB'); };
/** Vuelve a codificar la foto: quita ubicación, contenido oculto y cualquier cosa que no sea la imagen */
export async function cleanPhoto(raw: Buffer) {
  const hex = raw.subarray(0, 12).toString('hex');
  if (!(hex.startsWith('ffd8ff') || hex.startsWith('89504e470d0a1a0a') || (hex.startsWith('52494646') && hex.endsWith('57454250')))) throw bad('file_type', 'Usa una foto JPG, PNG o WEBP');
  return sharp(raw, { limitInputPixels: 50_000_000 }).rotate().resize(1600, 1600, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer().catch(() => { throw bad('file_broken', 'No pudimos leer la imagen. Toma la foto otra vez.'); });
}

export async function salesRoutes(app: App, d: Deps) {
  await app.register(multipart, { limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 2 } });

  /** Todo lo que necesita la pantalla «Nueva venta» */
  app.get('/sales/options', { config: { access: { perm: 'sales.create' } }, schema: { ...tag, querystring: z.object({ shopId: id.optional() }) } }, async (r) => d.db.tx(scopeOf(me(r)), async (t) => {
    const ev = await currentEvent(t), now = d.now(), shop = await requireShop(t, me(r), ev.id, r.query.shopId, 'can_sell', now, 'sales.read_all'), rate = await lastRate(t, ev.id);
    const types = await t.rows(sql`SELECT tt.*, coalesce((SELECT sum(quantity)::int FROM ticket_type_components WHERE ticket_type_id = tt.id), 1) AS entries,
        EXISTS (SELECT 1 FROM tickets k WHERE k.ticket_type_id = tt.id AND k.status = 'available') AS stock
      FROM ticket_types tt WHERE event_id = ${ev.id} AND active ORDER BY sort, name`);
    const methods = await t.rows(sql`SELECT * FROM payment_methods WHERE event_id = ${ev.id} AND enabled ORDER BY sort`);
    return {
      shop: { id: shop.id, name: shop.name, remaining: shop.ticket_quota === null ? null : shop.ticket_quota - shop.sold_count },
      days: await t.rows(sql`SELECT day FROM event_days WHERE event_id = ${ev.id} ORDER BY day`), bsPerUsd: rate,
      types: types.map((x) => ({
        id: x.id, name: x.name, priceUsd: x.price_usd, needsDay: x.access_mode === 'single_day', entries: x.entries, perks: x.perks,
        unavailable: x.price_usd === null ? 'Falta definir el precio' : (x.sale_from && now < x.sale_from) || (x.sale_to && now >= x.sale_to) ? 'Fuera de sus fechas de venta' : !x.stock ? 'Agotado' : null,
        payments: x.price_usd === null ? [] : methods.map((m) => ({ method: m.key, ...quote(x.price_usd, m, rate), allowed: x.price_usd >= m.min_usd && (m.currency !== 'VES' || rate !== null) })),
      })),
      methods: methods.map((m) => ({ key: m.key, label: m.label, currency: m.currency, needsReference: m.needs_reference, needsReceipt: m.needs_receipt, minUsd: m.min_usd, surchargePct: m.surcharge_pct, instructions: m.instructions,
        account: m.details_enc ? JSON.parse(d.crypto.decrypt(m.details_enc)) : [] })),
    };
  }));

  // ───────── Comprobante: se vuelve a codificar (quita ubicación y contenido oculto) y se guarda cifrado
  app.post('/receipts', { config: { access: { perm: 'sales.create' }, ...perSession(120) }, schema: { ...tag, consumes: ['multipart/form-data'], querystring: z.object({ shopId: id.optional() }) } }, async (r, reply) => {
    const f = await r.file();
    if (!f) throw bad('file_missing', 'Adjunta la foto del comprobante');
    const raw = await f.toBuffer().catch(tooLarge), img = await cleanPhoto(raw);
    const shop = await d.db.tx(scopeOf(me(r)), async (t) => requireShop(t, me(r), (await currentEvent(t)).id, r.query.shopId, 'can_sell', d.now(), 'sales.read_all'));
    const key = `receipts/${shop.event_id}/${randomUUID()}`;
    await d.storage.put(key, img);
    const row = await d.db.tx(scopeOf(me(r)), (t) => t.one(sql`INSERT INTO payment_receipts (event_id, shop_id, uploaded_by, storage_key, sha256, bytes, created_at)
      VALUES (${shop.event_id}, ${shop.id}, ${me(r).id}, ${key}, ${sha256(raw)}, ${img.length}, ${d.now()}) RETURNING id`));
    reply.status(201);
    return { id: row!.id };
  });

  // ───────── Venta
  app.post('/sales', {
    config: { access: { perm: 'sales.create' }, ...perSession(300) },
    schema: { ...tag, description: 'Requiere la cabecera Idempotency-Key (UUID). Repetir la misma petición devuelve la misma venta.', headers: z.object({ 'idempotency-key': id }), body: saleBody },
  }, async (r, reply) => {
    const u = me(r), key = r.headers['idempotency-key'], fingerprint = sha256(JSON.stringify(r.body));
    const saleId = await d.db.tx(scopeOf(u), async (t) => {
      await t.run(sql`SELECT pg_advisory_xact_lock(hashtextextended(${u.id + key}, 1))`);
      const prev = await t.one(sql`SELECT id, request_hash FROM sales WHERE seller_id = ${u.id} AND idempotency_key = ${key}`);
      if (prev) {
        if (!prev.request_hash.equals(fingerprint)) throw conflict('idempotency_mismatch', 'Esa operación ya se registró con otros datos');
        return prev.id as string;
      }
      return sell(t, d, r, r.body, key, fingerprint);
    });
    reply.status(201);
    return d.db.tx(scopeOf(u), (t) => saleDetail(t, d, saleId, { qr: true, personal: false }));
  });

  const listFilter = z.object({ shopId: id.optional(), ticketTypeId: id.optional(), status: z.enum(['confirmed', 'voided']).optional(), payment: z.enum(['reported', 'verified', 'rejected']).optional(), warnings: z.enum(['1']).optional(), q: text(100).optional() }).extend(page.shape);
  app.get('/sales', { config: { access: { perm: 'sales.read' } }, schema: { ...tag, querystring: listFilter } }, async (r) => d.db.tx(scopeOf(me(r)), async (t) => {
    const ev = await currentEvent(t), f = r.query, like = f.q ? '%' + f.q.toLowerCase().replace(/[%_\\]/g, '\\$&') + '%' : null;
    const digits = f.q?.replace(/[^\dA-Za-z]/g, '').replace(/^[VEPvep]0*/, '') ?? '';
    // La cédula se busca por su huella: hay que escribirla completa
    const hashes = digits.length >= 4 ? ['V', 'E', 'P'].map((k) => d.crypto.hash('document', k + digits.toUpperCase())) : [];
    const where = sql`s.event_id = ${ev.id} AND (${f.shopId ?? null}::uuid IS NULL OR s.shop_id = ${f.shopId ?? null}) AND (${f.ticketTypeId ?? null}::uuid IS NULL OR s.ticket_type_id = ${f.ticketTypeId ?? null})
      AND (${f.status ?? null}::text IS NULL OR s.status = ${f.status ?? null}) AND (${f.payment ?? null}::text IS NULL OR p.status = ${f.payment ?? null}) AND (${!f.warnings} OR p.warnings <> '{}')
      AND (${like}::text IS NULL OR lower(s.op_code) LIKE ${like} OR EXISTS (SELECT 1 FROM ticket_entitlements e JOIN people x ON x.id IN (e.person_id, s.buyer_id)
        WHERE e.sale_id = s.id AND (lower(e.code) LIKE ${like} OR lower(x.first_name || ' ' || x.last_name) LIKE ${like} OR x.document_hash = ANY(${hashes}::bytea[]))))`;
    const items = await t.rows(sql`SELECT s.id, s.op_code AS "opCode", s.created_at AS "createdAt", s.status, tt.name AS type, sh.name AS shop, us.name AS seller, b.first_name || ' ' || b.last_name AS buyer,
        ARRAY(SELECT x.first_name || ' ' || x.last_name FROM ticket_entitlements e JOIN people x ON x.id = e.person_id WHERE e.sale_id = s.id ORDER BY e.seq) AS attendees,
        p.method_label AS method, p.amount_usd AS "amountUsd", p.amount_bs AS "amountBs", p.reference, p.status AS "paymentStatus", p.warnings, p.receipt_id IS NOT NULL AS "hasReceipt"
      FROM sales s JOIN payments p ON p.sale_id = s.id JOIN ticket_types tt ON tt.id = s.ticket_type_id JOIN shops sh ON sh.id = s.shop_id JOIN users us ON us.id = s.seller_id JOIN people b ON b.id = s.buyer_id
      WHERE ${where} ORDER BY s.created_at DESC, s.id LIMIT ${f.limit} OFFSET ${f.offset}`);
    return { items, total: (await t.one(sql`SELECT count(*)::int AS n FROM sales s JOIN payments p ON p.sale_id = s.id WHERE ${where}`))!.n };
  }));
  app.get('/sales/:id', { config: { access: { perm: 'sales.read' } }, schema: { ...tag, params: idParam } }, async (r) => d.db.tx(scopeOf(me(r)), (t) => saleDetail(t, d, r.params.id, { qr: false, personal: can(me(r), 'sales.read_all') })));
  app.get('/sales/:id/receipt', { config: { access: { perm: 'sales.read' } }, schema: { ...tag, params: idParam } }, async (r, reply) => {
    const x = await d.db.tx(scopeOf(me(r)), (t) => t.one(sql`SELECT c.storage_key FROM payments p JOIN payment_receipts c ON c.id = p.receipt_id WHERE p.sale_id = ${r.params.id}`));
    if (!x) throw notFound('Esta venta no tiene comprobante');
    return reply.type('image/jpeg').header('cache-control', 'private, no-store').send(await d.storage.get(x.storage_key));
  });
  /** Boletos en PDF para entregarlos en el momento: solo quien vendió y durante las dos horas siguientes. */
  app.get('/sales/:id/ticket.pdf', { config: { access: { perm: 'sales.create' }, ...perSession(120) }, schema: { ...tag, params: idParam } }, async (r, reply) => {
    const x = await d.db.tx(scopeOf(me(r)), async (t) => {
      const s = await t.one(sql`SELECT id FROM sales WHERE id = ${r.params.id} AND seller_id = ${me(r).id} AND status = 'confirmed' AND created_at > ${new Date(d.now().getTime() - 2 * 3_600_000)}`);
      return s && { sale: await saleDetail(t, d, s.id, { qr: true, personal: false }), event: (await currentEvent(t)).name as string, designs: await designsOf(t, s.id) };
    });
    const live = x?.sale.entries.map((e, i) => ({ e, design: x.designs[i]! })).filter((y) => y.e.qr) ?? [];
    if (!x || !live.length) throw notFound('Ese boleto ya no se puede descargar aquí. El comprador lo tiene en su correo.');
    return reply.type('application/pdf').header('content-disposition', `attachment; filename="boleto-${x.sale.opCode}.pdf"`)
      .send(await ticketPdf(d, x.event, live.map(({ e, design }) => ({ name: e.attendee.name, type: e.type, code: e.code, date: daysText(e.days), qr: e.qr!, url: `${d.cfg.APP_ORIGIN}/mi-boleto#${e.qr}`, design }))));
  });
  /** Resumen de la tienda para su panel */
  app.get('/sales/summary', { config: { access: { perm: 'sales.read' } }, schema: { ...tag, querystring: z.object({ shopId: id.optional() }) } }, async (r) => d.db.tx(scopeOf(me(r)), async (t) => {
    const u = me(r), sid = r.query.shopId ?? u.shops[0];
    if (!sid || (!u.shops.includes(sid) && !can(u, 'sales.read_all'))) throw forbidden('Esa tienda no es tuya');
    return t.one(sql`SELECT sh.name, sh.category, sh.ticket_quota AS quota, sh.sold_count AS sold, sh.ticket_quota - sh.sold_count AS remaining,
        coalesce(sum(s.commission_usd) FILTER (WHERE s.status = 'confirmed'), 0) AS "commissionUsd", coalesce(sum(p.amount_usd) FILTER (WHERE s.status = 'confirmed'), 0) AS "revenueUsd"
      FROM shops sh LEFT JOIN sales s ON s.shop_id = sh.id LEFT JOIN payments p ON p.sale_id = s.id WHERE sh.id = ${sid} GROUP BY sh.id`);
  }));

  // ───────── Correcciones administrativas: siempre con motivo y auditoría
  app.post('/sales/:id/void', { config: { access: { perm: 'sales.correct' }, stepUp: true }, schema: { ...tag, params: idParam, body: z.object({ reason }) } }, async (r) => d.db.tx('all', async (t) => {
    const s = await t.one(sql`SELECT * FROM sales WHERE id = ${r.params.id} FOR UPDATE`);
    if (!s) throw notFound();
    if (s.status === 'voided') throw conflict('already_voided', 'La venta ya estaba anulada');
    await t.rows(sql`SELECT id FROM ticket_entitlements WHERE sale_id = ${s.id} ORDER BY id FOR UPDATE`);
    if (await t.one(sql`SELECT 1 FROM check_ins c JOIN ticket_entitlements e ON e.id = c.entitlement_id WHERE e.sale_id = ${s.id} LIMIT 1`)) throw conflict('already_used', 'Esta venta ya tiene ingresos: revoca la entrada en lugar de anularla');
    await t.run(sql`UPDATE sales SET status = 'voided', voided_at = ${d.now()}, voided_by = ${me(r).id}, void_reason = ${r.body.reason} WHERE id = ${s.id}`);
    await t.run(sql`UPDATE ticket_entitlements SET status = 'revoked', status_reason = ${r.body.reason} WHERE sale_id = ${s.id}`);
    await t.run(sql`UPDATE sessions SET revoked_at = ${d.now()} WHERE revoked_at IS NULL AND entitlement_id IN (SELECT id FROM ticket_entitlements WHERE sale_id = ${s.id})`);
    await t.run(sql`UPDATE tickets SET status = 'void' WHERE sale_id = ${s.id}`);
    await t.run(sql`UPDATE shops SET sold_count = sold_count - 1 WHERE id = ${s.shop_id}`);
    await audit(t, d, r, 'sale.voided', { entity: 'sale', id: s.id, shopId: s.shop_id, eventId: s.event_id, detail: { opCode: s.op_code, reason: r.body.reason } });
    return { ok: true };
  }));
  app.post('/sales/:id/payment', { config: { access: { perm: 'payments.review' } }, schema: { ...tag, params: idParam, body: z.object({ status: z.enum(['verified', 'rejected']), reason: reason.optional() }) } }, async (r) => d.db.tx('all', async (t) => {
    if (r.body.status === 'rejected' && !r.body.reason) throw bad('reason_required', 'Escribe el motivo del rechazo');
    const p = await t.one(sql`UPDATE payments SET status = ${r.body.status}, reviewed_by = ${me(r).id}, reviewed_at = ${d.now()} WHERE sale_id = ${r.params.id} RETURNING shop_id`);
    if (!p) throw notFound();
    // Un pago rechazado bloquea la entrada (se puede desbloquear); no anula la venta
    if (r.body.status === 'rejected') await t.run(sql`UPDATE ticket_entitlements SET status = 'blocked', status_reason = ${'Pago rechazado: ' + r.body.reason} WHERE sale_id = ${r.params.id} AND status = 'active'`);
    await audit(t, d, r, 'payment.' + r.body.status, { entity: 'sale', id: r.params.id, shopId: p.shop_id, detail: r.body });
    return { ok: true };
  }));

  const entry = async (t: Tx, entryId: string) => {
    const e = await t.one(sql`SELECT e.*, s.shop_id, s.status AS sale_status FROM ticket_entitlements e JOIN sales s ON s.id = e.sale_id WHERE e.id = ${entryId} FOR UPDATE OF e`);
    if (!e) throw notFound('Esa entrada no existe');
    return e;
  };
  const mustBeLive = (e: Row) => { if (e.status === 'revoked') throw conflict('revoked', 'La entrada está revocada'); };
  app.post('/entries/:id/reassign', { config: { access: { perm: 'sales.correct' }, stepUp: true }, schema: { ...tag, params: idParam, body: z.object({ attendee: person, reason }) } }, async (r) => d.db.tx('all', async (t) => {
    const e = await entry(t, r.params.id); mustBeLive(e);
    if (await t.one(sql`SELECT 1 FROM check_ins WHERE entitlement_id = ${e.id}`)) throw conflict('already_used', 'Esa entrada ya se usó: no se puede cambiar de persona');
    const n = await renewEntry(t, d, e, me(r).id, r.body.reason, r.body.attendee);
    await audit(t, d, r, 'entry.reassigned', { entity: 'entry', id: e.id, shopId: e.shop_id, eventId: e.event_id, detail: { reason: r.body.reason, from: e.person_id, to: `${r.body.attendee.firstName} ${r.body.attendee.lastName}` } });
    return n;
  }));
  app.post('/entries/:id/reissue', { config: { access: { perm: 'sales.correct' }, stepUp: true }, schema: { ...tag, params: idParam, body: z.object({ reason }) } }, async (r) => d.db.tx('all', async (t) => {
    const e = await entry(t, r.params.id); mustBeLive(e);
    const n = await renewEntry(t, d, e, me(r).id, r.body.reason);
    await audit(t, d, r, 'entry.reissued', { entity: 'entry', id: e.id, shopId: e.shop_id, eventId: e.event_id, detail: r.body });
    return n;
  }));
  app.post('/entries/:id/day', { config: { access: { perm: 'sales.correct' }, stepUp: true }, schema: { ...tag, params: idParam, body: z.object({ day, reason }) } }, async (r) => d.db.tx('all', async (t) => {
    const e = await entry(t, r.params.id); mustBeLive(e);
    const tt = (await t.one(sql`SELECT access_mode FROM ticket_types WHERE id = ${e.ticket_type_id}`))!;
    if (tt.access_mode !== 'single_day') throw conflict('all_days', 'Esta entrada ya incluye todos los días');
    if (await t.one(sql`SELECT 1 FROM check_ins WHERE entitlement_id = ${e.id}`)) throw conflict('already_used', 'Esa entrada ya se usó');
    const nd = await t.one(sql`SELECT id FROM event_days WHERE event_id = ${e.event_id} AND day = ${r.body.day}`);
    if (!nd) throw bad('day_invalid', 'Ese día no es del evento');
    await t.run(sql`DELETE FROM entitlement_days WHERE entitlement_id = ${e.id}`);
    await t.run(sql`INSERT INTO entitlement_days VALUES (${e.id}, ${nd.id})`);
    await audit(t, d, r, 'entry.day_changed', { entity: 'entry', id: e.id, shopId: e.shop_id, eventId: e.event_id, detail: r.body });
    return { ok: true };
  }));
  app.post('/entries/:id/status', { config: { access: { perm: 'sales.correct' } }, schema: { ...tag, params: idParam, body: z.object({ status: z.enum(['active', 'blocked', 'revoked']), reason }) } }, async (r) => d.db.tx('all', async (t) => {
    const e = await entry(t, r.params.id); mustBeLive(e);
    await t.run(sql`UPDATE ticket_entitlements SET status = ${r.body.status}, status_reason = ${r.body.reason} WHERE id = ${e.id}`);
    await audit(t, d, r, 'entry.' + r.body.status, { entity: 'entry', id: e.id, shopId: e.shop_id, eventId: e.event_id, detail: r.body });
    return { ok: true };
  }));

  // ───────── Cuentas de cobro y tasa
  app.get('/payment-methods', { config: { access: { perm: 'payments.manage' } }, schema: { tags: ['payments'] } }, async () => d.db.tx('none', async (t) => {
    const ev = await currentEvent(t);
    return { bsPerUsd: await lastRate(t, ev.id), methods: (await t.rows(sql`SELECT * FROM payment_methods WHERE event_id = ${ev.id} ORDER BY sort`)).map((m) => ({ key: m.key, label: m.label, enabled: m.enabled, currency: m.currency,
      account: m.details_enc ? JSON.parse(d.crypto.decrypt(m.details_enc)) : [], instructions: m.instructions, surchargePct: m.surcharge_pct, minUsd: m.min_usd, needsReference: m.needs_reference, needsReceipt: m.needs_receipt })) };
  }));
  app.put('/payment-methods/:key', {
    config: { access: { perm: 'payments.manage' }, stepUp: true },
    schema: { tags: ['payments'], params: z.object({ key: z.string().regex(/^[a-z0-9_]{2,40}$/) }), body: z.object({ label: text(60), enabled: z.boolean(), currency: z.enum(['USD', 'VES']), account: z.array(z.object({ label: text(60), value: text(160) })).max(10), instructions: text(500).nullable(), surchargePct: z.number().min(0).max(100), minUsd: z.number().min(0).max(100_000), needsReference: z.boolean(), needsReceipt: z.boolean() }) },
  }, async (r) => d.db.tx('none', async (t) => {
    const ev = await currentEvent(t), b = r.body, enc = d.crypto.encrypt(JSON.stringify(b.account));
    await t.run(sql`INSERT INTO payment_methods (event_id, key, label, enabled, currency, details_enc, instructions, surcharge_pct, min_usd, needs_reference, needs_receipt)
      VALUES (${ev.id}, ${r.params.key}, ${b.label}, ${b.enabled}, ${b.currency}, ${enc}, ${b.instructions}, ${b.surchargePct}, ${b.minUsd}, ${b.needsReference}, ${b.needsReceipt})
      ON CONFLICT (event_id, key) DO UPDATE SET label = excluded.label, enabled = excluded.enabled, currency = excluded.currency, details_enc = excluded.details_enc, instructions = excluded.instructions,
        surcharge_pct = excluded.surcharge_pct, min_usd = excluded.min_usd, needs_reference = excluded.needs_reference, needs_receipt = excluded.needs_receipt`);
    const admins = await t.rows(sql`SELECT DISTINCT u.email FROM users u JOIN user_roles x ON x.user_id = u.id AND x.role_key = 'super_admin' WHERE u.status = 'active'`);
    for (const a of admins) await notify(t, d, 'payment_account_changed', a.email, { by: me(r).name, method: b.label });
    // La auditoría dice qué campos cambiaron, no los números de cuenta
    await audit(t, d, r, 'payment_method.changed', { entity: 'payment_method', id: r.params.key, eventId: ev.id, detail: { ...b, account: b.account.map((x) => x.label) } });
    return { ok: true };
  }));
  app.post('/exchange-rates', { config: { access: { perm: 'payments.manage' } }, schema: { tags: ['payments'], body: z.object({ bsPerUsd: z.number().min(0.0001).max(1e9) }) } }, async (r, reply) => d.db.tx('none', async (t) => {
    const ev = await currentEvent(t), before = await lastRate(t, ev.id);
    await t.run(sql`INSERT INTO exchange_rates (event_id, bs_per_usd, set_by, created_at) VALUES (${ev.id}, ${r.body.bsPerUsd}, ${me(r).id}, ${d.now()})`);
    await audit(t, d, r, 'exchange_rate.changed', { eventId: ev.id, detail: { before, after: r.body.bsPerUsd } });
    reply.status(201);
    return { ok: true };
  }));
}

/** Todo ocurre en una sola transacción: cupo, boleto, venta, pago, entradas, QR y perfiles. Si algo falla, no queda nada. */
async function sell(t: Tx, d: Deps, r: any, b: SaleBody, key: string, fingerprint: Buffer) {
  const u = me(r), now = d.now(), ev = await currentEvent(t);
  await requireOpen(t, ev.id, 'sales', now);
  const shop = await requireShop(t, u, ev.id, b.shopId, 'can_sell', now, 'sales.read_all');
  const tt = await t.one(sql`SELECT * FROM ticket_types WHERE id = ${b.ticketTypeId} AND event_id = ${ev.id}`);
  onSale(tt, now);

  const { dayIds, typeIds } = await contents(t, ev.id, tt, b.day);
  const need = typeIds.length - (b.forBuyer ? 1 : 0);
  if (b.attendees.length !== need) throw bad('attendees', need ? `Faltan los datos de quien usará el boleto: se esperan ${need} y llegaron ${b.attendees.length}` : 'El boleto es para el comprador: no envíes otro asistente');

  const m = await t.one(sql`SELECT * FROM payment_methods WHERE event_id = ${ev.id} AND key = ${b.payment.method} AND enabled`);
  if (!m) throw bad('payment_method', 'Ese método de pago no está disponible');
  if (tt.price_usd < m.min_usd) throw bad('payment_minimum', `${m.label} solo acepta compras desde ${m.min_usd} USD`);
  const rate = await lastRate(t, ev.id);
  if (m.currency === 'VES' && rate === null) throw conflict('rate_missing', 'Falta configurar la tasa del día');
  if (m.needs_reference && !b.payment.reference) throw bad('reference_required', 'Escribe la referencia del pago');
  if (m.needs_receipt && !b.payment.receiptId) throw bad('receipt_required', 'Falta la foto del comprobante');
  const q = quote(tt.price_usd, m, rate);
  const reference = b.payment.reference?.toUpperCase() ?? null;
  if (b.payment.receiptId) {
    const c = await t.one(sql`SELECT * FROM payment_receipts WHERE id = ${b.payment.receiptId} AND shop_id = ${shop.id} AND uploaded_by = ${u.id}`);
    if (!c) throw bad('receipt_invalid', 'Ese comprobante no es de esta tienda');
    if (await t.one(sql`SELECT 1 FROM payments WHERE receipt_id = ${c.id}`)) throw conflict('receipt_used', 'Ese comprobante ya se usó en otra venta');
  }

  // Cupo de la tienda: la base impide pasarse aunque lleguen dos ventas a la vez
  if (!(await t.run(sql`UPDATE shops SET sold_count = sold_count + 1 WHERE id = ${shop.id} AND (ticket_quota IS NULL OR sold_count < ticket_quota)`))) throw conflict('shop_quota', 'La tienda ya vendió todo su cupo');
  // Boleto libre: SKIP LOCKED reparte boletos distintos entre ventas simultáneas
  const [k] = await freeTickets(t, tt.id, 1, now);
  if (!k) throw conflict('sold_out', `Se agotaron los boletos «${tt.name}»`);

  // Una misma referencia o foto en dos ventas no se bloquea (alguien puede pagar varios boletos juntos), pero se marca para revisar.
  // Se consulta en todas las tiendas y se vuelve a cerrar la vista
  const scope = scopeOf(u);
  await t.run(sql`SELECT set_config('app.scope', 'all', true)`);
  const sha = b.payment.receiptId ? (await t.one(sql`SELECT sha256 FROM payment_receipts WHERE id = ${b.payment.receiptId}`))!.sha256 as Buffer : null;
  const warnings = await repeated(t, m.key, reference, sha);
  await t.run(sql`SELECT set_config('app.scope', ${scope === 'all' ? 'all' : 'shops'}, true)`);

  const buyerId = await insertPerson(t, d.crypto, b.buyer);
  const sale = await issue(t, d, {
    ev, shop, tt, sellerId: u.id, buyerId, forBuyer: b.forBuyer, people: [...(b.forBuyer ? [b.buyer] : []), ...b.attendees], ticketId: k.id, dayIds, typeIds, key, fingerprint, privacyAt: now,
    payment: { key: m.key, label: m.label, usd: q.usd, rate: m.currency === 'VES' ? rate : null, bs: q.bs, reference, receiptId: b.payment.receiptId ?? null, warnings },
  });
  await notify(t, d, 'ticket', b.buyer.email!, { event: ev.name, opCode: sale.opCode, type: tt.name, entries: sale.entries.map(({ name, code, url }) => ({ name, code, url })) });
  await audit(t, d, r, 'sale.created', { entity: 'sale', id: sale.id, shopId: shop.id, eventId: ev.id, suspicious: warnings.length > 0, detail: { opCode: sale.opCode, type: tt.key, method: m.key, amountUsd: q.usd, warnings } });
  return sale.id;
}

// ───────── Lo que comparten la venta de una tienda y la aprobación de un pedido de la web
export function onSale(tt: Row | undefined, now: Date): asserts tt is Row {
  if (!tt || !tt.active) throw conflict('type_unavailable', 'Ese boleto no está a la venta');
  if (tt.price_usd === null) throw conflict('price_missing', `«${tt.name}» todavía no tiene precio`);
  if ((tt.sale_from && now < tt.sale_from) || (tt.sale_to && now >= tt.sale_to)) throw conflict('type_out_of_dates', `«${tt.name}» está fuera de sus fechas de venta`);
}
/** Qué entradas trae un boleto y para qué días valen */
export async function contents(t: Tx, eventId: string, tt: Row, day: string | null | undefined) {
  const days = await t.rows(sql`SELECT id, day FROM event_days WHERE event_id = ${eventId} ORDER BY day`);
  let dayIds = days.map((x) => x.id as string);
  if (tt.access_mode === 'single_day') {
    const chosen = days.find((x) => x.day === day);
    if (!chosen) throw bad('day_required', 'Elige el día al que asistirá');
    dayIds = [chosen.id];
  } else if (day) throw bad('day_not_allowed', 'Este boleto incluye todos los días');
  const parts = (await t.rows(sql`SELECT component_id AS id, quantity FROM ticket_type_components WHERE ticket_type_id = ${tt.id} ORDER BY component_id`)).flatMap((c) => Array<string>(c.quantity).fill(c.id));
  return { dayIds, typeIds: parts.length ? parts : [tt.id as string] };
}
/** Boletos libres. SKIP LOCKED reparte boletos distintos entre compras simultáneas */
export const freeTickets = (t: Tx, typeId: string, n: number, now: Date) => t.rows<{ id: string }>(sql`SELECT k.id FROM tickets k JOIN ticket_batches b ON b.id = k.batch_id WHERE k.ticket_type_id = ${typeId} AND k.status = 'available'
  AND (b.valid_from IS NULL OR b.valid_from <= ${now}) AND (b.valid_to IS NULL OR b.valid_to > ${now}) LIMIT ${n} FOR UPDATE OF k SKIP LOCKED`);
/** Avisos de pago repetido, en ventas y en pedidos de la web. La vista debe estar abierta a todas las tiendas */
export async function repeated(t: Tx, method: string, reference: string | null, sha: Buffer | null, exceptOrder: string | null = null) {
  const x = (await t.one(sql`SELECT
    EXISTS (SELECT 1 FROM payments p JOIN sales s ON s.id = p.sale_id WHERE p.method_key = ${method} AND p.reference = ${reference}::text AND s.web_order_id IS DISTINCT FROM coalesce(${exceptOrder}::uuid, gen_random_uuid()))
      OR EXISTS (SELECT 1 FROM web_orders WHERE method_key = ${method} AND reference = ${reference}::text AND status = 'pending' AND id IS DISTINCT FROM ${exceptOrder}::uuid) AS ref,
    EXISTS (SELECT 1 FROM payment_receipts c JOIN payments p ON p.receipt_id = c.id WHERE c.sha256 = ${sha}::bytea)
      OR EXISTS (SELECT 1 FROM web_orders WHERE receipt_sha = ${sha}::bytea AND id IS DISTINCT FROM ${exceptOrder}::uuid) AS photo`))!;
  return [...(x.ref ? ['reference_repeated'] : []), ...(x.photo ? ['receipt_repeated'] : [])];
}
interface Issue {
  ev: Row; shop: Row; tt: Row; sellerId: string; buyerId: string; forBuyer: boolean; people: Person[]; ticketId: string; dayIds: string[]; typeIds: string[]; key: string; fingerprint: Buffer; privacyAt: Date;
  payment: { key: string; label: string; usd: number; rate: number | null; bs: number | null; reference: string | null; receiptId: string | null; warnings: string[]; verifiedAt?: Date };
  order?: { id: string; price: number };
}
/** Convierte un boleto apartado en una venta con su pago, sus entradas y sus QR */
export async function issue(t: Tx, d: Deps, o: Issue) {
  const now = d.now(), p = o.payment;
  const sale = (await t.one(sql`INSERT INTO sales (event_id, op_code, shop_id, seller_id, buyer_id, ticket_type_id, price_usd, commission_usd, idempotency_key, request_hash, privacy_accepted_at, web_order_id, created_at)
    VALUES (${o.ev.id}, ${newCode('OP')}, ${o.shop.id}, ${o.sellerId}, ${o.buyerId}, ${o.tt.id}, ${o.order?.price ?? o.tt.price_usd}, ${o.shop.commission_usd}, ${o.key}, ${o.fingerprint}, ${o.privacyAt}, ${o.order?.id ?? null}, ${now}) RETURNING id, op_code`))!;
  await t.run(sql`INSERT INTO payments (sale_id, shop_id, method_key, method_label, amount_usd, bs_per_usd, amount_bs, reference, receipt_id, warnings, status, reviewed_by, reviewed_at)
    VALUES (${sale.id}, ${o.shop.id}, ${p.key}, ${p.label}, ${p.usd}, ${p.rate}, ${p.bs}, ${p.reference}, ${p.receiptId}, ${p.warnings}, ${p.verifiedAt ? 'verified' : 'reported'}, ${p.verifiedAt ? o.sellerId : null}, ${p.verifiedAt ?? null})`);
  // Segunda barrera: si el boleto dejó de estar apartado para esto, la venta entera se deshace
  if (!(await t.run(sql`UPDATE tickets SET status = 'sold', sale_id = ${sale.id} WHERE id = ${o.ticketId} AND status = ${o.order ? 'held' : 'available'} AND web_order_id IS NOT DISTINCT FROM ${o.order?.id ?? null}::uuid`))) throw conflict('ticket_taken', 'Ese boleto acaba de venderse. Inténtalo de nuevo.');
  const entries = [];
  for (const [i, x] of o.people.entries()) {
    const personId = o.forBuyer && i === 0 ? o.buyerId : await insertPerson(t, d.crypto, x);
    entries.push(await createEntry(t, d, { eventId: o.ev.id, ticketId: o.ticketId, saleId: sale.id, seq: i + 1, typeId: o.typeIds[i]!, person: x, personId, dayIds: o.dayIds, by: o.sellerId }));
  }
  return { id: sale.id as string, opCode: sale.op_code as string, entries };
}

async function designsOf(t: Tx, saleId: string) {
  const out = [];
  for (const e of await t.rows(sql`SELECT e.ticket_type_id, s.ticket_type_id AS sale_type FROM ticket_entitlements e JOIN sales s ON s.id = e.sale_id WHERE e.sale_id = ${saleId} ORDER BY e.seq`)) out.push(await designFor(t, e.sale_type, e.ticket_type_id));
  return out;
}

async function saleDetail(t: Tx, d: Deps, saleId: string, o: { qr: boolean; personal: boolean }) {
  const s = await t.one(sql`SELECT s.*, tt.name AS type, sh.name AS shop, us.name AS seller, p.method_label, p.amount_usd, p.amount_bs, p.bs_per_usd, p.reference, p.status AS payment_status, p.warnings, p.receipt_id, c.created_at AS receipt_at
    FROM sales s JOIN payments p ON p.sale_id = s.id JOIN ticket_types tt ON tt.id = s.ticket_type_id JOIN shops sh ON sh.id = s.shop_id JOIN users us ON us.id = s.seller_id LEFT JOIN payment_receipts c ON c.id = p.receipt_id WHERE s.id = ${saleId}`);
  if (!s) throw notFound('No encontramos esa venta'); // también cuando es de otra tienda: no se revela que existe
  const show = (p: Row) => ({ name: `${p.first_name} ${p.last_name}`, document: o.personal ? fullDocument(d.crypto, p) : maskedDocument(p), ...(o.personal ? { phone: d.crypto.decrypt(p.phone_enc), email: p.email } : {}), ...(p.guardian_name ? { guardian: p.guardian_name } : {}) });
  const entries = await t.rows(sql`SELECT e.*, p.first_name, p.last_name, p.document_type, p.document_enc, p.document_last, p.phone_enc, p.email, p.guardian_name, tt.name AS type,
      ARRAY(SELECT v.day::text FROM entitlement_days x JOIN event_days v ON v.id = x.event_day_id WHERE x.entitlement_id = e.id ORDER BY v.day) AS days,
      coalesce((SELECT json_agg(json_build_object('day', v.day, 'at', c.created_at, 'gate', c.gate) ORDER BY v.day) FROM check_ins c JOIN event_days v ON v.id = c.event_day_id WHERE c.entitlement_id = e.id), '[]') AS "checkIns"
    FROM ticket_entitlements e JOIN people p ON p.id = e.person_id JOIN ticket_types tt ON tt.id = e.ticket_type_id WHERE e.sale_id = ${saleId} ORDER BY e.seq`);
  const designs = o.qr ? (await designsOf(t, saleId)).map(publicDesign) : [];
  return {
    id: s.id, opCode: s.op_code, status: s.status, voidReason: s.void_reason, type: s.type, priceUsd: s.price_usd, shop: s.shop, seller: s.seller, createdAt: s.created_at,
    buyer: show((await t.one(sql`SELECT * FROM people WHERE id = ${s.buyer_id}`))!),
    payment: { method: s.method_label, amountUsd: s.amount_usd, amountBs: s.amount_bs, bsPerUsd: s.bs_per_usd, reference: s.reference, status: s.payment_status, warnings: s.warnings, hasReceipt: !!s.receipt_id, receiptAt: s.receipt_at },
    entries: entries.map((e, i) => ({ design: designs[i], date: daysText(e.days), id: e.id, code: e.code, type: e.type, days: e.days, status: e.status, statusReason: e.status_reason, attendee: show(e), checkIns: e.checkIns, qr: o.qr && e.status === 'active' ? qrOf(d, e) : undefined })),
  };
}
