import { readFile } from 'node:fs/promises';
import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, rgb } from 'pdf-lib';
import writeExcel from 'write-excel-file/node';
import type { Row } from './db.ts';
import { printable } from './ticket.ts';

const ACCENTS: Record<string, string> = { operacion: 'operación', telefono: 'teléfono', codigo: 'código', dia: 'día', mision: 'misión', categoria: 'categoría', comision: 'comisión', usd: 'USD', bs: 'Bs.', xp: 'XP' };
const title = (k: string) => { const s = k.split('_').map((w) => ACCENTS[w] ?? w).join(' '); return s[0]!.toUpperCase() + s.slice(1); };
const WORDS: Record<string, string> = { active: 'Vigente', blocked: 'Bloqueada', revoked: 'Revocada', available: 'Disponible', sold: 'Vendido', disabled: 'Desactivado', void: 'Anulado', confirmed: 'Confirmada', voided: 'Anulada', award: 'Otorgada', reversal: 'Revertida', gremio: 'Gremio', gran_gremio: 'Gran Gremio', mercader: 'Mercader', patrocinador: 'Patrocinador', taquilla: 'Taquilla' };
/** Los estados internos se escriben en español en todos los formatos */
export const readable = (r: Row): Row => { const o = { ...r }; for (const k of ['estado', 'categoria', 'movimiento']) if (typeof o[k] === 'string') o[k] = WORDS[o[k]] ?? o[k]; return o; };
const show = (v: unknown, tz: string) => v == null ? '' : v instanceof Date ? new Intl.DateTimeFormat('es-VE', { timeZone: tz, dateStyle: 'short', timeStyle: 'short' }).format(v) : typeof v === 'number' ? v.toLocaleString('es-VE') : String(v);

/** Los textos van como texto: una celda que empiece por «=» no se ejecuta. */
export async function toXlsx(rows: Row[], sheet: string, tz: string): Promise<Buffer> {
  const head = Object.keys(rows[0] ?? { sin_datos: '' });
  const data = [head.map((h) => ({ value: title(h), fontWeight: 'bold' as const })), ...rows.map((r) => head.map((h) => typeof r[h] === 'number' ? { value: r[h] as number, type: Number } : { value: show(r[h], tz), type: String }))];
  const columns = head.map((h) => ({ width: Math.min(48, Math.max(title(h).length, ...rows.slice(0, 300).map((r) => show(r[h], tz).length)) + 2) }));
  return await (writeExcel as any)(data, { columns, sheet: sheet.slice(0, 31), stickyRowsCount: 1 }).toBuffer();
}

export const PDF_MAX = 5000;
export async function toPdf(rows: Row[], o: { title: string; event: string; by: string; at: Date; tz: string }): Promise<Buffer> {
  const pdf = await PDFDocument.create(); pdf.registerFontkit(fontkit); pdf.setTitle(o.title); pdf.setLanguage('es');
  const load = async (n: string) => pdf.embedFont(await readFile(new URL(`../assets/fonts/${n}.ttf`, import.meta.url)), { subset: true });
  const body = await load('Inter-400'), bold = await load('Inter-600'), big = await load('Saira-800');
  const W = 842, H = 595, M = 36, size = 8.5, line = 11, head = Object.keys(rows[0] ?? {});
  const wide = (h: string) => Math.max(bold.widthOfTextAtSize(printable(bold, title(h)), size), ...rows.slice(0, 200).map((r) => body.widthOfTextAtSize(printable(body, show(r[h], o.tz)).slice(0, 60), size))) + 10;
  const natural = head.map(wide), total = natural.reduce((a, b) => a + b, 0), widths = natural.map((w) => w * Math.min((W - 2 * M) / total, 1.6));
  const wrap = (s: string, w: number) => {
    const out: string[] = []; let cur = '';
    for (const word of s.split(/(?<=[\s\-_@.])/)) {
      let rest = word;
      if (cur && body.widthOfTextAtSize(cur + rest, size) > w) { out.push(cur); cur = ''; }
      while (body.widthOfTextAtSize(rest, size) > w && rest.length > 1) { let n = rest.length; while (n > 1 && body.widthOfTextAtSize(rest.slice(0, n), size) > w) n--; out.push(rest.slice(0, n)); rest = rest.slice(n); }
      cur += rest;
    }
    return [...out, cur];
  };
  const ink = rgb(0.08, 0.07, 0.1), soft = rgb(0.4, 0.38, 0.44), rule = rgb(0.86, 0.85, 0.88);
  let page = pdf.addPage([W, H]), y = H - M;
  const header = () => {
    let x = M;
    head.forEach((h, i) => { page.drawText(printable(bold, title(h)), { x, y: y - size, size, font: bold, color: ink, maxWidth: widths[i]! - 6 }); x += widths[i]!; });
    y -= line + 5; page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 1, color: ink }); y -= 4;
  };
  page.drawText(o.title, { x: M, y: y - 18, size: 20, font: big, color: ink });
  page.drawText(printable(body, `${o.event}. ${rows.length.toLocaleString('es-VE')} filas. Descargado por ${o.by}, ${show(o.at, o.tz)}`), { x: M, y: y - 34, size: 9, font: body, color: soft });
  y -= 52;
  if (!rows.length) page.drawText('No hay datos para este reporte.', { x: M, y: y - 12, size: 11, font: body, color: ink }); else header();
  for (const r of rows) {
    const cells = head.map((h, i) => wrap(printable(body, show(r[h], o.tz)).replace(/^—$/, r[h] ? '—' : ''), widths[i]! - 8)), tall = Math.max(...cells.map((c) => c.length)) * line + 5;
    if (y - tall < M) { page = pdf.addPage([W, H]); y = H - M; header(); }
    let x = M;
    cells.forEach((c, i) => { c.forEach((s, n) => page.drawText(s, { x, y: y - size - n * line, size, font: body, color: ink })); x += widths[i]!; });
    y -= tall; page.drawLine({ start: { x: M, y: y + 1 }, end: { x: W - M, y: y + 1 }, thickness: 0.5, color: rule });
  }
  const pages = pdf.getPages();
  pages.forEach((p, i) => p.drawText(`${i + 1} de ${pages.length}`, { x: W - M - 40, y: 18, size: 8, font: body, color: soft }));
  return Buffer.from(await pdf.save());
}
