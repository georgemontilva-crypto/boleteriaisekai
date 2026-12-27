import { z } from 'zod';
import { audit, currentEvent, me, type App, type Deps } from '../context.ts';
import { sql, type Tx } from '../db.ts';
import { bad, conflict, notFound } from '../errors.ts';
import { idParam } from '../inputs.ts';
import { notify } from '../notify.ts';
import { PLANS, blockShop, changeOf, needsReview, type Plan } from '../stands.ts';
import { createInvite } from './auth.ts';

const SHOP_ROLES = ['mercader', 'gremio', 'gran_gremio'];
const tags = ['stands'], access = { perm: 'shops.manage' };

export function standRoutes(app: App, d: Deps) {
  app.get('/stands', { config: { access }, schema: { tags } }, async () => d.db.tx('none', async (t) => {
    const ev = await currentEvent(t), sync = await t.one(sql`SELECT last_ok_at AS "lastOkAt", last_error AS "lastError", last_error_at AS "lastErrorAt" FROM integrations WHERE key = 'stands'`);
    const rows = await t.rows(sql`SELECT r.*, s.name AS shop, s.status AS shop_status, u.status AS user_status FROM stand_requests r LEFT JOIN shops s ON s.id = r.shop_id LEFT JOIN users u ON u.id = r.user_id WHERE r.event_id = ${ev.id} ORDER BY r.first_seen_at DESC, r.source_id DESC`);
    return {
      sync: sync ?? null,
      stands: rows.map((s) => ({ id: s.id, stand: s.stand, plan: s.plan, business: s.business, contact: s.contact, email: s.email, paid: s.paid, state: s.state, review: needsReview(s), change: changeOf(s) === null ? null : changeOf(s) === 'cancelled' ? 'cancelled' : 'data', approvedPlan: s.approved_plan, approvedEmail: s.approved_email, shop: s.shop, joined: s.user_status === 'active', ...pick(PLANS[s.plan as Plan]) })),
    };
  }));
  const pick = (p: { sells: boolean; quota: number | null }) => ({ sells: p.sells, quota: p.quota });
  const lock = async (t: Tx, id: string) => { const s = await t.one(sql`SELECT * FROM stand_requests WHERE id = ${id} FOR UPDATE`); if (!s) throw notFound(); return s; };

  /** Da o actualiza el acceso. Se aprueba lo que el administrador vio: si la web cambió algo entretanto, se le muestra de nuevo. */
  app.post('/stands/:id/approve', { config: { access: { perm: 'users.manage' }, stepUp: true }, schema: { tags, params: idParam, body: z.object({ plan: z.enum(['mercader', 'gremio', 'gran_gremio']), email: z.string().max(200) }) } }, async (r) => d.db.tx('none', async (t) => {
    const s = await lock(t, r.params.id), plan = PLANS[s.plan as Plan], email = s.email as string | null;
    if (!email) throw bad('stand_email', 'Esta reserva no tiene un correo válido. Corrígelo en la web y espera un minuto.');
    if (s.plan !== r.body.plan || email !== r.body.email) throw conflict('stand_changed', 'Los datos cambiaron en la web. Revísalos y vuelve a aprobar.');
    if (!s.paid) throw conflict('stand_unpaid', 'La web ya no da este stand por pagado');
    if (s.state === 'approved' && changeOf(s) === null) throw conflict('stand_done', 'Este stand ya tiene acceso');

    let shopId = s.shop_id as string | null;
    if (shopId) {
      const o = (await t.one(sql`SELECT * FROM shops WHERE id = ${shopId} FOR UPDATE`))!;
      if (s.plan !== s.approved_plan || s.state !== 'approved') {
        if (plan.quota !== null && o.sold_count > plan.quota) throw conflict('quota_below_sold', `Ya vendió ${o.sold_count} boletos, más que el cupo de su nuevo plan. Ajusta la tienda a mano.`);
        await t.run(sql`UPDATE shops SET category = ${s.plan}, can_sell = ${plan.sells}, ticket_quota = ${plan.quota}, commission_usd = ${plan.fee}, status = 'active' WHERE id = ${o.id}`);
      }
    } else {
      const add = (name: string) => t.one(sql`INSERT INTO shops (event_id, name, category, can_sell, can_grant_xp, ticket_quota, commission_usd) VALUES (${s.event_id}, ${name}, ${s.plan}, ${plan.sells}, true, ${plan.quota}, ${plan.fee}) ON CONFLICT (event_id, name) DO NOTHING RETURNING id`);
      const made = await add(s.business) ?? await add(`${s.business} (${s.stand})`);
      if (!made) throw conflict('shop_exists', 'Ya hay un establecimiento con ese nombre');
      shopId = made.id;
    }

    let u = await t.one(sql`SELECT * FROM users WHERE email = ${email} FOR UPDATE`);
    const roles = u ? (await t.rows(sql`SELECT role_key FROM user_roles WHERE user_id = ${u.id} AND (event_id IS NULL OR event_id = ${s.event_id})`)).map((x) => x.role_key as string) : [];
    // Un correo que ya es del equipo no se toca desde aquí: mezclar permisos de tienda y de staff se decide a mano
    if (roles.some((k) => !SHOP_ROLES.includes(k))) throw conflict('email_in_use', 'Ese correo ya es de alguien del equipo. Asígnale la tienda desde «Personas».');
    if (u?.status === 'blocked') throw conflict('user_blocked', 'La cuenta de ese correo está bloqueada. Revísala en «Personas».');
    if (!u) u = (await t.one(sql`INSERT INTO users (email, name) VALUES (${email}, ${s.contact}) RETURNING *`))!;
    // Con varios stands vale el rol del plan más alto
    const best = [...roles, s.plan].sort((a, b) => SHOP_ROLES.indexOf(b) - SHOP_ROLES.indexOf(a))[0]!;
    if (roles.length !== 1 || roles[0] !== best) { await t.run(sql`DELETE FROM user_roles WHERE user_id = ${u.id} AND event_id = ${s.event_id}`); await t.run(sql`INSERT INTO user_roles VALUES (${u.id}, ${best}, ${s.event_id})`); }
    if (s.user_id && s.user_id !== u.id) await t.run(sql`DELETE FROM shop_members WHERE shop_id = ${shopId} AND user_id = ${s.user_id}`);
    await t.run(sql`INSERT INTO shop_members VALUES (${shopId}, ${u.id}) ON CONFLICT DO NOTHING`);
    await t.run(sql`UPDATE stand_requests SET state = 'approved', shop_id = ${shopId}, user_id = ${u.id}, approved_plan = ${s.plan}, approved_email = ${email}, ignored = NULL, decided_by = ${me(r).id}, decided_at = ${d.now()} WHERE id = ${s.id}`);
    await audit(t, d, r, 'stand.approved', { entity: 'stand', id: s.id, shopId, eventId: s.event_id, detail: { stand: s.stand, name: s.business, plan: s.plan, email, before: s.approved_plan ? { plan: s.approved_plan, email: s.approved_email } : undefined } });
    // Quien ya tiene contraseña entra con la suya: una invitación se la cambiaría
    if (u.status === 'active') return { inviteUrl: null, name: u.name };
    const inviteUrl = await createInvite(t, d, u.id);
    await notify(t, d, 'invite', email, { name: u.name, url: inviteUrl });
    return { inviteUrl, name: u.name };
  }));

  /** Descarta la solicitud, o deja la tienda como está aunque la web haya cambiado */
  app.post('/stands/:id/dismiss', { config: { access }, schema: { tags, params: idParam } }, async (r) => d.db.tx('none', async (t) => {
    const s = await lock(t, r.params.id);
    if (!needsReview(s)) throw conflict('stand_done', 'No hay nada por decidir en este stand');
    if (s.state === 'pending') await t.run(sql`UPDATE stand_requests SET state = 'dismissed', decided_by = ${me(r).id}, decided_at = ${d.now()} WHERE id = ${s.id}`);
    else await t.run(sql`UPDATE stand_requests SET ignored = ${changeOf(s)}, decided_by = ${me(r).id}, decided_at = ${d.now()} WHERE id = ${s.id}`);
    await audit(t, d, r, 'stand.dismissed', { entity: 'stand', id: s.id, shopId: s.shop_id, eventId: s.event_id, detail: { stand: s.stand, name: s.business } });
    return { ok: true };
  }));
  app.post('/stands/:id/restore', { config: { access }, schema: { tags, params: idParam } }, async (r) => d.db.tx('none', async (t) => {
    const s = await lock(t, r.params.id);
    if (s.state !== 'dismissed') throw conflict('stand_done', 'Este stand no está descartado');
    await t.run(sql`UPDATE stand_requests SET state = CASE WHEN paid THEN 'pending' ELSE 'cancelled' END WHERE id = ${s.id}`);
    await audit(t, d, r, 'stand.restored', { entity: 'stand', id: s.id, eventId: s.event_id, detail: { stand: s.stand, name: s.business } });
    return { ok: true };
  }));
  app.post('/stands/:id/block', { config: { access }, schema: { tags, params: idParam } }, async (r) => d.db.tx('none', async (t) => {
    const s = await lock(t, r.params.id);
    if (changeOf(s) !== 'cancelled') throw conflict('stand_paid', 'La web da este stand por pagado. Si quieres bloquear la tienda, hazlo desde «Tiendas y permisos».');
    await blockShop(t, d, s, r);
    return { ok: true };
  }));
}
/** Para el Resumen: cuántos esperan una decisión y si la conexión lleva rato sin responder */
export async function standAlerts(t: Tx, d: Deps, eventId: string) {
  const rows = await t.rows(sql`SELECT * FROM stand_requests WHERE event_id = ${eventId} AND state IN ('pending','approved')`), i = await t.one(sql`SELECT * FROM integrations WHERE key = 'stands'`);
  return { standsToReview: rows.filter(needsReview).length, standsStale: !!i?.last_error && (!i.last_ok_at || d.now().getTime() - i.last_ok_at.getTime() > 30 * 60_000) };
}
