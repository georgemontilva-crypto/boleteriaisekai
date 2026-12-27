import { makeDeps } from './deps.ts';
import { deliver, resend } from './notify.ts';

// Proceso de fondo: envía los correos pendientes. Se puede reiniciar o duplicar sin repetir envíos.
const d = makeDeps();
if (!d.cfg.RESEND_API_KEY) throw new Error('Falta RESEND_API_KEY: sin ella los correos quedan en cola');
const send = resend(d.cfg.RESEND_API_KEY, d.cfg.MAIL_FROM);
let on = true;
for (const s of ['SIGTERM', 'SIGINT'] as const) process.once(s, () => { on = false; });
while (on) {
  const n = await deliver(d, send).catch((e) => { console.error('[worker]', e.message); return 0; });
  if (!n) await new Promise((r) => setTimeout(r, 3000));
}
await d.db.pool.end();
