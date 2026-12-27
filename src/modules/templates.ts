import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { audit, currentEvent, me, type App, type Deps } from '../context.ts';
import { sql, type Tx } from '../db.ts';
import { AppError, bad, notFound } from '../errors.ts';
import { idParam } from '../inputs.ts';
import { perSession } from '../session.ts';
import { DEFAULT_LAYOUT, daysText, designOf, layoutSchema, publicDesign, ticketPdf } from '../ticket.ts';

const tag = { tags: ['templates'] };

/** Se registra después de ventas, que ya instaló el lector de archivos. */
export function templateRoutes(app: App, d: Deps) {
  const access = { perm: 'tickets.manage' };
  app.get('/tickets/templates', { config: { access }, schema: tag }, async () => d.db.tx('none', async (t) => {
    const ev = await currentEvent(t);
    return (await t.rows(sql`SELECT tt.id AS type_id, tt.name, tt.access_mode, x.* FROM ticket_types tt LEFT JOIN ticket_templates x ON x.ticket_type_id = tt.id WHERE tt.event_id = ${ev.id} ORDER BY tt.sort, tt.name`))
      .map((x) => ({ typeId: x.type_id, name: x.name, singleDay: x.access_mode === 'single_day', saved: !!x.ticket_type_id, design: publicDesign(designOf(x.ticket_type_id ? x : undefined)) }));
  }));
  const typeOf = async (t: Tx, typeId: string) => {
    const x = await t.one(sql`SELECT id, name, event_id, access_mode FROM ticket_types WHERE id = ${typeId}`);
    if (!x) throw notFound('Ese tipo de boleto no existe');
    return x;
  };
  app.put('/tickets/templates/:id', { config: { access }, schema: { ...tag, params: idParam, body: layoutSchema } }, async (r) => d.db.tx('none', async (t) => {
    const tt = await typeOf(t, r.params.id);
    const x = await t.one(sql`INSERT INTO ticket_templates (ticket_type_id, layout, updated_by, updated_at) VALUES (${tt.id}, ${JSON.stringify(r.body)}, ${me(r).id}, ${d.now()})
      ON CONFLICT (ticket_type_id) DO UPDATE SET layout = excluded.layout, updated_by = excluded.updated_by, updated_at = excluded.updated_at RETURNING *`);
    await audit(t, d, r, 'template.changed', { entity: 'ticket_type', id: tt.id, eventId: tt.event_id, detail: { type: tt.name } });
    return publicDesign(designOf(x));
  }));
  app.post('/tickets/templates/:id/art', { config: { access, ...perSession(60) }, schema: { ...tag, params: idParam, consumes: ['multipart/form-data'] } }, async (r) => {
    const f = await r.file();
    if (!f) throw bad('file_missing', 'Elige el archivo del diseño');
    const raw = await f.toBuffer().catch(() => { throw new AppError(413, 'file_too_large', 'El diseño pesa más de 10 MB'); }), hex = raw.subarray(0, 12).toString('hex');
    if (!(hex.startsWith('ffd8ff') || hex.startsWith('89504e470d0a1a0a') || (hex.startsWith('52494646') && hex.endsWith('57454250')))) throw bad('file_type', 'Usa un archivo JPG, PNG o WEBP');
    const { data, info } = await sharp(raw, { limitInputPixels: 60_000_000 }).rotate().resize(2400, 4200, { fit: 'inside', withoutEnlargement: true }).flatten({ background: '#ffffff' }).toColourspace('srgb').jpeg({ quality: 90, chromaSubsampling: '4:4:4' })
      .toBuffer({ resolveWithObject: true }).catch(() => { throw bad('file_broken', 'No pudimos leer el diseño'); });
    if (info.width < 600) throw bad('art_small', `El diseño mide ${info.width} píxeles de ancho: usa al menos 600`);
    if (info.height / info.width > 4 || info.width / info.height > 3) throw bad('art_shape', 'El diseño es demasiado alargado para un boleto');
    const tt = await d.db.tx('none', (t) => typeOf(t, r.params.id)), key = `ticket-art/${tt.event_id}/${randomUUID()}`;
    await d.storage.put(key, data);
    return d.db.tx('none', async (t) => {
      const x = await t.one(sql`INSERT INTO ticket_templates (ticket_type_id, art_key, art_width, art_height, layout, updated_by, updated_at) VALUES (${tt.id}, ${key}, ${info.width}, ${info.height}, ${JSON.stringify(DEFAULT_LAYOUT)}, ${me(r).id}, ${d.now()})
        ON CONFLICT (ticket_type_id) DO UPDATE SET art_key = excluded.art_key, art_width = excluded.art_width, art_height = excluded.art_height, updated_by = excluded.updated_by, updated_at = excluded.updated_at RETURNING *`);
      await audit(t, d, r, 'template.art_uploaded', { entity: 'ticket_type', id: tt.id, eventId: tt.event_id, detail: { type: tt.name, width: info.width, height: info.height } });
      return publicDesign(designOf(x));
    });
  });
  /** Prueba con datos ficticios: su QR no existe y nunca abre la puerta. Recibe el diseño aún sin guardar. */
  app.post('/tickets/templates/:id/preview.pdf', { config: { access, ...perSession(60) }, schema: { ...tag, params: idParam, body: layoutSchema } }, async (r, reply) => {
    const { design, tt, days, ev } = await d.db.tx('none', async (t) => {
      const tt = await typeOf(t, r.params.id), ev = await currentEvent(t);
      return { tt, ev, days: (await t.rows(sql`SELECT day FROM event_days WHERE event_id = ${ev.id} ORDER BY day`)).map((x) => x.day as string), design: designOf(await t.one(sql`SELECT * FROM ticket_templates WHERE ticket_type_id = ${tt.id}`)) };
    });
    const pdf = await ticketPdf(d, ev.name, [{ name: 'Nombre de prueba', type: tt.name, code: 'IW-MUESTRA', date: daysText(tt.access_mode === 'single_day' ? days.slice(0, 1) : days), qr: 'IW1.' + 'MUESTRA-SIN-VALIDEZ-'.repeat(3).slice(0, 43), url: d.cfg.APP_ORIGIN, design: { ...design, layout: r.body } }]);
    return reply.type('application/pdf').header('content-disposition', 'attachment; filename="prueba-de-boleto.pdf"').send(pdf);
  });
  // El arte es público: aparece en el boleto de cualquier asistente. No contiene datos de nadie.
  app.get('/ticket-art/:id', { config: { access: 'public' }, schema: { ...tag, params: idParam } }, async (r, reply) => {
    const x = await d.db.tx('none', (t) => t.one(sql`SELECT art_key FROM ticket_templates WHERE ticket_type_id = ${r.params.id} AND art_key IS NOT NULL`));
    if (!x) throw notFound();
    return reply.type('image/jpeg').header('cache-control', 'public, max-age=86400').send(await d.storage.get(x.art_key));
  });
}
