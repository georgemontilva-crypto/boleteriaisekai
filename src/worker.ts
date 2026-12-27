import { makeDeps } from './deps.ts';
import { deliver, resend } from './notify.ts';
import { waitForSchema } from './ready.ts';
import { fetchStands, syncStands } from './stands.ts';

// Proceso de fondo: envía los correos pendientes. Se puede reiniciar o duplicar sin repetir envíos.
const d = makeDeps();
let on = true, waiting = true;
for (const s of ['SIGTERM', 'SIGINT'] as const) process.once(s, () => { on = false; if (waiting) process.exit(0); });
await waitForSchema(d.db);
waiting = false;
// Sin la clave no se pierde nada: los correos esperan en la cola y el panel lo avisa
if (!d.cfg.RESEND_API_KEY) console.warn('Falta RESEND_API_KEY: los correos quedan en cola hasta configurarla');
const send = d.cfg.RESEND_API_KEY ? resend(d.cfg.RESEND_API_KEY, d.cfg.MAIL_FROM) : null;
// Aparte del envío: si la web tarda en contestar, los correos no esperan
const { STANDS_URL, STANDS_KEY } = d.cfg;
let asking = Promise.resolve(), last = '';
const ask = () => { asking = asking.then(async () => {
  let said = '';
  try { const r = await syncStands(d, () => fetchStands(STANDS_URL!, STANDS_KEY!, d.now())); if (r && (r.added || r.blocked || r.held)) console.log(`[stands] nuevos: ${r.added}, bloqueados: ${r.blocked}, retenidos: ${r.held}`); } catch (e: any) { said = e.message; }
  if (said !== last) console.log('[stands]', (last = said) || 'La web volvió a responder');
}); };
const timer = STANDS_URL && STANDS_KEY ? (ask(), setInterval(ask, 60_000)) : undefined;
while (on) {
  const n = send && await deliver(d, send).catch((e) => { console.error('[worker]', e.message); return 0; });
  if (!n) await new Promise((r) => setTimeout(r, 3000));
}
clearInterval(timer);
await asking;
await d.db.pool.end();
