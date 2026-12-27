import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { encode } from 'uqr';
import { get, say } from './api.ts';

// ───────── Navegación
export const go = (to: string, o: { replace?: boolean } = {}) => { history[o.replace ? 'replaceState' : 'pushState'](null, '', to); dispatchEvent(new PopStateEvent('popstate')); scrollTo(0, 0); };
export function usePath() {
  const [path, set] = useState(location.pathname);
  useEffect(() => { const f = () => set(location.pathname); addEventListener('popstate', f); return () => removeEventListener('popstate', f); }, []);
  return path;
}
export const A = ({ href, onClick, ...p }: ComponentProps<'a'> & { href: string }) => <a {...p} href={href} onClick={(e) => { onClick?.(e); if (e.metaKey || e.ctrlKey || e.button) return; e.preventDefault(); go(href); }} />;

// ───────── Sesión
export interface User { id: string; name: string; email: string; roles: string[]; permissions: string[]; shops: { id: string; name: string; category: string; canSell: boolean; canGrantXp: boolean }[]; days: { day: string; gate: string }[]; totpEnabled: boolean; mustEnrollTotp: boolean }
export interface Me { kind: 'user' | 'participant' | null; user: User | null; refresh: () => Promise<void>; logout: () => Promise<void> }
export const MeContext = createContext<Me>(null!);
export const useMe = () => useContext(MeContext);
export const useUser = () => useMe().user!;
export const can = (u: User, p: string) => u.permissions.includes(p);

// ───────── Datos
/** Lee una ruta de la API. `every` la refresca sola mientras la pantalla está visible. */
export function useData<T = any>(path: string | null, o: { every?: number } = {}) {
  const [s, set] = useState<{ path: string | null; data?: T; error?: string }>({ path: null });
  const load = useCallback(async () => {
    if (!path) return;
    try { const data = await get<T>(path); set({ path, data }); } catch (e) { set((x) => ({ path, data: x.path === path ? x.data : undefined, error: say(e) })); }
  }, [path]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (!o.every) return;
    const f = () => { if (!document.hidden) load(); }, i = setInterval(f, o.every * (0.9 + Math.random() * 0.2));
    document.addEventListener('visibilitychange', f);
    return () => { clearInterval(i); document.removeEventListener('visibilitychange', f); };
  }, [load, o.every]);
  return { data: s.path === path ? s.data : undefined, error: s.error, reload: load };
}
/** Una acción a la vez: el botón se bloquea mientras corre y el error se muestra al lado. */
export function useAction() {
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), on = useRef(false);
  const run = async (fn: () => Promise<unknown>) => {
    if (on.current) return false;
    on.current = true; setBusy(true); setError('');
    try { await fn(); return true; } catch (e) { setError(say(e)); return false; } finally { on.current = false; setBusy(false); }
  };
  return { busy, error, run, setError };
}

// ───────── Piezas
export const Icon = ({ d, size = 24, w = 2 }: { d: string; size?: number; w?: number }) => <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={w} strokeLinecap="round" strokeLinejoin="round" style={{ flex: 'none' }}><path d={d} /></svg>;
export const ICON = { back: 'M15 5l-7 7 7 7', cam: 'M4 8h3l2-3h6l2 3h3v11H4zM12 9.500a3.500 3.500 0 1 0 0 7 3.500 3.500 0 0 0 0-7z', user: 'M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM4.500 20c1-3.500 4-5 7.500-5s6.500 1.500 7.500 5', menu: 'M4 7h16M4 12h16M4 17h16', close: 'M6 6l12 12M18 6L6 18', light: 'M13 3L5 14h6l-1 7 8-11h-6z', ok: 'M4 12.500l5.500 5.500L20 7', stop: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM6 6l12 12', cal: 'M4 5h16v15H4zM4 10h16M8 3v4M16 3v4', ask: 'M8.500 9a3.500 3.500 0 1 1 5 3.200c-1 .5-1.500 1.200-1.500 2.300M12 18.500v.1' };
export const Logo = ({ size = 44 }) => <img className="logo" src="/icon-192.png" alt="Isekai World" width={size} height={size} style={{ width: size, height: size }} />;
export const Loading = ({ error, retry }: { error?: string; retry?: () => void }) => <div className="loading">{error ? <div className="stack g12" style={{ alignItems: 'center', textAlign: 'center' }}><p role="alert">{error}</p>{retry && <button className="btn" onClick={retry}>Reintentar</button>}</div> : <span role="status">Cargando…</span>}</div>;
export const Problem = ({ children }: { children?: ReactNode }) => children ? <p role="alert" className="note bad">{children}</p> : null;

export function Field({ label, hint, error, children, ...p }: { label: ReactNode; hint?: ReactNode; error?: string; children?: ReactNode } & ComponentProps<'input'>) {
  const id = useId(), described = [hint && id + 'h', error && id + 'e'].filter(Boolean).join(' ') || undefined;
  return <div className="field"><label className="field" htmlFor={children ? undefined : id}>{label}{children}</label>{!children && <input id={id} className="input" aria-invalid={!!error} aria-describedby={described} {...p} />}{hint && <span className="hint" id={id + 'h'}>{hint}</span>}{error && <span className="err" id={id + 'e'}>{error}</span>}</div>;
}
export function Select({ label, options, ...p }: { label: string; options: [string, string][] } & ComponentProps<'select'>) { const id = useId(); return <div className="field"><label htmlFor={id}>{label}</label><select id={id} className="input" {...p}>{options.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></div>; }
export const Switch = ({ on, set, label, text = ['Sí', 'No'], disabled }: { on: boolean; set: (v: boolean) => void; label: string; text?: [string, string]; disabled?: boolean }) => <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} className="switch" onClick={() => set(!on)}><i />{on ? text[0] : text[1]}</button>;
export const Check = ({ on, set, children }: { on: boolean; set: (v: boolean) => void; children: ReactNode }) => <label className="check"><input type="checkbox" checked={on} onChange={(e) => set(e.target.checked)} /><span>{children}</span></label>;

const TONE = { ok: ['var(--ok)', 'dot'], next: ['var(--violet)', 'ring'], done: ['#b9b6c0', ''], warn: ['var(--warn)', 'rhomb'], bad: ['var(--bad)', ''] } as const;
export type Tone = keyof typeof TONE;
export const State = ({ tone, children }: { tone: Tone; children: ReactNode }) => <span className="state"><i aria-hidden="true" className={TONE[tone][1]} style={{ ['--c' as any]: TONE[tone][0] }} />{children}</span>;

export function Modal({ title, close, children, wide }: { title: string; close: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null), id = useId();
  useEffect(() => { const d = ref.current!; d.showModal(); return () => d.close(); }, []);
  return <dialog ref={ref} className={wide ? 'wide' : ''} aria-labelledby={id} onCancel={(e) => { e.preventDefault(); close(); }} onClick={(e) => { if (e.target === ref.current) { const b = ref.current.getBoundingClientRect(); if (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom) close(); } }}>
    <div className="stack g16"><div className="row between g12"><h2 id={id}>{title}</h2><button type="button" className="btn link" aria-label="Cerrar" onClick={close}><Icon d={ICON.close} size={20} /></button></div>{children}</div>
  </dialog>;
}

export interface Col<R> { h: string; num?: boolean; cell: (r: R) => ReactNode }
export function Table<R>({ cols, rows, id, selected, empty = 'Todavía no hay datos.', keep }: { cols: Col<R>[]; rows: R[]; id: (r: R, i: number) => string; selected?: string; empty?: string; keep?: boolean }) {
  if (!rows.length) return <p className="soft mid">{empty}</p>;
  return <div className="scroll"><table className={'tbl' + (keep ? ' keep' : '')}><thead><tr>{cols.map((c, i) => <th key={i} scope="col" className={c.num ? 'n' : ''}>{c.h}</th>)}</tr></thead>
    <tbody>{rows.map((r, i) => <tr key={id(r, i)} className={selected === id(r, i) ? 'sel' : ''}>{cols.map((c, j) => <td key={j} data-h={c.h} className={c.num ? 'n' : ''}>{c.cell(r)}</td>)}</tr>)}</tbody></table></div>;
}

let show: (m: string) => void = () => {};
export const toast = (m: string) => show(m);
export function Toaster() {
  const [m, set] = useState<{ t: string; k: number } | null>(null);
  useEffect(() => { show = (t) => set({ t, k: Date.now() }); }, []);
  useEffect(() => { if (!m) return; const i = setTimeout(() => set(null), 4000); return () => clearTimeout(i); }, [m]);
  return <div role="status" aria-live="polite">{m && <div className="toast" key={m.k}>{m.t}</div>}</div>;
}
export function useOnline() {
  const [on, set] = useState(navigator.onLine);
  useEffect(() => { const f = () => set(navigator.onLine); addEventListener('online', f); addEventListener('offline', f); return () => { removeEventListener('online', f); removeEventListener('offline', f); }; }, []);
  return on;
}
export async function copy(text: string, what = 'Copiado') { try { await navigator.clipboard.writeText(text); toast(what); } catch { toast('No se pudo copiar: mantén presionado el texto'); } }

export function Qr({ value, size, label = 'Código QR' }: { value: string; size?: number; label?: string }) {
  const q = encode(value, { ecc: 'M', border: 4 });
  const d = q.data.map((row, y) => row.map((on, x) => on ? `M${x} ${y}h1v1h-1z` : '').join('')).join('');
  return <svg role="img" aria-label={label} width={size} height={size} viewBox={`0 0 ${q.size} ${q.size}`} shapeRendering="crispEdges" style={{ background: '#fff', display: 'block' }}><path d={d} fill="#000" /></svg>;
}

// ───────── Boleto con el diseño de administración (mismas medidas que el PDF)
interface F { on: boolean; x: number; y: number; size: number }
export interface Layout { color: string; qr: { x: number; y: number; size: number }; type: F; date: F; name: F; code: F }
export interface Design { layout: Layout; width: number; height: number; artUrl: string | null }
function Fit({ f, display, children }: { f: F; display?: boolean; children: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const el = ref.current!, fit = () => { const W = el.parentElement!.clientWidth, room = Math.max(W / 9, 2 * Math.min(f.x, 100 - f.x) / 100 * W - W / 15); el.style.fontSize = f.size + 'cqw'; const w = el.scrollWidth; if (w > room) el.style.fontSize = f.size * room / w + 'cqw'; };
    fit(); document.fonts?.ready.then(fit);
    const o = new ResizeObserver(fit); o.observe(el.parentElement!); return () => o.disconnect();
  }, [f, children]);
  return f.on ? <span ref={ref} className={'t' + (display ? ' d' : '')} style={{ left: f.x + '%', top: f.y + '%', fontSize: f.size + 'cqw' }}>{children}</span> : <span ref={ref} hidden />;
}
export function Ticket({ design, qr, name, type, code, date }: { design: Design; qr: string; name: string; type: string; code: string; date: string }) {
  const l = design.layout, ratio = design.width / design.height, side = l.qr.size, tall = side * ratio;
  return <div className="ticket" style={{ aspectRatio: `${design.width} / ${design.height}`, color: l.color, ...(design.artUrl ? { background: '#26262b' } : {}) }}>
    {design.artUrl ? <img src={design.artUrl} alt="" /> : <img className="mark" src="/icon-192.png" alt="" />}
    <Fit f={l.type} display>{type}</Fit><Fit f={l.date}>{date}</Fit><Fit f={l.name}>{name}</Fit><Fit f={l.code} display>{code}</Fit>
    <div className="q" style={{ width: side + '%', left: Math.max(0, Math.min(100 - side, l.qr.x - side / 2)) + '%', top: Math.max(0, Math.min(100 - tall, l.qr.y - tall / 2)) + '%' }}><Qr value={qr} label={`Código QR de ${name}`} /></div>
  </div>;
}
