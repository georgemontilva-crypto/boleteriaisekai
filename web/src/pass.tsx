import { useEffect, useState } from 'react';
import { ApiError, download, get, OFFLINE, say } from './api.ts';
import { count, dateTime, dayName, setTimezone, time } from './format.ts';
import { keep } from './offline.ts';
import { Loading, Logo, Modal, Problem, Qr, Ticket, toast, useAction, useMe, type Design } from './ui.tsx';

interface Entry { id: string; code: string; name: string; type: string; status: string; date: string; qr?: string; design: Design; days: { day: string; checkedInAt: string | null }[] }
interface Pass { event: { name: string }; name: string; code: string; levelPassQr: string; rank: string; xp: number; next: { rank: string; missing: number; percent: number } | null; ranks: { key: string; minXp: number }[]; entries: Entry[]; missions: any[]; history: any[]; raffle: { eligible: boolean; missingXp: number } }
const KEEP = 'iw-pase';
export const forgetPass = () => localStorage.removeItem(KEEP);

export function PassScreen() {
  const me = useMe(), [tab, setTab] = useState<'pase' | 'misiones' | 'boleto'>(() => (sessionStorage.getItem('iw-tab') as any) ?? 'boleto'), [big, setBig] = useState(false);
  // El último pase queda en este teléfono: en la fila del evento la señal puede fallar y el QR debe abrir igual
  const [s, set] = useState<{ p: Pass; at: number; stale?: boolean } | null>(() => { try { return { ...JSON.parse(localStorage.getItem(KEEP) ?? ''), stale: true }; } catch { return null; } }), [error, setError] = useState('');
  const load = () => get<Pass>('/participant/me').then((p) => { const x = { p, at: Date.now() }; set(x); setError(''); keep(p.entries.map((e) => e.design.artUrl)).catch(() => {}); try { localStorage.setItem(KEEP, JSON.stringify(x)); } catch { /* sin espacio */ } }, (e) => { setError(say(e)); if (!(e instanceof ApiError && e.code === OFFLINE)) set(null); else set((o) => o && { ...o, stale: true }); });
  useEffect(() => { setTimezone('America/Caracas'); load(); const f = () => { if (!document.hidden) load(); }, i = setInterval(f, 40_000 + Math.random() * 20_000); document.addEventListener('visibilitychange', f); return () => { clearInterval(i); document.removeEventListener('visibilitychange', f); }; }, []);
  if (!s) return <Loading error={error} retry={load} />;
  const { p } = s, tabs = [['boleto', 'Mi boleto'], ['pase', 'Level Pass'], ['misiones', 'Misiones']] as const;
  return <div className="phone">
    {s.stale && error && <div className="offline" role="status">Sin conexión. Datos de las {time(new Date(s.at).toISOString())}</div>}
    <header><div className="stack grow g2"><h1>{tabs.find((t) => t[0] === tab)![1]}</h1><span className="dim small">{p.name} · {p.code}</span></div><button type="button" className="btn link small" onClick={me.logout}>Salir</button><Logo /></header>
    <main role="tabpanel">{tab === 'pase' ? <Rank p={p} open={() => setBig(true)} /> : tab === 'misiones' ? <Missions p={p} /> : <Tickets p={p} />}</main>
    <nav className="tabs" role="tablist" aria-label="Secciones">{tabs.map(([k, t]) => <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => { setTab(k); sessionStorage.setItem('iw-tab', k); scrollTo(0, 0); }}>{t}</button>)}</nav>
    {big && <Modal title="Tu código Level Pass" close={() => setBig(false)}><Qr value={p.levelPassQr} label="Código Level Pass" /><p className="soft right" style={{ textAlign: 'center' }}>{p.code}</p></Modal>}
  </div>;
}
const Corners = ({ children }: { children: React.ReactNode }) => <section className="stack g12" aria-label="Tu rango" style={{ position: 'relative', padding: 22, background: '#15101a' }}>{(['top left', 'top right', 'bottom left', 'bottom right'] as const).map((k) => { const [v, h] = k.split(' '); return <i key={k} aria-hidden="true" style={{ position: 'absolute', [v!]: 0, [h!]: 0, width: 22, height: 22, [v === 'top' ? 'borderTop' : 'borderBottom']: '2px solid var(--hot)', [h === 'left' ? 'borderLeft' : 'borderRight']: '2px solid var(--hot)' }} />; })}{children}</section>;
function Rank({ p, open }: { p: Pass; open: () => void }) {
  const at = p.ranks.findIndex((r) => r.key === p.rank);
  return <>
    <Corners><div className="row between g12"><span className="stack g8"><span className="soft">Rango actual</span><span className="num" style={{ fontSize: 44 }}>{count(p.xp)} XP</span></span><span className="num" style={{ fontSize: 'clamp(110px, 36vw, 148px)', fontWeight: 900, fontStretch: '125%', lineHeight: .8, color: 'var(--hot)' }}>{p.rank}</span></div>
      {p.next ? <div className="stack g8"><div className="meter" role="img" aria-label={`${p.next.percent} % hacia el rango ${p.next.rank}`} style={{ height: 14 }}><span style={{ width: p.next.percent + '%' }} /></div><div className="row between mid"><span>Faltan {count(p.next.missing)} XP para el rango {p.next.rank}</span><strong>{p.next.percent} %</strong></div></div> : <p>Llegaste al rango más alto.</p>}</Corners>
    <section aria-label="Escalera de rangos" style={{ display: 'grid', gridTemplateColumns: `repeat(${p.ranks.length}, minmax(0, 1fr))`, gap: 6 }}>{p.ranks.map((r, i) => <div key={r.key} className="stack g4" aria-current={i === at || undefined} style={{ alignItems: 'center', padding: '10px 0 8px', background: 'var(--panel)', borderBottom: `4px solid ${i <= at ? '#e5007d' : '#3a3841'}` }}><span className="num" style={{ fontSize: 24, color: i === at ? 'var(--link)' : i < at ? 'var(--ink)' : '#a29dab' }}>{r.key}</span><span className="dim" style={{ fontSize: 13 }}>{r.minXp}</span></div>)}</section>
    <button type="button" className="card row g16" style={{ border: 0, textAlign: 'left', color: 'inherit' }} onClick={open} aria-label="Ampliar tu código Level Pass"><span style={{ width: 100, flex: 'none', borderRadius: 6, overflow: 'hidden' }}><Qr value={p.levelPassQr} label="Código Level Pass" /></span><span className="stack g4"><strong style={{ fontSize: 17 }}>Tu código Level Pass</strong><span className="soft mid">Muéstralo para sumar XP. No sirve para entrar al evento. Tócalo para ampliarlo.</span></span></button>
    <section className="stack g4" style={{ padding: '14px 16px', borderRadius: 16, border: '1px solid #3a3841' }}><strong>{p.raffle.eligible ? 'Sorteo final: ya participas' : 'Sorteo final: aún no participas'}</strong><span className="soft mid">{p.raffle.eligible ? 'El ganador se anuncia al cierre del evento.' : `Llega al rango ${p.ranks.at(-1)!.key}. Te faltan ${count(p.raffle.missingXp)} XP.`}</span></section></>;
}
function Missions({ p }: { p: Pass }) {
  const open = p.missions.filter((m) => !m.completed), now = Date.now();
  return <><h2>Disponibles</h2><div className="stack g12">{open.map((m) => <article key={m.id} className="card row g12"><div className="stack grow g4"><strong style={{ fontSize: 17, lineHeight: 1.25 }}>{m.name}</strong>{m.description && <span className="soft mid">{m.description}</span>}<span className="dim small">{[m.shops.length > 3 ? `${m.shops.length} tiendas` : m.shops.join(', '), m.opensAt && Date.parse(m.opensAt) > now ? `desde el ${dateTime(m.opensAt)}` : m.closesAt ? `hasta el ${dateTime(m.closesAt)}` : ''].filter(Boolean).join(' · ')}</span></div><span className="num" style={{ fontSize: 24, color: 'var(--link)' }}>+{m.xp}</span></article>)}{!open.length && <p className="soft">{p.missions.length ? 'Completaste todas las misiones disponibles.' : 'Las misiones aparecerán aquí cuando se publiquen.'}</p>}</div>
    <h2>Tu historial</h2><div className="list">{p.history.map((h, i) => <div key={i}><span className="stack grow"><span className="strong">{h.mission ?? 'Corrección de administración'}</span><span className="dim small">{[h.shop, dateTime(h.at)].filter(Boolean).join(' · ')}</span></span><span className="num" style={{ fontSize: 19 }}>{h.xp > 0 ? '+' : ''}{h.xp}</span></div>)}{!p.history.length && <p className="soft mid">Aún no has sumado XP. Primero ingresa al evento y luego visita un stand.</p>}</div></>;
}
function Tickets({ p }: { p: Pass }) {
  const [i, setI] = useState(0), e = p.entries[Math.min(i, p.entries.length - 1)], { busy, error, run } = useAction();
  if (!e) return <p className="soft">No tienes boletos activos en esta cuenta.</p>;
  return <>{p.entries.length > 1 && <div className="two">{p.entries.map((x, j) => <button key={x.id} type="button" className="pick" aria-pressed={x === e} onClick={() => setI(j)}>Boleto {j + 1}<br /><span className="dim small">{x.type}</span></button>)}</div>}
    {e.qr ? <Ticket design={e.design} qr={e.qr} name={e.name} type={e.type} code={e.code} date={e.date} /> : <p className="note">Este boleto está bloqueado. Escribe a Isekai World para resolverlo.</p>}
    <dl className="two card">{e.days.map((d) => <div key={d.day}><dt className="dim small">{dayName(d.day)}</dt><dd className="strong">{d.checkedInAt ? `Ingresaste, ${time(d.checkedInAt)}` : 'Sin usar'}</dd></div>)}</dl>
    <p className="soft mid">Este es tu código de acceso. No lo compartas ni lo publiques: quien llegue primero con él podría entrar.</p>
    <Problem>{error}</Problem>{e.qr && <button type="button" className="btn block" style={{ minHeight: 52 }} disabled={busy} onClick={() => run(async () => { await download(`/participant/entries/${e.id}/ticket.pdf`, `boleto-${e.code}.pdf`); toast('PDF descargado'); })}>{busy ? 'Preparando…' : 'Descargar PDF'}</button>}</>;
}
