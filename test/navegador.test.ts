/// <reference lib="dom" />
/** Recorridos completos en Chrome, con la aplicación compilada, la API y PostgreSQL reales. Necesita `npm run build`. */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { PDFDocument, rgb } from 'pdf-lib';
import sharp from 'sharp';
import { encode } from 'uqr';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { syncStands } from '../src/stands.ts';
import { PASSWORD, SATURDAY, world, type World } from './harness.ts';

const CHROME = process.env.CHROME_PATH ?? '/usr/bin/google-chrome', SHOTS = process.env.SHOTS, ready = existsSync(CHROME) && existsSync(new URL('../web-dist/index.html', import.meta.url));
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'es-VE', timezoneId: 'Asia/Tokyo' }; // otra zona a propósito: todo debe verse en hora de Venezuela
let w: World, base: string, chrome: Browser, t: Record<string, string>;
const problems: string[] = [];
const shot = async (p: Page, name: string, full = false) => { if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await p.waitForTimeout(250); await p.screenshot({ path: join(SHOTS, name + '.png'), fullPage: full }); } };
const watch = (p: Page) => { p.on('pageerror', (e) => problems.push('error: ' + e.message)); p.on('console', (m) => { if (m.type() === 'error' && !/status of (4\d\d)|ERR_INTERNET_DISCONNECTED|ERR_FAILED/.test(m.text())) problems.push(m.text()); }); return p; };
/** Ningún teléfono debe poder arrastrar la página hacia los lados */
const fits = async (p: Page) => expect(await p.evaluate(() => document.documentElement.scrollWidth - innerWidth), p.url()).toBeLessThanOrEqual(0);
const open = async (o: object = PHONE) => { const c = await chrome.newContext(o); return { c, p: watch(await c.newPage()) }; };
const tick = async () => { w.clock.now = new Date(w.clock.now.getTime() + 60_000); };
const receipt = () => sharp({ create: { width: 1500, height: 2600, channels: 3, background: '#e8eef8' } }).composite([{ input: Buffer.from('<svg width="1500" height="2600"><rect y="200" width="1500" height="500" fill="#1d4ed8"/><circle cx="750" cy="1200" r="240" fill="#16a34a"/></svg>') }]).jpeg().toBuffer();
/** Cámara de mentira que muestra una imagen real con el QR indicado */
async function withCamera(code: string) {
  const dir = mkdtempSync(join(tmpdir(), 'cam-')), q = encode(code, { ecc: 'M', border: 4 }), s = 9;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${q.size * s}" height="${q.size * s}"><rect width="100%" height="100%" fill="#fff"/>${q.data.flatMap((r, y) => r.map((on, x) => on ? `<rect x="${x * s}" y="${y * s}" width="${s}" height="${s}"/>` : '')).join('')}</svg>`;
  writeFileSync(join(dir, 'a.png'), await sharp({ create: { width: 640, height: 640, channels: 3, background: '#777' } }).composite([{ input: Buffer.from(svg) }]).png().toBuffer());
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-loop', '1', '-i', join(dir, 'a.png'), '-t', '1', '-r', '10', '-pix_fmt', 'yuv420p', join(dir, 'a.y4m')]);
  return chromium.launch({ executablePath: CHROME, args: ['--no-sandbox', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--use-file-for-fake-video-capture=' + join(dir, 'a.y4m')] });
}

describe.skipIf(!ready)('Recorridos en el navegador', () => {
  let admin: { c: BrowserContext; p: Page }, seller: { c: BrowserContext; p: Page }, sale: any, invite: string;
  beforeAll(async () => {
    const port = await new Promise<number>((ok) => { const s = createServer().listen(0, () => { const { port } = s.address() as { port: number }; s.close(() => ok(port)); }); });
    base = `http://localhost:${port}`; w = await world({ origin: base }); await w.app.listen({ port, host: '127.0.0.1' });
    chrome = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  });
  afterAll(async () => { await chrome?.close(); await w?.close(); });

  it('administración entra con segundo factor y prepara el evento desde el teléfono', async () => {
    admin = await open(); const { p } = admin; await p.goto(base); await p.waitForURL('**/entrar'); await shot(p, '01-entrar'); await fits(p);
    await p.getByRole('radio', { name: 'Soy del equipo' }).click(); await p.getByLabel('Correo electrónico').fill('jorge@test.co'); await p.getByLabel('Contraseña').fill(PASSWORD); await p.getByRole('button', { name: 'Entrar' }).click();
    await tick(); await p.getByLabel(/Código de tu aplicación/).fill(w.root.totp()); await p.getByRole('button', { name: 'Entrar' }).click(); await p.waitForURL('**/admin');
    // Pasados 10 minutos, una acción delicada vuelve a pedir el código y después continúa sola
    w.clock.now = new Date(w.clock.now.getTime() + 11 * 60_000);
    await p.goto(base + '/admin/fechas'); const sales = p.locator('section', { has: p.getByRole('heading', { name: 'Venta de boletos' }) });
    await sales.getByLabel('Abre').fill('2027-03-01T10:00'); await sales.getByLabel('Cierra').fill('2027-08-15T14:00'); await sales.getByRole('button', { name: 'Guardar fechas' }).click();
    await p.getByRole('dialog').getByLabel('Código de 6 dígitos').fill(w.root.totp()); await shot(p, '02-segundo-factor'); await p.getByRole('dialog').getByRole('button', { name: 'Confirmar' }).click();
    await sales.getByText('Activo').waitFor();
    expect((await w.owner.query(`SELECT opens_at FROM scheduled_activations WHERE module = 'sales'`)).rows[0].opens_at.toISOString()).toBe('2027-03-01T14:00:00.000Z'); // 10:00 en Venezuela
    for (const [n, a, b] of [['Check-in', '2027-08-14T07:00', '2027-08-15T20:00'], ['Level Pass', '2027-08-14T08:00', '2027-08-15T18:00'], ['Sorteo final', '2027-08-15T18:30', '2027-08-15T19:30']] as const) { const s = p.locator('section', { has: p.getByRole('heading', { name: n }) }); await s.getByLabel('Abre').fill(a); await s.getByLabel('Cierra').fill(b); await s.getByRole('button', { name: 'Guardar fechas' }).click(); await s.getByText('Programado').waitFor(); }
    await shot(p, '03-fechas', true); await fits(p);
    await p.goto(base + '/admin/cobros'); await p.getByLabel('Bolívares por dólar').fill('400,50'); await p.getByRole('button', { name: 'Guardar tasa' }).click(); await p.getByText('Tasa guardada').waitFor();
    const pm = p.locator('section', { has: p.getByRole('heading', { name: 'Pago Móvil' }) }); await pm.getByLabel('Valor de Banco').fill('Banco de prueba (0000)'); await pm.getByLabel('Valor de Cédula o RIF').fill('J-00000000-0'); await pm.getByLabel('Valor de Teléfono').fill('0400-0000000'); await pm.getByRole('button', { name: 'Guardar cambios' }).click(); await p.getByText('Guardado', { exact: true }).waitFor();
    await p.waitForTimeout(300); await pm.getByRole('switch').click(); await pm.getByText('Activo').waitFor(); await shot(p, '04-cobros', true); await fits(p);
    await p.goto(base + '/admin/lotes'); await p.getByLabel('Tipo de boleto').selectOption({ label: 'General 2 días' }); await p.getByLabel('Cantidad').fill('50'); await p.getByRole('button', { name: 'Generar 50 boletos' }).click(); await p.getByText('50 boletos generados').waitFor();
    await p.getByLabel('Tipo de boleto').selectOption({ label: 'General 1 día' }); await p.getByRole('button', { name: 'Generar 50 boletos' }).click(); await p.getByRole('button', { name: 'Descargar General 1 día' }).waitFor(); await shot(p, '05-lotes', true); await fits(p);
    await p.getByRole('button', { name: 'Editar Fan Box' }).click(); await p.getByLabel('Precio en USD').fill('79'); await p.getByRole('dialog').getByRole('button', { name: 'Guardar' }).click(); await p.getByText('$79').waitFor();
    t = Object.fromEntries((await w.owner.query('SELECT key, id FROM ticket_types')).rows.map((r) => [r.key, r.id]));
    await p.goto(base + '/admin/equipo'); await p.getByRole('button', { name: 'Nueva tienda' }).click(); await p.getByLabel('Nombre').fill('Kaito Store'); expect(await p.getByLabel('Cupo de boletos').inputValue()).toBe('240'); await p.getByRole('dialog').getByRole('button', { name: 'Guardar' }).click(); await p.getByRole('button', { name: 'Editar Kaito Store' }).waitFor(); await shot(p, '06-tiendas', true); await fits(p);
    await p.goto(base + '/admin/personas'); await p.getByRole('button', { name: 'Invitar persona' }).click(); await p.getByLabel('Nombre').fill('Ana Ruiz'); await p.getByLabel('Correo electrónico').fill('ana@test.co'); await p.getByLabel('Kaito Store').check(); await shot(p, '07-invitar'); await p.getByRole('button', { name: 'Crear invitación' }).click();
    await admin.c.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base }); await p.getByRole('button', { name: 'Copiar enlace' }).click(); invite = await p.evaluate(() => navigator.clipboard.readText()); expect(invite).toMatch(/\/invitacion#/);
  }, 120_000);

  it('un stand pagado en la web aparece en el panel y se aprueba con un toque', async () => {
    const { p } = admin, st = (id: number, o: object = {}) => ({ id, paid: true as const, stand: 'GG-0' + id, plan: 'gran_gremio' as const, business: 'Nébula Manga ' + id, contact: 'Leo Rivas', email: `leo${id}@test.co`, ...o });
    await syncStands(w.d, async () => [st(1), st(2, { plan: 'mercader', stand: 'M-12' }), st(3, { email: null })]);
    await p.goto(base + '/admin'); await p.getByText('Hay 3 stands por revisar').waitFor(); await p.getByRole('link', { name: 'Revisar', exact: true }).click(); const box = p.getByRole('region', { name: 'Stands de la web' });
    await box.getByText('vende hasta 539 boletos').first().waitFor(); await shot(p, '05b-stands', true); await fits(p); expect(await box.getByRole('button', { name: 'Aprobar acceso' }).count()).toBe(2);
    const row = box.locator('.list > div', { hasText: 'Nébula Manga 1' }); await row.getByRole('button', { name: 'Aprobar acceso' }).click(); const step = p.getByRole('dialog').getByLabel('Código de 6 dígitos'), ok = p.getByText('Invitación lista'); await step.or(ok).first().waitFor();
    if (await step.isVisible()) { await tick(); await step.fill(w.root.totp()); await p.getByRole('dialog').getByRole('button', { name: 'Confirmar' }).click(); }
    await ok.waitFor(); await p.keyboard.press('Escape'); await p.getByRole('row', { name: /Nébula Manga 1/ }).waitFor();
    await syncStands(w.d, async () => [st(1, { plan: 'gremio' })]); await p.reload(); await box.getByText('La web cambió sus datos').waitFor(); await shot(p, '05c-cambio', true); await fits(p); await box.locator('.list > div', { hasText: 'Nébula Manga 1' }).getByRole('button', { name: 'Dejar como está' }).click(); await box.getByText('La web cambió sus datos').waitFor({ state: 'detached' });
  });
  it('la tienda crea su clave y vende con foto del comprobante', async () => {
    await w.batch(t.fan_box!, 10); seller = await open(); const { p } = seller;
    await p.goto(invite); await p.getByLabel('Contraseña').fill(PASSWORD); await p.getByLabel('Repítela').fill(PASSWORD); await p.getByRole('button', { name: 'Guardar y entrar' }).click(); await p.waitForURL('**/tienda'); await p.getByText('boletos por vender').waitFor(); await shot(p, '10-tienda', true); await fits(p);
    await p.getByRole('link', { name: 'Nueva venta' }).click(); await p.getByRole('button', { name: /General 2 días/ }).click(); await shot(p, '11-venta-tipo', true); await fits(p); await p.getByRole('button', { name: 'Continuar' }).click();
    await p.getByRole('button', { name: 'Continuar' }).click(); await p.getByText('Falta el correo').waitFor(); // avisa campo por campo
    const fill = async (a: string, b: string, c: string, d: string) => { await p.getByLabel('Nombre', { exact: true }).fill(a); await p.getByLabel('Apellido').fill(b); await p.getByLabel('Número de documento').fill(c); await p.getByLabel('Teléfono').fill(d); };
    await fill('María', 'Fernández', '12.345.678', '0414-555 0101'); await p.getByLabel('Correo electrónico').fill('maria@ejemplo.com'); await shot(p, '12-venta-comprador', true); await fits(p); await p.getByRole('button', { name: 'Continuar' }).click();
    await p.getByRole('button', { name: 'No, es para otra persona' }).click(); await fill('Luis', 'Fernández', '23.456.789', '0424-555 0102'); await shot(p, '13-venta-asistente', true); await p.getByRole('button', { name: 'Continuar' }).click();
    await p.getByRole('button', { name: 'Pago Móvil' }).click(); await p.getByText('Banco de prueba (0000)').waitFor(); await p.getByText('Bs. 10.012,50').waitFor(); expect(await p.getByRole('button', { name: 'Falta la referencia' }).isDisabled()).toBe(true);
    await p.getByLabel('Referencia del pago').fill('004512'); await p.locator('input[type=file]').first().setInputFiles({ name: 'foto.jpg', mimeType: 'image/jpeg', buffer: await receipt() }); await p.getByText('Comprobante listo').waitFor(); await shot(p, '14-venta-pago', true); await fits(p);
    // El teléfono cerró la página al abrir la cámara: la venta sigue donde estaba
    await p.reload(); await p.getByText('Comprobante listo').waitFor(); await p.getByRole('button', { name: 'Continuar' }).click(); await shot(p, '15-venta-revisar', true);
    // Se corta la señal justo cuando el servidor ya guardó la venta
    let cut = 0; await p.route('**/api/v1/sales', async (r) => { if (cut++ < 4) { if (cut === 1) { await r.fetch(); await r.fulfill({ status: 201, contentType: 'application/json', body: '{"id":"a' }); } else await r.abort(); } else await r.continue(); });
    await p.getByRole('button', { name: 'Confirmar venta de $25' }).click(); await p.getByText('no se venderá dos veces').waitFor({ timeout: 20_000 }); await shot(p, '16-venta-sin-senal', true);
    await p.getByRole('button', { name: 'Reintentar' }).click(); await p.getByRole('heading', { name: 'Venta confirmada' }).waitFor({ timeout: 20_000 }); await p.unroute('**/api/v1/sales');
    expect((await w.owner.query('SELECT count(*)::int n FROM sales')).rows[0].n).toBe(1);
    const [pdf] = await Promise.all([p.waitForEvent('download'), p.getByRole('button', { name: 'Descargar PDF' }).click()]); expect(pdf.suggestedFilename()).toMatch(/^boleto-OP-.*\.pdf$/); if (SHOTS) await pdf.saveAs(join(SHOTS, 'boleto.pdf'));
    await shot(p, '17-venta-lista', true); await fits(p);
    // Fan Box: dos entradas en la misma compra
    await p.getByRole('button', { name: 'Hacer otra venta' }).click(); await p.getByRole('button', { name: /Fan Box/ }).click(); await p.getByRole('button', { name: 'Continuar' }).click(); await fill('Sofía', 'Blanco', '19888777', '0412-555 0109'); await p.getByLabel('Correo electrónico').fill('sofia@ejemplo.com'); await p.getByRole('button', { name: 'Continuar' }).click();
    await p.getByRole('button', { name: 'Sí, es para mí' }).click(); await p.getByText('Entrada 2: quién la usará').waitFor(); await fill('Andrea', 'Rojas', '24567890', '0412-555 0103'); await shot(p, '18-fanbox', true); await p.getByRole('button', { name: 'Continuar' }).click();
    await p.getByLabel('Referencia del pago').fill('004512'); await p.locator('input[type=file]').nth(1).setInputFiles({ name: 'foto.jpg', mimeType: 'image/jpeg', buffer: await receipt() }); await p.getByText('Comprobante listo').waitFor(); await p.getByRole('button', { name: 'Continuar' }).click(); await p.getByRole('button', { name: /Confirmar venta/ }).click(); await p.getByText('Entrada 2 de 2').waitFor(); await shot(p, '19-fanbox-lista', true);
    await p.getByRole('button', { name: 'Terminar' }).click(); await p.getByText('238', { exact: true }).waitFor();
  }, 120_000);

  it('administración ve el comprobante en la venta y verifica el pago', async () => {
    const { p } = admin; await p.goto(base + '/admin/ventas'); await p.getByRole('img', { name: /Comprobante de OP/ }).first().waitFor(); await shot(p, '20-ventas', true); await fits(p);
    sale = (await w.owner.query(`SELECT id, op_code FROM sales ORDER BY created_at`)).rows[0];
    await p.getByRole('button', { name: sale.op_code, exact: true }).click(); await p.getByRole('button', { name: 'El pago llegó' }).waitFor(); await shot(p, '21-venta-detalle', true); await fits(p);
    await p.locator('#venta').getByRole('button', { name: /Ampliar el comprobante/ }).click(); await p.getByRole('dialog').getByRole('img').waitFor(); await shot(p, '22-comprobante'); await p.getByRole('button', { name: 'Cerrar' }).click();
    await p.getByRole('button', { name: 'El pago llegó' }).click(); await p.locator('#venta').getByText('Verificado').waitFor();
    // La segunda venta repite referencia y foto: queda señalada
    await p.getByLabel('Conviene revisar').selectOption('1'); await expect.poll(() => p.locator('.tbl tbody tr').count()).toBe(1);
    await p.goto(base + '/admin/boleto'); await p.getByLabel('Subir diseño').setInputFiles({ name: 'arte.png', mimeType: 'image/png', buffer: await sharp({ create: { width: 1080, height: 1920, channels: 3, background: '#1b1464' } }).composite([{ input: Buffer.from('<svg width="1080" height="1920"><circle cx="900" cy="250" r="420" fill="#e5007d"/><circle cx="120" cy="1700" r="380" fill="#8b5cf6"/></svg>') }]).png().toBuffer() });
    await p.getByText('Arte subido').waitFor(); await p.getByLabel('Vertical').fill('58'); await p.getByRole('button', { name: 'Guardar plantilla' }).click(); await p.getByText('Plantilla guardada').waitFor(); await shot(p, '23-diseno', true); await fits(p);
    // El arte también puede llegar en PDF: se convierte en imagen dentro del navegador
    const doc = await PDFDocument.create(), sheet = doc.addPage([360, 640]); sheet.drawRectangle({ x: 0, y: 320, width: 360, height: 320, color: rgb(0, 0.6, 0.4) });
    await p.getByLabel('Boleto', { exact: true }).selectOption({ label: 'General 1 día (diseño provisional)' }); await p.getByLabel('Subir diseño').setInputFiles({ name: 'arte.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await doc.save()) }); await p.getByText('Actual: 1600 por 28').waitFor();
  }, 90_000);

  it('el asistente abre su boleto y su Level Pass, también sin conexión', async () => {
    const { p, c } = await open(), mail = (await w.db.tx('all', (x) => x.rows(w.sql`SELECT payload_enc FROM notifications WHERE kind = 'ticket' ORDER BY id LIMIT 1`))).map((r) => JSON.parse(w.d.crypto.decrypt(r.payload_enc)))[0];
    await p.goto(mail.entries[0].url); await p.waitForURL('**/pase'); await p.getByRole('img', { name: 'Código QR de Luis Fernández' }).waitFor(); await shot(p, '30-mi-boleto', true); await fits(p);
    await p.getByRole('tab', { name: 'Level Pass' }).click(); await p.getByText('Faltan 60 XP para el rango D').waitFor(); await shot(p, '31-level-pass', true); await fits(p);
    // Una sola visita basta para abrir sin señal. La ruta vacía desactiva la memoria temporal de Chrome: nada puede salir de ahí
    await p.route('**/nada', (r) => r.continue()); await expect.poll(() => p.evaluate(async () => (await (await caches.open('iw-assets-1')).keys()).map((r) => new URL(r.url).pathname).join()), { timeout: 15_000 }).toMatch(/ticket-art.*\.js|\.js.*ticket-art/);
    // La señal se corta a mitad de una respuesta: el boleto guardado sigue en pantalla
    await p.route('**/participant/me', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"event":{"na' })); await p.reload(); await p.getByText(/Sin conexión\. Datos/).waitFor({ timeout: 20_000 }); await p.getByText('Rango actual').waitFor(); await p.unroute('**/participant/me');
    await c.setOffline(true); await p.reload(); await p.getByText(/Sin conexión\. Datos/).waitFor({ timeout: 20_000 }); await p.getByRole('tab', { name: 'Mi boleto' }).click(); await p.getByRole('img', { name: 'Código QR de Luis Fernández' }).waitFor(); await expect.poll(() => p.evaluate(() => [...document.images].every((i) => i.naturalWidth > 0)), { timeout: 10_000 }).toBe(true); await shot(p, '32-sin-conexion', true); await c.close();
  }, 90_000);

  it('la puerta lee el QR con la cámara, confirma y rechaza el segundo intento; el stand suma XP', async () => {
    const ticket = (await w.db.tx('all', (x) => x.rows(w.sql`SELECT e.token_enc, p.lp_token_enc FROM ticket_entitlements e JOIN participant_profiles p ON p.id = e.profile_id JOIN sales s ON s.id = e.sale_id WHERE s.id = ${sale.id}`)))[0]!, qr = 'IW1.' + w.d.crypto.decrypt(ticket.token_enc), lp = 'LP1.' + w.d.crypto.decrypt(ticket.lp_token_enc);
    const dani = await w.user('staff', [], [{ day: '2027-08-14', gate: 'Puerta 2' }]), shop = (await w.owner.query(`SELECT id FROM shops WHERE name = 'Kaito Store'`)).rows[0].id;
    w.must(await w.root.post('/missions', { name: 'Compra mínima de 2 USD', conditions: 'Una vez por persona', xp: 100, shopIds: [shop] }));
    w.clock.now = new Date(SATURDAY); await w.owner.query(`UPDATE sessions SET last_seen_at = $1, mfa_at = $1, expires_at = $1::timestamptz + interval '12 hours'`, [w.clock.now]); await w.owner.query('UPDATE users SET totp_last_step = 0');
    const cam = await withCamera(qr), c = await cam.newContext({ ...PHONE, permissions: ['camera'] }), p = watch(await c.newPage()); await p.goto(base + '/entrar'); await p.getByRole('radio', { name: 'Soy del equipo' }).click(); await p.getByLabel('Correo electrónico').fill(dani.email); await p.getByLabel('Contraseña').fill(PASSWORD); await p.getByRole('button', { name: 'Entrar' }).click();
    await p.getByText('Entrada válida').waitFor({ timeout: 20_000 }); await p.getByText('Luis Fernández').waitFor(); await p.getByText('V-23456789').waitFor(); await shot(p, '40-valida'); await fits(p);
    // Se corta la señal después de registrar: repetir no lo convierte en «ya utilizada»
    let cut = 0; await p.route('**/check-in/confirm', async (r) => { if (cut++ < 1) { await r.fetch(); await r.abort(); } else await r.continue(); });
    await p.getByRole('button', { name: 'Confirmar check-in' }).click(); await p.getByText('Adelante, Luis').waitFor({ timeout: 15_000 }); await shot(p, '41-adelante'); await p.getByRole('button', { name: 'Escanear el siguiente' }).click();
    await p.getByRole('heading', { name: 'Isekai Check-in' }).waitFor(); await p.waitForTimeout(1500); expect(await p.getByText('Entrada ya utilizada').count()).toBe(0); // el mismo QR sigue ante la cámara y no se vuelve a leer
    await shot(p, '42-escaner', true); await fits(p);
    const code = (await w.owner.query('SELECT code FROM ticket_entitlements WHERE sale_id = $1', [sale.id])).rows[0].code; await p.getByLabel('Código del boleto').fill(code); await p.getByRole('button', { name: 'Validar' }).click(); await p.getByText('Entrada ya utilizada').waitFor(); await p.getByText(/11:0\d.*Puerta 2/).waitFor(); await shot(p, '43-usada'); await cam.close();

    const cam2 = await withCamera(lp), c2 = await cam2.newContext({ ...PHONE, permissions: ['camera'], storageState: await seller.c.storageState() }), a = watch(await c2.newPage()); await a.goto(base + '/tienda'); await a.getByRole('link', { name: 'Escanear y otorgar XP' }).click();
    await a.getByText('Luis Fernández').waitFor({ timeout: 20_000 }); await shot(a, '44-otorgar', true); await fits(a); await a.getByRole('button', { name: 'Confirmar 100 XP' }).click(); await a.getByText('+100 XP').waitFor(); await a.getByText(/subió de rango/).waitFor(); await shot(a, '45-rango'); await cam2.close();
  }, 120_000);

  it('todas las pantallas de administración abren en teléfono y en computadora sin errores', async () => {
    const pages = ['', '/lotes', '/boleto', '/ventas', '/cobros', '/fechas', '/level-pass', '/sorteo', '/equipo', '/personas', '/reportes'];
    for (const [size, o] of [['tel', PHONE], ['pc', { viewport: { width: 1440, height: 900 }, locale: 'es-VE' }]] as const) {
      const { c, p } = await open({ ...o, storageState: await admin.c.storageState() });
      for (const x of pages) { await p.goto(base + '/admin' + x); await p.locator('main h1').waitFor(); await p.waitForLoadState('networkidle'); expect(await p.getByRole('alert').count(), x).toBe(0); await fits(p); await shot(p, `5-${size}${x.replace('/', '-') || '-resumen'}`, true); }
      await c.close();
    }
    const { p } = admin; await p.goto(base + '/admin/reportes'); for (const f of ['CSV', 'Excel', 'PDF']) { const [d] = await Promise.all([p.waitForEvent('download'), p.getByRole('button', { name: `Asistentes en ${f}`, exact: true }).click()]); if (SHOTS) await d.saveAs(join(SHOTS, d.suggestedFilename())); await p.waitForTimeout(200); }
    await p.goto(base + '/no-existe'); await p.waitForURL('**/admin'); await p.goto(base + '/cuenta'); await p.getByRole('button', { name: 'Cerrar sesión' }).click(); await p.waitForURL('**/entrar'); await p.goto(base + '/admin/ventas'); await p.waitForURL('**/entrar');
  }, 180_000);
  it('ninguna pantalla dejó errores en la consola', () => expect(problems).toEqual([]));
});
