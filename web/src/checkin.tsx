import { useEffect, useRef, useState } from 'react';
import { ApiError, OFFLINE, post, say } from './api.ts';
import { dayName, end, fullDate, many, time, today } from './format.ts';
import { CodeBox, Scanner } from './scanner.tsx';
import { A, ICON, Icon, useData, useOnline, useUser } from './ui.tsx';

interface Scan { result: 'valid' | 'already_used' | 'blocked' | 'revoked' | 'wrong_day' | 'unknown'; color: string; canConfirm: boolean; day: string; admitted?: boolean; at?: string; hint?: string; firstEntry?: { at: string; gate: string };
  entry?: { code: string; name: string; document: string; guardian?: string; type: string; status: string; statusReason?: string; days: { day: string; included: boolean; checkedInAt: string | null }[] } }
const COLOR: Record<string, [string, string]> = { green: ['#45d483', '#0a0a0b'], red: ['#c4122f', '#ffffff'], orange: ['#ff9d2e', '#0a0a0b'], gray: ['#b9b6c0', '#0a0a0b'] };
const SHORT: Record<string, [string, string]> = { admitted: ['Ingresó', 'good'], valid: ['Leída', 'dim'], already_used: ['Ya utilizada', 'wrong'], blocked: ['Bloqueada', 'wrong'], revoked: ['Revocada', 'wrong'], wrong_day: ['Otro día', 'wrong'], unknown: ['No reconocido', 'dim'] };

export function CheckIn() {
  const u = useUser(), online = useOnline(), { data: ev } = useData('/events/current', { every: 60_000 }), { data: past, reload } = useData('/check-in/history');
  const [scan, setScan] = useState<Scan | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState(''), code = useRef(''), request = useRef('');
  const now = ev ? today(new Date(ev.serverTime)) : '', mine = u.days.find((d) => d.day === now), module = ev?.modules.find((m: any) => m.module === 'check_in');
  // La pantalla no se apaga mientras se trabaja en la puerta
  useEffect(() => { let lock: any; const on = () => { if (!document.hidden) (navigator as any).wakeLock?.request('screen').then((l: any) => { lock = l; }, () => {}); }; on(); document.addEventListener('visibilitychange', on); return () => { document.removeEventListener('visibilitychange', on); lock?.release?.(); }; }, []);
  const send = async (path: string, body: object) => {
    if (busy) return;
    setBusy(true); setError('');
    try { setScan(await post<Scan>(path, body, { safe: true })); } catch (e) { setError(e instanceof ApiError && e.code === OFFLINE ? 'No hay conexión. La entrada no se ha validado: reintenta cuando vuelva la señal.' : say(e)); }
    setBusy(false);
  };
  const read = (c: string) => { code.current = c; request.current = crypto.randomUUID(); send('/check-in/scan', { code: c }); };
  const confirm = () => send('/check-in/confirm', { code: code.current, requestId: request.current });
  const next = () => { setScan(null); setError(''); reload(); };
  useEffect(() => { if (!scan?.admitted) return; navigator.vibrate?.([60, 60, 60]); const t = setTimeout(next, 3500); return () => clearTimeout(t); }, [scan]);
  if (scan) return <Verdict s={scan} busy={busy} error={error} confirm={confirm} next={next} />;
  return <div className="phone">
    <header><div className="stack grow g2"><h1>Isekai Check-in</h1><span className="dim small">{u.name}{mine ? ` · ${mine.gate}` : ''}</span></div>
      <span className="row g8 small strong" role="status"><i aria-hidden="true" style={{ width: 10, height: 10, borderRadius: online ? '50%' : 0, background: online ? 'var(--ok)' : 'var(--warn)' }} />{online ? 'En línea' : 'Sin conexión'}</span><A href="/cuenta" className="btn icon" aria-label="Mi cuenta"><Icon d={ICON.user} /></A></header>
    <main>
      <div className="two" style={{ gap: 8 }}>{(ev?.days ?? []).map((d: any) => <button key={d.day} type="button" className="pick" aria-pressed={d.day === now} disabled={d.day !== now} style={{ minHeight: 48 }}>{dayName(d.day)}</button>)}</div>
      {module && module.state !== 'active' && <p className="note">{module.state === 'scheduled' ? end(`El check-in abre el ${fullDate(module.opensAt).toLowerCase()}`) : module.state === 'suspended' ? 'Administración suspendió el check-in.' : module.state === 'finished' ? 'El check-in ya cerró.' : 'El check-in todavía no tiene fechas.'}</p>}
      {module?.state === 'active' && !mine && !u.permissions.includes('checkin.read_all') && <p className="note">No estás asignado al check-in de hoy.</p>}
      <Scanner onCode={read} paused={busy} hint="Apunta al código QR del boleto" />
      <CodeBox onCode={read} busy={busy} placeholder="O escribe el código" label="Código del boleto" />
      {error && <div className="note bad stack g8" role="alert"><span>{error}</span>{code.current && <button type="button" className="btn" onClick={() => read(code.current)}>Reintentar</button>}</div>}
      <section><div className="row between" style={{ paddingBottom: 6 }}><h2 style={{ font: '700 15px var(--text)' }}>Tus últimos escaneos</h2><span className="dim small">{many(past?.admitted ?? 0, 'ingreso')} hoy</span></div>
        <div className="list">{past?.scans.filter((s: any) => !(s.action === 'scan' && s.result === 'valid')).slice(0, 8).map((s: any, i: number) => { const [t, c] = SHORT[s.result] ?? [s.result, 'dim']; return <div key={i}><span className="grow strong">{s.name ?? 'Código desconocido'}</span><span className={'small ' + c}>{t}</span><span className="dim small">{time(s.at)}</span></div>; })}</div></section>
    </main></div>;
}

function Verdict({ s, busy, error, confirm, next }: { s: Scan; busy: boolean; error: string; confirm: () => void; next: () => void }) {
  const e = s.entry, [c, t] = COLOR[s.admitted ? 'green' : s.color] ?? COLOR.gray!, head = useRef<HTMLHeadingElement>(null);
  useEffect(() => { head.current?.focus(); if (!s.canConfirm && !s.admitted) navigator.vibrate?.([200, 80, 200]); }, [s]);
  const included = e?.days.filter((d) => d.included).map((d) => dayName(d.day).toLowerCase()).join(' y ');
  const [title, why, icon] = s.admitted ? [`Adelante, ${e?.name.split(' ')[0]}`, end(`Ingreso registrado: ${dayName(s.day).toLowerCase()}, ${time(s.at!)}`), ICON.ok] : ({
    valid: ['Entrada válida', 'Compara el nombre con su documento antes de confirmar.', ICON.ok],
    already_used: ['Entrada ya utilizada', s.firstEntry ? `Ingresó hoy a las ${time(s.firstEntry.at)} por ${s.firstEntry.gate}.` : 'Ya ingresó hoy.', ICON.close],
    blocked: ['Entrada bloqueada', `${e?.statusReason ? e.statusReason + '. ' : ''}Envía a la persona al punto de atención.`, ICON.stop],
    revoked: ['Entrada revocada', 'Administración la anuló. Envía a la persona al punto de atención.', ICON.stop],
    wrong_day: ['No es para hoy', `Este boleto es auténtico, pero vale solo el ${included}.`, ICON.cal],
    unknown: ['Código no reconocido', s.hint ?? 'No pertenece a este evento. Pide el boleto original o escribe el código impreso.', ICON.ask],
  } as const)[s.result];
  return <div className="phone" style={{ background: c }}><div className="verdict" style={{ ['--c' as any]: c, ['--t' as any]: t }} aria-live="assertive">
    <Icon d={icon} size={64} w={3} /><h1 ref={head} tabIndex={-1} style={{ outline: 0 }}>{title}</h1><p style={{ fontSize: 19, lineHeight: 1.35, fontWeight: 600 }}>{why}</p>
    {e && !s.admitted && <div className="id stack g12"><div className="stack g2"><strong className="display" style={{ fontWeight: 800, fontSize: 30, lineHeight: 1.08 }}>{e.name}</strong><span className="soft" style={{ fontSize: 17 }}>{e.document}</span>{e.guardian && <span className="soft mid">Menor. Representante: {e.guardian}</span>}</div>
      <dl className="two">{[['Boleto', e.type], ['Código', e.code], ...e.days.map((d) => [dayName(d.day), !d.included ? 'No incluido' : d.checkedInAt ? 'Usado' : 'Sin usar'])].map(([k, v]) => <div key={k}><dt className="dim small">{k}</dt><dd className="strong">{v}</dd></div>)}</dl></div>}
  </div><div className="verdict-foot" style={{ ['--c' as any]: c, ['--t' as any]: t }}>{error && <p role="alert" className="note bad">{error}</p>}
    {s.canConfirm && <button type="button" className="go" disabled={busy} onClick={confirm}>{busy ? 'Registrando…' : error ? 'Reintentar' : 'Confirmar check-in'}</button>}
    <button type="button" className={'out' + (s.canConfirm ? '' : ' solid')} onClick={next}>{s.canConfirm ? 'Cancelar' : s.admitted ? 'Escanear el siguiente' : 'Escanear otro'}</button></div></div>;
}
