import { createHmac, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { audit, can, currentEvent, me, requireOpen, type App, type Deps } from '../context.ts';
import { sha256 } from '../crypto.ts';
import { toCsv } from '../csv.ts';
import { PDF_MAX, readable, toPdf, toXlsx } from '../export.ts';
import { sql, type Row, type Sql, type Tx } from '../db.ts';
import { conflict, forbidden, notFound } from '../errors.ts';
import { standAlerts } from './stands.ts';
import { fullDocument, idParam, maskedDocument, page, text } from '../inputs.ts';

const eligibleSql = (eventId: string) => sql`
  SELECT p.id, p.display_name AS name, p.lp_code AS code, p.xp_total AS xp,
    concat_ws(' y ', CASE WHEN p.rank_key = top.key THEN 'Rango ' || top.key END, CASE WHEN v.n > 0 THEN 'Boleto con sorteo' END) AS reason
  FROM participant_profiles p
  CROSS JOIN (SELECT key FROM rank_levels WHERE event_id = ${eventId} ORDER BY min_xp DESC LIMIT 1) top
  CROSS JOIN LATERAL (SELECT count(*) FILTER (WHERE tt.raffle_eligible) AS n, count(*) AS active FROM ticket_entitlements e JOIN ticket_types tt ON tt.id = e.ticket_type_id WHERE e.profile_id = p.id AND e.status = 'active') v
  WHERE p.event_id = ${eventId} AND v.active > 0 AND (p.rank_key = top.key OR v.n > 0) ORDER BY p.lp_code`;

/** Ganador verificable: HMAC(semilla, huella de la lista) sin sesgo. Cualquiera puede repetir el cálculo con los datos publicados. */
export function pickWinner(seed: Buffer, listHash: Buffer, n: number) {
  const max = Math.floor(2 ** 48 / n) * n;
  for (let i = 0; ; i++) {
    const v = createHmac('sha256', seed).update(listHash).update(String(i)).digest().readUIntBE(0, 6);
    if (v < max) return (v % n) + 1;
  }
}

export function reportRoutes(app: App, d: Deps) {
  // ───────── Sorteo
  const raffleTag = { tags: ['raffles'] }, perm = { perm: 'raffle.manage' };
  app.get('/raffles/eligible', { config: { access: perm }, schema: raffleTag }, async () => d.db.tx('all', async (t) => t.rows(eligibleSql((await currentEvent(t)).id))));
  app.get('/raffles', { config: { access: perm }, schema: raffleTag }, async () => d.db.tx('all', async (t) => (await t.rows(sql`
    SELECT r.id, r.name, r.prize, r.status, r.frozen_at AS "frozenAt", encode(r.seed_commit, 'hex') AS "seedCommit", encode(r.list_hash, 'hex') AS "listHash", (SELECT count(*)::int FROM raffle_entries WHERE raffle_id = r.id) AS entries,
      w.position, w.seed_hex AS seed, w.created_at AS "drawnAt", u.name AS "drawnBy", p.display_name AS winner, p.lp_code AS "winnerCode", y.created_at AS "deliveredAt", y.notes AS "deliveryNotes"
    FROM raffles r LEFT JOIN raffle_results w ON w.raffle_id = r.id LEFT JOIN users u ON u.id = w.drawn_by LEFT JOIN raffle_entries e ON e.raffle_id = r.id AND e.position = w.position LEFT JOIN participant_profiles p ON p.id = e.profile_id LEFT JOIN raffle_deliveries y ON y.raffle_id = r.id
    WHERE r.event_id = ${(await currentEvent(t)).id} ORDER BY r.created_at DESC`))));
  app.post('/raffles', { config: { access: perm }, schema: { ...raffleTag, body: z.object({ name: text(120), prize: text(300) }) } }, async (r, reply) => d.db.tx('none', async (t) => {
    const ev = await currentEvent(t), x = (await t.one(sql`INSERT INTO raffles (event_id, name, prize) VALUES (${ev.id}, ${r.body.name}, ${r.body.prize}) RETURNING id, status`))!;
    await audit(t, d, r, 'raffle.created', { entity: 'raffle', id: x.id, eventId: ev.id, detail: r.body });
    reply.status(201);
    return x;
  }));
  const raffle = async (t: Tx, id: string, status: string) => {
    const x = await t.one(sql`SELECT * FROM raffles WHERE id = ${id} FOR UPDATE`);
    if (!x) throw notFound();
    if (x.status !== status) throw conflict('raffle_state', { draft: 'La lista ya se congeló', frozen: x.status === 'drawn' ? 'El sorteo ya se realizó' : 'Primero congela la lista', drawn: 'El sorteo todavía no se ha realizado' }[status]!);
    return x;
  };
  app.post('/raffles/:id/freeze', { config: { access: perm, stepUp: true }, schema: { ...raffleTag, params: idParam } }, async (r) => d.db.tx('all', async (t) => {
    const x = await raffle(t, r.params.id, 'draft');
    await requireOpen(t, x.event_id, 'raffle', d.now());
    const list = await t.rows(eligibleSql(x.event_id));
    if (!list.length) throw conflict('raffle_empty', 'No hay participantes elegibles');
    // Se publica la huella de la semilla ANTES de sortear: después nadie puede cambiarla
    const seed = randomBytes(32), listHash = sha256(list.map((p, i) => `${i + 1}:${p.code}`).join('\n'));
    for (const [i, p] of list.entries()) await t.run(sql`INSERT INTO raffle_entries VALUES (${x.id}, ${i + 1}, ${p.id}, ${p.reason})`);
    await t.run(sql`UPDATE raffles SET status = 'frozen', seed_commit = ${sha256(seed)}, seed_enc = ${d.crypto.encrypt(seed)}, list_hash = ${listHash}, frozen_at = ${d.now()}, frozen_by = ${me(r).id} WHERE id = ${x.id}`);
    await audit(t, d, r, 'raffle.frozen', { entity: 'raffle', id: x.id, eventId: x.event_id, detail: { entries: list.length, listHash: listHash.toString('hex'), seedCommit: sha256(seed).toString('hex') } });
    return { entries: list.length, listHash: listHash.toString('hex'), seedCommit: sha256(seed).toString('hex') };
  }));
  app.post('/raffles/:id/draw', { config: { access: perm, stepUp: true }, schema: { ...raffleTag, params: idParam } }, async (r) => d.db.tx('all', async (t) => {
    const x = await raffle(t, r.params.id, 'frozen'), n = (await t.one(sql`SELECT count(*)::int AS n FROM raffle_entries WHERE raffle_id = ${x.id}`))!.n;
    await requireOpen(t, x.event_id, 'raffle', d.now());
    const seed = d.crypto.decryptBytes(x.seed_enc), position = pickWinner(seed, x.list_hash, n);
    await t.run(sql`INSERT INTO raffle_results VALUES (${x.id}, ${position}, ${seed.toString('hex')}, ${me(r).id}, ${d.now()})`);
    await t.run(sql`UPDATE raffles SET status = 'drawn' WHERE id = ${x.id}`);
    const w = (await t.one(sql`SELECT p.display_name AS name, p.lp_code AS code, e.reason FROM raffle_entries e JOIN participant_profiles p ON p.id = e.profile_id WHERE e.raffle_id = ${x.id} AND e.position = ${position}`))!;
    await audit(t, d, r, 'raffle.drawn', { entity: 'raffle', id: x.id, eventId: x.event_id, detail: { position, winner: w.code } });
    return { winner: w, position, entries: n, seed: seed.toString('hex') };
  }));
  app.post('/raffles/:id/deliver', { config: { access: perm }, schema: { ...raffleTag, params: idParam, body: z.object({ notes: text(500) }) } }, async (r) => d.db.tx('none', async (t) => {
    const x = await raffle(t, r.params.id, 'drawn');
    if (!(await t.run(sql`INSERT INTO raffle_deliveries VALUES (${x.id}, ${r.body.notes}, ${me(r).id}, ${d.now()}) ON CONFLICT DO NOTHING`))) throw conflict('already_delivered', 'La entrega ya está registrada');
    await audit(t, d, r, 'raffle.delivered', { entity: 'raffle', id: x.id, eventId: x.event_id, detail: r.body });
    return { ok: true };
  }));

  // ───────── Panel general
  app.get('/reports/summary', { config: { access: { perm: 'reports.read' } }, schema: { tags: ['reports'] } }, async () => d.db.tx('all', async (t) => {
    const ev = (await currentEvent(t)).id;
    return {
      ...(await t.one(sql`SELECT
        (SELECT count(*)::int FROM tickets WHERE event_id = ${ev}) AS generated, (SELECT count(*)::int FROM tickets WHERE event_id = ${ev} AND status = 'sold') AS sold, (SELECT count(*)::int FROM tickets WHERE event_id = ${ev} AND status = 'available') AS available,
        (SELECT count(DISTINCT c.entitlement_id)::int FROM check_ins c JOIN ticket_entitlements e ON e.id = c.entitlement_id WHERE e.event_id = ${ev}) AS "entriesUsed",
        (SELECT count(DISTINCT profile_id)::int FROM ticket_entitlements WHERE event_id = ${ev} AND status <> 'revoked') AS "uniqueAttendees",
        (SELECT coalesce(sum(p.amount_usd), 0) FROM payments p JOIN sales s ON s.id = p.sale_id WHERE s.event_id = ${ev} AND s.status = 'confirmed') AS "revenueUsd",
        (SELECT count(*)::int FROM payments p JOIN sales s ON s.id = p.sale_id WHERE s.event_id = ${ev} AND s.status = 'confirmed' AND p.status = 'reported') AS "paymentsToReview", (SELECT count(*)::int FROM web_orders WHERE event_id = ${ev} AND status = 'pending') AS "ordersToReview",
        (SELECT count(*)::int FROM participant_profiles WHERE event_id = ${ev}) AS profiles, (SELECT coalesce(sum(xp), 0)::int FROM experience_transactions WHERE event_id = ${ev}) AS xp,
        (SELECT count(*)::int FROM mission_completions c JOIN missions m ON m.id = c.mission_id WHERE m.event_id = ${ev}) AS "missionsCompleted",
        (SELECT count(*)::int FROM shops WHERE event_id = ${ev} AND status = 'active' AND category <> 'patrocinador') AS "activeShops", (SELECT count(*)::int FROM shops WHERE event_id = ${ev} AND status = 'active' AND category = 'patrocinador') AS "activeSponsors",
        (SELECT count(*)::int FROM notifications WHERE status = 'failed') AS "mailFailed", (SELECT count(*)::int FROM notifications WHERE status = 'pending' AND created_at < ${new Date(d.now().getTime() - 10 * 60_000)}) AS "mailWaiting"`)),
      ...(await standAlerts(t, d, ev)),
      byShop: await t.rows(sql`SELECT sh.name, count(*)::int AS tickets, sum(p.amount_usd) AS "revenueUsd" FROM sales s JOIN shops sh ON sh.id = s.shop_id JOIN payments p ON p.sale_id = s.id WHERE s.event_id = ${ev} AND s.status = 'confirmed' GROUP BY sh.name ORDER BY 2 DESC`),
      byType: await t.rows(sql`SELECT tt.name, count(*)::int AS tickets, sum(p.amount_usd) AS "revenueUsd" FROM sales s JOIN ticket_types tt ON tt.id = s.ticket_type_id JOIN payments p ON p.sale_id = s.id WHERE s.event_id = ${ev} AND s.status = 'confirmed' GROUP BY tt.name ORDER BY 2 DESC`),
      byDay: await t.rows(sql`SELECT v.day, count(c.id)::int AS admitted FROM event_days v LEFT JOIN check_ins c ON c.event_day_id = v.id WHERE v.event_id = ${ev} GROUP BY v.day ORDER BY v.day`),
      byRank: await t.rows(sql`SELECT l.key AS rank, count(p.id)::int AS participants FROM rank_levels l LEFT JOIN participant_profiles p ON p.event_id = l.event_id AND p.rank_key = l.key WHERE l.event_id = ${ev} GROUP BY l.key, l.min_xp ORDER BY l.min_xp`),
    };
  }));

  /** Vuelve a poner en cola los correos que agotaron sus intentos */
  app.post('/notifications/retry', { config: { access: { perm: 'events.manage' } }, schema: { tags: ['reports'] } }, async (r) => d.db.tx('all', async (t) => {
    const n = await t.run(sql`UPDATE notifications SET status = 'pending', attempts = 0, next_attempt_at = ${d.now()} WHERE status = 'failed'`);
    await audit(t, d, r, 'mail.retried', { detail: { rows: n } });
    return { queued: n };
  }));

  // ───────── Exportaciones en CSV, Excel y PDF
  const P = sql`q.first_name AS nombre, q.last_name AS apellido, q.document_type, q.document_enc, q.document_last, q.phone_enc, q.email AS correo`;
  const tickets = (ev: string, w: Sql) => sql`SELECT k.code AS codigo_lote, b.name AS lote, tt.name AS tipo, k.status AS estado FROM tickets k JOIN ticket_batches b ON b.id = k.batch_id JOIN ticket_types tt ON tt.id = k.ticket_type_id WHERE k.event_id = ${ev} AND ${w} ORDER BY b.created_at, k.code`;
  const REPORTS: Record<string, (ev: string) => Sql> = {
    'boletos-generados': (ev) => tickets(ev, sql`true`), 'boletos-vendidos': (ev) => tickets(ev, sql`k.status = 'sold'`), 'boletos-disponibles': (ev) => tickets(ev, sql`k.status = 'available'`),
    'boletos-bloqueados': (ev) => sql`SELECT e.code AS entrada, tt.name AS tipo, e.status AS estado, e.status_reason AS motivo, ${P} FROM ticket_entitlements e JOIN ticket_types tt ON tt.id = e.ticket_type_id JOIN people q ON q.id = e.person_id WHERE e.event_id = ${ev} AND e.status <> 'active' ORDER BY e.code`,
    compradores: (ev) => sql`SELECT s.op_code AS operacion, s.created_at AS fecha, sh.name AS tienda, s.status AS estado, ${P} FROM sales s JOIN shops sh ON sh.id = s.shop_id JOIN people q ON q.id = s.buyer_id WHERE s.event_id = ${ev} ORDER BY s.created_at`,
    asistentes: (ev) => sql`SELECT e.code AS entrada, tt.name AS tipo, e.status AS estado, s.op_code AS operacion, ${P} FROM ticket_entitlements e JOIN sales s ON s.id = e.sale_id JOIN ticket_types tt ON tt.id = e.ticket_type_id JOIN people q ON q.id = e.person_id WHERE e.event_id = ${ev} ORDER BY q.last_name, q.first_name`,
    'asistentes-unicos': (ev) => sql`SELECT p.lp_code AS level_pass, count(e.id)::int AS entradas, max(p.display_name) AS nombre FROM participant_profiles p JOIN ticket_entitlements e ON e.profile_id = p.id AND e.status <> 'revoked' WHERE p.event_id = ${ev} GROUP BY p.id ORDER BY 3`,
    'ventas-por-tienda': (ev) => sql`SELECT sh.name AS tienda, sh.category AS categoria, count(*)::int AS boletos, sum(p.amount_usd) AS total_usd, sum(p.amount_bs) AS total_bs, sum(s.commission_usd) AS comision_usd FROM sales s JOIN shops sh ON sh.id = s.shop_id JOIN payments p ON p.sale_id = s.id WHERE s.event_id = ${ev} AND s.status = 'confirmed' GROUP BY sh.id ORDER BY 3 DESC`,
    'ventas-por-tipo': (ev) => sql`SELECT tt.name AS tipo, count(*)::int AS boletos, sum(p.amount_usd) AS total_usd FROM sales s JOIN ticket_types tt ON tt.id = s.ticket_type_id JOIN payments p ON p.sale_id = s.id WHERE s.event_id = ${ev} AND s.status = 'confirmed' GROUP BY tt.id ORDER BY 2 DESC`,
    'check-ins': (ev) => sql`SELECT v.day AS dia, c.created_at AS hora, c.gate AS puerta, u.name AS staff, e.code AS entrada, tt.name AS tipo, ${P} FROM check_ins c JOIN event_days v ON v.id = c.event_day_id JOIN ticket_entitlements e ON e.id = c.entitlement_id JOIN ticket_types tt ON tt.id = e.ticket_type_id JOIN people q ON q.id = e.person_id JOIN users u ON u.id = c.staff_id WHERE v.event_id = ${ev} ORDER BY c.created_at`,
    misiones: (ev) => sql`SELECT m.name AS mision, s.name AS tienda, p.lp_code AS level_pass, p.display_name AS participante, u.name AS registro, c.created_at AS hora FROM mission_completions c JOIN missions m ON m.id = c.mission_id JOIN shops s ON s.id = c.shop_id JOIN participant_profiles p ON p.id = c.profile_id JOIN users u ON u.id = c.user_id WHERE m.event_id = ${ev} ORDER BY c.created_at`,
    xp: (ev) => sql`SELECT x.created_at AS hora, x.kind AS movimiento, x.xp, p.lp_code AS level_pass, s.name AS tienda, u.name AS registro, x.reason AS motivo FROM experience_transactions x JOIN participant_profiles p ON p.id = x.profile_id LEFT JOIN shops s ON s.id = x.shop_id JOIN users u ON u.id = x.user_id WHERE x.event_id = ${ev} ORDER BY x.created_at`,
    rangos: (ev) => sql`SELECT rank_key AS rango, xp_total AS xp, lp_code AS level_pass, display_name AS participante FROM participant_profiles WHERE event_id = ${ev} ORDER BY xp_total DESC, lp_code`,
    'elegibles-sorteo': (ev) => sql`SELECT name AS participante, code AS level_pass, xp, reason AS motivo FROM (${eligibleSql(ev)}) z`,
  };
  app.get('/reports/:name', { config: { access: { perm: 'reports.read' } }, schema: { tags: ['reports'], params: z.object({ name: z.string().regex(/^[a-z-]+\.(csv|xlsx|pdf)$/) }), querystring: z.object({ personalData: z.enum(['1']).optional(), day: z.iso.date().optional() }) } }, async (r, reply) => {
    const [name = '', format] = r.params.name.split('.'), make = REPORTS[name], full = !!r.query.personalData;
    if (!make || !Object.hasOwn(REPORTS, name)) throw notFound('Ese reporte no existe');
    if (full && !can(me(r), 'reports.personal_data')) throw forbidden('No puedes exportar cédulas y teléfonos completos');
    const { rows, ev } = await d.db.tx('all', async (t) => {
      const ev = await currentEvent(t), list = (await t.rows(make(ev.id))).filter((x) => !r.query.day || !('dia' in x) || x.dia === r.query.day);
      await audit(t, d, r, 'report.exported', { entity: 'report', id: name, eventId: ev.id, detail: { rows: list.length, format, personalData: full, day: r.query.day } });
      return { rows: list, ev };
    });
    const out = rows.map(readable).map((x: Row) => {
      if (!x.document_enc) return x;
      const { document_type, document_enc, document_last, phone_enc, correo, ...rest } = x, phone = d.crypto.decrypt(phone_enc);
      return { ...rest, documento: full ? fullDocument(d.crypto, x) : maskedDocument(x), telefono: full ? phone : '•••' + phone.slice(-3), correo: full ? correo : correo?.replace(/^(.).*@/, '$1•••@') };
    });
    reply.header('content-disposition', `attachment; filename="${name}.${format}"`);
    const label = name[0]!.toUpperCase() + name.slice(1).replaceAll('-', ' ');
    if (format === 'xlsx') return reply.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(await toXlsx(out, label, ev.timezone));
    if (format === 'pdf') {
      if (out.length > PDF_MAX) throw conflict('too_many_rows', `Son ${out.length} filas: descárgalo en Excel o CSV`);
      return reply.type('application/pdf').send(await toPdf(out, { title: label, event: ev.name, by: me(r).name, at: d.now(), tz: ev.timezone }));
    }
    return reply.type('text/csv; charset=utf-8').send(toCsv(out));
  });

  app.get('/audit', { config: { access: { perm: 'audit.read' } }, schema: { tags: ['audit'], querystring: page.extend({ action: text(60).optional(), userId: z.uuid().optional(), entityId: text(80).optional(), suspicious: z.enum(['1']).optional() }) } }, async (r) => d.db.tx('none', (t) => {
    const f = r.query;
    return t.rows(sql`SELECT a.id, a.action, a.entity, a.entity_id AS "entityId", a.detail, a.suspicious, a.ip, a.created_at AS at, u.name AS by, s.name AS shop FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id LEFT JOIN shops s ON s.id = a.shop_id
      WHERE (${f.action ?? null}::text IS NULL OR a.action = ${f.action ?? null}) AND (${f.userId ?? null}::uuid IS NULL OR a.user_id = ${f.userId ?? null}) AND (${f.entityId ?? null}::text IS NULL OR a.entity_id = ${f.entityId ?? null}) AND (${!f.suspicious} OR a.suspicious)
      ORDER BY a.id DESC LIMIT ${f.limit} OFFSET ${f.offset}`);
  }));
}
