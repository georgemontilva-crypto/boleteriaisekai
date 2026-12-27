import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import jsQR from 'jsqr';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_LAYOUT, daysText } from '../src/ticket.ts';
import { SATURDAY, key, person, saleOf, world, type World } from './harness.ts';

let w: World, t: Record<string, string>, ana: any, eva: any, leo: any;
const poppler = (() => { try { execFileSync('pdftoppm', ['-v'], { stdio: 'ignore' }); return true; } catch { return false; } })();
/** Convierte el PDF en imagen, como lo vería la cámara, y lee sus QR. */
async function readPdf(pdf: Buffer, dpi = 110) {
  const dir = mkdtempSync(join(tmpdir(), 'pdf-')); writeFileSync(join(dir, 'a.pdf'), pdf);
  execFileSync('pdftoppm', ['-r', String(dpi), '-png', join(dir, 'a.pdf'), join(dir, 'p')]);
  const { readdirSync } = await import('node:fs'), out: (string | undefined)[] = [];
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.png')).sort()) { const { data, info } = await sharp(join(dir, f)).ensureAlpha().raw().toBuffer({ resolveWithObject: true }); out.push((jsQR as any)(new Uint8ClampedArray(data), info.width, info.height)?.data); }
  return out;
}
const upload = async (c: any, id: string, img: Buffer) => {
  const b = 'xx' + randomUUID().slice(0, 8), payload = Buffer.concat([Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="file"; filename="a.png"\r\nContent-Type: image/png\r\n\r\n`), img, Buffer.from(`\r\n--${b}--\r\n`)]);
  const r = await w.app.inject({ method: 'POST', url: `/api/v1/tickets/templates/${id}/art`, headers: { origin: 'https://boletos.test', cookie: c.cookie, 'x-csrf-token': c.csrf, 'content-type': 'multipart/form-data; boundary=' + b }, payload });
  return { status: r.statusCode, body: r.json() };
};
const art = (width = 1080, height = 1920) => sharp({ create: { width, height, channels: 3, background: '#204080' } }).png().toBuffer();
beforeAll(async () => {
  w = await world(); t = await w.open();
  const s = await w.shop('Kaito Store'); ana = await w.user('gremio', [s.id]); eva = await w.user('gremio', [s.id]); leo = await w.user('gremio', [(await w.shop('Otra')).id]);
  for (const k of ['general_1', 'general_2', 'fan_box']) await w.batch(t[k]!, 20);
});
afterAll(() => w.close());

describe('Caso 8: boleto digital', () => {
  it('escribe las fechas como se leen', () => {
    expect(daysText(['2027-08-14', '2027-08-15'])).toBe('14 y 15 de agosto de 2027'); expect(daysText(['2027-08-14'])).toBe('Sábado 14 de agosto de 2027');
  });
  it('el PDF trae una página por entrada y su QR abre la puerta', async () => {
    const s = w.must(await ana.post('/sales', saleOf(t.fan_box!, { attendees: [person('Zoë 🎌', 'Muñoz-Ünal')] }), key())), r = await ana.get(`/sales/${s.id}/ticket.pdf`);
    expect(r.raw.headers['content-type']).toBe('application/pdf');
    if (poppler) expect(await readPdf(r.raw.rawPayload)).toEqual(s.entries.map((e: any) => e.qr));
  });
  it('solo lo descarga quien vendió, y durante dos horas', async () => {
    const s = w.must(await ana.post('/sales', saleOf(t.general_2!), key())), url = `/sales/${s.id}/ticket.pdf`;
    expect((await eva.get(url)).status).toBe(404); expect((await leo.get(url)).status).toBe(404); expect((await w.root.get(url)).status).toBe(404);
    const was = w.clock.now; w.clock.now = new Date(was.getTime() + 2 * 3_600_000 + 1000); expect((await ana.get(url)).status).toBe(404); w.clock.now = was;
  });
  it('el asistente sin correo entra con el QR de su boleto y descarga solo el suyo', async () => {
    const s = w.must(await ana.post('/sales', saleOf(t.general_1!, { day: '2027-08-15', forBuyer: false, attendees: [person('Luis')] }), key())), other = w.must(await ana.post('/sales', saleOf(t.general_2!), key()));
    const c = new w.Client(); w.must(await c.post('/auth/participant/link', { token: s.entries[0].qr }));
    const me = (await c.get('/participant/me')).body; expect(me.entries).toHaveLength(1); expect(me.entries[0]).toMatchObject({ date: 'Domingo 15 de agosto de 2027', design: { artUrl: null } });
    const pdf = await c.get(`/participant/entries/${me.entries[0].id}/ticket.pdf`); expect(pdf.status).toBe(200);
    if (poppler) expect(await readPdf(pdf.raw.rawPayload)).toEqual([s.entries[0].qr]);
    expect((await c.get(`/participant/entries/${other.entries[0].id}/ticket.pdf`)).status).toBe(404);
    expect((await new w.Client().post('/auth/participant/link', { token: 'IW1.' + 'A'.repeat(43) })).status).toBe(401);
  });
  it('el diseño subido aparece en el boleto y el QR sigue leyéndose', async () => {
    const g2 = t.general_2!; expect((await ana.get('/tickets/templates')).status).toBe(403);
    expect((await upload(w.root, g2, await art(300, 500))).body.error).toBe('art_small'); expect((await upload(w.root, g2, Buffer.from('<svg/>'))).body.error).toBe('file_type');
    const up = await upload(w.root, g2, await art()); expect(up.body).toMatchObject({ width: 1080, height: 1920 }); expect(up.body.artKey).toBeUndefined();
    const layout = { ...DEFAULT_LAYOUT, color: '#ffee00', qr: { x: 100, y: 100, size: 30 }, name: { ...DEFAULT_LAYOUT.name, on: false } };
    expect((await w.root.put('/tickets/templates/' + g2, { ...layout, qr: { x: 50, y: 50, size: 12 } })).status).toBe(400);
    w.must(await w.root.put('/tickets/templates/' + g2, layout));
    const s = w.must(await ana.post('/sales', saleOf(g2), key())); expect(s.entries[0].design).toMatchObject({ layout, artUrl: expect.stringContaining(g2) });
    const img = await new w.Client().get(s.entries[0].design.artUrl.replace('/api/v1', '')); expect(img.raw.headers['content-type']).toBe('image/jpeg');
    const pdf = await ana.get(`/sales/${s.id}/ticket.pdf`); if (poppler) expect(await readPdf(pdf.raw.rawPayload, 150)).toEqual([s.entries[0].qr]);
    // Un Fan Box sin diseño propio usa el de sus entradas
    expect(w.must(await ana.post('/sales', saleOf(t.fan_box!, { attendees: [person()] }), key())).entries[1].design.artUrl).toContain(g2);
  });
  it('la prueba de diseño lleva un QR que no abre la puerta', async () => {
    const r = await w.root.post(`/tickets/templates/${t.general_2}/preview.pdf`, DEFAULT_LAYOUT); expect(r.status).toBe(200);
    if (poppler) expect((await readPdf(r.raw.rawPayload))[0]).toContain('MUESTRA');
  });
});

describe('Aplicación web', () => {
  it.skipIf(!existsSync(new URL('../web-dist/index.html', import.meta.url)))('entrega la página con protección y no expone archivos del servidor', async () => {
    const at = (url: string, method: 'GET' | 'HEAD' = 'GET') => w.app.inject({ method, url });
    for (const m of ['GET', 'HEAD'] as const) { const r = await at('/vender?tienda=1', m); expect(r.statusCode).toBe(200); expect(r.headers['content-security-policy']).toContain("script-src 'self';"); expect(r.headers['permissions-policy']).toContain('camera=(self)'); }
    for (const u of ['/.env', '/package.json', '/../package.json', '/%2e%2e/package.json', '/assets/../../package.json', '/api/v1/nada', '/assets/nada.js']) expect((await at(u)).statusCode, u).toBe(404);
  });
});

describe('Conexión inestable', () => {
  it('repetir la confirmación por un corte de señal no parece un segundo intento', async () => {
    const s = w.must(await ana.post('/sales', saleOf(t.general_2!), key())), code = s.entries[0].qr, requestId = randomUUID();
    const dani = await w.user('staff', [], [{ day: '2027-08-14', gate: 'P1' }]), rafa = await w.user('staff', [], [{ day: '2027-08-14', gate: 'P2' }]);
    w.clock.now = new Date(SATURDAY); await w.owner.query(`UPDATE sessions SET last_seen_at = $1, expires_at = $1::timestamptz + interval '12 hours'`, [w.clock.now]);
    const both = await Promise.all([dani.post('/check-in/confirm', { code, requestId }), dani.post('/check-in/confirm', { code, requestId })]);
    expect(both.filter((r: any) => r.body.admitted && !r.body.repeated)).toHaveLength(1);
    expect((await dani.post('/check-in/confirm', { code, requestId })).body).toMatchObject({ admitted: true, repeated: true });
    // Otro teléfono, o el mismo con una lectura nueva, sí es un segundo intento
    expect((await rafa.post('/check-in/confirm', { code, requestId })).body).toMatchObject({ admitted: false, result: 'already_used' });
    expect((await dani.post('/check-in/confirm', { code, requestId: randomUUID() })).body).toMatchObject({ admitted: false, result: 'already_used' });
  });
});

describe('Reportes en Excel y PDF', () => {
  it('se generan con datos y vacíos', async () => {
    for (const n of ['asistentes', 'boletos-bloqueados', 'boletos-generados', 'check-ins']) {
      expect((await w.root.get(`/reports/${n}.xlsx`)).raw.rawPayload.subarray(0, 2).toString()).toBe('PK');
      expect((await w.root.get(`/reports/${n}.pdf`)).raw.rawPayload.subarray(0, 4).toString()).toBe('%PDF');
    }
    expect((await w.root.get('/reports/asistentes.exe')).status).toBe(400);
  });
});
