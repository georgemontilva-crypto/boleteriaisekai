import { makeDeps } from './deps.ts';
import { deliver, resend } from './notify.ts';
import { waitForSchema } from './ready.ts';

// Proceso de fondo: envía los correos pendientes. Se puede reiniciar o duplicar sin repetir envíos.
const d = makeDeps();
let on = true, waiting = true;
for (const s of ['SIGTERM', 'SIGINT'] as const) process.once(s, () => { on = false; if (waiting) process.exit(0); });
await waitForSchema(d.db);
waiting = false;
// Sin la clave no se pierde nada: los correos esperan en la cola y el panel lo avisa
if (!d.cfg.RESEND_API_KEY) console.warn('Falta RESEND_API_KEY: los correos quedan en cola hasta configurarla');
const send = d.cfg.RESEND_API_KEY ? resend(d.cfg.RESEND_API_KEY, d.cfg.MAIL_FROM) : null;
while (on) {
  const n = send && await deliver(d, send).catch((e) => { console.error('[worker]', e.message); return 0; });
  if (!n) await new Promise((r) => setTimeout(r, 3000));
}
await d.db.pool.end();
