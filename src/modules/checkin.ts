import { z } from 'zod';
import { audit, currentEvent, localDate, me, requireOpen, type App, type Deps } from '../context.ts';
import { sql, type Row, type Tx } from '../db.ts';
import { LP, QR } from '../entries.ts';
import { conflict, forbidden, tooMany } from '../errors.ts';
import { day, fullDocument, text } from '../inputs.ts';
import { perSession } from '../session.ts';

const tag = { tags: ['check-in'] };
type Result = 'valid' | 'already_used' | 'blocked' | 'revoked' | 'wrong_day' | 'unknown';
const COLOR: Record<Result, string> = { valid: 'green', already_used: 'red', blocked: 'orange', revoked: 'orange', wrong_day: 'orange', unknown: 'gray' };
const body = z.object({ code: text(120), day: day.optional() }), confirmBody = body.extend({ requestId: z.uuid().optional() });

export function checkinRoutes(app: App, d: Deps) {
  /** Comprueba ventana, día (hora del servidor) y que el staff esté asignado hoy. */
  async function gate(t: Tx, r: any, wanted?: string) {
    const ev = await currentEvent(t), now = d.now();
    await requireOpen(t, ev.id, 'check_in', now);
    const today = localDate(now, ev.timezone), dy = await t.one(sql`SELECT id, day FROM event_days WHERE event_id = ${ev.id} AND day = ${today}`);
    if (!dy) throw conflict('not_event_day', 'Hoy no es un día del evento');
    if (wanted && wanted !== today) throw conflict('not_today', `Hoy es ${today}: no se pueden registrar ingresos de otro día`);
    const a = await t.one(sql`SELECT gate FROM staff_assignments WHERE user_id = ${me(r).id} AND event_day_id = ${dy.id}`);
    if (!a && !me(r).perms.has('checkin.read_all')) throw forbidden('No estás asignado al check-in de hoy', 'not_assigned');
    return { ev, dayId: dy.id as string, day: today, gate: (a?.gate ?? 'Administración') as string };
  }
  async function find(t: Tx, eventId: string, raw: string, lock: boolean) {
    const code = raw.trim(), byToken = code.startsWith(QR);
    const where = byToken ? sql`e.token_hash = ${d.crypto.hash('entry', code.slice(QR.length))}` : sql`e.code = ${code.toUpperCase().replace(/^(IW-?)?/, 'IW-')}`;
    return t.one(sql`SELECT e.*, p.first_name, p.last_name, p.document_type, p.document_enc, p.guardian_name, tt.name AS type FROM ticket_entitlements e
      JOIN people p ON p.id = e.person_id JOIN ticket_types tt ON tt.id = e.ticket_type_id WHERE e.event_id = ${eventId} AND ${where} ${lock ? sql`FOR SHARE OF e` : sql``}`);
  }
  const evaluate = async (t: Tx, e: Row | undefined, dayId: string) => {
    if (!e) return { result: 'unknown' as Result, first: undefined };
    if (e.status !== 'active') return { result: e.status as Result, first: undefined };
    if (!(await t.one(sql`SELECT 1 FROM entitlement_days WHERE entitlement_id = ${e.id} AND event_day_id = ${dayId}`))) return { result: 'wrong_day' as Result, first: undefined };
    const first = await t.one(sql`SELECT created_at, gate, request_id, staff_id FROM check_ins WHERE entitlement_id = ${e.id} AND event_day_id = ${dayId}`);
    return { result: (first ? 'already_used' : 'valid') as Result, first };
  };
  const view = async (t: Tx, result: Result, e: Row | undefined, code: string, first?: Row) => ({
    result, color: COLOR[result], canConfirm: result === 'valid',
    ...(result === 'unknown' && code.startsWith(LP) ? { hint: 'Es un código Level Pass: pide el QR del boleto' } : {}),
    ...(first ? { firstEntry: { at: first.created_at, gate: first.gate } } : {}),
    ...(e ? { entry: {
      code: e.code, name: `${e.first_name} ${e.last_name}`, document: fullDocument(d.crypto, e), guardian: e.guardian_name ?? undefined, type: e.type, status: e.status, statusReason: e.status_reason ?? undefined,
      days: await t.rows(sql`SELECT v.day, x.entitlement_id IS NOT NULL AS included, c.created_at AS "checkedInAt" FROM event_days v
        LEFT JOIN entitlement_days x ON x.event_day_id = v.id AND x.entitlement_id = ${e.id} LEFT JOIN check_ins c ON c.event_day_id = v.id AND c.entitlement_id = ${e.id} WHERE v.event_id = ${e.event_id} ORDER BY v.day`),
    } } : {}),
  });
  const log = (t: Tx, r: any, eventId: string, e: Row | undefined, action: string, result: string) => t.run(sql`INSERT INTO scan_attempts (event_id, entitlement_id, staff_id, session_id, action, result, created_at)
    VALUES (${eventId}, ${e?.id ?? null}, ${me(r).id}, ${me(r).sessionId}, ${action}, ${result}, ${d.now()})`);
  /** Quien prueba códigos al azar se detiene a los 40 desconocidos en 10 minutos, en cualquier copia del servidor. */
  async function notGuessing(t: Tx, r: any) {
    const n = (await t.one(sql`SELECT count(*)::int AS n FROM scan_attempts WHERE staff_id = ${me(r).id} AND result = 'unknown' AND created_at > ${new Date(d.now().getTime() - 600_000)}`))!.n;
    return n < 40;
  }

  app.post('/check-in/scan', { config: { access: { perm: 'checkin.scan' }, ...perSession(1200) }, schema: { ...tag, body } }, async (r) => {
    const out = await d.db.tx('none', async (t) => {
      const g = await gate(t, r, r.body.day);
      if (!(await notGuessing(t, r))) { await audit(t, d, r, 'checkin.guessing', { eventId: g.ev.id, suspicious: true }); return null; }
      const e = await find(t, g.ev.id, r.body.code, false), x = await evaluate(t, e, g.dayId);
      await log(t, r, g.ev.id, e, 'scan', x.result);
      return { day: g.day, ...(await view(t, x.result, e, r.body.code, x.first)) };
    });
    if (!out) throw tooMany('Demasiados códigos desconocidos seguidos. Avisa a administración.');
    return out;
  });

  app.post('/check-in/confirm', { config: { access: { perm: 'checkin.scan' }, ...perSession(1200) }, schema: { ...tag, body: confirmBody } }, async (r) => {
    const out = await d.db.tx('none', async (t) => {
      const g = await gate(t, r, r.body.day);
      if (!(await notGuessing(t, r))) return null;
      // Se bloquea la entrada: una revocación simultánea espera o gana, nunca se cruza
      const e = await find(t, g.ev.id, r.body.code, true), x = await evaluate(t, e, g.dayId);
      let { result, first } = x;
      // Se cortó la señal y el teléfono repite SU misma petición: ya entró, no es un segundo intento
      if (first?.request_id && first.request_id === r.body.requestId && first.staff_id === me(r).id) return { admitted: true, repeated: true, day: g.day, at: first.created_at, ...(await view(t, 'valid', e, r.body.code)), canConfirm: false };
      if (result === 'valid') {
        // Lo decide la restricción única (entrada, día): entre dos teléfonos, solo uno inserta
        const ok = await t.run(sql`INSERT INTO check_ins (entitlement_id, event_day_id, staff_id, session_id, gate, created_at, request_id) VALUES (${e!.id}, ${g.dayId}, ${me(r).id}, ${me(r).sessionId}, ${g.gate}, ${d.now()}, ${r.body.requestId ?? null}) ON CONFLICT (entitlement_id, event_day_id) DO NOTHING`);
        if (!ok) { result = 'already_used'; first = await t.one(sql`SELECT created_at, gate FROM check_ins WHERE entitlement_id = ${e!.id} AND event_day_id = ${g.dayId}`); }
        else {
          await log(t, r, g.ev.id, e, 'confirm', 'admitted');
          return { admitted: true, day: g.day, at: d.now(), ...(await view(t, 'valid', e, r.body.code)), canConfirm: false };
        }
      }
      await log(t, r, g.ev.id, e, 'confirm', result);
      if (result === 'already_used') await audit(t, d, r, 'checkin.duplicate', { entity: 'entry', id: e!.id, eventId: g.ev.id, detail: { code: e!.code, firstAt: first?.created_at } });
      return { admitted: false, day: g.day, ...(await view(t, result, e, r.body.code, first)) };
    });
    if (!out) throw tooMany('Demasiados códigos desconocidos seguidos. Avisa a administración.');
    return out;
  });

  app.get('/check-in/history', { config: { access: { perm: 'checkin.scan' } }, schema: tag }, async (r) => d.db.tx('none', async (t) => {
    const ev = await currentEvent(t), start = new Date(d.now().getTime() - 24 * 3_600_000);
    return {
      admitted: (await t.one(sql`SELECT count(*)::int AS n FROM check_ins c JOIN event_days v ON v.id = c.event_day_id WHERE c.staff_id = ${me(r).id} AND v.event_id = ${ev.id} AND v.day = ${localDate(d.now(), ev.timezone)}`))!.n,
      scans: await t.rows(sql`SELECT a.action, a.result, a.created_at AS at, e.code, p.first_name || ' ' || p.last_name AS name FROM scan_attempts a LEFT JOIN ticket_entitlements e ON e.id = a.entitlement_id LEFT JOIN people p ON p.id = e.person_id
        WHERE a.staff_id = ${me(r).id} AND a.event_id = ${ev.id} AND a.created_at > ${start} ORDER BY a.id DESC LIMIT 50`),
    };
  }));
  app.get('/check-in/summary', { config: { access: { perm: 'checkin.read_all' } }, schema: tag }, async () => d.db.tx('none', async (t) => {
    const ev = await currentEvent(t);
    return t.rows(sql`SELECT v.day, (SELECT count(*)::int FROM check_ins c WHERE c.event_day_id = v.id) AS admitted,
      (SELECT count(*)::int FROM entitlement_days x JOIN ticket_entitlements e ON e.id = x.entitlement_id AND e.status = 'active' WHERE x.event_day_id = v.id) AS expected,
      coalesce((SELECT json_object_agg(gate, n) FROM (SELECT gate, count(*)::int AS n FROM check_ins WHERE event_day_id = v.id GROUP BY gate) q), '{}') AS gates
      FROM event_days v WHERE v.event_id = ${ev.id} ORDER BY v.day`);
  }));
}
