import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { audit, currentEvent, me, requireOpen, windowState, type App, type Deps } from '../context.ts';
import { newCode, sha256 } from '../crypto.ts';
import { sql, type Row, type Tx } from '../db.ts';
import { AppError, bad, conflict, notFound } from '../errors.ts';
import { day, documentHash, id, idParam, insertPerson, page, person, reason, text, type Person } from '../inputs.ts';
import { notify } from '../notify.ts';
import { cleanPhoto, contents, freeTickets, issue, lastRate, onSale, quote, repeated, tooLarge } from './sales.ts';

/**
 * Venta en la web: la persona elige, paga a la cuenta que ve y envía su comprobante.
 *   1. El pedido aparta los boletos. Todavía no hay venta ni QR.
 *   2. Administración confirma que el dinero llegó: nacen las ventas y sale el correo con los QR.
 *   3. O lo rechaza con un motivo: los boletos vuelven a estar disponibles y la persona recibe un aviso.
 */
const MAX_TICKETS = 6, MAX_PENDING = 3, cents = (n: number) => Math.round(n * 100) / 100;
const tag = { tags: ['web-sales'] }, review = { perm: 'payments.review' };

const orderBody = z.object({
  ticketTypeId: id, quantity: z.number().int().min(1).max(MAX_TICKETS), day: day.optional(),
  buyer: person.refine((p) => p.email, { path: ['email'], message: 'Escribe tu correo: ahí llega el boleto' }),
  forBuyer: z.boolean(),
  attendees: z.array(person).max(60).default([]),
  payment: z.object({ method: text(40), reference: text(80).optional() }),
  acceptsPrivacy: z.literal(true, 'Debes aceptar el aviso de privacidad'),
});

/** En la web solo se ofrece lo que se puede pagar a distancia y comprobar después: con cuenta cargada y referencia o foto */
const online = (d: Deps, m: Row) => m.enabled && (m.needs_reference || m.needs_receipt) && accountOf(d, m).length > 0;
const accountOf = (d: Deps, m: Row): { label: string; value: string }[] => m.details_enc ? JSON.parse(d.crypto.decrypt(m.details_enc)) : [];
const webShop = async (t: Tx, eventId: string) => (await t.one(sql`SELECT * FROM shops WHERE event_id = ${eventId} AND web`))
  ?? (await t.one(sql`INSERT INTO shops (event_id, name, category, web) VALUES (${eventId}, 'Venta en la web', 'taquilla', true) ON CONFLICT (event_id) WHERE web DO UPDATE SET web = true RETURNING *`))!;
/** El enlace del comprador sale de su propia llave: si reintenta porque se cortó la señal, recibe el mismo */
const tokenOf = (d: Deps, key: string) => d.crypto.hash('web_order_token', key).toString('base64url');
const hashOf = (d: Deps, token: string) => d.crypto.hash('web_order', token);

export function webSaleRoutes(app: App, d: Deps) {
  // ───────── Lo que ve cualquiera
  let shown: { at: number; value: Promise<Row> } | null = null;
  const catalog = async (): Promise<Row> => d.db.tx('none', async (t) => {
    const ev = await currentEvent(t), now = d.now(), shop = await webShop(t, ev.id), rate = await lastRate(t, ev.id);
    const w = await t.one(sql`SELECT * FROM scheduled_activations WHERE event_id = ${ev.id} AND module = 'sales'`), state = shop.status === 'active' ? windowState(w, now) : 'suspended';
    const methods = (await t.rows(sql`SELECT * FROM payment_methods WHERE event_id = ${ev.id} ORDER BY sort`)).filter((m) => online(d, m));
    const types = await t.rows(sql`SELECT tt.*, coalesce((SELECT sum(quantity)::int FROM ticket_type_components WHERE ticket_type_id = tt.id), 1) AS entries,
        EXISTS (SELECT 1 FROM tickets k JOIN ticket_batches b ON b.id = k.batch_id WHERE k.ticket_type_id = tt.id AND k.status = 'available' AND (b.valid_from IS NULL OR b.valid_from <= ${now}) AND (b.valid_to IS NULL OR b.valid_to > ${now})) AS stock
      FROM ticket_types tt WHERE event_id = ${ev.id} AND active AND price_usd IS NOT NULL ORDER BY sort, name`);
    return {
      event: { name: ev.name, startsOn: ev.starts_on, endsOn: ev.ends_on, location: ev.location }, state, opensAt: state === 'scheduled' ? w!.opens_at : null, maxTickets: MAX_TICKETS, bsPerUsd: rate,
      days: await t.rows(sql`SELECT day FROM event_days WHERE event_id = ${ev.id} ORDER BY day`),
      types: types.map((x) => ({
        id: x.id, name: x.name, priceUsd: x.price_usd, needsDay: x.access_mode === 'single_day', entries: x.entries, perks: x.perks,
        unavailable: (x.sale_from && now < x.sale_from) || (x.sale_to && now >= x.sale_to) ? 'Fuera de sus fechas de venta' : !x.stock ? 'Agotado' : null,
        payments: methods.map((m) => ({ method: m.key, ...quote(x.price_usd, m, rate), allowed: x.price_usd >= m.min_usd && (m.currency !== 'VES' || rate !== null) })),
      })),
      // Las cuentas solo se muestran mientras se puede comprar
      methods: state !== 'active' ? [] : methods.map((m) => ({ key: m.key, label: m.label, currency: m.currency, needsReference: m.needs_reference, needsReceipt: m.needs_receipt, minUsd: m.min_usd, surchargePct: m.surcharge_pct, instructions: m.instructions, account: accountOf(d, m) })),
    };
  });
  app.get('/public/catalog', { config: { access: 'public' }, schema: tag }, async (_r, reply) => {
    // Al abrir la venta lo piden miles a la vez: cada copia del servidor consulta la base como mucho una vez cada dos segundos
    const at = d.now().getTime();
    if (!shown || at < shown.at || at - shown.at >= 2000) { const mine = shown = { at, value: catalog() }; mine.value.catch(() => { if (shown === mine) shown = null; }); }
    reply.header('cache-control', 'public, max-age=2');
    return shown.value;
  });

  app.post('/public/orders', {
    config: { access: 'public', rateLimit: { max: 60, timeWindow: 10 * 60_000 } },
    schema: { ...tag, consumes: ['multipart/form-data'], description: 'Campo «order» (JSON) y, si el método lo pide, «file» con el comprobante. Requiere Idempotency-Key (UUID).', headers: z.object({ 'idempotency-key': id }) },
  }, async (r, reply) => {
    let json = '', raw: Buffer | null = null;
    for await (const p of r.parts()) {
      if (p.type === 'file') raw = await p.toBuffer().catch(tooLarge); else if (p.fieldname === 'order') json = String(p.value);
    }
    let given: unknown;
    try { given = JSON.parse(json); } catch { throw bad('order_missing', 'Faltan los datos del pedido'); }
    const parsed = orderBody.safeParse(given);
    if (!parsed.success) throw new AppError(400, 'validation', 'Revisa los datos', { fields: parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })) });
    const b = parsed.data, key = r.headers['idempotency-key'], fingerprint = sha256(JSON.stringify(b)), token = tokenOf(d, key), url = `${d.cfg.APP_ORIGIN}/pedido#${token}`;
    const shop = await d.db.tx('none', async (t) => webShop(t, (await currentEvent(t)).id)), scope = { shops: [shop.id as string] };
    const answer = (o: Row) => { if (!o.request_hash.equals(fingerprint)) throw conflict('idempotency_mismatch', 'Ese pedido ya se envió con otros datos'); reply.status(201); return { opCode: o.op_code as string, token }; };
    const seen = await d.db.tx(scope, (t) => t.one(sql`SELECT op_code, request_hash FROM web_orders WHERE idempotency_key = ${key}`));
    if (seen) return answer(seen);

    // La foto se guarda antes de abrir la transacción: ninguna espera al almacén retiene boletos
    const img = raw?.length ? await cleanPhoto(raw) : null, photo = img ? { key: `receipts/${shop.event_id}/${randomUUID()}`, sha: sha256(raw!), bytes: img.length } : null;
    if (photo) { await d.db.tx(scope, (t) => check(t, d, b, shop, true)); await d.storage.put(photo.key, img!); }
    return answer(await d.db.tx(scope, async (t) => {
      await t.run(sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 2))`);
      const prev = await t.one(sql`SELECT op_code, request_hash FROM web_orders WHERE idempotency_key = ${key}`);
      if (prev) return prev;
      const now = d.now(), { ev, tt, m, rate, buyerHash } = await check(t, d, b, shop, !!photo), q = quote(tt.price_usd, m, rate), reference = b.payment.reference?.toUpperCase() ?? null;
      const list = await freeTickets(t, tt.id, b.quantity, now);
      if (list.length < b.quantity) throw conflict('sold_out', list.length ? `Solo ${list.length === 1 ? 'queda 1 boleto' : `quedan ${list.length} boletos`} «${tt.name}»` : `Se agotaron los boletos «${tt.name}»`);
      await t.run(sql`SELECT set_config('app.scope', 'all', true)`);
      const warnings = await repeated(t, m.key, reference, photo?.sha ?? null);
      await t.run(sql`SELECT set_config('app.scope', 'shops', true)`);
      const name = `${b.buyer.firstName} ${b.buyer.lastName}`;
      const o = (await t.one(sql`INSERT INTO web_orders (event_id, shop_id, op_code, token_hash, ticket_type_id, quantity, day, people_enc, buyer_name, buyer_email, buyer_hash, method_key, method_label, price_usd, unit_usd, unit_bs, bs_per_usd, reference, receipt_key, receipt_sha, receipt_bytes, warnings, idempotency_key, request_hash, privacy_accepted_at, created_at)
        VALUES (${ev.id}, ${shop.id}, ${newCode('PW')}, ${hashOf(d, token)}, ${tt.id}, ${b.quantity}, ${b.day ?? null}, ${d.crypto.encrypt(JSON.stringify({ buyer: b.buyer, forBuyer: b.forBuyer, attendees: b.attendees }))}, ${name}, ${b.buyer.email!}, ${buyerHash}, ${m.key}, ${m.label}, ${tt.price_usd}, ${q.usd}, ${q.bs},
          ${m.currency === 'VES' ? rate : null}, ${reference}, ${photo?.key ?? null}, ${photo?.sha ?? null}, ${photo?.bytes ?? null}, ${warnings}, ${key}, ${fingerprint}, ${now}, ${now}) RETURNING id, op_code, request_hash`))!;
      const held = await t.run(sql`UPDATE tickets SET status = 'held', web_order_id = ${o.id} WHERE id = ANY(${list.map((x) => x.id)}::uuid[]) AND status = 'available'`);
      if (held !== b.quantity) throw conflict('ticket_taken', 'Esos boletos acaban de venderse. Inténtalo de nuevo.');
      await notify(t, d, 'order_received', b.buyer.email!, { name: b.buyer.firstName, event: ev.name, opCode: o.op_code, type: tt.name, quantity: b.quantity, url });
      await audit(t, d, r, 'web_order.created', { entity: 'web_order', id: o.id, shopId: shop.id, eventId: ev.id, suspicious: warnings.length > 0, detail: { opCode: o.op_code, type: tt.key, quantity: b.quantity, method: m.key, amountUsd: cents(q.usd * b.quantity), warnings } });
      return o;
    }));
  });

  /** Cómo va mi pedido. El enlace es secreto y aun así no entrega cédulas, teléfonos ni QR */
  app.post('/public/orders/status', { config: { access: 'public', rateLimit: { max: 600, timeWindow: 10 * 60_000 } }, schema: { ...tag, body: z.object({ token: text(100) }) } }, async (r) => {
    const o = await d.db.tx('all', (t) => t.one(sql`SELECT o.*, tt.name AS type FROM web_orders o JOIN ticket_types tt ON tt.id = o.ticket_type_id WHERE o.token_hash = ${hashOf(d, r.body.token)}`));
    if (!o) throw notFound('No encontramos ese pedido. Abre el enlace que te enviamos por correo.');
    return { opCode: o.op_code, status: o.status, type: o.type, quantity: o.quantity, day: o.day, method: o.method_label, totalUsd: cents(o.unit_usd * o.quantity), totalBs: o.unit_bs === null ? null : cents(o.unit_bs * o.quantity), email: o.buyer_email, createdAt: o.created_at, reason: o.status === 'rejected' ? o.reason : null };
  });

  // ───────── Administración
  app.get('/web-orders', { config: { access: review }, schema: { ...tag, querystring: page.extend({ status: z.enum(['pending', 'approved', 'rejected']).default('pending') }) } }, async (r) => d.db.tx('all', async (t) => {
    const ev = await currentEvent(t), f = r.query;
    // Los pendientes, del más antiguo al más nuevo: quien pagó primero espera menos
    const rows = await t.rows(sql`SELECT o.*, tt.name AS type, u.name AS by FROM web_orders o JOIN ticket_types tt ON tt.id = o.ticket_type_id LEFT JOIN users u ON u.id = o.decided_by WHERE o.event_id = ${ev.id} AND o.status = ${f.status}
      ORDER BY CASE WHEN o.status = 'pending' THEN o.created_at END, o.decided_at DESC, o.id LIMIT ${f.limit} OFFSET ${f.offset}`);
    return { total: (await t.one(sql`SELECT count(*)::int AS n FROM web_orders WHERE event_id = ${ev.id} AND status = ${f.status}`))!.n, items: rows.map((o) => view(d, o)) };
  }));
  app.get('/web-orders/:id/receipt', { config: { access: review }, schema: { ...tag, params: idParam } }, async (r, reply) => {
    const o = await d.db.tx('all', (t) => t.one(sql`SELECT receipt_key FROM web_orders WHERE id = ${r.params.id}`));
    if (!o?.receipt_key) throw notFound('Este pedido no tiene comprobante');
    return reply.type('image/jpeg').header('cache-control', 'private, no-store').send(await d.storage.get(o.receipt_key));
  });

  app.post('/web-orders/:id/approve', { config: { access: review }, schema: { ...tag, params: idParam } }, async (r) => {
    const pre = await d.db.tx('all', (t) => t.one(sql`SELECT * FROM web_orders WHERE id = ${r.params.id}`));
    if (!pre) throw notFound();
    pending(pre);
    // Un comprobante por venta: con varios boletos, cada uno guarda su copia
    const keys: string[] = pre.receipt_key ? [pre.receipt_key] : [];
    if (keys.length && pre.quantity > 1) { const img = await d.storage.get(pre.receipt_key); for (let i = 1; i < pre.quantity; i++) { const k = `receipts/${pre.event_id}/${randomUUID()}`; await d.storage.put(k, img); keys.push(k); } }
    return d.db.tx('all', async (t) => {
      const o = pending((await t.one(sql`SELECT * FROM web_orders WHERE id = ${r.params.id} FOR UPDATE`))!), now = d.now(), by = me(r).id;
      const ev = (await t.one(sql`SELECT * FROM events WHERE id = ${o.event_id}`))!, tt = (await t.one(sql`SELECT * FROM ticket_types WHERE id = ${o.ticket_type_id}`))!;
      const { buyer, forBuyer, attendees } = JSON.parse(d.crypto.decrypt(o.people_enc)) as { buyer: Person; forBuyer: boolean; attendees: Person[] };
      const { dayIds, typeIds } = await contents(t, ev.id, tt, o.day), people = [...(forBuyer ? [buyer] : []), ...attendees], n = typeIds.length;
      if (people.length !== n * o.quantity) throw conflict('type_changed', 'El contenido de este boleto cambió después del pedido. Recházalo y pide a la persona que compre de nuevo.');
      const held = await t.rows(sql`SELECT id FROM tickets WHERE web_order_id = ${o.id} AND status = 'held' ORDER BY id FOR UPDATE`);
      if (held.length !== o.quantity) throw conflict('ticket_taken', 'Los boletos de este pedido ya no están apartados');
      if (!(await t.run(sql`UPDATE shops SET sold_count = sold_count + ${o.quantity} WHERE id = ${o.shop_id} AND (ticket_quota IS NULL OR sold_count + ${o.quantity} <= ticket_quota)`))) throw conflict('shop_quota', 'La venta en la web ya llegó a su cupo. Súbelo en «Tiendas y permisos».');
      const shop = (await t.one(sql`SELECT * FROM shops WHERE id = ${o.shop_id}`))!, warnings = await repeated(t, o.method_key, o.reference, o.receipt_sha, o.id);
      const buyerId = await insertPerson(t, d.crypto, buyer), entries = [];
      for (let i = 0; i < o.quantity; i++) {
        const receipt = keys[i] ? await t.one(sql`INSERT INTO payment_receipts (event_id, shop_id, uploaded_by, storage_key, sha256, bytes, created_at) VALUES (${ev.id}, ${o.shop_id}, ${by}, ${keys[i]}, ${o.receipt_sha}, ${o.receipt_bytes}, ${o.created_at}) RETURNING id`) : null;
        const sale = await issue(t, d, {
          ev, shop, tt, sellerId: by, buyerId, forBuyer: forBuyer && i === 0, people: people.slice(i * n, (i + 1) * n), ticketId: held[i]!.id, dayIds, typeIds, key: randomUUID(), fingerprint: o.request_hash, privacyAt: o.privacy_accepted_at,
          payment: { key: o.method_key, label: o.method_label, usd: o.unit_usd, rate: o.bs_per_usd, bs: o.unit_bs, reference: o.reference, receiptId: receipt?.id ?? null, warnings, verifiedAt: now }, order: { id: o.id, price: o.price_usd },
        });
        entries.push(...sale.entries);
      }
      await t.run(sql`UPDATE web_orders SET status = 'approved', decided_by = ${by}, decided_at = ${now} WHERE id = ${o.id}`);
      await notify(t, d, 'ticket', o.buyer_email, { event: ev.name, opCode: o.op_code, type: o.quantity > 1 ? `${o.quantity} × ${tt.name}` : tt.name, entries: entries.map(({ name, code, url }) => ({ name, code, url })) });
      await audit(t, d, r, 'web_order.approved', { entity: 'web_order', id: o.id, shopId: o.shop_id, eventId: ev.id, suspicious: warnings.length > 0, detail: { opCode: o.op_code, type: tt.key, quantity: o.quantity, amountUsd: cents(o.unit_usd * o.quantity), warnings } });
      return { ok: true };
    });
  });
  app.post('/web-orders/:id/reject', { config: { access: review }, schema: { ...tag, params: idParam, body: z.object({ reason }) } }, async (r) => d.db.tx('all', async (t) => {
    const o = await t.one(sql`SELECT o.*, tt.name AS type FROM web_orders o JOIN ticket_types tt ON tt.id = o.ticket_type_id WHERE o.id = ${r.params.id} FOR UPDATE OF o`);
    if (!o) throw notFound();
    pending(o);
    await t.run(sql`UPDATE tickets SET status = 'available', web_order_id = NULL WHERE web_order_id = ${o.id} AND status = 'held'`);
    await t.run(sql`UPDATE web_orders SET status = 'rejected', decided_by = ${me(r).id}, decided_at = ${d.now()}, reason = ${r.body.reason} WHERE id = ${o.id}`);
    await notify(t, d, 'order_rejected', o.buyer_email, { name: o.buyer_name.split(' ')[0], opCode: o.op_code, type: o.type, reason: r.body.reason, url: d.cfg.APP_ORIGIN + '/comprar' });
    await audit(t, d, r, 'web_order.rejected', { entity: 'web_order', id: o.id, shopId: o.shop_id, eventId: o.event_id, detail: { opCode: o.op_code, reason: r.body.reason } });
    return { ok: true };
  }));

  /** Si se puede comprar en la web ahora mismo y, si no, qué falta */
  app.get('/web-sales', { config: { access: review }, schema: tag }, async () => d.db.tx('none', async (t) => {
    const ev = await currentEvent(t), shop = await webShop(t, ev.id), state = windowState(await t.one(sql`SELECT * FROM scheduled_activations WHERE event_id = ${ev.id} AND module = 'sales'`), d.now());
    const methods = (await t.rows(sql`SELECT * FROM payment_methods WHERE event_id = ${ev.id}`)).filter((m) => online(d, m)), rate = await lastRate(t, ev.id);
    const stock = await t.one(sql`SELECT 1 FROM tickets k JOIN ticket_types tt ON tt.id = k.ticket_type_id WHERE tt.event_id = ${ev.id} AND tt.active AND tt.price_usd IS NOT NULL AND k.status = 'available' LIMIT 1`);
    return { url: d.cfg.APP_ORIGIN + '/comprar', paused: shop.status !== 'active', window: state, methods: methods.length, rateMissing: rate === null && methods.some((m) => m.currency === 'VES'), stock: !!stock };
  }));
  app.put('/web-sales', { config: { access: review }, schema: { ...tag, body: z.object({ paused: z.boolean() }) } }, async (r) => d.db.tx('none', async (t) => {
    const ev = await currentEvent(t), shop = await webShop(t, ev.id);
    await t.run(sql`UPDATE shops SET status = ${r.body.paused ? 'blocked' : 'active'} WHERE id = ${shop.id}`);
    await audit(t, d, r, r.body.paused ? 'web_sales.paused' : 'web_sales.resumed', { entity: 'shop', id: shop.id, shopId: shop.id, eventId: ev.id });
    shown = null;
    return { ok: true };
  }));
}

const pending = (o: Row) => { if (o.status !== 'pending') throw conflict('order_decided', o.status === 'approved' ? 'Este pedido ya se aprobó' : 'Este pedido ya se rechazó'); return o; };

/** Todo lo que se puede comprobar antes de apartar. Se repite dentro de la transacción que aparta */
async function check(t: Tx, d: Deps, b: z.output<typeof orderBody>, shop0: Row, photo: boolean) {
  const now = d.now(), ev = await currentEvent(t);
  await requireOpen(t, ev.id, 'sales', now);
  // La fila de la tienda ordena los pedidos simultáneos cuando hay un cupo que respetar
  const shop = (await t.one(sql`SELECT * FROM shops WHERE id = ${shop0.id}`))!;
  if (shop.status !== 'active') throw conflict('web_sales_paused', 'La venta en la web está en pausa. Vuelve a intentarlo más tarde.');
  const tt = await t.one(sql`SELECT * FROM ticket_types WHERE id = ${b.ticketTypeId} AND event_id = ${ev.id}`);
  onSale(tt, now);
  const { typeIds } = await contents(t, ev.id, tt, b.day), need = typeIds.length * b.quantity - (b.forBuyer ? 1 : 0);
  if (b.attendees.length !== need) throw bad('attendees', `Faltan los datos de quienes usarán los boletos: se esperan ${need} y llegaron ${b.attendees.length}`);
  const m = await t.one(sql`SELECT * FROM payment_methods WHERE event_id = ${ev.id} AND key = ${b.payment.method}`);
  if (!m || !online(d, m)) throw bad('payment_method', 'Ese método de pago no está disponible');
  if (tt.price_usd < m.min_usd) throw bad('payment_minimum', `${m.label} solo acepta compras desde ${m.min_usd} USD`);
  const rate = await lastRate(t, ev.id);
  if (m.currency === 'VES' && rate === null) throw conflict('rate_missing', 'Falta configurar la tasa del día');
  if (m.needs_reference && !b.payment.reference) throw bad('reference_required', 'Escribe la referencia del pago');
  if (m.needs_receipt && !photo) throw bad('receipt_required', 'Falta la foto del comprobante');
  // Tope por persona: nadie acapara boletos con pedidos sin revisar. El candado evita que varios a la vez lo salten
  const buyerHash = documentHash(d.crypto, b.buyer);
  for (const k of [buyerHash.toString('hex'), b.buyer.email!].sort()) await t.run(sql`SELECT pg_advisory_xact_lock(hashtextextended(${k}, 3))`);
  const open = (await t.one(sql`SELECT count(*)::int AS n FROM web_orders WHERE event_id = ${ev.id} AND status = 'pending' AND (buyer_hash = ${buyerHash} OR buyer_email = ${b.buyer.email!})`))!.n;
  if (open >= MAX_PENDING) throw conflict('too_many_pending', `Ya tienes ${open} pedidos en revisión. Espera a que confirmemos esos pagos para comprar más.`);
  if (shop.ticket_quota !== null) {
    await t.run(sql`SELECT 1 FROM shops WHERE id = ${shop.id} FOR UPDATE`);
    const held = (await t.one(sql`SELECT coalesce(sum(quantity), 0)::int AS n FROM web_orders WHERE shop_id = ${shop.id} AND status = 'pending'`))!.n;
    if (shop.sold_count + held + b.quantity > shop.ticket_quota) throw conflict('shop_quota', 'Se agotaron los boletos de la venta en la web');
  }
  return { ev, tt, m, rate, buyerHash };
}

function view(d: Deps, o: Row) {
  const x = JSON.parse(d.crypto.decrypt(o.people_enc)) as { buyer: Person; forBuyer: boolean; attendees: Person[] }, who = (p: Person) => ({ name: `${p.firstName} ${p.lastName}`, document: `${p.document.type}-${p.document.number}`, phone: p.phone, guardian: p.guardianName ?? null });
  return { id: o.id, opCode: o.op_code, status: o.status, type: o.type, quantity: o.quantity, day: o.day, buyer: { ...who(x.buyer), email: o.buyer_email }, attendees: [...(x.forBuyer ? [x.buyer] : []), ...x.attendees].map(who),
    method: o.method_label, totalUsd: cents(o.unit_usd * o.quantity), totalBs: o.unit_bs === null ? null : cents(o.unit_bs * o.quantity), reference: o.reference, hasReceipt: !!o.receipt_key, warnings: o.warnings, createdAt: o.created_at, decidedAt: o.decided_at, by: o.by, reason: o.reason };
}
