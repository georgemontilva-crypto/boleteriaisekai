import { z } from 'zod';
import { audit, can, currentEvent, me, requireOpen, requireShop, scopeOf, windowState, type App, type Deps } from '../context.ts';
import { sql, type Row, type Tx } from '../db.ts';
import { LP, lpOf, qrOf } from '../entries.ts';
import { bad, conflict, forbidden, notFound } from '../errors.ts';
import { id, idParam, instant, reason, text } from '../inputs.ts';
import { perSession } from '../session.ts';
import { daysText, designFor, publicDesign, ticketPdf } from '../ticket.ts';

const tag = { tags: ['level-pass'] };
const lpCode = z.object({ code: text(120), shopId: id.optional() });

const ranks = (t: Tx, eventId: string) => t.rows(sql`SELECT key, min_xp AS "minXp" FROM rank_levels WHERE event_id = ${eventId} ORDER BY min_xp`);
export function progress(list: Row[], xp: number) {
  const i = list.findLastIndex((x) => xp >= x.minXp), cur = list[i]!, next = list[i + 1];
  return { rank: cur.key, xp, next: next ? { rank: next.key, at: next.minXp, missing: next.minXp - xp, percent: Math.floor(((xp - cur.minXp) / (next.minXp - cur.minXp)) * 100) } : null };
}
/** Recalcula el total desde el libro de movimientos: el total guardado nunca puede separarse de la suma. */
async function applyXp(t: Tx, d: Deps, eventId: string, p: Row) {
  const total = (await t.one(sql`SELECT coalesce(sum(xp), 0)::int AS n FROM experience_transactions WHERE profile_id = ${p.id}`))!.n;
  const now = progress(await ranks(t, eventId), total);
  await t.run(sql`UPDATE participant_profiles SET xp_total = ${total}, rank_key = ${now.rank} WHERE id = ${p.id}`);
  if (now.rank !== p.rank_key) await t.run(sql`INSERT INTO rank_history (profile_id, from_rank, to_rank, xp_total, created_at) VALUES (${p.id}, ${p.rank_key}, ${now.rank}, ${total}, ${d.now()})`);
  return { ...now, previousRank: p.rank_key as string };
}
const executions = (profileId: unknown) => sql`(SELECT count(*)::int FROM mission_completions c WHERE c.mission_id = m.id AND c.profile_id = ${profileId}
  AND NOT EXISTS (SELECT 1 FROM experience_transactions a JOIN experience_transactions z ON z.reverses_id = a.id WHERE a.completion_id = c.id))`;
const missionView = sql`m.id, m.name, m.description, m.conditions, m.category, m.image_url AS "imageUrl", m.xp, m.opens_at AS "opensAt", m.closes_at AS "closesAt", m.max_per_person AS "maxPerPerson", m.max_participants AS "maxParticipants", m.status`;
const shopNames = sql`ARRAY(SELECT s.name FROM mission_shops x JOIN shops s ON s.id = x.shop_id WHERE x.mission_id = m.id ORDER BY s.name) AS shops`;

export function levelPassRoutes(app: App, d: Deps) {
  const findProfile = (t: Tx, eventId: string, code: string, lock = false) => t.one(sql`SELECT * FROM participant_profiles WHERE event_id = ${eventId}
    AND ${code.startsWith(LP) ? sql`lp_token_hash = ${d.crypto.hash('level_pass', code.slice(LP.length))}` : sql`lp_code = ${code.trim().toUpperCase().replace(/^(LP-?)?/, 'LP-')}`} ${lock ? sql`FOR UPDATE` : sql``}`);
  const eligible = async (t: Tx, ev: Row, p: Row) => {
    if (!(await t.one(sql`SELECT 1 FROM ticket_entitlements WHERE profile_id = ${p.id} AND status = 'active' LIMIT 1`))) return 'Su boleto no está activo';
    if (ev.settings.xpRequiresCheckIn !== false && !(await t.one(sql`SELECT 1 FROM check_ins c JOIN ticket_entitlements e ON e.id = c.entitlement_id WHERE e.profile_id = ${p.id} LIMIT 1`))) return 'Todavía no ha ingresado al evento';
    return null;
  };

  // ───────── Tienda o patrocinador: identificar y otorgar
  app.post('/level-pass/lookup', { config: { access: { perm: 'xp.award' }, ...perSession(600) }, schema: { ...tag, body: lpCode } }, async (r) => d.db.tx('all', async (t) => {
    const ev = await currentEvent(t), now = d.now();
    await requireOpen(t, ev.id, 'level_pass', now);
    const shop = await requireShop(t, me(r), ev.id, r.body.shopId, 'can_grant_xp', now, 'missions.manage'), p = await findProfile(t, ev.id, r.body.code);
    if (!p) throw notFound('No reconocemos ese código Level Pass');
    const missions = await t.rows(sql`SELECT ${missionView}, ${executions(p.id)} AS done FROM missions m JOIN mission_shops x ON x.mission_id = m.id AND x.shop_id = ${shop.id}
      WHERE m.status = 'active' AND (m.opens_at IS NULL OR m.opens_at <= ${now}) AND (m.closes_at IS NULL OR m.closes_at > ${now}) ORDER BY m.name`);
    const blocked = await eligible(t, ev, p);
    return { participant: { name: p.display_name, code: p.lp_code, ...progress(await ranks(t, ev.id), p.xp_total) }, eligible: !blocked, why: blocked, missions: missions.map((m) => ({ ...m, completed: m.done >= m.maxPerPerson })) };
  }));

  app.post('/experience/award', {
    config: { access: { perm: 'xp.award' }, ...perSession(600) },
    // La XP no viaja en la petición: la define la misión. Un campo de más se rechaza.
    schema: { ...tag, body: lpCode.extend({ missionId: id, requestId: id }).strict() },
  }, async (r, reply) => d.db.tx('all', async (t) => {
    const u = me(r), ev = await currentEvent(t), now = d.now(), b = r.body;
    await requireOpen(t, ev.id, 'level_pass', now);
    const shop = await requireShop(t, u, ev.id, b.shopId, 'can_grant_xp', now, 'missions.manage');
    const m = await t.one(sql`SELECT m.* FROM missions m JOIN mission_shops x ON x.mission_id = m.id WHERE m.id = ${b.missionId} AND m.event_id = ${ev.id} AND x.shop_id = ${shop.id} FOR SHARE OF m`);
    if (!m) throw forbidden('Esa misión no es de tu establecimiento', 'mission_not_yours');
    // Una persona a la vez: dos toques o dos tiendas no se cruzan
    const p = await findProfile(t, ev.id, b.code, true);
    if (!p) throw notFound('No reconocemos ese código Level Pass');
    const again = await t.one(sql`SELECT c.*, x.xp FROM mission_completions c JOIN experience_transactions x ON x.completion_id = c.id WHERE c.request_id = ${b.requestId}`);
    if (again) {
      if (again.profile_id !== p.id || again.mission_id !== m.id || again.user_id !== u.id) throw conflict('request_mismatch', 'Esa operación ya se registró con otros datos');
      return { repeated: true, awarded: again.xp, participant: { name: p.display_name, ...progress(await ranks(t, ev.id), p.xp_total) }, rankUp: false };
    }
    if (m.status !== 'active' || (m.opens_at && now < m.opens_at) || (m.closes_at && now >= m.closes_at)) throw conflict('mission_inactive', 'Esa misión no está activa');
    const blocked = await eligible(t, ev, p);
    if (blocked) throw conflict('participant_not_eligible', blocked);
    const c = (await t.one(sql`SELECT ${executions(p.id)} AS done, (SELECT coalesce(max(execution_no), 0) FROM mission_completions WHERE mission_id = m.id AND profile_id = ${p.id})::int AS last FROM missions m WHERE m.id = ${m.id}`))!;
    if (c.done >= m.max_per_person) throw conflict('mission_completed', m.max_per_person === 1 ? 'Ya completó esta misión' : `Ya completó esta misión ${m.max_per_person} veces`);
    if (m.max_participants && c.last === 0) {
      await t.run(sql`SELECT pg_advisory_xact_lock(hashtextextended(${m.id}, 2))`);
      if ((await t.one(sql`SELECT count(DISTINCT profile_id)::int AS n FROM mission_completions WHERE mission_id = ${m.id}`))!.n >= m.max_participants) throw conflict('mission_full', 'La misión ya alcanzó su límite de participantes');
    }
    const done = (await t.one(sql`INSERT INTO mission_completions (mission_id, profile_id, shop_id, user_id, request_id, execution_no, created_at) VALUES (${m.id}, ${p.id}, ${shop.id}, ${u.id}, ${b.requestId}, ${c.last + 1}, ${now}) RETURNING id`))!;
    const x = (await t.one(sql`INSERT INTO experience_transactions (event_id, profile_id, shop_id, user_id, kind, xp, completion_id, created_at) VALUES (${ev.id}, ${p.id}, ${shop.id}, ${u.id}, 'award', ${m.xp}, ${done.id}, ${now}) RETURNING id`))!;
    const after = await applyXp(t, d, ev.id, p);
    await audit(t, d, r, 'xp.awarded', { entity: 'experience', id: x.id, shopId: shop.id, eventId: ev.id, detail: { mission: m.name, xp: m.xp, participant: p.lp_code } });
    reply.status(201);
    return { id: x.id, repeated: false, awarded: m.xp, participant: { name: p.display_name, ...after }, rankUp: after.rank !== after.previousRank };
  }));
  app.post('/experience/:id/reverse', { config: { access: { perm: 'xp.correct' }, stepUp: true }, schema: { ...tag, params: idParam, body: z.object({ reason }) } }, async (r) => d.db.tx('all', async (t) => {
    const x = await t.one(sql`SELECT * FROM experience_transactions WHERE id = ${r.params.id} AND kind = 'award'`);
    if (!x) throw notFound();
    const p = (await t.one(sql`SELECT * FROM participant_profiles WHERE id = ${x.profile_id} FOR UPDATE`))!;
    if (await t.one(sql`SELECT 1 FROM experience_transactions WHERE reverses_id = ${x.id}`)) throw conflict('already_reversed', 'Esa XP ya se revirtió');
    await t.run(sql`INSERT INTO experience_transactions (event_id, profile_id, shop_id, user_id, kind, xp, reverses_id, reason, created_at) VALUES (${x.event_id}, ${p.id}, ${x.shop_id}, ${me(r).id}, 'reversal', ${-x.xp}, ${x.id}, ${r.body.reason}, ${d.now()})`);
    const after = await applyXp(t, d, x.event_id, p);
    await audit(t, d, r, 'xp.reversed', { entity: 'experience', id: x.id, shopId: x.shop_id, eventId: x.event_id, detail: { xp: -x.xp, reason: r.body.reason, participant: p.lp_code } });
    return after;
  }));
  app.get('/experience', { config: { access: { perm: 'missions.read' } }, schema: tag }, async (r) => d.db.tx(scopeOf(me(r)), async (t) => {
    const ev = await currentEvent(t);
    return {
      totals: await t.one(sql`SELECT coalesce(sum(xp), 0)::int AS xp, count(DISTINCT profile_id)::int AS participants, count(*) FILTER (WHERE kind = 'award')::int AS awards FROM experience_transactions WHERE event_id = ${ev.id}`),
      items: await t.rows(sql`SELECT x.id, x.kind, x.xp, x.reason, x.created_at AS at, p.display_name AS participant, p.lp_code AS code, m.name AS mission, s.name AS shop, u.name AS by FROM experience_transactions x JOIN participant_profiles p ON p.id = x.profile_id
        LEFT JOIN mission_completions c ON c.id = x.completion_id LEFT JOIN missions m ON m.id = c.mission_id LEFT JOIN shops s ON s.id = x.shop_id JOIN users u ON u.id = x.user_id WHERE x.event_id = ${ev.id} ORDER BY x.created_at DESC LIMIT 100`),
    };
  }));

  // ───────── Misiones
  const missionBody = z.object({ name: text(120), description: text(1000, 0), conditions: text(500, 0), category: text(40), imageUrl: z.url({ protocol: /^https$/ }).nullable(), maxPerPerson: z.number().int().min(1).max(100), maxParticipants: z.number().int().min(1).max(1_000_000).nullable(), opensAt: instant.nullable(), closesAt: instant.nullable() });
  const xp = z.number().int().min(1).max(10_000);
  app.get('/missions', { config: { access: { perm: 'missions.read' } }, schema: tag }, async (r) => d.db.tx(scopeOf(me(r)), async (t) => {
    const ev = await currentEvent(t), all = can(me(r), 'missions.manage');
    return t.rows(sql`SELECT ${missionView}, ${shopNames}, (SELECT count(*)::int FROM mission_completions c WHERE c.mission_id = m.id) AS completions FROM missions m WHERE m.event_id = ${ev.id}
      AND (${all} OR EXISTS (SELECT 1 FROM mission_shops x WHERE x.mission_id = m.id AND x.shop_id = ANY(${me(r).shops}::uuid[]))) ORDER BY m.status = 'proposed' DESC, m.name`);
  }));
  const link = async (t: Tx, eventId: string, missionId: string, shopIds: string[]) => {
    const n = await t.run(sql`INSERT INTO mission_shops SELECT ${missionId}, id FROM shops WHERE id = ANY(${shopIds}) AND event_id = ${eventId}`);
    if (n !== new Set(shopIds).size) throw bad('shop_invalid', 'Una de las tiendas no existe en este evento');
  };
  /** La tienda propone sin XP; administración crea con XP y ya activa. */
  app.post('/missions/propose', { config: { access: { perm: 'missions.propose' } }, schema: { ...tag, body: missionBody.partial().required({ name: true }).extend({ shopId: id.optional() }).strict() } }, async (r, reply) => d.db.tx('none', async (t) => {
    const ev = await currentEvent(t), b = r.body, shop = await requireShop(t, me(r), ev.id, b.shopId, 'can_grant_xp', d.now(), 'missions.manage');
    const m = await insertMission(t, ev.id, b, 'proposed', null, me(r).id, shop.id);
    await link(t, ev.id, m.id, [shop.id]);
    await audit(t, d, r, 'mission.proposed', { entity: 'mission', id: m.id, shopId: shop.id, eventId: ev.id, detail: b });
    reply.status(201);
    return { id: m.id, status: 'proposed' };
  }));
  const insertMission = async (t: Tx, eventId: string, b: any, status: string, points: number | null, by: string, shop: string | null) => (await t.one(sql`
    INSERT INTO missions (event_id, name, description, conditions, category, image_url, xp, opens_at, closes_at, max_participants, max_per_person, status, proposed_by_shop, created_by)
    VALUES (${eventId}, ${b.name}, ${b.description ?? ''}, ${b.conditions ?? ''}, ${b.category ?? 'general'}, ${b.imageUrl ?? null}, ${points}, ${b.opensAt ?? null}, ${b.closesAt ?? null}, ${b.maxParticipants ?? null}, ${b.maxPerPerson ?? 1}, ${status}, ${shop}, ${by}) RETURNING id`))!;
  app.post('/missions', { config: { access: { perm: 'missions.manage' } }, schema: { ...tag, body: missionBody.partial().required({ name: true }).extend({ xp, shopIds: z.array(id).min(1).max(200) }) } }, async (r, reply) => d.db.tx('none', async (t) => {
    const ev = await currentEvent(t), m = await insertMission(t, ev.id, r.body, 'active', r.body.xp, me(r).id, null);
    await link(t, ev.id, m.id, r.body.shopIds);
    await audit(t, d, r, 'mission.created', { entity: 'mission', id: m.id, eventId: ev.id, detail: r.body });
    reply.status(201);
    return { id: m.id, status: 'active' };
  }));
  app.patch('/missions/:id', { config: { access: { perm: 'missions.manage' } }, schema: { ...tag, params: idParam, body: missionBody.partial().extend({ xp: xp.optional(), status: z.enum(['active', 'inactive', 'rejected']).optional(), shopIds: z.array(id).min(1).max(200).optional() }) } }, async (r) => d.db.tx('none', async (t) => {
    const o = await t.one(sql`SELECT * FROM missions WHERE id = ${r.params.id} FOR UPDATE`), b = r.body;
    if (!o) throw notFound();
    const pick = <T>(v: T | undefined, old: T) => v === undefined ? old : v, status = pick(b.status, o.status), points = pick(b.xp, o.xp);
    if (status === 'active' && points === null) throw bad('xp_required', 'Define cuánta XP da la misión antes de aprobarla');
    await t.run(sql`UPDATE missions SET name = ${pick(b.name, o.name)}, description = ${pick(b.description, o.description)}, conditions = ${pick(b.conditions, o.conditions)}, category = ${pick(b.category, o.category)}, image_url = ${pick(b.imageUrl, o.image_url)},
      xp = ${points}, opens_at = ${pick(b.opensAt, o.opens_at)}, closes_at = ${pick(b.closesAt, o.closes_at)}, max_participants = ${pick(b.maxParticipants, o.max_participants)}, max_per_person = ${pick(b.maxPerPerson, o.max_per_person)}, status = ${status} WHERE id = ${o.id}`);
    if (b.shopIds) { await t.run(sql`DELETE FROM mission_shops WHERE mission_id = ${o.id}`); await link(t, o.event_id, o.id, b.shopIds); }
    await audit(t, d, r, 'mission.updated', { entity: 'mission', id: o.id, eventId: o.event_id, detail: { before: { xp: o.xp, status: o.status }, after: b } });
    return { id: o.id, status, xp: points };
  }));

  // ───────── Rangos
  app.get('/ranks', { config: { access: 'public' }, schema: tag }, async () => d.db.tx('none', async (t) => ranks(t, (await currentEvent(t)).id)));
  app.put('/ranks', { config: { access: { perm: 'missions.manage' }, stepUp: true }, schema: { ...tag, body: z.object({ ranks: z.array(z.object({ key: text(3), minXp: z.number().int().min(0).max(10_000_000) })).min(2).max(20) }) } }, async (r) => d.db.tx('all', async (t) => {
    const ev = await currentEvent(t), list = r.body.ranks, cur = await ranks(t, ev.id);
    if (list[0]!.minXp !== 0 || list.some((x, i) => i > 0 && x.minXp <= list[i - 1]!.minXp)) throw bad('ranks_order', 'El primer rango empieza en 0 y cada uno exige más XP que el anterior');
    if (cur.map((x) => x.key).join() !== list.map((x) => x.key).join()) throw bad('ranks_keys', `Los rangos son ${cur.map((x) => x.key).join(', ')}, en ese orden`);
    await t.run(sql`SET CONSTRAINTS ALL DEFERRED`);
    for (const x of list) await t.run(sql`UPDATE rank_levels SET min_xp = ${x.minXp} WHERE event_id = ${ev.id} AND key = ${x.key}`);
    const moved = await t.rows(sql`WITH calc AS (SELECT p.id, p.rank_key AS old, p.xp_total, (SELECT key FROM rank_levels l WHERE l.event_id = p.event_id AND l.min_xp <= p.xp_total ORDER BY min_xp DESC LIMIT 1) AS new FROM participant_profiles p WHERE p.event_id = ${ev.id} FOR UPDATE OF p)
      UPDATE participant_profiles p SET rank_key = c.new FROM calc c WHERE c.id = p.id AND c.new <> c.old RETURNING p.id, c.old, c.new, p.xp_total`);
    for (const x of moved) await t.run(sql`INSERT INTO rank_history (profile_id, from_rank, to_rank, xp_total, created_at) VALUES (${x.id}, ${x.old}, ${x.new}, ${x.xp_total}, ${d.now()})`);
    await audit(t, d, r, 'ranks.changed', { eventId: ev.id, detail: { before: cur, after: list, participantsMoved: moved.length } });
    return { participantsMoved: moved.length };
  }));

  // ───────── Participante
  app.get('/participant/me', { config: { access: 'participant', ...perSession(120) }, schema: { tags: ['participant'] } }, async (r) => d.db.tx('all', async (t) => {
    const s = r.participant!, p = (await t.one(sql`SELECT * FROM participant_profiles WHERE id = ${s.profileId}`))!, ev = (await t.one(sql`SELECT * FROM events WHERE id = ${p.event_id}`))!, now = d.now(), list = await ranks(t, ev.id);
    // Solo los boletos que esta sesión demostró tener: cualquiera puede comprar con la cédula de otro
    const mine = s.entitlementId ? sql`e.id = ${s.entitlementId}` : sql`q.email = ${s.email}`;
    const entries = await t.rows(sql`SELECT e.*, tt.name AS type, tt.raffle_eligible, s.ticket_type_id AS sale_type, q.first_name || ' ' || q.last_name AS name, (SELECT json_agg(json_build_object('day', v.day, 'checkedInAt', c.created_at) ORDER BY v.day) FROM entitlement_days x JOIN event_days v ON v.id = x.event_day_id
        LEFT JOIN check_ins c ON c.entitlement_id = x.entitlement_id AND c.event_day_id = x.event_day_id WHERE x.entitlement_id = e.id) AS days
      FROM ticket_entitlements e JOIN ticket_types tt ON tt.id = e.ticket_type_id JOIN people q ON q.id = e.person_id JOIN sales s ON s.id = e.sale_id WHERE e.profile_id = ${p.id} AND e.status <> 'revoked' AND ${mine} ORDER BY e.created_at`);
    const designs: ReturnType<typeof publicDesign>[] = []; for (const e of entries) designs.push(publicDesign(await designFor(t, e.sale_type, e.ticket_type_id)));
    const missions = await t.rows(sql`SELECT ${missionView}, ${shopNames}, ${executions(p.id)} AS done FROM missions m WHERE m.event_id = ${ev.id} AND m.status = 'active' AND (m.closes_at IS NULL OR m.closes_at > ${now}) ORDER BY m.opens_at NULLS FIRST, m.name`);
    const w = await t.one(sql`SELECT * FROM scheduled_activations WHERE event_id = ${ev.id} AND module = 'level_pass'`), top = list.at(-1)!;
    return {
      event: { name: ev.name, startsOn: ev.starts_on, endsOn: ev.ends_on, levelPass: windowState(w, now) },
      name: p.display_name, code: p.lp_code, levelPassQr: lpOf(d, p), ...progress(list, p.xp_total), ranks: list,
      entries: entries.map((e, i) => ({ id: e.id, design: designs[i], date: daysText(e.days.map((x: Row) => x.day)), code: e.code, name: e.name, type: e.type, status: e.status, days: e.days, ...(e.status === 'active' ? { qr: qrOf(d, e) } : {}) })),
      missions: missions.map((m) => ({ ...m, completed: m.done >= m.maxPerPerson })),
      history: await t.rows(sql`SELECT x.xp, x.kind, x.created_at AS at, m.name AS mission, s.name AS shop FROM experience_transactions x LEFT JOIN mission_completions c ON c.id = x.completion_id LEFT JOIN missions m ON m.id = c.mission_id LEFT JOIN shops s ON s.id = x.shop_id WHERE x.profile_id = ${p.id} ORDER BY x.created_at DESC`),
      raffle: { eligible: p.rank_key === top.key || entries.some((e) => e.raffle_eligible && e.status === 'active'), missingXp: Math.max(0, top.minXp - p.xp_total) },
    };
  }));
  app.get('/participant/entries/:id/ticket.pdf', { config: { access: 'participant', ...perSession(60) }, schema: { tags: ['participant'], params: idParam } }, async (r, reply) => {
    const s = r.participant!, mine = s.entitlementId ? sql`e.id = ${s.entitlementId}` : sql`q.email = ${s.email}`;
    const x = await d.db.tx('all', async (t) => {
      const e = await t.one(sql`SELECT e.*, tt.name AS type, s.ticket_type_id AS sale_type, v.name AS event, q.first_name || ' ' || q.last_name AS name, ARRAY(SELECT y.day::text FROM entitlement_days x JOIN event_days y ON y.id = x.event_day_id WHERE x.entitlement_id = e.id ORDER BY y.day) AS days
        FROM ticket_entitlements e JOIN ticket_types tt ON tt.id = e.ticket_type_id JOIN sales s ON s.id = e.sale_id JOIN events v ON v.id = e.event_id JOIN people q ON q.id = e.person_id WHERE e.id = ${r.params.id} AND e.profile_id = ${s.profileId} AND e.status = 'active' AND ${mine}`);
      return e && { e, design: await designFor(t, e.sale_type, e.ticket_type_id) };
    });
    if (!x) throw notFound('Ese boleto no está disponible');
    const qr = qrOf(d, x.e);
    return reply.type('application/pdf').header('content-disposition', `attachment; filename="boleto-${x.e.code}.pdf"`).send(await ticketPdf(d, x.e.event, [{ name: x.e.name, type: x.e.type, code: x.e.code, date: daysText(x.e.days), qr, url: `${d.cfg.APP_ORIGIN}/mi-boleto#${qr}`, design: x.design }]));
  });
}
