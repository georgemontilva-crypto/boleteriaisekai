import { hash as argon, verify as argonVerify } from '@node-rs/argon2';
import { randomInt, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { audit, me, type App, type Deps } from '../context.ts';
import { base32, newToken, verifyTotp } from '../crypto.ts';
import { sql, type Row, type Tx } from '../db.ts';
import { AppError, bad, conflict, forbidden, tooMany, unauthorized } from '../errors.ts';
import { documentHash, email, person, text } from '../inputs.ts';
import { QR } from '../entries.ts';
import { cookieName, perSession, startSession } from '../session.ts';
import { notify } from '../notify.ts';

const password = z.string().min(12, 'Usa al menos 12 caracteres').max(200);
const code = z.string().trim().regex(/^\d{6}$/, 'El código tiene 6 dígitos');
// Por dirección IP. Son amplios porque en el recinto y en las redes móviles mucha gente comparte una: contra quien
// adivina claves protege el bloqueo por cuenta, y contra quien adivina códigos, los 5 intentos y el máximo de 5 envíos por hora.
const limit = (max: number, minutes = 15) => ({ rateLimit: { max, timeWindow: minutes * 60_000 } });
const MAX_FAILS = 5;
export const hashPassword = (p: string) => argon(p); // Argon2id, 19 MiB, 2 pasadas
const DUMMY = await argon(randomBytes(16).toString('hex'));

/** Comprueba el segundo factor y quema el código para que no se use dos veces. */
async function useTotp(t: Tx, d: Deps, u: Row, given: string) {
  const step = u.totp_secret_enc ? verifyTotp(d.crypto.decryptBytes(u.totp_secret_enc), given, d.now(), u.totp_last_step) : null;
  if (step === null) return false;
  await t.run(sql`UPDATE users SET totp_last_step = ${step} WHERE id = ${u.id}`);
  return true;
}
const fail = async (t: Tx, d: Deps, u: Row) => {
  const n = u.failed_logins + 1;
  // Cada tanda de 5 fallos bloquea el doble que la anterior: 15 min, 30 min, 1 h… hasta 24 h
  const mins = n % MAX_FAILS === 0 ? Math.min(15 * 2 ** (n / MAX_FAILS - 1), 1440) : 0;
  await t.run(sql`UPDATE users SET failed_logins = ${n}, locked_until = ${mins ? new Date(d.now().getTime() + mins * 60_000) : u.locked_until} WHERE id = ${u.id}`);
  return mins > 0;
};

export function authRoutes(app: App, d: Deps) {
  app.post('/auth/login', { config: { access: 'public', ...limit(120) }, schema: { tags: ['auth'], body: z.object({ email, password: z.string().max(200), totp: code.optional() }) } }, async (r, reply) => {
    const { email, password, totp } = r.body;
    const out = await d.db.tx('none', async (t) => {
      const u = await t.one(sql`SELECT * FROM users WHERE email = ${email} FOR UPDATE`);
      const locked = u?.locked_until && u.locked_until > d.now();
      // Siempre se calcula un hash: el tiempo de respuesta no delata si el correo existe
      const ok = await argonVerify(u?.password_hash ?? DUMMY, password);
      if (locked) return { error: tooMany('Cuenta bloqueada temporalmente por intentos fallidos. Inténtalo más tarde.') };
      if (!u || !u.password_hash || !ok || u.status !== 'active') {
        if (u) { const l = await fail(t, d, u); await audit(t, d, r, 'login.failed', { userId: u.id, suspicious: l }); }
        return { error: unauthorized('Correo o contraseña incorrectos') };
      }
      if (u.totp_enabled) {
        if (!totp) return { error: new AppError(401, 'totp_required', 'Escribe el código de tu aplicación de segundo factor') };
        if (!(await useTotp(t, d, u, totp))) { const l = await fail(t, d, u); await audit(t, d, r, 'login.failed_totp', { userId: u.id, suspicious: l }); return { error: new AppError(401, 'totp_invalid', 'El código no es correcto') }; }
      }
      await t.run(sql`UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = ${u.id}`);
      await audit(t, d, r, 'login', { userId: u.id });
      return { csrf: await startSession(t, d, r, reply, { userId: u.id, mfa: u.totp_enabled }) };
    });
    if (out.error) throw out.error;
    return { csrf: out.csrf };
  });

  app.post('/auth/logout', { config: { access: 'public' }, schema: { tags: ['auth'] } }, async (r, reply) => {
    const sid = r.staffer?.sessionId ?? r.participant?.sessionId;
    if (sid) await d.db.tx('none', (t) => t.run(sql`UPDATE sessions SET revoked_at = ${d.now()} WHERE id = ${sid}`));
    reply.clearCookie(cookieName(d), { path: '/' });
    return { ok: true };
  });

  /** Lo primero que pide la aplicación: quién soy. Sin sesión responde null, no un error. */
  app.get('/auth/session', { config: { access: 'public' }, schema: { tags: ['auth'] } }, async (r) => ({ kind: r.staffer ? 'user' : r.participant ? 'participant' : null, csrf: r.csrf }));
  app.get('/auth/me', { config: { access: 'user' }, schema: { tags: ['auth'] } }, async (r) => {
    const u = me(r);
    const shops = await d.db.tx('none', (t) => t.rows(sql`SELECT id, name, category, can_sell AS "canSell", can_grant_xp AS "canGrantXp" FROM shops WHERE id = ANY(${u.shops}) ORDER BY name`));
    const days = await d.db.tx('none', (t) => t.rows(sql`SELECT v.day, a.gate FROM staff_assignments a JOIN event_days v ON v.id = a.event_day_id JOIN events e ON e.id = v.event_id AND e.status = 'active' WHERE a.user_id = ${u.id} ORDER BY v.day`));
    return { days, id: u.id, name: u.name, email: u.email, roles: u.roles, permissions: [...u.perms].sort(), shops, totpEnabled: u.totpEnabled, mustEnrollTotp: u.mustEnroll, csrf: r.csrf };
  });

  app.post('/auth/step-up', { config: { access: 'user', ...perSession(20, 15) }, schema: { tags: ['auth'], body: z.object({ totp: code }) } }, async (r) => {
    const ok = await d.db.tx('none', async (t) => {
      const u = (await t.one(sql`SELECT * FROM users WHERE id = ${me(r).id} FOR UPDATE`))!;
      if (u.locked_until && u.locked_until > d.now()) return false;
      if (!(await useTotp(t, d, u, r.body.totp))) { await fail(t, d, u); return false; }
      await t.run(sql`UPDATE sessions SET mfa_at = ${d.now()} WHERE id = ${me(r).sessionId}`);
      return true;
    });
    if (!ok) throw new AppError(403, 'totp_invalid', 'El código no es correcto');
    return { ok: true };
  });

  // ── Activar el segundo factor
  app.post('/auth/totp/enroll', { config: { access: 'user', ...perSession(10, 15) }, schema: { tags: ['auth'], body: z.object({ password: z.string().max(200) }) } }, async (r) => {
    const secret = randomBytes(20);
    const ok = await d.db.tx('none', async (t) => {
      const u = (await t.one(sql`SELECT * FROM users WHERE id = ${me(r).id} FOR UPDATE`))!;
      if (u.totp_enabled) throw conflict('totp_already', 'Ya tienes el segundo factor activo');
      if (!(await argonVerify(u.password_hash, r.body.password))) { await fail(t, d, u); return false; }
      await t.run(sql`UPDATE users SET totp_secret_enc = ${d.crypto.encrypt(secret)}, totp_last_step = 0 WHERE id = ${u.id}`);
      return true;
    });
    if (!ok) throw forbidden('La contraseña no es correcta', 'password_invalid');
    const s = base32(secret);
    return { secret: s, uri: `otpauth://totp/${encodeURIComponent('Isekai World:' + me(r).email)}?secret=${s}&issuer=${encodeURIComponent('Isekai World')}` };
  });
  app.post('/auth/totp/confirm', { config: { access: 'user', ...perSession(10, 15) }, schema: { tags: ['auth'], body: z.object({ totp: code }) } }, async (r) => {
    await d.db.tx('none', async (t) => {
      const u = (await t.one(sql`SELECT * FROM users WHERE id = ${me(r).id} FOR UPDATE`))!;
      if (u.totp_enabled) throw conflict('totp_already', 'Ya tienes el segundo factor activo');
      if (!(await useTotp(t, d, u, r.body.totp))) throw bad('totp_invalid', 'El código no es correcto');
      await t.run(sql`UPDATE users SET totp_enabled = true WHERE id = ${u.id}`);
      // Las demás sesiones abiertas sin segundo factor se cierran
      await t.run(sql`UPDATE sessions SET revoked_at = ${d.now()} WHERE user_id = ${u.id} AND id <> ${me(r).sessionId} AND revoked_at IS NULL`);
      await t.run(sql`UPDATE sessions SET mfa_at = ${d.now()} WHERE id = ${me(r).sessionId}`);
      await audit(t, d, r, 'totp.enabled');
    });
    return { ok: true };
  });

  app.post('/auth/invite/accept', { config: { access: 'public', ...limit(100) }, schema: { tags: ['auth'], body: z.object({ token: text(100), password }) } }, async (r, reply) => {
    const passwordHash = await hashPassword(r.body.password);
    return d.db.tx('none', async (t) => {
      const k = await t.one(sql`UPDATE one_time_tokens SET used_at = ${d.now()} WHERE kind = 'invite' AND token_hash = ${d.crypto.hash('invite', r.body.token)} AND used_at IS NULL AND expires_at > ${d.now()} RETURNING user_id`);
      if (!k) throw bad('invite_invalid', 'La invitación no es válida o ya venció. Pide una nueva.');
      const n = await t.run(sql`UPDATE users SET password_hash = ${passwordHash}, status = 'active', failed_logins = 0, locked_until = NULL WHERE id = ${k.user_id} AND status <> 'blocked'`);
      if (!n) throw bad('invite_invalid', 'La invitación no es válida o ya venció. Pide una nueva.');
      await t.run(sql`UPDATE sessions SET revoked_at = ${d.now()} WHERE user_id = ${k.user_id} AND revoked_at IS NULL`);
      await audit(t, d, r, 'invite.accepted', { userId: k.user_id });
      return { csrf: await startSession(t, d, r, reply, { userId: k.user_id, mfa: false }) };
    });
  });

  // ── Participantes: código al correo, o el enlace privado de su boleto
  app.post('/auth/participant/request-code', { config: { access: 'public', ...limit(300) }, schema: { tags: ['auth'], body: z.object({ email, document: person.shape.document, firstName: text(80).optional(), lastName: text(80).optional() }) } }, async (r) => {
    const h = documentHash(d.crypto, { document: r.body.document, firstName: r.body.firstName ?? '', lastName: r.body.lastName ?? '' });
    await d.db.tx('none', async (t) => {
      const p = await t.one(sql`SELECT pr.id FROM participant_profiles pr JOIN events ev ON ev.id = pr.event_id AND ev.status = 'active'
        WHERE pr.document_hash = ${h} AND EXISTS (SELECT 1 FROM ticket_entitlements e JOIN people q ON q.id = e.person_id WHERE e.profile_id = pr.id AND q.email = ${r.body.email})`);
      if (!p) return;
      const recent = await t.one(sql`SELECT count(*)::int AS n FROM one_time_tokens WHERE profile_id = ${p.id} AND created_at > ${new Date(d.now().getTime() - 3_600_000)}`);
      if (recent!.n >= 5) return;
      const c = String(randomInt(1_000_000)).padStart(6, '0');
      await t.run(sql`UPDATE one_time_tokens SET used_at = ${d.now()} WHERE profile_id = ${p.id} AND used_at IS NULL`);
      await t.run(sql`INSERT INTO one_time_tokens (kind, token_hash, profile_id, email, created_at, expires_at)
        VALUES ('participant_code', ${d.crypto.hash('participant_code', p.id + c)}, ${p.id}, ${r.body.email}, ${d.now()}, ${new Date(d.now().getTime() + 10 * 60_000)})`);
      await notify(t, d, 'participant_code', r.body.email, { code: c });
    });
    return { ok: true, message: 'Si los datos coinciden con un boleto, te enviamos un código de 6 dígitos.' }; // misma respuesta siempre
  });
  app.post('/auth/participant/verify', { config: { access: 'public', ...limit(300) }, schema: { tags: ['auth'], body: z.object({ email, document: person.shape.document, firstName: text(80).optional(), lastName: text(80).optional(), code }) } }, async (r, reply) => {
    const h = documentHash(d.crypto, { document: r.body.document, firstName: r.body.firstName ?? '', lastName: r.body.lastName ?? '' });
    const csrf = await d.db.tx('none', async (t) => {
      const k = await t.one(sql`SELECT o.* FROM one_time_tokens o JOIN participant_profiles p ON p.id = o.profile_id JOIN events ev ON ev.id = p.event_id AND ev.status = 'active'
        WHERE o.kind = 'participant_code' AND p.document_hash = ${h} AND o.email = ${r.body.email} AND o.used_at IS NULL AND o.expires_at > ${d.now()} ORDER BY o.created_at DESC LIMIT 1 FOR UPDATE OF o`);
      if (!k) return null;
      if (!d.crypto.hash('participant_code', k.profile_id + r.body.code).equals(k.token_hash)) {
        await t.run(sql`UPDATE one_time_tokens SET attempts = attempts + 1, used_at = CASE WHEN attempts >= 4 THEN ${d.now()}::timestamptz END WHERE id = ${k.id}`);
        return null;
      }
      await t.run(sql`UPDATE one_time_tokens SET used_at = ${d.now()} WHERE id = ${k.id}`);
      return startSession(t, d, r, reply, { profileId: k.profile_id, email: k.email });
    });
    if (!csrf) throw unauthorized('El código no es correcto o ya venció');
    return { csrf };
  });
  app.post('/auth/participant/link', { config: { access: 'public', ...limit(5000) }, schema: { tags: ['auth'], body: z.object({ token: text(100) }) } }, async (r, reply) => {
    // Sirve el enlace del correo o el propio QR del boleto: quien no dio correo entra con el QR que ya tiene
    const k = r.body.token, own = k.startsWith(QR) ? sql`token_hash = ${d.crypto.hash('entry', k.slice(QR.length))}` : sql`portal_hash = ${d.crypto.hash('portal', k)}`;
    const csrf = await d.db.tx('none', async (t) => {
      const e = await t.one(sql`SELECT id, profile_id FROM ticket_entitlements WHERE ${own} AND status <> 'revoked'`);
      return e && startSession(t, d, r, reply, { profileId: e.profile_id, entitlementId: e.id });
    });
    if (!csrf) throw unauthorized('El enlace no es válido. Pide uno nuevo en el punto de venta.');
    return { csrf };
  });
}

export async function createInvite(t: Tx, d: Deps, userId: string) {
  const token = newToken();
  await t.run(sql`UPDATE one_time_tokens SET used_at = ${d.now()} WHERE user_id = ${userId} AND used_at IS NULL`);
  await t.run(sql`INSERT INTO one_time_tokens (kind, token_hash, user_id, created_at, expires_at) VALUES ('invite', ${d.crypto.hash('invite', token)}, ${userId}, ${d.now()}, ${new Date(d.now().getTime() + 72 * 3_600_000)})`);
  // En el fragmento (#): el navegador no lo envía a ningún servidor ni queda en registros
  return `${d.cfg.APP_ORIGIN}/invitacion#${token}`;
}
