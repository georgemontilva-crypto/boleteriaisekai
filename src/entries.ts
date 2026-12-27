import type { Deps } from './context.ts';
import { newCode, newToken } from './crypto.ts';
import { sql, type Row, type Tx } from './db.ts';
import { documentHash, insertPerson, type Person } from './inputs.ts';

/** Prefijos distintos: un código Level Pass nunca abre la puerta y un QR de entrada nunca suma XP. */
export const QR = 'IW1.', LP = 'LP1.';
const entryToken = (d: Deps) => {
  const token = newToken();
  return { hash: d.crypto.hash('entry', token), enc: d.crypto.encrypt(token) };
};
export const qrOf = (d: Deps, e: Row) => QR + d.crypto.decrypt(e.token_enc);
export const lpOf = (d: Deps, p: Row) => LP + d.crypto.decrypt(p.lp_token_enc);

/** Un perfil Level Pass por documento y evento. Nace en el primer rango con 0 XP. */
export async function profileFor(t: Tx, d: Deps, eventId: string, p: Person) {
  const lp = newToken();
  return (await t.one<{ id: string }>(sql`
    INSERT INTO participant_profiles (event_id, document_hash, display_name, lp_code, lp_token_hash, lp_token_enc, rank_key)
    VALUES (${eventId}, ${documentHash(d.crypto, p)}, ${p.firstName + ' ' + p.lastName}, ${newCode('LP')}, ${d.crypto.hash('level_pass', lp)}, ${d.crypto.encrypt(lp)},
      (SELECT key FROM rank_levels WHERE event_id = ${eventId} ORDER BY min_xp LIMIT 1))
    ON CONFLICT (event_id, document_hash) DO UPDATE SET document_hash = excluded.document_hash RETURNING id`))!.id;
}

export async function createEntry(t: Tx, d: Deps, o: { eventId: string; ticketId: string; saleId: string; seq: number; typeId: string; person: Person; personId: string; dayIds: string[]; by: string }) {
  const k = entryToken(d), portal = newToken(), profileId = await profileFor(t, d, o.eventId, o.person);
  const e = (await t.one(sql`INSERT INTO ticket_entitlements (event_id, ticket_id, sale_id, seq, ticket_type_id, person_id, profile_id, code, token_hash, token_enc, portal_hash, created_at)
    VALUES (${o.eventId}, ${o.ticketId}, ${o.saleId}, ${o.seq}, ${o.typeId}, ${o.personId}, ${profileId}, ${newCode('IW')}, ${k.hash}, ${k.enc}, ${d.crypto.hash('portal', portal)}, ${d.now()}) RETURNING id, code`))!;
  await t.run(sql`INSERT INTO entitlement_days SELECT ${e.id}, x FROM unnest(${o.dayIds}::uuid[]) x`);
  await t.run(sql`INSERT INTO ticket_assignments (entitlement_id, person_id, assigned_by, reason, created_at) VALUES (${e.id}, ${o.personId}, ${o.by}, 'Venta', ${d.now()})`);
  return { id: e.id as string, code: e.code as string, name: `${o.person.firstName} ${o.person.lastName}`, url: portalUrl(d, portal) };
}
const portalUrl = (d: Deps, token: string) => `${d.cfg.APP_ORIGIN}/mi-boleto#${token}`;

/** QR y enlace nuevos; los anteriores dejan de servir en ese instante. Con `person`, además cambia el asistente. */
export async function renewEntry(t: Tx, d: Deps, e: Row, by: string, reason: string, person?: Person) {
  const k = entryToken(d), portal = newToken(), code = newCode('IW');
  const personId = person ? await insertPerson(t, d.crypto, person) : e.person_id;
  const profileId = person ? await profileFor(t, d, e.event_id, person) : e.profile_id;
  await t.run(sql`UPDATE ticket_entitlements SET code = ${code}, token_hash = ${k.hash}, token_enc = ${k.enc}, portal_hash = ${d.crypto.hash('portal', portal)}, person_id = ${personId}, profile_id = ${profileId} WHERE id = ${e.id}`);
  await t.run(sql`UPDATE sessions SET revoked_at = ${d.now()} WHERE entitlement_id = ${e.id} AND revoked_at IS NULL`);
  await t.run(sql`INSERT INTO ticket_assignments (entitlement_id, person_id, assigned_by, reason, created_at) VALUES (${e.id}, ${personId}, ${by}, ${reason}, ${d.now()})`);
  return { code, url: portalUrl(d, portal) };
}
