import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pickWinner } from '../src/modules/reports.ts';
import { sha256 } from '../src/crypto.ts';
import { SATURDAY, SUNDAY, buyer, key, person, saleOf, world, type World } from './harness.ts';

let w: World, t: Record<string, string>, kaito: any, nebula: any, ana: any, leo: any, dani: any, rafa: any;
const sell = async (type: string, o: object = {}) => w.must(await ana.post('/sales', saleOf(t[type]!, o), key()));
const lpQr = async (saleId: string, i = 0) => {
  const n = (await w.db.tx('all', (x) => x.rows(w.sql`SELECT payload_enc FROM notifications WHERE kind = 'ticket' ORDER BY id`))).map((r) => JSON.parse(w.d.crypto.decrypt(r.payload_enc)));
  const op = (await w.root.get('/sales/' + saleId)).body.opCode, url = n.find((x) => x.opCode === op).entries[i].url, c = new w.Client();
  w.must(await c.post('/auth/participant/link', { token: url.split('#')[1] }));
  return { client: c, me: (await c.get('/participant/me')).body };
};
beforeAll(async () => {
  w = await world(); t = await w.open();
  kaito = await w.shop('Kaito Store'); nebula = await w.shop('Nébula Manga', { category: 'gran_gremio' });
  ana = await w.user('gremio', [kaito.id]); leo = await w.user('gran_gremio', [nebula.id]);
  const both = [{ day: '2027-08-14', gate: 'Puerta 1' }, { day: '2027-08-15', gate: 'Puerta 1' }];
  dani = await w.user('staff', [], both); rafa = await w.user('staff', [], [{ day: '2027-08-14', gate: 'Puerta 2' }]);
  for (const k of ['general_1', 'general_2', 'vip_2', 'fan_box']) await w.batch(t[k]!, k === 'vip_2' ? 20 : 40);
});
afterAll(() => w.close());

describe('Check-in', () => {
  it('no abre antes de su hora, aunque nadie inicie sesión para activarlo', async () => {
    const s = await sell('general_2');
    expect((await dani.post('/check-in/scan', { code: s.entries[0].qr })).body.error).toBe('module_scheduled');
    await at('2027-08-14T10:59:59Z'); // 6:59:59 a. m.
    const d2 = await login(dani);
    expect((await d2.post('/check-in/scan', { code: s.entries[0].qr })).body.error).toBe('module_scheduled');
    w.clock.now = new Date('2027-08-14T11:00:00Z');
    expect((await d2.post('/check-in/scan', { code: s.entries[0].qr })).body.result).toBe('valid');
  });
  it('casos 9 a 11: válida, ingresa, y el segundo intento del día se rechaza', async () => {
    const q = (await sell('general_2')).entries[0].qr;
    await at(SATURDAY);
    const a = (await dani.post('/check-in/scan', { code: q })).body;
    expect(a).toMatchObject({ result: 'valid', color: 'green', canConfirm: true, entry: { name: 'María Fernández', type: 'General 2 días' } });
    expect((await dani.post('/check-in/confirm', { code: q })).body).toMatchObject({ admitted: true });
    expect((await rafa.post('/check-in/scan', { code: q })).body).toMatchObject({ result: 'already_used', color: 'red', firstEntry: { gate: 'Puerta 1' } });
    expect((await rafa.post('/check-in/confirm', { code: q })).body).toMatchObject({ admitted: false, result: 'already_used' });
  });
  it('caso 12: el boleto de dos días entra los dos días', async () => {
    await at(SATURDAY); const q = (await sell('general_2')).entries[0].qr;
    expect((await dani.post('/check-in/confirm', { code: q })).body.admitted).toBe(true);
    await at(SUNDAY);
    expect((await dani.post('/check-in/scan', { code: q })).body.result).toBe('valid');
    expect((await dani.post('/check-in/confirm', { code: q })).body.admitted).toBe(true);
    expect((await dani.post('/check-in/confirm', { code: q })).body.admitted).toBe(false);
  });
  it('caso 13: el boleto de un día no entra el día equivocado', async () => {
    await at(SATURDAY); const q = (await sell('general_1', { day: '2027-08-15' })).entries[0].qr;
    expect((await dani.post('/check-in/scan', { code: q })).body).toMatchObject({ result: 'wrong_day', color: 'orange' });
    expect((await dani.post('/check-in/confirm', { code: q })).body.admitted).toBe(false);
    await at(SUNDAY); expect((await dani.post('/check-in/confirm', { code: q })).body.admitted).toBe(true);
  });
  it('de noche en Venezuela sigue siendo sábado, aunque en UTC ya sea domingo', async () => {
    await at('2027-08-15T01:30:00Z'); const q = (await sell('general_1', { day: '2027-08-14' })).entries[0].qr;
    expect((await dani.post('/check-in/scan', { code: q })).body).toMatchObject({ result: 'valid', day: '2027-08-14' });
  });
  it('caso 14: cada entrada del Fan Box se valida por separado', async () => {
    await at(SATURDAY); const s = await sell('fan_box', { attendees: [person('Andrea', 'Rojas')] }), [a, b] = s.entries;
    expect((await dani.post('/check-in/confirm', { code: a.qr })).body.admitted).toBe(true);
    expect((await dani.post('/check-in/scan', { code: b.qr })).body).toMatchObject({ result: 'valid', entry: { name: 'Andrea Rojas' } });
    expect((await dani.post('/check-in/confirm', { code: b.qr })).body.admitted).toBe(true);
  });
  it('caso 22: 30 confirmaciones simultáneas del mismo boleto, un solo ingreso', async () => {
    await at(SATURDAY); const q = (await sell('general_2')).entries[0].qr;
    const res = await Promise.all(Array.from({ length: 30 }, (_, i) => (i % 2 ? dani : rafa).post('/check-in/confirm', { code: q })));
    expect(res.filter((r) => r.body.admitted)).toHaveLength(1);
    expect(res.filter((r) => r.body.result === 'already_used')).toHaveLength(29);
  });
  it('acepta el código escrito a mano y reconoce los que no existen', async () => {
    const s = await sell('general_2');
    expect((await dani.post('/check-in/scan', { code: s.entries[0].code.toLowerCase() })).body.result).toBe('valid');
    expect((await dani.post('/check-in/scan', { code: 'IW1.' + 'A'.repeat(43) })).body).toMatchObject({ result: 'unknown', color: 'gray' });
  });
  it('un QR reemplazado o una entrada revocada dejan de abrir la puerta', async () => {
    const s = await sell('general_2'), e = s.entries[0]; await w.up();
    const n = w.must(await w.root.post(`/entries/${e.id}/reassign`, { attendee: person('Pedro', 'Salas'), reason: 'Lo pidió el comprador' }));
    expect((await dani.post('/check-in/scan', { code: e.qr })).body.result).toBe('unknown');
    expect((await dani.post('/check-in/scan', { code: n.code })).body).toMatchObject({ result: 'valid', entry: { name: 'Pedro Salas' } });
    w.must(await w.root.post(`/entries/${e.id}/status`, { status: 'revoked', reason: 'Pago devuelto' }));
    expect((await dani.post('/check-in/confirm', { code: n.code })).body).toMatchObject({ admitted: false, result: 'revoked', color: 'orange' });
    expect((await w.root.post(`/entries/${e.id}/status`, { status: 'active', reason: 'Me arrepentí' })).body.error).toBe('revoked');
  });
  it('el staff solo trabaja sus días y no puede elegir otra fecha', async () => {
    const s = await sell('general_2'); await at(SUNDAY);
    expect((await rafa.post('/check-in/scan', { code: s.entries[0].qr })).body.error).toBe('not_assigned');
    expect((await dani.post('/check-in/scan', { code: s.entries[0].qr, day: '2027-08-14' })).body.error).toBe('not_today');
  });
  it('quien prueba códigos al azar queda detenido', async () => {
    await at(SATURDAY); const x = await w.user('staff', [], [{ day: '2027-08-14', gate: 'Puerta 3' }]); let last = 0;
    for (let i = 0; i < 41; i++) last = (await x.post('/check-in/scan', { code: 'IW-ZZZZZZ' + (10 + i) })).status;
    expect(last).toBe(429);
    expect((await w.root.get('/audit?suspicious=1&action=checkin.guessing')).body).toHaveLength(1);
  });
});

describe('Level Pass', () => {
  let mission: any, visitor: any, code: string;
  const award = (u: any, o: object = {}) => u.post('/experience/award', { code, missionId: mission.id, requestId: randomUUID(), ...o });
  beforeAll(async () => {
    await at(SATURDAY);
    mission = w.must(await w.root.post('/missions', { name: 'Compra mínima de 2 USD', xp: 100, shopIds: [kaito.id] }));
    const s = await sell('general_2'); visitor = { sale: s, ...(await lpQr(s.id)) }; code = visitor.me.levelPassQr;
  });
  it('el perfil nace en rango E con 0 XP y con un código distinto al del boleto', () => {
    expect(visitor.me).toMatchObject({ rank: 'E', xp: 0, next: { rank: 'D', missing: 60, percent: 0 }, raffle: { eligible: false, missingXp: 500 } });
    expect(code).toMatch(/^LP1\./); expect(visitor.me.entries[0].qr).toMatch(/^IW1\./);
  });
  it('el código Level Pass no abre la puerta y el QR del boleto no suma XP', async () => {
    expect((await dani.post('/check-in/scan', { code })).body).toMatchObject({ result: 'unknown', hint: expect.stringContaining('Level Pass') });
    expect((await ana.post('/level-pass/lookup', { code: visitor.sale.entries[0].qr })).status).toBe(404);
  });
  it('no suma XP quien todavía no ha ingresado al evento', async () => {
    expect((await award(ana)).body.error).toBe('participant_not_eligible');
    expect((await dani.post('/check-in/confirm', { code: visitor.sale.entries[0].qr })).body.admitted).toBe(true);
  });
  it('acredita la XP definida por administración y sube de rango', async () => {
    const r = await award(ana);
    expect(r.body).toMatchObject({ awarded: 100, rankUp: true, participant: { rank: 'D', xp: 100, previousRank: 'E', next: { rank: 'C', missing: 40 } } });
  });
  it('caso 16: la misma misión no se paga dos veces, ni con 20 toques a la vez', async () => {
    expect((await award(ana)).body.error).toBe('mission_completed');
    const s = await sell('general_2'), v = await lpQr(s.id); await dani.post('/check-in/confirm', { code: s.entries[0].qr });
    const res = await Promise.all(Array.from({ length: 20 }, () => ana.post('/experience/award', { code: v.me.levelPassQr, missionId: mission.id, requestId: randomUUID() })));
    expect(res.filter((r) => r.status === 201)).toHaveLength(1);
    expect((await v.client.get('/participant/me')).body.xp).toBe(100);
  });
  it('repetir la misma petición responde lo mismo sin sumar otra vez', async () => {
    const many = w.must(await w.root.post('/missions', { name: 'Repetible', xp: 10, maxPerPerson: 3, shopIds: [kaito.id] })), requestId = randomUUID(), before = (await visitor.client.get('/participant/me')).body.xp;
    const a = await award(ana, { missionId: many.id, requestId }), b = await award(ana, { missionId: many.id, requestId });
    expect(a.body.repeated).toBe(false); expect(b.body).toMatchObject({ repeated: true, awarded: 10 });
    expect((await visitor.client.get('/participant/me')).body.xp).toBe(before + 10);
  });
  it('la tienda no puede cambiar la XP, usar misiones ajenas ni aprobar las suyas', async () => {
    expect((await award(ana, { xp: 9999 })).status).toBe(400);
    expect((await award(leo)).body.error).toBe('mission_not_yours');
    const p = w.must(await leo.post('/missions/propose', { name: 'Encuentra al personaje' }));
    expect((await leo.post('/missions/propose', { name: 'Otra', xp: 500 })).status).toBe(400);
    expect((await leo.patch('/missions/' + p.id, { xp: 500, status: 'active' })).status).toBe(403);
    expect((await w.root.patch('/missions/' + p.id, { status: 'active' })).body.error).toBe('xp_required');
    expect((await w.root.patch('/missions/' + p.id, { status: 'active', xp: 50 })).body).toMatchObject({ status: 'active', xp: 50 });
  });
  it('respeta el límite de participantes de una misión', async () => {
    const one = w.must(await w.root.post('/missions', { name: 'Cupo 1', xp: 5, maxParticipants: 1, shopIds: [kaito.id] }));
    const vs = []; for (let i = 0; i < 4; i++) { const s = await sell('general_2'); await dani.post('/check-in/confirm', { code: s.entries[0].qr }); vs.push(await lpQr(s.id)); }
    const res = await Promise.all(vs.map((v) => ana.post('/experience/award', { code: v.me.levelPassQr, missionId: one.id, requestId: randomUUID() })));
    expect(res.filter((r) => r.status === 201)).toHaveLength(1); expect(res.filter((r) => r.body.error === 'mission_full')).toHaveLength(3);
  });
  it('una corrección es otro movimiento con motivo, y puede bajar el rango', async () => {
    const x = (await w.root.get('/experience')).body.items.find((i: any) => i.code === visitor.me.code && i.xp === 100); await w.up();
    expect(w.must(await w.root.post(`/experience/${x.id}/reverse`, { reason: 'Se registró por error' }))).toMatchObject({ xp: 10, rank: 'E' });
    expect((await w.root.post(`/experience/${x.id}/reverse`, { reason: 'Se registró por error' })).body.error).toBe('already_reversed');
    expect((await award(ana)).status).toBe(201); // y puede cumplirla de verdad
  });
  it('cambiar los umbrales recalcula los rangos', async () => {
    await w.up(); const R = (v: number[]) => ({ ranks: ['E', 'D', 'C', 'B', 'A', 'S'].map((key, i) => ({ key, minXp: v[i]! })) });
    expect((await w.root.put('/ranks', R([0, 60, 50, 240, 360, 500]))).body.error).toBe('ranks_order');
    w.must(await w.root.put('/ranks', R([0, 20, 40, 60, 80, 105])));
    expect((await visitor.client.get('/participant/me')).body).toMatchObject({ rank: 'S', next: null, raffle: { eligible: true } });
  });
});

describe('Sorteo', () => {
  it('la lista se calcula sola, se congela y el resultado se puede verificar', async () => {
    await at(SATURDAY); const vip = await sell('vip_2'), gone = await sell('vip_2');
    await w.up(); w.must(await w.root.post(`/sales/${gone.id}/void`, { reason: 'Devolución del dinero' }));
    const list = (await w.root.get('/raffles/eligible')).body, vipCode = (await lpQr(vip.id)).me.code;
    expect(list.map((x: any) => x.reason).sort()).toEqual(['Boleto con sorteo', 'Rango S']); expect(list.map((x: any) => x.code)).toContain(vipCode);
    const r = w.must(await w.root.post('/raffles', { name: 'Final', prize: 'Pieza a tamaño real' }));
    expect((await w.root.post(`/raffles/${r.id}/freeze`)).body.error).toBe('module_scheduled');
    await at('2027-08-15T22:45:00Z'); await w.up();
    const f = w.must(await w.root.post(`/raffles/${r.id}/freeze`)), res = await Promise.all([1, 2, 3].map(() => w.root.post(`/raffles/${r.id}/draw`))), win = res.find((x) => x.status === 200)!.body;
    expect(res.filter((x) => x.status === 200)).toHaveLength(1);
    expect(sha256(Buffer.from(win.seed, 'hex')).toString('hex')).toBe(f.seedCommit);
    expect(pickWinner(Buffer.from(win.seed, 'hex'), Buffer.from(f.listHash, 'hex'), win.entries)).toBe(win.position);
    expect(list.map((x: any) => x.code)).toContain(win.winner.code);
  });
  it('el algoritmo reparte por igual', () => {
    const n = [0, 0, 0, 0, 0]; for (let i = 0; i < 20_000; i++) n[pickWinner(sha256('s' + i), sha256('lista'), 5) - 1]!++;
    for (const x of n) expect(Math.abs(x - 4000)).toBeLessThan(250);
  });
});

describe('Reportes y caso 21: auditoría', () => {
  it('exporta sin cédulas completas salvo permiso y deja constancia', async () => {
    const a = (await w.root.get('/reports/asistentes.csv')).raw.body, b = (await w.root.get('/reports/asistentes.csv?personalData=1')).raw.body;
    expect(a).toContain('V-•••••'); expect(a).toContain('Vigente'); expect(a).not.toMatch(/V-\d{8}/); expect(b).toMatch(/V-\d{8}/);
    expect((await w.root.get('/audit?action=report.exported')).body.map((x: any) => x.detail.personalData)).toEqual([true, false]);
  });
  it('todos los reportes se generan y las fórmulas quedan neutralizadas', async () => {
    await at(SUNDAY); await sell('general_2', { buyer: buyer({ firstName: '=HYPERLINK("http://malo")' }) });
    for (const n of ['boletos-generados', 'boletos-vendidos', 'boletos-disponibles', 'boletos-bloqueados', 'compradores', 'asistentes', 'asistentes-unicos', 'ventas-por-tienda', 'ventas-por-tipo', 'check-ins', 'misiones', 'xp', 'rangos', 'elegibles-sorteo']) expect((await w.root.get(`/reports/${n}.csv`)).status, n).toBe(200);
    expect((await w.root.get('/reports/compradores.csv')).raw.body).toContain(`"'=HYPERLINK(""http://malo"")"`);
    expect((await w.root.get('/reports/constructor.csv')).status).toBe(404);
  });
  it('los totales del panel cuadran con la base', async () => {
    const s = (await w.root.get('/reports/summary')).body, q = (await w.owner.query(`SELECT (SELECT count(*)::int FROM tickets WHERE status = 'sold') sold, (SELECT count(DISTINCT entitlement_id)::int FROM check_ins) used, (SELECT sum(xp)::int FROM experience_transactions) xp, (SELECT sum(xp_total)::int FROM participant_profiles) saved`)).rows[0];
    expect(s).toMatchObject({ sold: q.sold, entriesUsed: q.used, xp: q.xp }); expect(q.saved).toBe(q.xp);
    expect(s.byShop.reduce((a: number, x: any) => a + x.tickets, 0)).toBe(q.sold);
  });
  it('cada operación importante queda registrada con su autor', async () => {
    const seen = new Set((await w.owner.query('SELECT DISTINCT action FROM audit_logs WHERE user_id IS NOT NULL')).rows.map((r) => r.action));
    for (const a of ['login', 'user.created', 'shop.created', 'schedule.changed', 'batch.created', 'sale.created', 'sale.voided', 'entry.reassigned', 'entry.revoked', 'checkin.duplicate', 'mission.created', 'xp.awarded', 'xp.reversed', 'ranks.changed', 'raffle.frozen', 'raffle.drawn', 'permission.denied', 'payment_method.changed']) expect(seen, a).toContain(a);
  });
});

const sessions = () => [w.root, ana, leo, dani, rafa];
/** Mueve el reloj y conserva las sesiones del equipo (que vencen a las 12 horas) */
async function at(iso: string) {
  w.clock.now = new Date(iso);
  // Al volver atrás en el tiempo, el código del segundo factor ya estaría usado: solo ocurre en las pruebas
  await w.owner.query('UPDATE users SET totp_last_step = 0');
  await w.owner.query(`UPDATE sessions SET last_seen_at = $1, expires_at = $1::timestamptz + interval '12 hours', mfa_at = CASE WHEN mfa_at IS NULL THEN NULL ELSE $1::timestamptz END WHERE user_id IS NOT NULL`, [w.clock.now]);
  for (const s of sessions()) if ((await s.get('/auth/me')).status !== 200) throw new Error('sesión perdida');
}
async function login(c: any) { const x = new w.Client(); w.must(await x.post('/auth/login', { email: c.email, password: 'una clave larga de prueba' })); return x; }
