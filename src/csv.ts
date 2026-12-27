import type { Row } from './db.ts';
/** CSV con BOM (Excel abre bien los acentos) y sin fórmulas: «=HYPERLINK(…)» en un nombre no se ejecuta. */
export function toCsv(rows: Row[]) {
  const cell = (v: unknown) => {
    let s = v == null ? '' : v instanceof Date ? v.toISOString() : String(v);
    if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
  };
  const head = Object.keys(rows[0] ?? {});
  return '\uFEFF' + [head, ...rows.map((r) => head.map((h) => r[h]))].map((l) => l.map(cell).join(',')).join('\r\n') + '\r\n';
}
