import { z } from 'zod';
import { audit, can, currentEvent, me, windowState, type App, type Deps } from '../context.ts';
import { sql } from '../db.ts';
import { bad, conflict, forbidden, notFound } from '../errors.ts';
import { day, email, id, idParam, instant, text } from '../inputs.ts';
import { notify } from '../notify.ts';
import { createInvite } from './auth.ts';

const roleKey = z.enum(['super_admin', 'gremio', 'gran_gremio', 'mercader', 'patrocinador', 'staff']);
const tag = (t: string) => ({ tags: [t] });
const moduleKey = z.enum(['sales', 'check_in', 'level_pass', 'raffle']);

export function adminRoutes(app: App, d: Deps) {
  // ───────── Usuarios
  app.get('/users', { config: { access: { perm: 'users.manage' } }, schema: tag('users') }, async () => d.db.tx('none', (t) => t.rows(sql`
    SELECT u.id, u.name, u.email, u.status, u.totp_enabled AS "totpEnabled",
      ARRAY(SELECT role_key FROM user_roles WHERE user_id = u.id) AS roles,
      ARRAY(SELECT s.name FROM shop_members m JOIN shops s ON s.id = m.shop_id WHERE m.user_id = u.id ORDER BY s.name) AS shops,
      ARRAY(SELECT m.shop_id FROM shop_members m WHERE m.user_id = u.id) AS "shopIds",
      coalesce((SELECT json_agg(json_build_object('day', v.day, 'gate', a.gate) ORDER BY v.day) FROM staff_assignments a JOIN event_days v ON v.id = a.event_day_id WHERE a.user_id = u.id AND v.event_id = (SELECT id FROM events WHERE status = 'active')), '[]') AS days,
      coalesce((SELECT json_agg(json_build_object('key', permission_key, 'allowed', allowed)) FROM user_permissions WHERE user_id = u.id AND (event_id IS NULL OR event_id = (SELECT id FROM events WHERE status = 'active'))), '[]') AS overrides,
      (SELECT max(last_seen_at) FROM sessions WHERE user_id = u.id) AS "lastSeenAt"
    FROM users u ORDER BY u.name`)));

  app.get('/roles', { config: { access: { perm: 'users.manage' } }, schema: tag('roles') }, async () => d.db.tx('none', async (t) => ({
    roles: await t.rows(sql`SELECT r.key, r.name, ARRAY(SELECT permission_key FROM role_permissions WHERE role_key = r.key ORDER BY 1) AS permissions FROM roles r ORDER BY r.name`),
    permissions: await t.rows(sql`SELECT * FROM permissions ORDER BY key`),
  })));

  app.post('/users', { config: { access: { perm: 'users.manage' }, stepUp: true }, schema: { ...tag('users'), body: z.object({ email, name: text(120), role: roleKey, shopIds: z.array(id).max(20).default([]) }) } }, async (r, reply) => {
    const { role, shopIds } = r.body;
    if (role === 'super_admin' && !me(r).roles.includes('super_admin')) throw forbidden('Solo un super administrador puede crear a otro');
    reply.status(201);
    return d.db.tx('none', async (t) => {
      const ev = role === 'super_admin' ? null : await currentEvent(t);
      const u = await t.one(sql`INSERT INTO users (email, name) VALUES (${r.body.email}, ${r.body.name}) ON CONFLICT (email) DO NOTHING RETURNING id`);
      if (!u) throw conflict('email_taken', 'Ya hay una cuenta con ese correo');
      await t.run(sql`INSERT INTO user_roles VALUES (${u.id}, ${role}, ${ev?.id ?? null})`);
      if (shopIds.length) {
        const n = await t.run(sql`INSERT INTO shop_members SELECT id, ${u.id} FROM shops WHERE id = ANY(${shopIds}) AND event_id = ${ev?.id ?? null}`);
        if (n !== new Set(shopIds).size) throw bad('shop_invalid', 'Una de las tiendas no existe en este evento');
      }
      const inviteUrl = await createInvite(t, d, u.id);
      await notify(t, d, 'invite', r.body.email, { name: r.body.name, url: inviteUrl });
      await audit(t, d, r, 'user.created', { entity: 'user', id: u.id, detail: { role, shopIds } });
      return { id: u.id, inviteUrl };
    });
  });
  app.post('/users/:id/invite', { config: { access: { perm: 'users.manage' }, stepUp: true }, schema: { ...tag('users'), params: idParam } }, async (r) => d.db.tx('none', async (t) => {
    const u = await t.one(sql`SELECT * FROM users WHERE id = ${r.params.id} AND status <> 'blocked'`);
    if (!u) throw notFound();
    await guardAdmin(t, r, u.id);
    const inviteUrl = await createInvite(t, d, u.id);
    await notify(t, d, 'invite', u.email, { name: u.name, url: inviteUrl });
    await audit(t, d, r, 'user.invited', { entity: 'user', id: u.id });
    return { inviteUrl };
  }));

  const guardAdmin = async (t: any, r: any, userId: string) => {
    const target = await t.one(sql`SELECT 1 FROM user_roles WHERE user_id = ${userId} AND role_key = 'super_admin'`);
    if (target && !me(r).roles.includes('super_admin')) throw forbidden('Solo un super administrador puede modificar a otro');
  };
  app.patch('/users/:id', { config: { access: { perm: 'users.manage' }, stepUp: true }, schema: { ...tag('users'), params: idParam, body: z.object({ name: text(120).optional(), status: z.enum(['active', 'blocked']).optional(), resetTotp: z.literal(true).optional() }) } }, async (r) => d.db.tx('none', async (t) => {
    if (r.params.id === me(r).id && r.body.status) throw conflict('self', 'No puedes bloquear tu propia cuenta');
    await guardAdmin(t, r, r.params.id);
    const u = await t.one(sql`SELECT * FROM users WHERE id = ${r.params.id} FOR UPDATE`);
    if (!u) throw notFound();
    // Desbloquear a quien nunca creó su contraseña lo devuelve a «invitado»
    const status = r.body.status === 'active' && !u.password_hash ? 'invited' : r.body.status ?? u.status;
    await t.run(sql`UPDATE users SET name = ${r.body.name ?? u.name}, status = ${status}, failed_logins = CASE WHEN ${r.body.status === 'active'} THEN 0 ELSE failed_logins END,
      locked_until = CASE WHEN ${r.body.status === 'active'} THEN NULL ELSE locked_until END,
      totp_enabled = totp_enabled AND NOT ${!!r.body.resetTotp}, totp_secret_enc = CASE WHEN ${!!r.body.resetTotp} THEN NULL ELSE totp_secret_enc END WHERE id = ${u.id}`);
    if (status === 'blocked' || r.body.resetTotp) await t.run(sql`UPDATE sessions SET revoked_at = ${d.now()} WHERE user_id = ${u.id} AND revoked_at IS NULL`);
    await audit(t, d, r, 'user.updated', { entity: 'user', id: u.id, detail: r.body });
    return { ok: true };
  }));
  app.put('/users/:id/access', {
    config: { access: { perm: 'users.manage' }, stepUp: true },
    schema: { ...tag('users'), params: idParam, body: z.object({ role: roleKey, shopIds: z.array(id).max(20), days: z.array(z.object({ day, gate: text(40) })).max(31).default([]), permissions: z.array(z.object({ key: text(60), allowed: z.boolean() })).max(50).default([]) }) },
  }, async (r) => d.db.tx('none', async (t) => {
    const ev = await currentEvent(t), { role, shopIds, days, permissions } = r.body, uid = r.params.id, u = me(r);
    if (uid === u.id) throw conflict('self', 'No puedes cambiar tus propios permisos');
    await guardAdmin(t, r, uid);
    if (role === 'super_admin' && !u.roles.includes('super_admin')) throw forbidden('Solo un super administrador puede nombrar a otro');
    const beyond = permissions.find((p) => p.allowed && !can(u, p.key));
    if (beyond) throw forbidden(`No puedes conceder un permiso que no tienes: ${beyond.key}`);
    if (!(await t.one(sql`SELECT 1 FROM users WHERE id = ${uid} FOR UPDATE`))) throw notFound();
    await t.run(sql`DELETE FROM user_roles WHERE user_id = ${uid} AND (event_id IS NULL OR event_id = ${ev.id})`);
    await t.run(sql`INSERT INTO user_roles VALUES (${uid}, ${role}, ${role === 'super_admin' ? null : ev.id})`);
    await t.run(sql`DELETE FROM user_permissions WHERE user_id = ${uid} AND (event_id IS NULL OR event_id = ${ev.id})`);
    for (const p of permissions) await t.run(sql`INSERT INTO user_permissions VALUES (${uid}, ${p.key}, ${ev.id}, ${p.allowed})`);
    await t.run(sql`DELETE FROM shop_members WHERE user_id = ${uid} AND shop_id IN (SELECT id FROM shops WHERE event_id = ${ev.id})`);
    const n = await t.run(sql`INSERT INTO shop_members SELECT id, ${uid} FROM shops WHERE id = ANY(${shopIds}) AND event_id = ${ev.id}`);
    if (n !== new Set(shopIds).size) throw bad('shop_invalid', 'Una de las tiendas no existe en este evento');
    await t.run(sql`DELETE FROM staff_assignments WHERE user_id = ${uid} AND event_day_id IN (SELECT id FROM event_days WHERE event_id = ${ev.id})`);
    for (const x of days) if (!(await t.run(sql`INSERT INTO staff_assignments SELECT ${uid}, id, ${x.gate} FROM event_days WHERE event_id = ${ev.id} AND day = ${x.day}`))) throw bad('day_invalid', `El ${x.day} no es un día del evento`);
    await audit(t, d, r, 'user.access_changed', { entity: 'user', id: uid, detail: r.body });
    return { ok: true };
  }));

  // ───────── Tiendas y patrocinadores
  const shopBody = z.object({
    name: text(120), category: z.enum(['gremio', 'gran_gremio', 'mercader', 'patrocinador', 'taquilla']), canSell: z.boolean(), canGrantXp: z.boolean(),
    ticketQuota: z.number().int().min(0).max(100_000).nullable(), commissionUsd: z.number().min(0).max(1000), activeFrom: instant.nullable(), activeTo: instant.nullable(),
  });
  const shopView = sql`id, name, category, can_sell AS "canSell", can_grant_xp AS "canGrantXp", ticket_quota AS "ticketQuota", sold_count AS "soldCount", commission_usd AS "commissionUsd",
    active_from AS "activeFrom", active_to AS "activeTo", status, web`;
  app.get('/shops', { config: { access: { perm: 'shops.manage' } }, schema: tag('shops') }, async () => d.db.tx('none', async (t) => t.rows(sql`SELECT ${shopView} FROM shops WHERE event_id = ${(await currentEvent(t)).id} ORDER BY name`)));
  app.post('/shops', { config: { access: { perm: 'shops.manage' } }, schema: { ...tag('shops'), body: shopBody.partial({ canSell: true, canGrantXp: true, ticketQuota: true, commissionUsd: true, activeFrom: true, activeTo: true }) } }, async (r, reply) => d.db.tx('none', async (t) => {
    const ev = await currentEvent(t), b = r.body;
    const s = await t.one(sql`INSERT INTO shops (event_id, name, category, can_sell, can_grant_xp, ticket_quota, commission_usd, active_from, active_to)
      VALUES (${ev.id}, ${b.name}, ${b.category}, ${b.canSell ?? false}, ${b.canGrantXp ?? false}, ${b.ticketQuota ?? null}, ${b.commissionUsd ?? 0}, ${b.activeFrom ?? null}, ${b.activeTo ?? null})
      ON CONFLICT (event_id, name) DO NOTHING RETURNING ${shopView}`);
    if (!s) throw conflict('shop_exists', 'Ya hay un establecimiento con ese nombre');
    await audit(t, d, r, 'shop.created', { entity: 'shop', id: s.id, shopId: s.id, eventId: ev.id, detail: b });
    reply.status(201);
    return s;
  }));
  app.patch('/shops/:id', { config: { access: { perm: 'shops.manage' } }, schema: { ...tag('shops'), params: idParam, body: shopBody.partial().extend({ status: z.enum(['active', 'blocked']).optional() }) } }, async (r) => d.db.tx('none', async (t) => {
    const b = r.body, o = await t.one(sql`SELECT * FROM shops WHERE id = ${r.params.id} FOR UPDATE`);
    if (!o) throw notFound();
    if (o.web && (b.canSell || b.canGrantXp)) throw bad('web_shop', 'Esta es la venta en la web: nadie vende ni otorga XP a mano desde ella');
    const quota = b.ticketQuota === undefined ? o.ticket_quota : b.ticketQuota;
    if (quota !== null && quota < o.sold_count) throw conflict('quota_below_sold', `Ya vendió ${o.sold_count} boletos: el cupo no puede ser menor`);
    const s = await t.one(sql`UPDATE shops SET name = ${b.name ?? o.name}, category = ${b.category ?? o.category}, can_sell = ${b.canSell ?? o.can_sell}, can_grant_xp = ${b.canGrantXp ?? o.can_grant_xp},
      ticket_quota = ${quota}, commission_usd = ${b.commissionUsd ?? o.commission_usd}, active_from = ${b.activeFrom === undefined ? o.active_from : b.activeFrom}, active_to = ${b.activeTo === undefined ? o.active_to : b.activeTo},
      status = ${b.status ?? o.status} WHERE id = ${o.id} RETURNING ${shopView}`);
    await audit(t, d, r, 'shop.updated', { entity: 'shop', id: o.id, shopId: o.id, eventId: o.event_id, detail: b });
    return s;
  }));

  // ───────── Eventos y programación
  app.get('/events/current', { config: { access: 'public' }, schema: tag('events') }, async (_r, reply) => d.db.tx('none', async (t) => {
    reply.header('cache-control', 'public, max-age=2'); // lo consultan todos a la vez al abrir la venta
    const ev = await currentEvent(t), w = await t.rows(sql`SELECT * FROM scheduled_activations WHERE event_id = ${ev.id}`), now = d.now();
    return {
      id: ev.id, name: ev.name, timezone: ev.timezone, startsOn: ev.starts_on, endsOn: ev.ends_on, location: ev.location, serverTime: now,
      days: await t.rows(sql`SELECT id, day FROM event_days WHERE event_id = ${ev.id} ORDER BY day`),
      modules: moduleKey.options.map((m) => { const x = w.find((y) => y.module === m); return { module: m, state: windowState(x, now), opensAt: x?.opens_at ?? null, closesAt: x?.closes_at ?? null }; }),
    };
  }));
  app.get('/events', { config: { access: { perm: 'events.manage' } }, schema: tag('events') }, async () => d.db.tx('none', (t) => t.rows(sql`SELECT id, slug, name, timezone, starts_on AS "startsOn", ends_on AS "endsOn", location, status FROM events ORDER BY starts_on DESC`)));
  app.post('/events', {
    config: { access: { perm: 'events.manage' }, stepUp: true },
    schema: { ...tag('events'), body: z.object({ slug: z.string().regex(/^[a-z0-9-]{3,60}$/), name: text(160), timezone: text(60).default('America/Caracas'), startsOn: day, endsOn: day, location: text(200).optional() }) },
  }, async (r, reply) => d.db.tx('none', async (t) => {
    const b = r.body;
    try { new Intl.DateTimeFormat('es', { timeZone: b.timezone }); } catch { throw bad('timezone', 'Zona horaria no válida'); }
    if (b.endsOn < b.startsOn || (Date.parse(b.endsOn) - Date.parse(b.startsOn)) / 86_400_000 > 30) throw bad('dates', 'Las fechas del evento no son válidas');
    const e = await t.one(sql`INSERT INTO events (slug, name, timezone, starts_on, ends_on, location) VALUES (${b.slug}, ${b.name}, ${b.timezone}, ${b.startsOn}, ${b.endsOn}, ${b.location ?? null}) ON CONFLICT (slug) DO NOTHING RETURNING id`);
    if (!e) throw conflict('slug_taken', 'Ya hay un evento con ese identificador');
    await t.run(sql`INSERT INTO event_days (event_id, day) SELECT ${e.id}, g::date FROM generate_series(${b.startsOn}::date, ${b.endsOn}::date, interval '1 day') g`);
    // Los rangos arrancan con los umbrales del evento anterior y se cambian desde el panel
    await t.run(sql`INSERT INTO rank_levels (event_id, key, position, min_xp) SELECT ${e.id}, key, position, min_xp FROM rank_levels WHERE event_id = (SELECT id FROM events WHERE id <> ${e.id} ORDER BY created_at DESC LIMIT 1)`);
    await audit(t, d, r, 'event.created', { entity: 'event', id: e.id, eventId: e.id, detail: b });
    reply.status(201);
    return e;
  }));
  app.post('/events/:id/activate', { config: { access: { perm: 'events.manage' }, stepUp: true }, schema: { ...tag('events'), params: idParam } }, async (r) => d.db.tx('none', async (t) => {
    await t.run(sql`UPDATE events SET status = 'archived' WHERE status = 'active' AND id <> ${r.params.id}`);
    if (!(await t.run(sql`UPDATE events SET status = 'active' WHERE id = ${r.params.id}`))) throw notFound();
    await audit(t, d, r, 'event.activated', { entity: 'event', id: r.params.id, eventId: r.params.id });
    return { ok: true };
  }));
  app.put('/schedule/:module', {
    config: { access: { perm: 'events.manage' }, stepUp: true },
    schema: { ...tag('events'), params: z.object({ module: moduleKey }), body: z.object({ opensAt: instant, closesAt: instant, suspended: z.boolean() }) },
  }, async (r) => d.db.tx('none', async (t) => {
    const ev = await currentEvent(t), b = r.body, m = r.params.module;
    if (Date.parse(b.closesAt) <= Date.parse(b.opensAt)) throw bad('dates', 'El cierre debe ser posterior a la apertura');
    const before = await t.one(sql`SELECT opens_at, closes_at, suspended FROM scheduled_activations WHERE event_id = ${ev.id} AND module = ${m} FOR UPDATE`);
    await t.run(sql`INSERT INTO scheduled_activations (event_id, module, opens_at, closes_at, suspended) VALUES (${ev.id}, ${m}, ${b.opensAt}, ${b.closesAt}, ${b.suspended})
      ON CONFLICT (event_id, module) DO UPDATE SET opens_at = excluded.opens_at, closes_at = excluded.closes_at, suspended = excluded.suspended, updated_at = ${d.now()}`);
    await audit(t, d, r, 'schedule.changed', { entity: 'module', id: m, eventId: ev.id, detail: { before, after: b } });
    return { module: m, state: windowState({ opens_at: new Date(b.opensAt), closes_at: new Date(b.closesAt), suspended: b.suspended }, d.now()) };
  }));
  // Botón de emergencia: suspender no pide segundo factor; reactivar, sí (por la ruta anterior)
  app.post('/schedule/:module/suspend', { config: { access: { perm: 'events.manage' } }, schema: { ...tag('events'), params: z.object({ module: moduleKey }) } }, async (r) => d.db.tx('none', async (t) => {
    const ev = await currentEvent(t);
    if (!(await t.run(sql`UPDATE scheduled_activations SET suspended = true, updated_at = ${d.now()} WHERE event_id = ${ev.id} AND module = ${r.params.module}`))) throw notFound('Ese módulo no tiene fechas configuradas');
    await audit(t, d, r, 'schedule.suspended', { entity: 'module', id: r.params.module, eventId: ev.id });
    return { state: 'suspended' };
  }));
}
