import { useEffect, useState } from 'react';
import { api, post } from '../api.ts';
import { bs, dateTime, dayName, usd } from '../format.ts';
import { A, copy, Field, Loading, Modal, Problem, State, toast, useAction, useData, type Tone } from '../ui.tsx';
import { Page } from './kit.tsx';

const TABS = [['pending', 'Por revisar'], ['approved', 'Aprobados'], ['rejected', 'Rechazados']] as const;
const WARN: Record<string, string> = { reference_repeated: 'Esta referencia ya aparece en otro pago', receipt_repeated: 'Esta misma foto ya se usó en otro pago' };

/** Pedidos de quienes compran por su cuenta en la web. Aprobar crea los boletos y envía los QR. */
export function Orders() {
  const [tab, setTab] = useState<string>('pending'), { data, error, reload } = useData(`/web-orders?limit=50&status=${tab}`, { every: 20_000 }), { data: s, reload: again } = useData('/web-sales'), { busy, error: failed, run } = useAction();
  const missing = s ? [s.paused && 'La pausaste tú.', s.window !== 'active' && <>La venta de boletos no está abierta: revisa <A href="/admin/fechas">Fechas y módulos</A>.</>, !s.methods && <>Falta activar una cuenta de cobro con sus datos en <A href="/admin/cobros">Cuentas de cobro</A>.</>, s.rateMissing && <>Falta la tasa del día en <A href="/admin/cobros">Cuentas de cobro</A>.</>, !s.stock && <>No hay boletos con precio disponibles: genera un lote en <A href="/admin/lotes">Generador de boletería</A>.</>].filter(Boolean) : [];
  return <Page title="Pedidos de la web" sub="Lo que compra la gente desde su teléfono. El QR sale solo cuando confirmas que el dinero llegó.">
    {s && <section className="panel"><div className="row wrap between g12"><State tone={missing.length ? 'warn' : 'ok'}>{missing.length ? 'Ahora no se puede comprar en la web' : 'Se puede comprar en la web'}</State><span className="row wrap g8"><button type="button" className="btn" onClick={() => copy(s.url, 'Enlace copiado')}>Copiar enlace de compra</button><button type="button" className="btn" disabled={busy} onClick={() => run(async () => { await api('PUT', '/web-sales', { paused: !s.paused }); toast(s.paused ? 'Venta en la web reanudada' : 'Venta en la web en pausa'); again(); })}>{s.paused ? 'Reanudar' : 'Pausar'}</button></span></div>
      {missing.length > 0 && <ul className="stack g4 mid soft">{missing.map((m, i) => <li key={i}>{m}</li>)}</ul>}</section>}
    <div className="row wrap g8" role="tablist" aria-label="Pedidos">{TABS.map(([k, t]) => <button key={k} type="button" role="tab" aria-selected={tab === k} className="btn" style={tab === k ? { borderColor: 'var(--hot)', background: 'var(--wash)' } : undefined} onClick={() => setTab(k)}>{t}{tab === k && data ? ` (${data.total})` : ''}</button>)}</div>
    <Problem>{error || failed}</Problem>
    {!data ? <Loading /> : !data.items.length ? <section className="panel"><p className="soft">{tab === 'pending' ? 'No hay pagos por revisar.' : 'Todavía no hay ninguno.'}</p></section> : <div className="cols">{(data.items as any[]).map((o) => <Order key={o.id} o={o} done={reload} />)}</div>}
    {data && data.total > data.items.length && <p className="dim mid">Se muestran los primeros {data.items.length} de {data.total}. Al resolverlos aparecen los demás.</p>}</Page>;
}

function Order({ o, done }: { o: any; done: () => void }) {
  const [big, setBig] = useState(false), [no, setNo] = useState(false), [reason, setReason] = useState(''), { busy, error, run } = useAction(), src = usePhoto(o.hasReceipt ? o.id : null);
  const state: [string, Tone] = o.status === 'pending' ? ['Por revisar', 'warn'] : o.status === 'approved' ? ['Aprobado', 'ok'] : ['Rechazado', 'bad'];
  return <section className="panel" aria-label={`Pedido ${o.opCode}`}>
    <div className="row between g12"><strong className="display" style={{ fontSize: 18 }}>{o.buyer.name}</strong><State tone={state[1]}>{state[0]}</State></div>
    <div className="row g16" style={{ alignItems: 'flex-start' }}>{o.hasReceipt && <button type="button" className="thumb big" aria-label={`Ampliar el comprobante de ${o.opCode}`} onClick={() => setBig(true)}>{src && <img src={src} alt={`Comprobante de ${o.opCode}`} />}</button>}
      <div className="stack g4 grow"><strong className="num" style={{ fontSize: 28 }}>{usd(o.totalUsd)}</strong>{o.totalBs !== null && <span className="soft">{bs(o.totalBs)}</span>}<span>{o.method}</span>{o.reference && <button type="button" className="plain mid" onClick={() => copy(o.reference, 'Referencia copiada')}>Ref. {o.reference}</button>}<span className="mid">{o.quantity > 1 ? `${o.quantity} × ` : ''}{o.type}{o.day ? `, ${dayName(o.day).toLowerCase()}` : ''}</span><span className="dim small">{o.opCode} · {dateTime(o.createdAt)}</span></div></div>
    {o.warnings.map((w: string) => <p key={w} className="note">{WARN[w] ?? w}. Compruébalo antes de aprobar.</p>)}{o.reason && <p className="note">Motivo: {o.reason}</p>}
    <details><summary className="mid" style={{ minHeight: 44, display: 'flex', alignItems: 'center', cursor: 'pointer' }}>Datos y asistentes ({o.attendees.length})</summary><div className="stack g12 mid"><span className="stack g2"><span className="dim small">Comprador</span><a href={'mailto:' + o.buyer.email} style={{ overflowWrap: 'anywhere' }}>{o.buyer.email}</a><a href={'tel:' + o.buyer.phone.replace(/[^\d+]/g, '')}>{o.buyer.phone}</a></span>{o.attendees.map((a: any, i: number) => <span key={i} className="stack g2"><strong>{a.name}</strong><span className="soft">{a.document}{a.guardian ? `, repr. ${a.guardian}` : ''}</span></span>)}</div></details>
    <Problem>{error}</Problem>
    {o.status === 'pending' ? <div className="row wrap g8"><button type="button" className="pri sm" disabled={busy} onClick={() => run(async () => { await post(`/web-orders/${o.id}/approve`); toast('Pago confirmado: los boletos van a su correo'); done(); })}>{busy ? 'Un momento…' : 'El pago llegó'}</button><button type="button" className="btn danger" disabled={busy} onClick={() => setNo(true)}>No llegó</button></div> : <span className="dim small">{o.by}, {dateTime(o.decidedAt)}</span>}
    {big && <Modal title={o.opCode} close={() => setBig(false)}><p className="soft mid">{usd(o.totalUsd)}{o.totalBs !== null ? `, ${bs(o.totalBs)}` : ''}{o.reference ? `. Referencia ${o.reference}` : ''}</p>{src && <img src={src} alt={`Comprobante de ${o.opCode}`} style={{ display: 'block', margin: '0 auto', maxHeight: '68dvh', borderRadius: 10 }} />}</Modal>}
    {no && <Modal title="El pago no llegó" close={() => setNo(false)}><form className="stack g16" onSubmit={(e) => { e.preventDefault(); run(async () => { await post(`/web-orders/${o.id}/reject`, { reason: reason.trim() }); toast('Pedido rechazado: le avisamos por correo'); setNo(false); done(); }); }}><p className="soft">Los boletos vuelven a estar disponibles y {o.buyer.name} recibe un correo con este motivo. No se puede deshacer.</p><Field label="Motivo que verá la persona" value={reason} onChange={(e) => setReason(e.target.value)} minLength={5} maxLength={300} required placeholder="El monto no coincide con el total" /><Problem>{error}</Problem><button className="btn danger" disabled={busy || reason.trim().length < 5}>Rechazar pedido</button></form></Modal>}
  </section>;
}
/** La foto se pide con la sesión: no existe una dirección pública */
function usePhoto(id: string | null) {
  const [src, set] = useState('');
  useEffect(() => { if (!id) return; let url = '', off = false; api<Blob>('GET', `/web-orders/${id}/receipt`, undefined, { blob: true }).then((b) => { if (off) return; url = URL.createObjectURL(b); set(url); }, () => {}); return () => { off = true; if (url) URL.revokeObjectURL(url); }; }, [id]);
  return src;
}
