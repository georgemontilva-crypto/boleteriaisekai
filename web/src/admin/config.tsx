import { useEffect, useState } from 'react';
import { api, post } from '../api.ts';
import { dateTime, fromInput, toInput } from '../format.ts';
import { can, Check, Field, ICON, Icon, Loading, Problem, Select, State, Switch, toast, useAction, useData, useUser } from '../ui.tsx';
import { MODULE, Page, Panel, WINDOW } from './kit.tsx';

export function Accounts() {
  const { data, error, reload } = useData('/payment-methods'), [adding, setAdding] = useState(false);
  if (!data) return <Loading error={error} retry={reload} />;
  const START: Record<string, string[]> = { pago_movil: ['Banco', 'Cédula o RIF', 'Teléfono'], binance: ['Binance Pay ID', 'Titular'] };
  return <Page title="Cuentas de cobro" sub="Estos son los datos que ve el vendedor en el paso de pago. Todas las tiendas cobran en las mismas cuentas." actions={<button type="button" className="btn" onClick={() => setAdding(true)}>Agregar método</button>}>
    <div className="cols"><Rate now={data.bsPerUsd} done={reload} />{data.methods.map((m: any) => <Method key={m.key} m={{ ...m, account: m.account.length ? m.account : (START[m.key] ?? []).map((label) => ({ label, value: '' })) }} done={reload} />)}{adding && <Method isNew m={{ key: '', label: '', enabled: false, currency: 'USD', account: [{ label: '', value: '' }], instructions: null, surchargePct: 0, minUsd: 0, needsReference: true, needsReceipt: true }} done={() => { setAdding(false); reload(); }} />}
      <Panel title="Protección"><p className="soft mid">Cambiar una cuenta pide tu segundo factor, avisa por correo a los administradores y queda en la auditoría. Los números se guardan cifrados.</p></Panel></div></Page>;
}
function Rate({ now, done }: { now: number | null; done: () => void }) {
  const [v, set] = useState(now === null ? '' : String(now).replace('.', ',')), { busy, error, run } = useAction(), n = Number(v.replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.'));
  return <Panel title="Tasa del día" extra={now === null ? <State tone="warn">Sin tasa: no se puede cobrar en bolívares</State> : undefined}><form className="stack g12" onSubmit={(e) => { e.preventDefault(); if (now && (n > now * 1.5 || n < now / 1.5) && !confirm(`La tasa pasa de ${now} a ${n}. ¿Es correcta?`)) return; run(async () => { await post('/exchange-rates', { bsPerUsd: n }); toast('Tasa guardada'); done(); }); }}><Field label="Bolívares por dólar" inputMode="decimal" value={v} onChange={(e) => set(e.target.value)} required /><p className="soft mid">Cada venta guarda la tasa con la que se cobró. Cambiarla no afecta ventas anteriores.</p><Problem>{error}</Problem><button className="pri sm" disabled={busy || !(n > 0) || n === now}>Guardar tasa</button></form></Panel>;
}
function Method({ m, isNew, done }: { m: any; isNew?: boolean; done: () => void }) {
  const [f, set] = useState(m), { busy, error, run } = useAction(), dirty = JSON.stringify(f) !== JSON.stringify(m), acc = (i: number, x: object) => set({ ...f, account: f.account.map((a: any, j: number) => j === i ? { ...a, ...x } : a) });
  const save = (enabled: boolean) => run(async () => {
    const { key, ...b } = f, k = key || f.label.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40);
    await api('PUT', '/payment-methods/' + k, { ...b, enabled, account: f.account.filter((a: any) => a.label.trim() && a.value.trim()), instructions: f.instructions?.trim() || null, surchargePct: Number(f.surchargePct) || 0, minUsd: Number(f.minUsd) || 0 }); toast('Guardado'); done();
  });
  return <Panel title={isNew ? 'Método nuevo' : m.label} extra={!isNew && <Switch on={m.enabled} set={save} label={m.label} text={['Activo', 'Apagado']} disabled={busy} />}><form className="stack g12" onSubmit={(e) => { e.preventDefault(); save(f.enabled); }}>
    {isNew && <><Field label="Nombre" value={f.label} onChange={(e) => set({ ...f, label: e.target.value })} required maxLength={60} /><Select label="Moneda" value={f.currency} onChange={(e) => set({ ...f, currency: e.target.value })} options={[['USD', 'Dólares'], ['VES', 'Bolívares a la tasa del día']]} /></>}
    {f.account.map((a: any, i: number) => <div key={i} className="row g8" style={{ alignItems: 'flex-end' }}><div style={{ flex: 2, minWidth: 0 }}><Field label={i ? <span className="sr">Dato</span> : 'Dato'} value={a.label} onChange={(e) => acc(i, { label: e.target.value })} maxLength={60} aria-label={`Nombre del dato ${i + 1}`} /></div><div style={{ flex: 3, minWidth: 0 }}><Field label={i ? <span className="sr">Valor</span> : 'Valor'} value={a.value} onChange={(e) => acc(i, { value: e.target.value })} maxLength={160} aria-label={`Valor de ${a.label || 'dato ' + (i + 1)}`} autoComplete="off" /></div><button type="button" className="btn link" style={{ minHeight: 50, padding: 6 }} aria-label={`Quitar ${a.label || 'dato'}`} onClick={() => set({ ...f, account: f.account.filter((_: any, j: number) => j !== i) })}><Icon d={ICON.close} size={18} /></button></div>)}
    {f.account.length < 10 && (f.needsReceipt || f.account.length > 0) && <button type="button" className="btn" style={{ alignSelf: 'flex-start' }} onClick={() => set({ ...f, account: [...f.account, { label: '', value: '' }] })}>Agregar dato</button>}
    <Field label="Instrucciones para el vendedor" value={f.instructions ?? ''} onChange={(e) => set({ ...f, instructions: e.target.value || null })} maxLength={500} />
    <div className="two"><Field label="Recargo (%)" type="number" min={0} max={100} step="0.1" value={f.surchargePct} onChange={(e) => set({ ...f, surchargePct: e.target.value })} /><Field label="Compra mínima (USD)" type="number" min={0} step="0.01" value={f.minUsd} onChange={(e) => set({ ...f, minUsd: e.target.value })} /></div>
    <div><Check on={f.needsReference} set={(v) => set({ ...f, needsReference: v })}>Pedir referencia</Check><Check on={f.needsReceipt} set={(v) => set({ ...f, needsReceipt: v })}>Pedir foto del comprobante</Check></div><Problem>{error}</Problem><button className="pri sm" disabled={busy || (!dirty && !isNew)}>Guardar cambios</button></form></Panel>;
}

export function Schedule() {
  // El número en la dirección evita ver una copia guardada justo después de cambiar algo
  const u = useUser(), [v, setV] = useState(() => Date.now()), { data: ev, error } = useData('/events/current?v=' + v), reload = () => setV(Date.now()), { data: log } = useData<any[]>(can(u, 'audit.read') ? '/audit?action=schedule.changed&limit=10' : null);
  if (!ev) return <Loading error={error} retry={reload} />;
  return <Page title="Fechas y módulos" sub="Cada módulo abre y cierra solo, según la hora del servidor en Venezuela."><div className="cols" style={{ ['--min' as any]: '380px' }}>{ev.modules.map((m: any) => <Module key={m.module + m.opensAt + m.closesAt + m.state} m={m} done={reload} />)}</div>
    {!!log?.length && <Panel title="Cambios de programación"><div className="list">{log.map((a) => <div key={a.id}><span className="stack grow"><span className="strong">{MODULE[a.entityId]}{a.detail.after?.suspended ? ' suspendido' : ''}</span><span className="dim small">{a.detail.after && `${dateTime(a.detail.after.opensAt)} al ${dateTime(a.detail.after.closesAt)}`}{a.detail.before ? `. Antes: ${dateTime(a.detail.before.opens_at)} al ${dateTime(a.detail.before.closes_at)}` : ''}</span></span><span className="dim small right">{a.by}<br />{dateTime(a.at)}</span></div>)}</div></Panel>}</Page>;
}
function Module({ m, done }: { m: any; done: () => void }) {
  const [a, setA] = useState(toInput(m.opensAt)), [b, setB] = useState(toInput(m.closesAt)), { busy, error, run, setError } = useAction(), dirty = a !== toInput(m.opensAt) || b !== toInput(m.closesAt), off = m.state === 'suspended';
  useEffect(() => setError(''), [a, b]);
  const save = (suspended: boolean) => run(async () => { await api('PUT', '/schedule/' + m.module, { opensAt: fromInput(a), closesAt: fromInput(b), suspended }); toast(suspended ? 'Fechas guardadas' : 'Listo'); done(); });
  return <Panel title={MODULE[m.module]} extra={<State tone={WINDOW[m.state]![1]}>{WINDOW[m.state]![0]}</State>}><form className="stack g12" onSubmit={(e) => { e.preventDefault(); save(off); }}><Field label="Abre" type="datetime-local" value={a} onChange={(e) => setA(e.target.value)} required /><Field label="Cierra" type="datetime-local" value={b} onChange={(e) => setB(e.target.value)} required /><Problem>{error}</Problem>
    <div className="row wrap g8"><button className="pri sm" disabled={busy || !dirty || !a || !b}>Guardar fechas</button>{m.opensAt && (off ? <button type="button" className="btn" disabled={busy} onClick={() => save(false)}>Reactivar</button> : <button type="button" className="btn danger" disabled={busy} onClick={() => run(async () => { await post(`/schedule/${m.module}/suspend`); toast('Suspendido'); done(); })}>Suspender ahora</button>)}</div></form></Panel>;
}
