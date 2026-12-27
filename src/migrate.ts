import { readFileSync, readdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import pg from 'pg';

const APPEND_ONLY = ['audit_logs', 'check_ins', 'scan_attempts', 'ticket_assignments', 'mission_completions', 'experience_transactions',
  'rank_history', 'exchange_rates', 'raffle_entries', 'raffle_results', 'raffle_deliveries', 'payment_receipts', 'people'];
const DELETABLE = ['user_roles', 'user_permissions', 'shop_members', 'staff_assignments', 'mission_shops', 'entitlement_days', 'ticket_type_components'];

/** Aplica las migraciones pendientes con el usuario dueño y deja al de la aplicación con los permisos mínimos. */
export async function migrate(ownerUrl: string, appUrl: string, dir = new URL('../migrations/', import.meta.url)) {
  const app = new URL(appUrl), role = decodeURIComponent(app.username), pass = decodeURIComponent(app.password);
  const c = new pg.Client({ connectionString: ownerUrl });
  await c.connect();
  const done: string[] = [];
  try {
    if (role === (await c.query('SELECT current_user AS u')).rows[0].u) throw new Error('DATABASE_URL debe usar un usuario distinto del dueño (MIGRATION_DATABASE_URL)');
    await c.query('SELECT pg_advisory_lock(727001)');
    await c.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    const applied = new Set((await c.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) {
      if (applied.has(f)) continue;
      await c.query('BEGIN');
      try {
        await c.query(readFileSync(new URL(f, dir), 'utf8'));
        await c.query('INSERT INTO schema_migrations (name) VALUES ($1)', [f]);
        await c.query('COMMIT');
        done.push(f);
      } catch (e) { await c.query('ROLLBACK'); throw e; }
    }
    const id = c.escapeIdentifier(role);
    const exists = (await c.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role])).rowCount;
    await c.query(`${exists ? 'ALTER' : 'CREATE'} ROLE ${id} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD ${c.escapeLiteral(pass)}`);
    await c.query(`REVOKE CREATE ON SCHEMA public FROM PUBLIC; GRANT USAGE ON SCHEMA public TO ${id};
      REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${id};
      GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO ${id};
      GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO ${id};
      REVOKE UPDATE ON ${APPEND_ONLY.join(', ')} FROM ${id};
      REVOKE INSERT, UPDATE ON roles, permissions, role_permissions, schema_migrations FROM ${id};
      GRANT DELETE ON ${DELETABLE.join(', ')} TO ${id};`);
  } finally { await c.end(); }
  return done;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { MIGRATION_DATABASE_URL, DATABASE_URL } = process.env;
  if (!MIGRATION_DATABASE_URL || !DATABASE_URL) throw new Error('Faltan MIGRATION_DATABASE_URL y DATABASE_URL');
  const done = await migrate(MIGRATION_DATABASE_URL, DATABASE_URL);
  console.log(done.length ? 'Migraciones aplicadas: ' + done.join(', ') : 'La base ya estaba al día');
}
