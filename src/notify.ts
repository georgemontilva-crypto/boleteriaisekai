import type { Deps } from './context.ts';
import { sql, type Row, type Tx } from './db.ts';

export type Kind = 'invite' | 'participant_code' | 'ticket' | 'order_received' | 'order_rejected' | 'payment_account_changed';
/** Encola el aviso dentro de la misma transacción: si la venta falla, no sale ningún correo; si el correo falla, la venta sigue. */
export const notify = (t: Tx, d: Deps, kind: Kind, recipient: string, payload: Row) =>
  t.run(sql`INSERT INTO notifications (kind, recipient, payload_enc, next_attempt_at, created_at) VALUES (${kind}, ${recipient}, ${d.crypto.encrypt(JSON.stringify(payload))}, ${d.now()}, ${d.now()})`);

const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const link = (url: string, label: string) => `<p><a href="${esc(url)}">${esc(label)}</a></p>`;
export function render(kind: Kind, p: Row): { subject: string; html: string } {
  switch (kind) {
    case 'invite': return { subject: 'Tu acceso a Isekai World', html: `<p>Hola, ${esc(p.name)}. Crea tu contraseña para entrar. El enlace vence en 72 horas.</p>${link(p.url, 'Crear mi contraseña')}` };
    case 'participant_code': return { subject: `${p.code} es tu código de Isekai World`, html: `<p>Tu código es <strong>${esc(p.code)}</strong>. Vence en 10 minutos. No lo compartas con nadie.</p>` };
    case 'ticket': return { subject: `Tu boleto de ${p.event}`, html: `<p>Hola. Confirmamos la compra ${esc(p.opCode)}: ${esc(p.type)}.</p>${(p.entries as Row[]).map((e) => `<p><strong>${esc(e.name)}</strong>, ${esc(e.code)}</p>${link(e.url, 'Ver el boleto y su código QR')}`).join('')}<p>Cada enlace es personal: quien lo tenga puede ver el boleto.</p>` };
    case 'order_received': return { subject: `Recibimos tu pedido ${p.opCode}`, html: `<p>Hola, ${esc(p.name)}. Recibimos tu pago de ${esc(p.quantity)} × ${esc(p.type)} para ${esc(p.event)}.</p><p>Lo estamos revisando. Cuando lo confirmemos te llega otro correo con ${p.quantity > 1 ? 'tus boletos y sus códigos' : 'tu boleto y su código'} QR.</p>${link(p.url, 'Ver cómo va mi pedido')}` };
    case 'order_rejected': return { subject: `No pudimos confirmar tu pago ${p.opCode}`, html: `<p>Hola, ${esc(p.name)}. Revisamos tu pedido ${esc(p.opCode)} (${esc(p.type)}) y no pudimos confirmar el pago.</p><p>Motivo: ${esc(p.reason)}</p><p>Los boletos que tenías apartados quedaron libres. Si crees que es un error, escríbenos a ventas@isekaiworld.co con tu comprobante.</p>${link(p.url, 'Volver a comprar')}` };
    case 'payment_account_changed': return { subject: 'Cambió una cuenta de cobro', html: `<p>${esc(p.by)} cambió los datos de ${esc(p.method)}. Si no lo reconoces, suspende la venta de inmediato.</p>` };
  }
}

export type Send = (m: { to: string; subject: string; html: string; id: string }) => Promise<void>;
export const resend = (key: string, from: string): Send => async (m) => {
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST', headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json', 'idempotency-key': m.id },
    body: JSON.stringify({ from, to: [m.to], subject: m.subject, html: m.html }), signal: AbortSignal.timeout(15_000),
  });
  if (!r.ok) throw new Error('Resend respondió ' + r.status);
};

/** Envía un lote de avisos. Varias copias del proceso pueden correr a la vez sin repetir envíos. */
export async function deliver(d: Deps, send: Send, max = 20) {
  return d.db.tx('none', async (t) => {
    const list = await t.rows(sql`SELECT * FROM notifications WHERE status = 'pending' AND next_attempt_at <= ${d.now()} ORDER BY id LIMIT ${max} FOR UPDATE SKIP LOCKED`);
    for (const n of list) {
      try {
        await send({ to: n.recipient, id: 'iw-' + n.id, ...render(n.kind, JSON.parse(d.crypto.decrypt(n.payload_enc))) });
        await t.run(sql`UPDATE notifications SET status = 'sent', sent_at = ${d.now()}, attempts = attempts + 1, payload_enc = ''::bytea WHERE id = ${n.id}`);
      } catch (e: any) {
        await t.run(sql`UPDATE notifications SET attempts = attempts + 1, last_error = ${String(e.message).slice(0, 300)}, status = CASE WHEN attempts >= 7 THEN 'failed' ELSE 'pending' END,
          next_attempt_at = ${new Date(d.now().getTime() + 30_000 * 2 ** n.attempts)} WHERE id = ${n.id}`);
      }
    }
    return list.length;
  });
}
