/// <reference lib="dom" />
/** La compra pública de principio a fin en Chrome, con la aplicación compilada y PostgreSQL real. Necesita `npm run build`. */
import { existsSync, mkdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PASSWORD, world, type World } from './harness.ts';

const CHROME = process.env.CHROME_PATH ?? '/usr/bin/google-chrome', SHOTS = process.env.SHOTS, ready = existsSync(CHROME) && existsSync(new URL('../web-dist/index.html', import.meta.url));
const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'es-VE', timezoneId: 'Asia/Tokyo' };
let w: World, base: string, chrome: Browser, t: Record<string, string>;
const problems: string[] = [];
const shot = async (p: Page, name: string) => { expect(await p.evaluate(() => document.documentElement.scrollWidth - innerWidth), name).toBeLessThanOrEqual(0); if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await p.waitForTimeout(250); await p.screenshot({ path: join(SHOTS, name + '.png'), fullPage: true }); } };
const open = async (o: object = PHONE) => { const p = await (await chrome.newContext(o)).newPage(); p.on('pageerror', (e) => problems.push(e.message)); p.on('console', (m) => { if (m.type() === 'error' && !/status of 4\d\d|ERR_FAILED|ERR_INTERNET/.test(m.text())) problems.push(m.text()); }); return p; };
const fill = async (p: Page, first: string, last: string, doc: string, mail?: string, n = 0) => { await p.getByLabel('Nombre', { exact: true }).nth(n).fill(first); await p.getByLabel('Apellido').nth(n).fill(last); await p.getByLabel('Número de documento').nth(n).fill(doc); await p.getByLabel('Teléfono').nth(n).fill('0414 555 0101'); if (mail) await p.getByLabel('Correo electrónico').fill(mail); };

describe.skipIf(!ready)('Compra en la web', () => {
  beforeAll(async () => {
    const port = await new Promise<number>((ok) => { const s = createServer().listen(0, () => { const { port } = s.address() as { port: number }; s.close(() => ok(port)); }); });
    base = `http://localhost:${port}`; w = await world({ origin: base }); await w.app.listen({ port, host: '127.0.0.1' }); chrome = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  });
  afterAll(async () => { await chrome?.close(); await w?.close(); });

  it('sin nada configurado, la página lo dice y no deja comprar', async () => { const p = await open(); await p.goto(base + '/comprar'); await p.getByText('La venta abre pronto').waitFor(); expect(await p.getByRole('button', { name: /Continuar/ }).count()).toBe(0); await shot(p, 'w0-cerrada'); });

  it('compra dos boletos con mala señal, administración confirma y el comprador lo ve', async () => {
    t = await w.open(); await w.batch(t.general_2!, 20); await w.batch(t.general_1!, 5); w.clock.now = new Date(w.clock.now.getTime() + 5000);
    const p = await open(); await p.goto(base + '/entrar'); await p.getByRole('link', { name: 'Comprar boletos' }).click(); await p.getByRole('button', { name: /General 2 días/ }).click(); await p.getByRole('button', { name: 'Agregar uno' }).click(); await shot(p, 'w1-elegir');
    await p.getByRole('button', { name: 'Continuar' }).click(); await p.getByRole('button', { name: 'Continuar' }).click(); await p.getByText('Falta el correo').waitFor(); await fill(p, 'Rosa', 'León', '20111222', 'rosa@ejemplo.com'); await shot(p, 'w2-datos'); await p.getByRole('button', { name: 'Continuar' }).click();
    await p.getByRole('button', { name: 'Sí', exact: true }).click(); await fill(p, 'Pedro', 'Mora', '20333444'); await shot(p, 'w3-asistentes'); await p.getByRole('button', { name: 'Continuar' }).click();
    await p.getByText('Bs. 20.000,00').waitFor(); await p.getByLabel('Referencia del pago').fill('445566'); const foto = { name: 'c.jpg', mimeType: 'image/jpeg', buffer: await sharp({ create: { width: 900, height: 1600, channels: 3, background: '#dfe7f5' } }).jpeg().toBuffer() };
    await p.locator('input[type=file]').last().setInputFiles(foto); await p.getByText('Comprobante listo').waitFor(); await shot(p, 'w4-pago'); await p.getByRole('button', { name: 'Continuar' }).click();
    // El teléfono cierra la página: los datos siguen, la foto hay que elegirla otra vez
    await p.reload(); await p.getByText('Vuelve a elegir la foto').waitFor(); await p.locator('input[type=file]').last().setInputFiles(foto); await shot(p, 'w5-revisar');
    // La respuesta se pierde después de guardarse: reintentar no aparta dos veces
    let cut = 3; await p.route('**/public/orders', async (r) => { if (cut-- > 0) { await r.fetch(); await r.abort(); } else await r.continue(); });
    await p.getByRole('button', { name: 'Enviar pedido de $50' }).click(); await p.getByText('Se cortó la conexión').waitFor({ timeout: 20_000 }); await p.getByRole('button', { name: 'Reintentar' }).click(); await p.getByText('Recibimos tu pedido').waitFor(); await shot(p, 'w6-pedido');
    expect((await w.owner.query(`SELECT count(*)::int n FROM tickets WHERE status = 'held'`)).rows[0].n).toBe(2); expect(await p.evaluate(() => sessionStorage.getItem('iw-compra') ?? '')).not.toContain('Rosa');

    const a = await open(); await a.goto(base + '/entrar'); await a.getByRole('radio', { name: 'Soy del equipo' }).click(); await a.getByLabel('Correo electrónico').fill('jorge@test.co'); await a.getByLabel('Contraseña').fill(PASSWORD); await a.getByRole('button', { name: 'Entrar', exact: true }).click();
    w.clock.now = new Date(w.clock.now.getTime() + 60_000); await a.getByLabel(/Código de tu aplicación/).fill(w.root.totp()); await a.getByRole('button', { name: 'Entrar', exact: true }).click(); await a.waitForURL('**/admin'); await a.getByText('Hay 1 pedido de la web').waitFor(); await a.getByRole('link', { name: 'Revisar' }).first().click();
    await a.getByText('Se puede comprar en la web').waitFor(); await a.getByText('Datos y asistentes (2)').click(); await a.getByText('Pedro Mora').waitFor(); await a.locator('.thumb img').waitFor(); await shot(a, 'w7-panel'); await a.getByRole('button', { name: 'El pago llegó' }).click(); await a.getByText('No hay pagos por revisar').waitFor();
    await p.reload(); await p.getByText('¡Pago confirmado!').waitFor(); await shot(p, 'w8-confirmado');
    expect((await w.owner.query(`SELECT count(*)::int n FROM ticket_entitlements`)).rows[0].n).toBe(2); expect(problems).toEqual([]);
  }, 120_000);
});
