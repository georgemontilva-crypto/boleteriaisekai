import { readdirSync } from 'node:fs';
import type { Db } from './db.ts';

/** La web no atiende hasta que la base tenga todas las migraciones que este código espera. Mientras tanto sigue la versión anterior. */
export async function waitForSchema(db: Db, o: { timeoutMs?: number; everyMs?: number; dir?: URL } = {}) {
  const want = readdirSync(o.dir ?? new URL('../migrations/', import.meta.url)).filter((f) => f.endsWith('.sql')), until = Date.now() + (o.timeoutMs ?? 240_000);
  for (let said = ''; ;) {
    let missing: string;
    try { const have = new Set((await db.pool.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name)); missing = want.filter((f) => !have.has(f)).join(', '); if (!missing) return; }
    catch (e: any) { missing = `la base no responde (${e.code ?? e.message})`; }
    if (Date.now() > until) throw new Error('La base no está lista: ' + missing);
    if (missing !== said) console.log('Esperando a la base:', said = missing);
    await new Promise((r) => setTimeout(r, o.everyMs ?? 3000));
  }
}
