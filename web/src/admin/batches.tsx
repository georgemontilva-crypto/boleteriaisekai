import { useState } from 'react';
import { api, download, post } from '../api.ts';
import { count, fromInput, toInput, usd } from '../format.ts';
import { Check, Field, Loading, Modal, Problem, Select, State, Table, toast, useAction, useData } from '../ui.tsx';
import { Page, Panel } from './kit.tsx';

export function Batches() {
  const types = useData<any[]>('/tickets/types'), batches = useData<any[]>('/tickets/batches'), [edit, setEdit] = useState<any>(null), [off, setOff] = useState<any>(null), { error, run } = useAction();
  const reload = () => { types.reload(); batches.reload(); };
  if (!types.data || !batches.data) return <Loading error={types.error ?? batches.error} retry={reload} />;
  return <Page title="Generador de boletería" sub="Crea lotes, controla cuántos quedan y desactiva los que no se vendieron.">
    <div className="side flip"><NewBatch types={types.data} done={reload} />
      <div className="stack g20"><Panel title="Lotes"><Problem>{error}</Problem><Table rows={batches.data} id={(b) => b.id} empty="Todavía no hay lotes. Genera el primero para poder vender." cols={[{ h: 'Lote', cell: (b) => <span className="stack g2">{b.name}{b.name !== b.type && <span className="dim small" style={{ fontWeight: 400 }}>{b.type}</span>}</span> }, { h: 'Generados', num: true, cell: (b) => count(b.generated) }, { h: 'Vendidos', num: true, cell: (b) => count(b.sold) }, { h: 'Apartados', num: true, cell: (b) => count(b.held) }, { h: 'Disponibles', num: true, cell: (b) => count(b.available) }, { h: 'Desactivados', num: true, cell: (b) => count(b.disabled + b.voided) }, { h: 'Ingresos', num: true, cell: (b) => count(b.used) },
        { h: '', cell: (b) => <span className="row wrap g8" style={{ justifyContent: 'flex-end' }}><button type="button" className="btn" aria-label={`Descargar ${b.name}`} onClick={() => run(() => download(`/tickets/batches/${b.id}/codes.csv`, 'lote.csv'))}>Descargar</button><button type="button" className="btn" disabled={!b.available} aria-label={`Desactivar ${b.name}`} onClick={() => setOff(b)}>Desactivar</button></span> }]} /></Panel>
        <Panel title="Tipos y precios" extra={<button type="button" className="btn" onClick={() => setEdit({})}>Nuevo tipo</button>}><Table rows={types.data} id={(t) => t.id} cols={[{ h: 'Tipo', cell: (t) => t.name }, { h: 'Precio', num: true, cell: (t) => t.priceUsd === null ? 'Sin definir' : usd(t.priceUsd) }, { h: 'Entradas', num: true, cell: (t) => t.entries }, { h: 'Acceso', cell: (t) => t.accessMode === 'single_day' ? 'Un día, elegido al vender' : 'Todos los días' }, { h: 'Cupo', num: true, cell: (t) => t.quota ? count(t.quota) : 'Sin límite' },
          { h: 'Venta', cell: (t) => !t.active ? <State tone="done">Oculto</State> : t.priceUsd === null ? <State tone="warn">Falta el precio</State> : !t.available ? <State tone="warn">Sin boletos</State> : <State tone="ok">Disponible</State> }, { h: '', cell: (t) => <button type="button" className="btn" aria-label={`Editar ${t.name}`} onClick={() => setEdit(t)}>Editar</button> }]} /></Panel></div></div>
    {edit && <TypeForm t={edit} types={types.data} close={(ok) => { setEdit(null); if (ok) reload(); }} />}{off && <Disable b={off} close={(ok) => { setOff(null); if (ok) reload(); }} />}</Page>;
}
function NewBatch({ types, done }: { types: any[]; done: () => void }) {
  const [f, set] = useState({ name: '', type: types[1]?.id ?? types[0]?.id ?? '', quantity: '100', from: '', to: '' }), { busy, error, run } = useAction(), n = Number(f.quantity), t = types.find((x) => x.id === f.type), left = t?.quota ? t.quota - t.available - t.sold - t.held : null;
  return <Panel title="Nuevo lote"><form className="stack g16" onSubmit={(e) => { e.preventDefault(); run(async () => { await post('/tickets/batches', { ticketTypeId: f.type, name: f.name.trim() || t.name, quantity: n, ...(f.from ? { validFrom: fromInput(f.from) } : {}), ...(f.to ? { validTo: fromInput(f.to) } : {}) }); toast(`${count(n)} boletos generados`); set({ ...f, name: '' }); done(); }); }}>
    <Select label="Tipo de boleto" value={f.type} onChange={(e) => set({ ...f, type: e.target.value })} options={types.map((x) => [x.id, x.name])} /><Field label="Nombre del lote" value={f.name} onChange={(e) => set({ ...f, name: e.target.value })} placeholder={t?.name} maxLength={120} />
    <Field label="Cantidad" type="number" min={1} max={20000} value={f.quantity} onChange={(e) => set({ ...f, quantity: e.target.value })} required hint={left !== null ? `El cupo de este tipo permite ${count(left)} más` : undefined} />
    <Field label="Se puede vender desde" type="datetime-local" value={f.from} onChange={(e) => set({ ...f, from: e.target.value })} hint="Opcional. Hora de Venezuela." /><Field label="Se puede vender hasta" type="datetime-local" value={f.to} onChange={(e) => set({ ...f, to: e.target.value })} hint="Opcional" />
    <Problem>{error}</Problem><button className="pri" disabled={busy || !(n > 0)}>{busy ? 'Generando…' : `Generar ${count(n || 0)} boletos`}</button><p className="dim small">El QR de cada boleto se crea al venderlo. Un lote descargado no sirve para entrar.</p></form></Panel>;
}
function Disable({ b, close }: { b: any; close: (ok?: boolean) => void }) {
  const [q, set] = useState(String(b.available)), { busy, error, run } = useAction();
  return <Modal title="Desactivar boletos sin vender" close={() => close()}><form className="stack g16" onSubmit={(e) => { e.preventDefault(); run(async () => { const r = await post(`/tickets/batches/${b.id}/disable`, { quantity: Number(q) }); toast(`${count(r.disabled)} boletos desactivados`); close(true); }); }}><p>«{b.name}» tiene {count(b.available)} sin vender. Los que desactives no se pueden recuperar; puedes generar otros.</p><Field label="Cuántos desactivar" type="number" min={1} max={b.available} value={q} onChange={(e) => set(e.target.value)} required /><Problem>{error}</Problem><button className="btn danger" disabled={busy}>Desactivar {count(Number(q) || 0)}</button></form></Modal>;
}
function TypeForm({ t, types, close }: { t: any; types: any[]; close: (ok?: boolean) => void }) {
  const isNew = !t.id, [f, set] = useState({ name: t.name ?? '', price: t.priceUsd ?? '', quota: t.quota ?? '', perks: t.perks ?? '', from: toInput(t.saleFrom ?? null), to: toInput(t.saleTo ?? null), raffle: t.raffleEligible ?? false, active: t.active ?? true, mode: 'all_days', pack: '', each: '2' }), { busy, error, run } = useAction();
  const on = (k: string) => ({ value: (f as any)[k], onChange: (e: any) => set({ ...f, [k]: e.target.value }) }), simple = types.filter((x) => x.entries === 1 && x.accessMode === f.mode);
  const save = () => run(async () => {
    const body = { name: f.name.trim(), priceUsd: f.price === '' ? null : Number(String(f.price).replace(',', '.')), quota: f.quota === '' ? null : Number(f.quota), perks: f.perks.trim() || null, saleFrom: fromInput(f.from), saleTo: fromInput(f.to), raffleEligible: f.raffle, active: f.active };
    if (isNew) await post('/tickets/types', { ...body, key: f.name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40), accessMode: f.mode, components: f.pack ? [{ ticketTypeId: f.pack, quantity: Number(f.each) }] : [], sort: types.length + 1 });
    else await api('PATCH', '/tickets/types/' + t.id, body);
    toast('Guardado'); close(true);
  });
  return <Modal title={isNew ? 'Nuevo tipo de boleto' : t.name} close={() => close()}><form className="stack g16" onSubmit={(e) => { e.preventDefault(); save(); }}>
    <Field label="Nombre" {...on('name')} maxLength={120} required />{isNew && <><Select label="Acceso" {...on('mode')} options={[['all_days', 'Todos los días del evento'], ['single_day', 'Un solo día, elegido al vender']]} /><div className="two"><Select label="Es un paquete de" {...on('pack')} options={[['', 'No es un paquete'], ...simple.map((x): [string, string] => [x.id, x.name])]} />{f.pack && <Field label="Entradas que incluye" type="number" min={1} max={10} {...on('each')} />}</div></>}
    <div className="two"><Field label="Precio en USD" inputMode="decimal" {...on('price')} hint="Vacío: no se vende" /><Field label="Cupo total" type="number" min={1} {...on('quota')} hint="Vacío: sin límite" /></div><Field label="Qué incluye" {...on('perks')} maxLength={1000} hint="Se muestra al vendedor" />
    <div className="two"><Field label="Venta desde" type="datetime-local" {...on('from')} /><Field label="Venta hasta" type="datetime-local" {...on('to')} /></div>
    <div><Check on={f.raffle} set={(v) => set({ ...f, raffle: v })}>Participa en el sorteo final sin llegar al rango S</Check><Check on={f.active} set={(v) => set({ ...f, active: v })}>Visible para los vendedores</Check></div>
    {!isNew && <p className="dim small">Cambiar el precio no afecta las ventas ya hechas.</p>}<Problem>{error}</Problem><button className="pri sm" disabled={busy}>Guardar</button></form></Modal>;
}
