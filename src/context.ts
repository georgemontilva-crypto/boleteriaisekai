import type { FastifyInstance, FastifyRequest, RawServerDefault } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { FastifyBaseLogger } from 'fastify';
import type { Config } from './config.ts';
import type { Crypto } from './crypto.ts';
import { sql, type Db, type Row, type Scope, type Tx } from './db.ts';
import { conflict, forbidden } from './errors.ts';
import type { Storage } from './storage.ts';

export type App = FastifyInstance<RawServerDefault, IncomingMessage, ServerResponse, FastifyBaseLogger, ZodTypeProvider>;
export interface Deps { cfg: Config; db: Db; crypto: Crypto; storage: Storage; now: () => Date }

/** Quién puede usar una ruta. Toda ruta debe declararlo o el servidor no arranca. */
export type Access = 'public' | 'user' | 'participant' | { perm: string };

export interface Staffer {
  kind: 'user'; id: string; name: string; email: string; sessionId: string;
  roles: string[]; perms: Set<string>; shops: string[]; mfaAt: Date | null; totpEnabled: boolean; mustEnroll: boolean;
}
export interface Participant { kind: 'participant'; profileId: string; sessionId: string; entitlementId: string | null; email: string | null }

declare module 'fastify' {
  interface FastifyContextConfig { access?: Access; stepUp?: boolean }
  interface FastifyRequest { staffer: Staffer | null; participant: Participant | null; csrf: string | null }
}

export const me = (r: FastifyRequest) => r.staffer!;
export const can = (u: Staffer, perm: string) => u.perms.has(perm);

/** Filas de tienda visibles para esta persona. */
export const scopeOf = (u: Staffer): Scope => can(u, 'sales.read_all') ? 'all' : u.shops.length ? { shops: u.shops } : 'none';

export async function audit(t: Tx, d: Deps, r: FastifyRequest | null, action: string,
  o: { entity?: string; id?: string; shopId?: string | null; eventId?: string | null; detail?: Row; suspicious?: boolean; userId?: string } = {}) {
  await t.run(sql`INSERT INTO audit_logs (event_id, user_id, session_id, shop_id, action, entity, entity_id, detail, suspicious, ip, created_at)
    VALUES (${o.eventId ?? null}, ${o.userId ?? r?.staffer?.id ?? null}, ${r?.staffer?.sessionId ?? null}, ${o.shopId ?? null}, ${action}, ${o.entity ?? null},
      ${o.id ?? null}, ${JSON.stringify(o.detail ?? {})}, ${o.suspicious ?? false}, ${r?.ip ?? null}, ${d.now()})`);
}

// ── Evento vigente y ventanas de tiempo
export async function currentEvent(t: Tx) {
  const e = await t.one(sql`SELECT * FROM events WHERE status = 'active'`);
  if (!e) throw conflict('no_event', 'No hay un evento activo');
  return e;
}
export type Module = 'sales' | 'check_in' | 'level_pass' | 'raffle';
export type WindowState = 'scheduled' | 'active' | 'finished' | 'suspended' | 'unscheduled';
/** El estado se calcula en cada operación: nada depende de que una tarea «encienda» el módulo. */
export function windowState(w: Row | undefined, now: Date): WindowState {
  if (!w) return 'unscheduled';
  if (w.suspended) return 'suspended';
  return now < w.opens_at ? 'scheduled' : now >= w.closes_at ? 'finished' : 'active';
}
const LABEL: Record<Module, string> = { sales: 'La venta de boletos', check_in: 'El check-in', level_pass: 'El Level Pass', raffle: 'El sorteo' };
export async function requireOpen(t: Tx, eventId: string, module: Module, now: Date) {
  const w = await t.one(sql`SELECT * FROM scheduled_activations WHERE event_id = ${eventId} AND module = ${module}`), s = windowState(w, now);
  if (s !== 'active') {
    const why = { scheduled: 'todavía no ha abierto', finished: 'ya cerró', suspended: 'está suspendido', unscheduled: 'no tiene fechas configuradas', active: '' }[s];
    throw conflict('module_' + s, `${LABEL[module]} ${why}`, { opensAt: w?.opens_at ?? null });
  }
}
/** Fecha AAAA-MM-DD de un instante en la zona del evento */
export const localDate = (d: Date, timeZone: string) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);

/** La tienda debe existir, ser de esta persona (o ser administrador) y estar vigente con esa función encendida. */
export async function requireShop(t: Tx, u: Staffer, eventId: string, shopId: string | undefined, fn: 'can_sell' | 'can_grant_xp', now: Date, anyShopPerm: string) {
  const id = shopId ?? (u.shops.length === 1 ? u.shops[0] : undefined);
  if (!id) throw conflict('shop_required', 'Elige la tienda con la que vas a operar');
  if (!u.shops.includes(id) && !can(u, anyShopPerm)) throw forbidden('Esa tienda no es tuya');
  const s = await t.one(sql`SELECT * FROM shops WHERE id = ${id} AND event_id = ${eventId}`);
  if (!s) throw forbidden('Esa tienda no participa en este evento');
  if (s.status !== 'active') throw forbidden('La tienda está bloqueada', 'shop_blocked');
  if ((s.active_from && now < s.active_from) || (s.active_to && now >= s.active_to)) throw forbidden('La tienda está fuera de sus fechas de actividad', 'shop_inactive');
  if (!s[fn]) throw forbidden(fn === 'can_sell' ? 'Esta tienda no está autorizada para vender boletos' : 'Esta tienda no está autorizada para otorgar XP', 'shop_function_off');
  return s;
}
