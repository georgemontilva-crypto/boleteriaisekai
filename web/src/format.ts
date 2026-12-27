let TZ = 'America/Caracas';
export const setTimezone = (tz: string) => { TZ = tz; };
export const usd = (n: number | null | undefined) => n == null ? '—' : '$' + n.toLocaleString('es-VE', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 });
export const bs = (n: number) => 'Bs. ' + n.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const count = (n: number) => n.toLocaleString('es-VE', { useGrouping: 'always' } as Intl.NumberFormatOptions);
/** «1 persona», «2 personas» */
export const many = (n: number, one: string, more = one + 's') => `${count(n)} ${n === 1 ? one : more}`;
/** Cierra la frase sin duplicar el punto de «a. m.» */
export const end = (s: string) => s.endsWith('.') ? s : s + '.';
const fmt = (o: Intl.DateTimeFormatOptions, tz = TZ) => new Intl.DateTimeFormat('es-VE', { timeZone: tz, ...o });
export const time = (v: string) => fmt({ hour: 'numeric', minute: '2-digit' }).format(new Date(v));
export const dateTime = (v: string) => fmt({ day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(v));
export const fullDate = (v: string | Date) => { const s = fmt({ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(v)); return s[0]!.toUpperCase() + s.slice(1); };
/** «Hoy» usa la fecha de Venezuela, no la del teléfono */
export const today = (now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(now);
export const dayName = (day: string, o: { month?: boolean } = {}) => { const s = fmt({ weekday: 'long', day: 'numeric', ...(o.month ? { month: 'long' } : {}) }, 'UTC').format(new Date(day + 'T12:00:00Z')).replace(',', ''); return s[0]!.toUpperCase() + s.slice(1); };
/** Fecha y hora de Venezuela para un campo del formulario, y de vuelta */
export const toInput = (iso: string | null) => iso ? new Intl.DateTimeFormat('sv-SE', { timeZone: TZ, dateStyle: 'short', timeStyle: 'short' }).format(new Date(iso)).replace(' ', 'T') : '';
export function fromInput(v: string): string | null {
  if (!v) return null;
  const guess = new Date(v + ':00Z'), seen = new Date(toInput(guess.toISOString()) + ':00Z');
  return new Date(guess.getTime() + (guess.getTime() - seen.getTime())).toISOString();
}
export const ROLE: Record<string, string> = { super_admin: 'Super administrador', gremio: 'Gremio', gran_gremio: 'Gran Gremio', mercader: 'Mercader', patrocinador: 'Patrocinador', staff: 'Staff de check-in', taquilla: 'Taquilla' };
