import { readFile } from 'node:fs/promises';
import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, PDFString, rgb, type PDFFont } from 'pdf-lib';
import { encode } from 'uqr';
import { z } from 'zod';
import type { Deps } from './context.ts';
import { sql, type Row, type Tx } from './db.ts';

/** Posiciones en % del ancho y alto, medidas al centro; tamaños en % del ancho. La pantalla y el PDF usan los mismos números. */
const pct = z.number().min(0).max(100);
const field = z.object({ on: z.boolean(), x: pct, y: pct, size: z.number().min(2).max(16) });
export const layoutSchema = z.object({
  color: z.string().regex(/^#[0-9a-f]{6}$/i),
  qr: z.object({ x: pct, y: pct, size: z.number().min(28, 'El QR quedaría muy pequeño para leerse en la puerta').max(80) }),
  type: field, date: field, name: field, code: field,
}).strict();
export type Layout = z.output<typeof layoutSchema>;
export const DEFAULT_LAYOUT: Layout = {
  color: '#ffffff', qr: { x: 50, y: 54, size: 62 },
  type: { on: true, x: 50, y: 24, size: 9.5 }, date: { on: true, x: 50, y: 30, size: 4.4 }, name: { on: true, x: 50, y: 80, size: 6.6 }, code: { on: true, x: 50, y: 86, size: 5.6 },
};

export interface PrintedTicket { name: string; type: string; code: string; date: string; qr: string; url: string; design: Design }
export interface Design { layout: Layout; artKey: string | null; width: number; height: number; artUrl: string | null }

/** «14 y 15 de agosto de 2027», «Sábado 14 de agosto de 2027» */
export function daysText(days: string[]) {
  const d = days.map((x) => new Date(x + 'T12:00:00Z')), f = (o: Intl.DateTimeFormatOptions, x: Date) => new Intl.DateTimeFormat('es', { timeZone: 'UTC', ...o }).format(x);
  if (!d.length) return '';
  const tail = f({ month: 'long', year: 'numeric' }, d.at(-1)!);
  if (d.length === 1) { const w = f({ weekday: 'long' }, d[0]!); return `${w[0]!.toUpperCase()}${w.slice(1)} ${d[0]!.getUTCDate()} de ${tail}`; }
  return `${d.slice(0, -1).map((x) => x.getUTCDate()).join(', ')} y ${d.at(-1)!.getUTCDate()} de ${tail}`;
}

/** Diseño de la venta (un Fan Box usa el suyo); si no tiene, el de la entrada; si tampoco, el provisional. */
export async function designFor(t: Tx, saleTypeId: string, entryTypeId: string): Promise<Design> {
  const x = await t.one(sql`SELECT * FROM ticket_templates WHERE ticket_type_id = ANY(${[saleTypeId, entryTypeId]}::uuid[]) ORDER BY ticket_type_id = ${saleTypeId} DESC LIMIT 1`);
  return designOf(x);
}
export const designOf = (x: Row | undefined): Design => ({
  layout: x?.layout ?? DEFAULT_LAYOUT, artKey: x?.art_key ?? null, width: x?.art_width ?? 1080, height: x?.art_height ?? 1920,
  artUrl: x?.art_key ? `/api/v1/ticket-art/${x.ticket_type_id}?v=${new Date(x.updated_at).getTime()}` : null,
});
export const publicDesign = ({ artKey: _, ...d }: Design) => d;

const asset = (p: string) => readFile(new URL('../assets/' + p, import.meta.url));
const color = (h: string) => rgb(...[1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255) as [number, number, number]);

/** Deja solo lo que la fuente sabe dibujar: un emoji en un nombre no rompe el boleto. */
export function printable(font: PDFFont, s: string) {
  const known = new Set(font.getCharacterSet());
  return [...s.normalize('NFC')].map((c) => known.has(c.codePointAt(0)!) ? c : [...c.normalize('NFD')].filter((x) => known.has(x.codePointAt(0)!) && !/\p{M}/u.test(x)).join('')).join('').replace(/\s+/g, ' ').trim() || '—';
}

/** Un PDF con una página por entrada. El QR va en vectores: se lee igual ampliado, impreso o en pantalla. */
export async function ticketPdf(d: Deps, event: string, tickets: PrintedTicket[]) {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  pdf.setTitle(`Boleto de ${event}`); pdf.setLanguage('es');
  const [display, bold] = [await pdf.embedFont(await asset('fonts/Saira-800.ttf'), { subset: true }), await pdf.embedFont(await asset('fonts/Inter-600.ttf'), { subset: true })];
  const arts = new Map<string, Awaited<ReturnType<typeof pdf.embedJpg>>>();
  for (const k of tickets) {
    const { layout: l, artKey } = k.design, W = 360, H = W * k.design.height / k.design.width, page = pdf.addPage([W, H]), ink = color(l.color);
    if (artKey) {
      if (!arts.has(artKey)) arts.set(artKey, await pdf.embedJpg(await d.storage.get(artKey)));
      page.drawImage(arts.get(artKey)!, { x: 0, y: 0, width: W, height: H });
    } else {
      page.drawRectangle({ x: 0, y: 0, width: W, height: H, color: color('#a80058') });
      page.drawRectangle({ x: 0, y: 0, width: W, height: H * 0.355, color: color('#8a0048') });
      const logo = await pdf.embedPng(await asset('logo.png')); page.drawImage(logo, { x: W / 2 - 40, y: H * 0.965 - 80, width: 80, height: 80 });
    }
    const write = (raw: string, f: Layout['name'], font: PDFFont) => {
      if (!f.on) return;
      const s = printable(font, raw), room = Math.max(40, 2 * Math.min(f.x, 100 - f.x) / 100 * W - 24), want = f.size / 100 * W, size = Math.min(want, want * room / font.widthOfTextAtSize(s, want));
      page.drawText(s, { x: W * f.x / 100 - font.widthOfTextAtSize(s, size) / 2, y: H * (1 - f.y / 100) - size * 0.35, size, font, color: ink });
    };
    write(k.type, l.type, display); write(k.date, l.date, bold); write(k.name, l.name, bold); write(k.code, l.code, display);
    const side = l.qr.size / 100 * W, x0 = Math.max(0, Math.min(W - side, W * l.qr.x / 100 - side / 2)), y0 = Math.max(0, Math.min(H - side, H * l.qr.y / 100 - side / 2));
    page.drawRectangle({ x: x0, y: H - y0 - side, width: side, height: side, color: rgb(1, 1, 1) });
    const q = encode(k.qr, { ecc: 'M', border: 4 }), m = side / q.size;
    let path = '';
    q.data.forEach((row, y) => { for (let x = 0; x < q.size; x++) if (row[x]) { let n = 1; while (row[x + n]) n++; path += `M${x * m} ${y * m}h${n * m}v${m}h${-n * m}z`; x += n; } });
    page.drawSvgPath(path, { x: x0, y: H - y0, color: rgb(0, 0, 0), borderWidth: 0 });
    // Tocar el QR abre el Level Pass de esta entrada
    page.node.addAnnot(pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [x0, H - y0 - side, x0 + side, H - y0], Border: [0, 0, 0], A: { Type: 'Action', S: 'URI', URI: PDFString.of(k.url) } })));
  }
  return Buffer.from(await pdf.save());
}
