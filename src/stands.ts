import { createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { z } from 'zod';
import { audit, type Deps } from './context.ts';
import { sql, type Row, type Tx } from './db.ts';

/**
 * Stands pagados en la web de Isekai World.
 *
 * La boletería pregunta y la web contesta: aquí no se abre ninguna entrada nueva. La pregunta va firmada con
 * una clave que solo tiene este servicio; la web guarda la parte pública, que no sirve para nada más.
 * Lo que contesta la web nunca da acceso por sí solo: deja una solicitud que aprueba un administrador.
 */
export type Plan = 'mercader' | 'gremio' | 'gran_gremio';
/** Condiciones de cada plan. Se deciden aquí y no se leen de la web: quien la altere no puede inventarse cupos. */
export const PLANS: Record<Plan, { sells: boolean; quota: number | null; fee: number }> = {
  mercader: { sells: false, quota: null, fee: 0 }, gremio: { sells: true, quota: 240, fee: 1 }, gran_gremio: { sells: true, quota: 539, fee: 1 },
};
const AUDIENCE = 'isekai-boleteria/stands/v1', MAX_BYTES = 1_000_000;
/** Más anulaciones en una hora que estas no se aplican solas: lo más probable es un fallo de la web, y dejaría sin vender a todos */
export const MAX_AUTO_BLOCKS = 3;

const line = (max: number) => z.string().transform((v) => v.replace(/[\p{C}\s]+/gu, ' ').trim().slice(0, max)).pipe(z.string().min(1));
const stand = z.discriminatedUnion('paid', [
  z.object({ id: z.number().int().positive().max(2_147_483_647), paid: z.literal(false) }),
  z.object({
    id: z.number().int().positive().max(2_147_483_647), paid: z.literal(true), stand: line(20), plan: z.enum(['mercader', 'gremio', 'gran_gremio']), business: line(110), contact: line(120),
    email: z.string().nullish().transform((v) => { const e = z.email().max(200).safeParse((v ?? '').trim().toLowerCase()); return e.success ? e.data : null; }),
  }),
]);
const answer = z.object({ v: z.literal(1), stands: z.array(stand).max(500) }).refine((a) => new Set(a.stands.map((s) => s.id)).size === a.stands.length, 'reservas repetidas');
export type Stand = z.output<typeof stand>;

// ───────── La pregunta firmada
const privateKey = (seed: string) => createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.from(seed, 'base64')]), format: 'der', type: 'pkcs8' });
/** La parte pública de la clave: es lo que se pone en la web (BOLETERIA_PUBLIC_KEY). No es un secreto. */
export const publicKey = (seed: string) => createPublicKey(privateKey(seed)).export({ format: 'jwk' }).x!;
export const signedHeaders = (seed: string, now: Date) => {
  const time = String(now.getTime());
  return { 'x-boleteria-time': time, 'x-boleteria-signature': sign(null, Buffer.from(`${AUDIENCE}\n${time}`), privateKey(seed)).toString('base64url') };
};

export async function fetchStands(url: string, seed: string, now: Date): Promise<Stand[]> {
  const r = await fetch(url, { headers: { accept: 'application/json', ...signedHeaders(seed, now) }, redirect: 'error', signal: AbortSignal.timeout(15_000) });
  if (!r.ok) { await r.body?.cancel(); throw new Error(({ 401: 'La web no reconoce la clave de la boletería', 404: 'La web todavía no tiene la conexión instalada', 503: 'La web tiene la conexión apagada' } as Record<number, string>)[r.status] ?? `La web respondió ${r.status}`); }
  const parts: Uint8Array[] = []; let size = 0;
  for await (const p of r.body as unknown as AsyncIterable<Uint8Array>) { size += p.length; if (size > MAX_BYTES) throw new Error('La respuesta de la web es demasiado grande'); parts.push(p); }
  let json: unknown;
  try { json = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { throw new Error('La web no respondió con datos válidos'); }
  const a = answer.safeParse(json);
  if (!a.success) throw new Error('La web envió datos con un formato inesperado');
  return a.data.stands;
}

// ───────── Lo que cambia aquí con cada respuesta
/** Lo aprobado que ya no coincide con la web, resumido para saber si el administrador ya decidió dejarlo así */
export const changeOf = (s: Row) => s.state !== 'approved' ? null : !s.paid ? 'cancelled' : s.plan !== s.approved_plan || (s.email && s.email !== s.approved_email) ? `${s.plan}|${s.email ?? ''}` : null;
export const needsReview = (s: Row) => (s.state === 'pending' && s.paid) || (changeOf(s) !== null && changeOf(s) !== s.ignored);

export async function blockShop(t: Tx, d: Deps, s: Row, r: Parameters<typeof audit>[2] = null) {
  await t.run(sql`UPDATE shops SET status = 'blocked' WHERE id = ${s.shop_id}`);
  await t.run(sql`UPDATE stand_requests SET state = 'cancelled', ignored = NULL, decided_at = ${d.now()}, decided_by = ${r?.staffer?.id ?? null} WHERE id = ${s.id}`);
  await audit(t, d, r, 'stand.cancelled', { entity: 'stand', id: s.id, shopId: s.shop_id, eventId: s.event_id, detail: { stand: s.stand, name: s.business } });
}

/** Aplica lo que contestó la web. Una reserva que no viene en la lista no cambia nada: solo cuenta lo que la web dice de forma expresa. */
export async function applyStands(t: Tx, d: Deps, list: Stand[]) {
  const ev = await t.one(sql`SELECT id FROM events WHERE status = 'active'`);
  if (!ev) return { added: 0, blocked: 0, held: 0 };
  const have = new Map((await t.rows(sql`SELECT * FROM stand_requests WHERE event_id = ${ev.id} FOR UPDATE`)).map((s) => [s.source_id as number, s])), now = d.now(), gone: Row[] = [];
  let added = 0;
  for (const s of list) {
    const o = have.get(s.id);
    if (!s.paid) {
      if (!o) continue;
      await t.run(sql`UPDATE stand_requests SET paid = false, last_seen_at = ${now}, state = CASE WHEN state = 'pending' THEN 'cancelled' ELSE state END WHERE id = ${o.id}`);
      if (o.state === 'approved' && o.paid) gone.push(o); // solo cuando deja de estarlo: lo retenido espera al administrador
      continue;
    }
    if (!o) {
      added += await t.run(sql`INSERT INTO stand_requests (event_id, source_id, stand, plan, business, contact, email, paid, first_seen_at, last_seen_at)
        VALUES (${ev.id}, ${s.id}, ${s.stand}, ${s.plan}, ${s.business}, ${s.contact}, ${s.email}, true, ${now}, ${now})`);
      continue;
    }
    // Un stand anulado que vuelve a pagarse pasa otra vez por aprobación: su tienda sigue bloqueada mientras tanto
    await t.run(sql`UPDATE stand_requests SET stand = ${s.stand}, plan = ${s.plan}, business = ${s.business}, contact = ${s.contact}, email = ${s.email}, paid = true, last_seen_at = ${now}, ignored = nullif(ignored, 'cancelled'),
      state = CASE WHEN state = 'cancelled' THEN 'pending' ELSE state END WHERE id = ${o.id}`);
    if (o.state === 'cancelled') added++;
  }
  const recent = (await t.one(sql`SELECT count(*)::int AS n FROM stand_requests WHERE event_id = ${ev.id} AND state = 'cancelled' AND shop_id IS NOT NULL AND decided_by IS NULL AND decided_at > ${new Date(now.getTime() - 3_600_000)}`))!.n;
  const hold = gone.length > 0 && gone.length + recent > MAX_AUTO_BLOCKS;
  if (!hold) for (const s of gone) await blockShop(t, d, s);
  else await audit(t, d, null, 'stand.mass_cancel_held', { entity: 'stand', eventId: ev.id, detail: { rows: gone.length }, suspicious: true });
  return { added, blocked: hold ? 0 : gone.length, held: hold ? gone.length : 0 };
}

/** Pregunta y aplica. Si la web no responde, no cambia nada: queda anotado y se vuelve a intentar. */
export async function syncStands(d: Deps, ask: () => Promise<Stand[]>) {
  const mark = (ok: boolean, error: string | null) => d.db.tx('none', (t) => t.run(ok
    ? sql`INSERT INTO integrations (key, last_ok_at) VALUES ('stands', ${d.now()}) ON CONFLICT (key) DO UPDATE SET last_ok_at = excluded.last_ok_at, last_error = NULL, last_error_at = NULL`
    : sql`INSERT INTO integrations (key, last_error, last_error_at) VALUES ('stands', ${error}, ${d.now()}) ON CONFLICT (key) DO UPDATE SET last_error = excluded.last_error, last_error_at = excluded.last_error_at`));
  try {
    const list = await ask();
    const done = await d.db.tx('none', async (t) => {
      // Una sola copia a la vez: dos respuestas distintas cruzadas podrían deshacerse entre sí
      if (!(await t.one(sql`SELECT pg_try_advisory_xact_lock(727002) AS ok`))!.ok) return null;
      return applyStands(t, d, list);
    });
    if (done) await mark(true, null);
    return done;
  } catch (e: any) {
    const why = e.name === 'TimeoutError' ? 'La web no respondió a tiempo' : e.cause ? 'No se pudo conectar con la web' : String(e.message).slice(0, 200);
    await mark(false, why);
    throw new Error(why);
  }
}
