import { useState } from 'react';
import { api, ApiError, OFFLINE, post } from './api.ts';
import { count, dateTime, many, ROLE, usd } from './format.ts';
import { CodeBox, Scanner } from './scanner.tsx';
import { A, Field, go, ICON, Icon, Logo, Modal, Problem, toast, useAction, useData, useUser } from './ui.tsx';

export function ShopHome() {
  const u = useUser(), [id, setId] = useState(() => { const k = localStorage.getItem('iw-tienda'); return u.shops.some((s) => s.id === k) ? k! : u.shops[0]?.id; }), shop = u.shops.find((s) => s.id === id), [proposing, setProposing] = useState(false);
  const sells = !!shop?.canSell, sum = useData(sells ? '/sales/summary?shopId=' + id : null), sales = useData(sells ? `/sales?limit=8&shopId=${id}` : null), missions = useData(shop ? '/missions' : null), xp = useData(shop ? '/experience' : null), s = sum.data;
  if (!shop) return <div className="phone"><header><h1 className="grow">Sin tienda</h1><Logo /></header><main><p className="soft">Tu cuenta no está asociada a ninguna tienda. Avisa a administración.</p><A href="/cuenta" className="btn">Mi cuenta</A></main></div>;
  const mine = missions.data?.filter((m: any) => m.shops.includes(shop.name)) ?? [];
  return <div className="phone">
    <header><div className="stack grow g2"><h1>{shop.name}</h1><span className="dim small">{ROLE[shop.category]} · {u.name}</span></div><A href="/cuenta" className="btn icon" aria-label="Mi cuenta"><Icon d={ICON.user} /></A></header>
    <main>
      {u.shops.length > 1 && <label className="field"><span className="sr">Tienda</span><select className="input" value={id} onChange={(e) => { setId(e.target.value); localStorage.setItem('iw-tienda', e.target.value); }}>{u.shops.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>}
      {sells && <A href={'/vender?tienda=' + id} className="pri" style={{ minHeight: 72, fontSize: 22 }}>Nueva venta</A>}
      {shop.canGrantXp && <A href={'/otorgar?tienda=' + id} className="pick row display" style={{ minHeight: sells ? 56 : 72, justifyContent: 'center', borderColor: 'var(--hot)', background: 'var(--wash)', fontSize: 19, fontWeight: 700, textDecoration: 'none' }}>Escanear y otorgar XP</A>}
      {!sells && !shop.canGrantXp && <p className="note">Tu tienda todavía no tiene funciones activas.</p>}
      {s && <section className="card stack g12" style={{ padding: 18 }}><div className="row between" style={{ alignItems: 'flex-end' }}><span className="stack g4"><span className="num" style={{ fontSize: 40 }}>{s.remaining === null ? s.sold : s.remaining}</span><span className="soft mid">{s.remaining === null ? 'boletos vendidos' : 'boletos por vender'}</span></span><span className="stack g4 right"><span className="num" style={{ fontSize: 26 }}>{usd(s.commissionUsd)}</span><span className="soft mid">de comisión</span></span></div>
        {s.quota !== null && <><div className="meter" role="img" aria-label={`${s.sold} de ${s.quota} vendidos`}><span style={{ width: Math.min(100, s.sold / Math.max(1, s.quota) * 100) + '%', background: '#e5007d' }} /></div><span className="dim small">{s.sold} vendidos de tu cupo de {s.quota}</span></>}</section>}
      <Problem>{sum.error ?? missions.error}</Problem>
      {shop.canGrantXp && <section><div className="row between" style={{ paddingBottom: 6 }}><h2>Tus misiones</h2><button type="button" className="btn link" onClick={() => setProposing(true)}>Proponer</button></div>
        <div className="list">{mine.map((m: any) => <div key={m.id}><span className="stack grow"><strong>{m.name}</strong><span className="dim small">{m.status === 'proposed' ? 'Esperando aprobación' : m.status === 'rejected' ? 'No aprobada' : m.status === 'inactive' ? 'Inactiva' : `Cumplida ${many(m.completions, 'vez', 'veces')}${m.closesAt ? `, hasta el ${dateTime(m.closesAt)}` : ''}`}</span></span>{m.xp !== null && <span className="num" style={{ fontSize: 20 }}>+{m.xp}</span>}</div>)}{missions.data && !mine.length && <p className="soft mid">Todavía no tienes misiones. Propón la primera y administración define su XP.</p>}</div></section>}
      {sells && <section><h2>Últimas ventas</h2><div className="list" style={{ paddingTop: 8 }}>{sales.data?.items.map((x: any) => <div key={x.id}><span className="stack grow"><span className="strong">{x.attendees.join(', ')}</span><span className="dim small">{x.type} · {usd(x.amountUsd)}{x.status === 'voided' ? ' · Anulada' : x.paymentStatus === 'rejected' ? ' · Pago rechazado' : ''}</span></span><span className="dim small">{dateTime(x.createdAt)}</span></div>)}{sales.data && !sales.data.items.length && <p className="soft mid">Aquí aparecerán tus ventas.</p>}</div></section>}
      {shop.canGrantXp && !!xp.data?.items.length && <section><div className="row between" style={{ alignItems: 'baseline' }}><h2>Últimos participantes</h2><span className="dim small">{count(xp.data.totals.xp)} XP, {many(xp.data.totals.participants, 'persona')}</span></div><div className="list" style={{ paddingTop: 8 }}>{xp.data.items.slice(0, 8).map((x: any) => <div key={x.id}><span className="stack grow"><span className="strong">{x.participant}</span><span className="dim small">{x.mission ?? 'Corrección'}</span></span><span className="num" style={{ fontSize: 18 }}>{x.xp > 0 ? '+' : ''}{x.xp}</span></div>)}</div></section>}
    </main>
    {proposing && <Propose shopId={shop.id} close={(ok) => { setProposing(false); if (ok) missions.reload(); }} />}
  </div>;
}
function Propose({ shopId, close }: { shopId: string; close: (ok?: boolean) => void }) {
  const [f, set] = useState({ name: '', description: '', conditions: '' }), { busy, error, run } = useAction();
  return <Modal title="Proponer una misión" close={() => close()}><form className="stack g16" onSubmit={(e) => { e.preventDefault(); run(async () => { await post('/missions/propose', { shopId, name: f.name, description: f.description, conditions: f.conditions }); toast('Propuesta enviada'); close(true); }); }}>
    <Field label="Qué debe hacer el participante" value={f.name} onChange={(e) => set({ ...f, name: e.target.value })} maxLength={120} required /><Field label="Detalles" value={f.description} onChange={(e) => set({ ...f, description: e.target.value })} maxLength={1000} /><Field label="Condiciones" value={f.conditions} onChange={(e) => set({ ...f, conditions: e.target.value })} maxLength={500} hint="Por ejemplo: una vez por persona, hasta las 6:00 p. m." />
    <p className="dim mid">Administración la revisa y define cuánta XP da.</p><Problem>{error}</Problem><button className="pri sm" disabled={busy}>Enviar propuesta</button></form></Modal>;
}

export function Award() {
  const u = useUser(), [shopId, setShop] = useState(() => new URLSearchParams(location.search).get('tienda') ?? (u.shops.filter((s) => s.canGrantXp).length === 1 ? u.shops.find((s) => s.canGrantXp)!.id : '')), shop = u.shops.find((s) => s.id === shopId);
  const [code, setCode] = useState(''), [who, setWho] = useState<any>(null), [pick, setPick] = useState<string>(''), [request, setRequest] = useState(''), [done, setDone] = useState<any>(null), { busy, error, run, setError } = useAction();
  if (!shopId) return <div className="phone"><header><h1 className="grow">¿Con qué tienda?</h1><Logo /></header><main>{u.shops.filter((s) => s.canGrantXp).map((s) => <button key={s.id} className="pick" onClick={() => setShop(s.id)}>{s.name}</button>)}</main></div>;
  const reset = () => { setWho(null); setDone(null); setPick(''); setError(''); setCode(''); };
  const read = (c: string) => run(async () => { setCode(c); const x = await post('/level-pass/lookup', { code: c, shopId }, { safe: true }), open = x.missions.filter((m: any) => !m.completed); setWho(x); setPick(open.length === 1 ? open[0].id : ''); setRequest(crypto.randomUUID()); });
  const mission = who?.missions.find((m: any) => m.id === pick);
  const award = () => run(async () => {
    try { setDone(await api('POST', '/experience/award', { code, shopId, missionId: pick, requestId: request }, { safe: true })); }
    catch (e) { if (e instanceof ApiError && e.code === OFFLINE) throw new ApiError(0, OFFLINE, 'Se cortó la conexión. Reintenta: la XP no se sumará dos veces.'); throw e; }
  });
  return <div className="phone">
    <header><button type="button" className="back" aria-label="Volver" onClick={() => who && !done ? reset() : go('/tienda')}><Icon d={ICON.back} /></button><div className="stack grow g2"><h1>{done ? 'Misión registrada' : 'Otorgar XP'}</h1><span className="dim small">{shop?.name}</span></div><Logo /></header>
    <main>
      {!who && <><Scanner onCode={read} paused={busy} hint="Apunta al código Level Pass" /><CodeBox onCode={read} busy={busy} placeholder="LP- y el código" label="Código Level Pass" /><p className="soft mid">Pide al participante su código Level Pass. El QR del boleto no suma XP.</p></>}
      {who && !done && <>
        <section className="card row g16" style={{ padding: 18 }}><span className="num" style={{ fontSize: 54, color: 'var(--link)' }}>{who.participant.rank}</span><div className="stack g2"><strong style={{ fontSize: 20 }}>{who.participant.name}</strong><span className="soft mid">{count(who.participant.xp)} XP · {who.participant.code}</span>{who.eligible && <span className="good mid">Ya ingresó al evento</span>}</div></section>
        {who.why && <p className="note">{who.why}. No se le puede sumar XP.</p>}
        <h2 style={{ paddingTop: 6 }}>¿Qué misión cumplió?</h2>
        {who.missions.map((m: any) => <button key={m.id} type="button" className="pick row g12" style={{ minHeight: 80, padding: '14px 16px', textAlign: 'left' }} disabled={m.completed || !who.eligible} aria-pressed={pick === m.id} onClick={() => { setPick(m.id); setRequest(crypto.randomUUID()); setError(''); }}><span className="stack grow g2"><strong style={{ fontSize: 17 }}>{m.name}</strong><span className="dim small" style={{ fontWeight: 400 }}>{m.completed ? 'Ya la completó' : m.conditions || (m.maxPerPerson === 1 ? 'Una vez por persona' : `Hasta ${m.maxPerPerson} veces por persona`)}</span></span><span className="num" style={{ fontSize: 26 }}>+{m.xp}</span></button>)}
        {!who.missions.length && <p className="soft">Tu tienda no tiene misiones activas en este momento.</p>}
        <p className="dim mid">La XP de cada misión la define administración.</p></>}
      {done && <section className="stack g16" role="status" style={{ flex: 1, justifyContent: 'center', alignItems: 'center', textAlign: 'center' }}><span className="num" style={{ fontSize: 68 }}>+{done.awarded} XP</span>
        {done.rankUp ? <div className="row g20"><span className="num" style={{ fontSize: 88, fontStretch: '125%', color: 'var(--edge)' }}>{done.participant.previousRank}</span><Icon d="M3 12h18M14 5l7 7-7 7" size={40} /><span className="num" style={{ fontSize: 124, fontStretch: '125%', color: 'var(--hot)' }}>{done.participant.rank}</span></div> : <span className="num" style={{ fontSize: 110, fontStretch: '125%', color: 'var(--hot)' }}>{done.participant.rank}</span>}
        <p style={{ fontSize: 19, maxWidth: 300 }}>{done.participant.name} {done.rankUp ? 'subió de rango. Ahora' : ''} tiene {count(done.participant.xp)} XP.{done.participant.next ? ` Le faltan ${count(done.participant.next.missing)} para el rango ${done.participant.next.rank}.` : ''}</p></section>}
      <Problem>{error}</Problem>
    </main>
    {who && <footer><button type="button" className="pri block" disabled={busy || (!done && !mission)} onClick={done ? reset : award}>{done ? 'Escanear otro participante' : busy ? 'Registrando…' : mission ? `Confirmar ${mission.xp} XP` : 'Elige una misión'}</button></footer>}
  </div>;
}
