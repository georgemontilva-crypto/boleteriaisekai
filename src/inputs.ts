import { z } from 'zod';
import type { Crypto } from './crypto.ts';
import { sql, type Row, type Tx } from './db.ts';

export const id = z.uuid();
export const idParam = z.object({ id });
export const text = (max: number, min = 1) => z.string().trim().min(min).max(max);
export const instant = z.iso.datetime({ offset: true });
export const email = z.email().max(200).transform((v) => v.trim().toLowerCase());
export const day = z.iso.date();
export const reason = text(300, 5);
export const page = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50), offset: z.coerce.number().int().min(0).max(1_000_000).default(0) });

export const person = z.object({
  firstName: text(80), lastName: text(80),
  document: z.object({ type: z.enum(['V', 'E', 'P', 'M']), number: text(20, 4) }),
  phone: z.string().trim().regex(/^\+?[\d\s()-]{7,20}$/, 'Teléfono no válido'),
  email: email.optional(),
  /** Obligatorio cuando el documento es M (menor sin cédula): el número es el del representante */
  guardianName: text(160).optional(),
}).superRefine((p, ctx) => {
  const n = normalizeDocument(p.document);
  if (p.document.type === 'P' ? !/^[A-Z0-9]{5,15}$/.test(n) : !/^\d{4,10}$/.test(n)) ctx.addIssue({ code: 'custom', path: ['document', 'number'], message: 'Documento no válido' });
  if (p.document.type === 'M' && !p.guardianName) ctx.addIssue({ code: 'custom', path: ['guardianName'], message: 'Indica el nombre del representante' });
});
export type Person = z.output<typeof person>;

export const normalizeDocument = (d: { type: string; number: string }) => d.type === 'P' ? d.number.toUpperCase().replace(/[^A-Z0-9]/g, '') : d.number.replace(/[.\s-]/g, '').replace(/^0+/, '');
const plain = (v: string) => v.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
/** Un menor usa el documento de su representante, así que su nombre forma parte de la huella */
export const documentHash = (c: Crypto, p: Pick<Person, 'document' | 'firstName' | 'lastName'>) =>
  c.hash('document', p.document.type + normalizeDocument(p.document) + (p.document.type === 'M' ? '|' + plain(p.firstName + ' ' + p.lastName) : ''));

export async function insertPerson(t: Tx, c: Crypto, p: Person) {
  const n = normalizeDocument(p.document);
  return (await t.one<{ id: string }>(sql`INSERT INTO people (first_name, last_name, document_type, document_enc, document_hash, document_last, phone_enc, email, guardian_name)
    VALUES (${p.firstName}, ${p.lastName}, ${p.document.type}, ${c.encrypt(n)}, ${documentHash(c, p)}, ${n.slice(-3)}, ${c.encrypt(p.phone)}, ${p.email ?? null}, ${p.guardianName ?? null})
    RETURNING id`))!.id;
}
export const fullDocument = (c: Crypto, r: Row) => `${r.document_type}-${c.decrypt(r.document_enc)}`;
export const maskedDocument = (r: Row) => `${r.document_type}-•••••${r.document_last}`;
