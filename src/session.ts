import type { FastifyReply, FastifyRequest } from 'fastify';
import { timingSafeEqual } from 'node:crypto';
import { newToken } from './crypto.ts';
import { sql, type Tx } from './db.ts';
import type { App, Deps } from './context.ts';
import { audit } from './context.ts';
import { AppError, forbidden, unauthorized } from './errors.ts';

const HOURS = 3_600_000;
const STAFF_TTL = 12 * HOURS, STAFF_IDLE = 4 * HOURS, PARTICIPANT_TTL = 30 * 24 * HOURS;
export const STEP_UP_MS = 10 * 60_000;

/** Límite por sesión y no por dirección IP: en la puerta, todo el staff sale por el mismo wifi. */
export const perSession = (max: number, minutes = 10) => ({
  rateLimit: { max, timeWindow: minutes * 60_000, hook: 'preHandler' as const, keyGenerator: (r: FastifyRequest) => r.staffer?.sessionId ?? r.participant?.sessionId ?? r.ip },
});

export const cookieName = (d: Deps) => d.cfg.APP_ORIGIN.startsWith('https://') ? '__Host-iw_session' : 'iw_session';
const csrfOf = (d: Deps, token: string) => d.crypto.hash('csrf', token).toString('base64url');

export async function startSession(t: Tx, d: Deps, r: FastifyRequest, reply: FastifyReply, who: { userId: string; mfa: boolean } | { profileId: string; entitlementId?: string; email?: string }) {
  const token = newToken(), now = d.now(), staff = 'userId' in who, ttl = staff ? STAFF_TTL : PARTICIPANT_TTL;
  await t.run(sql`INSERT INTO sessions (token_hash, user_id, profile_id, entitlement_id, email, ip, user_agent, mfa_at, created_at, last_seen_at, expires_at)
    VALUES (${d.crypto.hash('session', token)}, ${staff ? who.userId : null}, ${staff ? null : who.profileId}, ${staff ? null : who.entitlementId ?? null}, ${staff ? null : who.email ?? null}, ${r.ip}, ${(r.headers['user-agent'] ?? '').slice(0, 300)},
      ${staff && who.mfa ? now : null}, ${now}, ${now}, ${new Date(now.getTime() + ttl)})`);
  reply.setCookie(cookieName(d), token, { path: '/', httpOnly: true, sameSite: 'lax', secure: d.cfg.APP_ORIGIN.startsWith('https://'), maxAge: ttl / 1000 });
  return csrfOf(d, token);
}

/** Lee la sesión y aplica el acceso declarado por cada ruta. Lo que no declara acceso no arranca. */
export function sessionGuard(app: App, d: Deps) {
  app.decorateRequest('staffer', null);
  app.decorateRequest('participant', null);
  app.decorateRequest('csrf', null);

  app.addHook('onRoute', (route) => {
    if (!route.config?.access) throw new Error(`La ruta ${route.method} ${route.url} no declara quién puede usarla (config.access)`);
  });

  app.addHook('preValidation', async (r) => {
    const access = r.routeOptions.config?.access;
    if (!access) return; // 404
    const write = r.method !== 'GET' && r.method !== 'HEAD';
    if (write && r.headers.origin && r.headers.origin !== d.cfg.APP_ORIGIN) throw forbidden('Origen no permitido', 'bad_origin');

    const token = r.cookies[cookieName(d)];
    if (token) await load(r, d, token);

    if (access === 'public') return;
    if (!r.staffer && !r.participant) throw unauthorized();
    if (write) {
      const given = Buffer.from(String(r.headers['x-csrf-token'] ?? '')), want = Buffer.from(r.csrf ?? '');
      if (given.length !== want.length || !timingSafeEqual(given, want)) throw forbidden('La página caducó. Recárgala e inténtalo de nuevo.', 'bad_csrf');
    }
    if (access === 'participant') { if (!r.participant) throw forbidden(); return; }
    if (!r.staffer) throw forbidden();
    if (typeof access === 'object') {
      if (r.staffer.mustEnroll) throw forbidden('Activa tu segundo factor para usar el panel', 'mfa_enrollment_required');
      if (!r.staffer.perms.has(access.perm)) {
        await d.db.tx('none', (t) => audit(t, d, r, 'permission.denied', { detail: { perm: access.perm, route: `${r.method} ${r.routeOptions.url}` }, suspicious: write }));
        throw forbidden();
      }
      if (r.routeOptions.config.stepUp && !(r.staffer.mfaAt && d.now().getTime() - r.staffer.mfaAt.getTime() < STEP_UP_MS)) {
        throw new AppError(403, 'step_up_required', 'Confirma con tu segundo factor para continuar');
      }
    }
  });
}

async function load(r: FastifyRequest, d: Deps, token: string) {
  const now = d.now();
  await d.db.tx('none', async (t) => {
    const s = await t.one(sql`SELECT * FROM sessions WHERE token_hash = ${d.crypto.hash('session', token)} AND revoked_at IS NULL AND expires_at > ${now}`);
    if (!s) return;
    if (s.user_id && now.getTime() - s.last_seen_at.getTime() > STAFF_IDLE) return;
    if (now.getTime() - s.last_seen_at.getTime() > 5 * 60_000) await t.run(sql`UPDATE sessions SET last_seen_at = ${now} WHERE id = ${s.id}`);
    if (s.profile_id) { r.participant = { kind: 'participant', profileId: s.profile_id, sessionId: s.id, entitlementId: s.entitlement_id, email: s.email }; r.csrf = csrfOf(d, token); return; }
    // Roles y permisos se leen en cada petición: quitar un acceso surte efecto al instante
    const u = await t.one(sql`
      WITH ev AS (SELECT id FROM events WHERE status = 'active'),
        my AS (SELECT role_key FROM user_roles WHERE user_id = ${s.user_id} AND (event_id IS NULL OR event_id = (SELECT id FROM ev))),
        ex AS (SELECT permission_key, bool_and(allowed) AS allowed FROM user_permissions WHERE user_id = ${s.user_id} AND (event_id IS NULL OR event_id = (SELECT id FROM ev)) GROUP BY 1)
      SELECT u.id, u.name, u.email, u.totp_enabled,
        ARRAY(SELECT role_key FROM my) AS roles,
        ARRAY((SELECT permission_key FROM role_permissions WHERE role_key IN (SELECT role_key FROM my) UNION SELECT permission_key FROM ex WHERE allowed)
              EXCEPT SELECT permission_key FROM ex WHERE NOT allowed) AS perms,
        ARRAY(SELECT m.shop_id FROM shop_members m JOIN shops s ON s.id = m.shop_id WHERE m.user_id = u.id AND s.event_id = (SELECT id FROM ev)) AS shops
      FROM users u WHERE u.id = ${s.user_id} AND u.status = 'active'`);
    if (!u) return;
    r.staffer = { kind: 'user', id: u.id, name: u.name, email: u.email, sessionId: s.id, roles: u.roles, perms: new Set(u.perms), shops: u.shops,
      mfaAt: s.mfa_at, totpEnabled: u.totp_enabled, mustEnroll: u.roles.includes('super_admin') && !u.totp_enabled };
    r.csrf = csrfOf(d, token);
  });
}
