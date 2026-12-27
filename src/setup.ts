import { pathToFileURL } from 'node:url';
import type { Deps } from './context.ts';
import { sql, type Tx } from './db.ts';
import { makeDeps } from './deps.ts';
import { createInvite } from './modules/auth.ts';

/** Crea la edición 2027 con sus tipos de boleto, rangos y métodos de cobro (sin cuentas: se cargan en el panel). */
export async function seedEvent(t: Tx) {
  const ev = (await t.one(sql`INSERT INTO events (slug, name, starts_on, ends_on, location, status) VALUES ('isekai-world-2027', 'Isekai World Fest 2027', '2027-08-14', '2027-08-15', 'Centro de Arte de Maracaibo Lía Bermúdez', 'active') RETURNING id`))!.id as string;
  await t.run(sql`INSERT INTO event_days (event_id, day) VALUES (${ev}, '2027-08-14'), (${ev}, '2027-08-15')`);
  await t.run(sql`INSERT INTO rank_levels SELECT ${ev}, k, p, x FROM (VALUES ('E',1,0),('D',2,60),('C',3,140),('B',4,240),('A',5,360),('S',6,500)) v(k,p,x)`);
  await t.run(sql`INSERT INTO ticket_types (event_id, key, name, price_usd, access_mode, quota, raffle_eligible, sort) VALUES
    (${ev}, 'general_1', 'General 1 día', 18, 'single_day', NULL, false, 1), (${ev}, 'general_2', 'General 2 días', 25, 'all_days', NULL, false, 2),
    (${ev}, 'vip_1', 'VIP 1 día', NULL, 'single_day', NULL, false, 3), (${ev}, 'vip_2', 'VIP 2 días', 99, 'all_days', 45, true, 4), (${ev}, 'fan_box', 'Fan Box', NULL, 'all_days', 100, false, 5)`);
  await t.run(sql`INSERT INTO ticket_type_components SELECT f.id, g.id, 2 FROM ticket_types f, ticket_types g WHERE f.event_id = ${ev} AND g.event_id = ${ev} AND f.key = 'fan_box' AND g.key = 'general_2'`);
  await t.run(sql`INSERT INTO payment_methods (event_id, key, label, enabled, currency, surcharge_pct, min_usd, needs_reference, needs_receipt, instructions, sort) VALUES
    (${ev}, 'pago_movil', 'Pago Móvil', false, 'VES', 0, 0, true, true, NULL, 1), (${ev}, 'binance', 'Binance Pay', false, 'USD', 0, 0, true, true, NULL, 2),
    (${ev}, 'cashea', 'Cashea', false, 'USD', 8, 25, true, true, 'El comprador paga desde su app de Cashea. La referencia es el número de orden.', 3), (${ev}, 'efectivo', 'Efectivo', false, 'USD', 0, 0, false, false, 'Cuenta el dinero antes de continuar.', 4)`);
  await t.run(sql`INSERT INTO shops (event_id, name, category, can_sell) VALUES (${ev}, 'Taquilla propia', 'taquilla', true)`);
  return ev;
}
export async function firstAdmin(t: Tx, d: Deps, email: string, name: string) {
  if (await t.one(sql`SELECT 1 FROM user_roles WHERE role_key = 'super_admin'`)) return null;
  const u = (await t.one(sql`INSERT INTO users (email, name) VALUES (${email.trim().toLowerCase()}, ${name}) RETURNING id`))!;
  await t.run(sql`INSERT INTO user_roles VALUES (${u.id}, 'super_admin', NULL)`);
  return createInvite(t, d, u.id);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const d = makeDeps(), { ADMIN_EMAIL, ADMIN_NAME } = process.env;
  if (!ADMIN_EMAIL || !ADMIN_NAME) throw new Error('Indica ADMIN_EMAIL y ADMIN_NAME');
  await d.db.tx('none', async (t) => {
    if (!(await t.one(sql`SELECT 1 FROM events`))) { await seedEvent(t); console.log('Evento 2027 creado'); }
    const url = await firstAdmin(t, d, ADMIN_EMAIL, ADMIN_NAME);
    console.log(url ? `Crea tu contraseña (vence en 72 h, un solo uso):\n${url}` : 'Ya existe un super administrador: no se creó otro');
  });
  await d.db.pool.end();
}
