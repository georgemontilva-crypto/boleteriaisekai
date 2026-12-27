import pg from 'pg';

/** Consulta parametrizada: todo ${valor} viaja como parámetro, nunca como texto SQL. */
export class Sql {
  constructor(readonly parts: readonly string[], readonly values: readonly unknown[]) {}
  build() {
    const params: unknown[] = [];
    const walk = (s: Sql): string => s.parts.map((p, i) => {
      if (i === s.values.length) return p;
      const v = s.values[i];
      return p + (v instanceof Sql ? walk(v) : '$' + params.push(v));
    }).join('');
    return { text: walk(this), values: params };
  }
}
export const sql = (parts: TemplateStringsArray, ...values: unknown[]) => new Sql(parts, values);
export const joinSql = (list: Sql[], sep: Sql) => list.reduce((a, b) => sql`${a}${sep}${b}`);

export type Row = Record<string, any>;
export interface Tx {
  rows<T extends Row = Row>(q: Sql): Promise<T[]>;
  one<T extends Row = Row>(q: Sql): Promise<T | undefined>;
  run(q: Sql): Promise<number>;
}
/** Qué filas de tienda puede ver la transacción (RLS). 'none' no ve ninguna. */
export type Scope = 'all' | 'none' | { shops: string[] };

pg.types.setTypeParser(1700, Number);        // numeric
pg.types.setTypeParser(20, Number);          // bigint
pg.types.setTypeParser(1082, (v) => v);      // date como AAAA-MM-DD

export type Db = ReturnType<typeof makeDb>;
export function makeDb(url: string, max = 10) {
  const pool = new pg.Pool({ connectionString: url, max, statement_timeout: 15_000, idle_in_transaction_session_timeout: 20_000, connectionTimeoutMillis: 10_000 });
  pool.on('error', (e) => console.error('[db]', e.message));
  const wrap = (c: pg.PoolClient): Tx => ({
    rows: async (q) => (await c.query(q.build())).rows,
    one: async (q) => (await c.query(q.build())).rows[0],
    run: async (q) => (await c.query(q.build())).rowCount ?? 0,
  });
  return {
    pool,
    /** Todo acceso a datos pasa por aquí: o se guarda completo, o no se guarda nada. */
    async tx<T>(scope: Scope, fn: (t: Tx) => Promise<T>): Promise<T> {
      for (let attempt = 1; ; attempt++) {
        const c = await pool.connect();
        let broken: Error | undefined;
        try {
          await c.query('BEGIN');
          await c.query("SELECT set_config('app.scope', $1, true), set_config('app.shops', $2, true)",
            [scope === 'all' ? 'all' : 'shops', typeof scope === 'object' ? scope.shops.join(',') : '']);
          const r = await fn(wrap(c));
          await c.query('COMMIT');
          return r;
        } catch (e: any) {
          await c.query('ROLLBACK').catch((x) => { broken = x; });
          // Interbloqueo o choque de serialización: se repite entera
          if ((e.code === '40P01' || e.code === '40001') && attempt < 4) continue;
          throw e;
        } finally { c.release(broken); }
      }
    },
  };
}
