/** Conexión con la API: sesión, reintentos seguros y confirmación con segundo factor. */
export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly data: any = {}) { super(message); }
}
export const OFFLINE = 'offline';
let csrf: string | null = null;
let askStepUp: (() => Promise<boolean>) | null = null, onLost: (() => void) | null = null;
export const onStepUp = (fn: typeof askStepUp) => { askStepUp = fn; };
export const onSessionLost = (fn: typeof onLost) => { onLost = fn; };
export async function session(): Promise<'user' | 'participant' | null> {
  const s = await api('GET', '/auth/session');
  csrf = s.csrf;
  return s.kind;
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Options { headers?: Record<string, string>; /** La petición se puede repetir sin duplicar nada */ safe?: boolean; blob?: boolean; form?: FormData }
export async function api<T = any>(method: string, path: string, body?: unknown, o: Options = {}): Promise<T> {
  const tries = method === 'GET' || o.safe ? 3 : 1;
  for (let n = 1; ; n++) {
    try { return await once<T>(method, path, body, o); } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      const again = e.code === OFFLINE || e.status === 502 || e.status === 503 || e.status === 504;
      if (again && n < tries) { await wait(600 * 2 ** n + Math.random() * 400); continue; }
      if (e.code === 'step_up_required' && askStepUp && await askStepUp()) return once<T>(method, path, body, o);
      if (e.code === 'bad_csrf' && n === 1 && await session()) return once<T>(method, path, body, o);
      if (e.status === 401 && e.code === 'unauthorized' && !path.startsWith('/auth/')) onLost?.();
      throw e;
    }
  }
}
async function once<T>(method: string, path: string, body: unknown, o: Options): Promise<T> {
  let r: Response;
  try {
    r = await fetch('/api/v1' + path, {
      method, credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(o.form ? 60_000 : 20_000),
      headers: { ...(csrf && method !== 'GET' ? { 'x-csrf-token': csrf } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...o.headers },
      body: o.form ?? (body === undefined ? undefined : JSON.stringify(body)),
    });
  } catch { throw new ApiError(0, OFFLINE, 'No hay conexión con el servidor'); }
  if (r.ok && o.blob) return await r.blob().catch(() => { throw new ApiError(0, OFFLINE, 'Se cortó la descarga'); }) as T;
  const data = await r.json().catch(() => null);
  // Una respuesta cortada a la mitad no es un éxito vacío: se trata como un corte de conexión y se reintenta
  if (r.ok && data === null) throw new ApiError(0, OFFLINE, 'Se cortó la conexión antes de recibir la respuesta');
  if (!r.ok) throw new ApiError(r.status, data?.error ?? 'http_' + r.status, data?.message ?? 'El servidor no respondió. Inténtalo de nuevo.', data ?? {});
  if (data?.csrf) csrf = data.csrf;
  return data as T;
}
export const get = <T = any>(p: string) => api<T>('GET', p);
export const post = <T = any>(p: string, b: unknown = {}, o?: Options) => api<T>('POST', p, b, o);
export const say = (e: unknown) => {
  if (!(e instanceof ApiError)) { console.error(e); return 'Algo falló en esta pantalla. Recárgala e inténtalo de nuevo.'; }
  const f = e.data?.fields as { field: string; message: string }[] | undefined;
  return f?.length ? f.map((x) => x.message).join('. ') : e.message;
};
export async function download(path: string, name: string, body?: unknown) {
  save(body === undefined ? await api<Blob>('GET', path, undefined, { blob: true }) : await api<Blob>('POST', path, body, { blob: true }), name);
}
export function save(blob: Blob, name: string) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}
