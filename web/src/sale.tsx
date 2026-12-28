import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api, ApiError, OFFLINE, save, say } from './api.ts';
import { DocumentInput } from './access.tsx';
import { bs, dayName, usd } from './format.ts';
import { A, can, copy, Field, go, ICON, Icon, Loading, Logo, Problem, Qr, toast, useAction, useData, useUser, type Design } from './ui.tsx';

export interface Person { firstName: string; lastName: string; type: string; number: string; phone: string; email: string; guardianName: string }
export interface Type { id: string; name: string; priceUsd: number | null; needsDay: boolean; entries: number; perks: string | null; unavailable: string | null; payments: { method: string; usd: number; bs: number | null; allowed: boolean }[] }
export interface Method { key: string; label: string; currency: string; needsReference: boolean; needsReceipt: boolean; minUsd: number; surchargePct: number; instructions: string | null; account: { label: string; value: string }[] }
export interface Options { shop: { id: string; name: string; remaining: number | null }; days: { day: string }[]; bsPerUsd: number | null; types: Type[]; methods: Method[] }
interface Sold { id: string; opCode: string; type: string; buyer: { name: string }; payment: { amountUsd: number }; entries: { id: string; code: string; type: string; date: string; qr?: string; design: Design; attendee: { name: string; document: string } }[] }
export interface Draft { step: number; typeId: string; day: string; buyer: Person; forBuyer: boolean | null; people: Person[]; method: string; reference: string; receiptId: string; thumb: string; sent: { key: string; body: string } | null }

const nobody = (): Person => ({ firstName: '', lastName: '', type: 'V', number: '', phone: '', email: '', guardianName: '' });
const fresh = (): Draft => ({ step: 0, typeId: '', day: '', buyer: nobody(), forBuyer: null, people: [], method: '', reference: '', receiptId: '', thumb: '', sent: null });
const DRAFT = 'iw-venta';
const TITLES = ['Nueva venta', 'Comprador', '¿Quién asistirá?', 'Pago', 'Revisa y confirma'];
export const nameOf = (p: Person) => `${p.firstName} ${p.lastName}`.trim();
export const docOf = (p: Person) => (p.type === 'M' ? 'Menor, repr. ' : p.type + '-') + p.number;
export const TONES = ['#a78bfa', '#a78bfa', '#ff3b4e', '#ff3b4e', '#e5007d'];

/** Lo mismo que exige el servidor, para avisar antes y en el campo correcto */
function faults(p: Person, mail: boolean) {
  const e: Partial<Record<keyof Person, string>> = {}, n = p.type === 'P' ? p.number.replace(/[^A-Za-z0-9]/g, '') : p.number.replace(/[.\s-]/g, '').replace(/^0+/, '');
  if (!p.firstName.trim()) e.firstName = 'Falta el nombre';
  if (!p.lastName.trim()) e.lastName = 'Falta el apellido';
  if (p.type === 'P' ? !/^[A-Za-z0-9]{5,15}$/.test(n) : !/^\d{4,10}$/.test(n)) e.number = p.number ? 'Revisa el número' : 'Falta el documento';
  if (!/^\+?[\d\s()-]{7,20}$/.test(p.phone.trim())) e.phone = p.phone ? 'Revisa el teléfono' : 'Falta el teléfono';
  if (mail && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(p.email.trim())) e.email = p.email ? 'Revisa el correo' : 'Falta el correo: ahí llega el boleto';
  if (p.type === 'M' && !p.guardianName.trim()) e.guardianName = 'Falta el nombre del representante';
  return e;
}
const personBody = (p: Person, mail: boolean) => ({ firstName: p.firstName.trim(), lastName: p.lastName.trim(), document: { type: p.type, number: p.number.trim() }, phone: p.phone.trim(), ...(mail ? { email: p.email.trim() } : {}), ...(p.type === 'M' ? { guardianName: p.guardianName.trim() } : {}) });

export function PersonForm({ p, set, mail, tried }: { p: Person; set: (p: Person) => void; mail?: boolean; tried: boolean }) {
  const e = tried ? faults(p, !!mail) : {}, on = (k: keyof Person) => ({ value: p[k], onChange: (x: { target: { value: string } }) => set({ ...p, [k]: x.target.value }), error: e[k] });
  return <div className="stack g16">
    <div className="two"><Field label="Nombre" autoComplete="off" maxLength={80} {...on('firstName')} /><Field label="Apellido" autoComplete="off" maxLength={80} {...on('lastName')} /></div>
    <DocumentInput type={p.type} number={p.number} set={(type, number) => set({ ...p, type, number })} error={e.number} />
    {p.type === 'M' && <Field label="Nombre del representante" maxLength={160} {...on('guardianName')} hint="Menor sin cédula: usa el documento y el teléfono de su representante" />}
    <Field label="Teléfono" type="tel" autoComplete="off" maxLength={20} {...on('phone')} />{mail && <Field label="Correo electrónico" type="email" autoComplete="off" autoCapitalize="none" maxLength={200} {...on('email')} />}</div>;
}
export const emptyPerson = nobody, personFaults = faults, toPerson = personBody;

export function Sale() {
  const u = useUser(), all = can(u, 'sales.read_all'), mine = u.shops.filter((s) => s.canSell);
  const { data: shops } = useData<{ id: string; name: string; canSell: boolean; status: string }[]>(all && can(u, 'shops.manage') ? '/shops' : null);
  const list = shops?.filter((s) => s.canSell && s.status === 'active') ?? mine;
  const [shopId, setShopId] = useState(() => { const s = new URLSearchParams(location.search).get('tienda'); return s ?? (mine.length === 1 ? mine[0]!.id : ''); });
  if (!shopId) return <div className="phone"><Header title="¿Desde qué tienda?" back={() => go(all ? '/admin' : '/tienda')} /><main>{list.map((s) => <button key={s.id} className="pick" onClick={() => setShopId(s.id)}>{s.name}</button>)}{!list.length && <p className="soft">Ninguna tienda tuya puede vender boletos ahora.</p>}</main></div>;
  return <Flow key={shopId} shopId={shopId} home={u.shops.some((s) => s.id === shopId) ? '/tienda' : '/admin/ventas'} />;
}
export const Header = ({ title, over, back }: { title: string; over?: string; back?: () => void }) => <header>{back && <button type="button" className="back" aria-label="Volver" onClick={back}><Icon d={ICON.back} /></button>}<div className="stack grow g2">{over && <span className="dim" style={{ fontSize: 13 }}>{over}</span>}<h1>{title}</h1></div><Logo /></header>;

function Flow({ shopId, home }: { shopId: string; home: string }) {
  const { data: o, error: loadError, reload } = useData<Options>('/sales/options?shopId=' + shopId);
  // La venta a medias sobrevive si el teléfono cierra la página al abrir la cámara. Vive solo en esta pestaña.
  const [d, setD] = useState<Draft>(() => { try { const x = JSON.parse(sessionStorage.getItem(DRAFT) ?? ''); return x.shopId === shopId ? x : fresh(); } catch { return fresh(); } });
  const [sold, setSold] = useState<Sold | null>(null), [tried, setTried] = useState(false), { busy, error, run, setError } = useAction(), [shooting, setShooting] = useState(false);
  const set = (x: Partial<Draft>) => { setD((o) => ({ ...o, ...x })); setError(''); };
  useEffect(() => { try { if (sold) sessionStorage.removeItem(DRAFT); else sessionStorage.setItem(DRAFT, JSON.stringify({ ...d, shopId })); } catch { /* sin espacio: la venta sigue en memoria */ } }, [d, sold]);
  useEffect(() => { scrollTo(0, 0); setTried(false); }, [d.step]);
  if (sold) return <Done sale={sold} email={d.buyer.email} again={() => { setD(fresh()); setSold(null); reload(); }} home={home} />;
  if (!o) return <Loading error={loadError} retry={reload} />;

  const type = o.types.find((t) => t.id === d.typeId), method = o.methods.find((m) => m.key === d.method), pay = type?.payments.find((p) => p.method === d.method), fan = (type?.entries ?? 1) > 1;
  const need = type ? type.entries - (d.forBuyer ? 1 : 0) : 0, people = Array.from({ length: Math.max(0, need) }, (_, i) => d.people[i] ?? nobody());
  const allDays = `${o.days.map((x) => Number(x.day.slice(8))).join(' y ')} de ${dayName(o.days.at(-1)!.day, { month: true }).split(' de ')[1]}`;
  const access = type?.needsDay ? (d.day ? dayName(d.day, { month: true }) : '') : allDays;
  const noFaults = (p: Person, mail = false) => !Object.keys(faults(p, mail)).length;
  const stop = d.step === 0 ? !type ? 'Elige un boleto' : type.needsDay && !d.day ? 'Elige el día' : ''
    : d.step === 2 && d.forBuyer === null ? 'Elige una respuesta'
    : d.step === 3 ? !method || !pay?.allowed ? 'Elige cómo paga' : method.needsReference && !d.reference.trim() ? 'Falta la referencia' : method.needsReceipt && !d.receiptId ? 'Falta el comprobante' : '' : '';
  const next = () => {
    if ((d.step === 1 && !noFaults(d.buyer, true)) || (d.step === 2 && !people.every((p) => noFaults(p)))) { setTried(true); setTimeout(() => document.querySelector<HTMLElement>('[aria-invalid=true]')?.focus()); return; }
    set({ step: d.step + 1, ...(d.step === 2 ? { people, method: pay?.allowed ? d.method : '' } : {}) });
  };
  const confirm = () => run(async () => {
    const body = { shopId, ticketTypeId: type!.id, ...(type!.needsDay ? { day: d.day } : {}), buyer: personBody(d.buyer, true), forBuyer: d.forBuyer!, attendees: people.map((p) => personBody(p, false)), payment: { method: d.method, ...(d.reference.trim() && method!.needsReference ? { reference: d.reference.trim() } : {}), ...(d.receiptId && method!.needsReceipt ? { receiptId: d.receiptId } : {}) }, acceptsPrivacy: true };
    // La misma venta usa siempre la misma llave: reintentar nunca vende dos veces
    const sent = d.sent ?? { key: crypto.randomUUID(), body: JSON.stringify(body) };
    setD((x) => ({ ...x, sent }));
    try { setSold(await api<Sold>('POST', '/sales', JSON.parse(sent.body), { safe: true, headers: { 'idempotency-key': sent.key } })); }
    catch (e) { if (e instanceof ApiError && e.status >= 400 && e.status < 500) setD((x) => ({ ...x, sent: null })); if (e instanceof ApiError && e.code === OFFLINE) throw new ApiError(0, OFFLINE, 'Se cortó la conexión y no sabemos si la venta quedó guardada. Reintenta: no se venderá dos veces.'); throw e; }
  });
  const waiting = !!d.sent;
  return <div className="phone">
    <Header title={TITLES[d.step]!} over={`Paso ${d.step + 1} de 5 · ${o.shop.name}`} back={waiting ? undefined : () => d.step ? set({ step: d.step - 1 }) : go(home)} />
    <div className="steps" aria-hidden="true">{TITLES.map((t, i) => <span key={t} className={i <= d.step ? 'on' : ''} />)}</div>
    <main>
      {d.step === 0 && <>
        {o.shop.remaining !== null && <p className="dim mid">Te quedan {o.shop.remaining} boletos por vender.</p>}
        {o.types.map((t, i) => <button key={t.id} type="button" className="pick type" style={{ ['--tone' as any]: t.unavailable ? '#6e6978' : TONES[i % 5] }} disabled={!!t.unavailable} aria-pressed={t.id === d.typeId} onClick={() => set({ typeId: t.id, day: t.needsDay ? d.day : '' })}>
          <span className="stack grow g2"><span className="display" style={{ fontWeight: 700, fontSize: 19 }}>{t.name}</span><span className="dim small" style={{ fontWeight: 400 }}>{t.unavailable ?? t.perks ?? (t.needsDay ? 'Se elige el día al vender' : t.entries > 1 ? `${t.entries} entradas para el ${allDays}` : allDays)}</span></span>{t.priceUsd !== null && <span className="num" style={{ fontSize: 24 }}>{usd(t.priceUsd)}</span>}</button>)}
        {type?.needsDay && <div className="stack g8"><span className="strong mid">¿Qué día asistirá?</span><div className="two">{o.days.map((x) => <button key={x.day} type="button" className="pick" aria-pressed={d.day === x.day} onClick={() => set({ day: x.day })}>{dayName(x.day)}</button>)}</div></div>}</>}
      {d.step === 1 && <><PersonForm p={d.buyer} set={(buyer) => set({ buyer })} mail tried={tried} /><p className="dim small">Al continuar, el comprador acepta el <A href="/privacidad">aviso de privacidad</A>.</p></>}
      {d.step === 2 && <>
        <h2 style={{ fontSize: 22 }}>¿Esta boleta es para ti?</h2>{fan && <p className="dim mid">{type!.name} trae {type!.entries} entradas. Responde por la primera; las demás son de sus acompañantes.</p>}
        <div className="two">{([[true, 'Sí, es para mí'], [false, 'No, es para otra persona']] as const).map(([v, t]) => <button key={t} type="button" className="pick" style={{ minHeight: 72 }} aria-pressed={d.forBuyer === v} onClick={() => set({ forBuyer: v })}>{t}</button>)}</div>
        {d.forBuyer && <div className="card stack g2"><span className="dim small">{fan ? 'Entrada 1 a nombre de' : 'El boleto queda a nombre de'}</span><strong style={{ fontSize: 18 }}>{nameOf(d.buyer)}</strong><span className="soft mid">{docOf(d.buyer)}</span></div>}
        {d.forBuyer !== null && people.map((p, i) => <section key={i} className="stack g12" style={{ paddingTop: 8 }}><h3 style={{ color: 'var(--link)' }}>{fan ? `Entrada ${i + 1 + (d.forBuyer ? 1 : 0)}: quién la usará` : 'Datos de la persona que utilizará el boleto'}</h3><PersonForm p={p} set={(x) => set({ people: people.map((y, j) => j === i ? x : y) })} tried={tried} /></section>)}</>}
      {d.step === 3 && type && <Payment o={o} type={type} d={d} set={set} shopId={shopId} onBusy={setShooting} />}
      {d.step === 4 && type && pay && method && <>
        <div className="card row between g12" style={{ alignItems: 'flex-end' }}><span className="stack g2"><strong className="display" style={{ fontSize: 22, lineHeight: 1.1 }}>{type.name}</strong><span className="dim mid">{access}</span></span><strong className="num" style={{ fontSize: 36 }}>{usd(pay.usd)}</strong></div>
        <dl>{([['Comprador', nameOf(d.buyer)], ['Correo', d.buyer.email], ...(d.forBuyer ? [[fan ? 'Asistente 1' : 'Asistente', nameOf(d.buyer)]] : []), ...people.map((p, i) => [fan ? `Asistente ${i + 1 + (d.forBuyer ? 1 : 0)}` : 'Asistente', nameOf(p)]), ['Pago', method.label + (method.needsReference ? `, ref. ${d.reference}` : '')], ...(pay.bs !== null ? [['En bolívares', bs(pay.bs)]] : []), ['Tienda', o.shop.name]] as [string, string][]).map(([k, v], i) => <div key={i} className="row between g16" style={{ padding: '10px 0', borderBottom: '1px solid var(--line)' }}><dt className="dim mid">{k}</dt><dd className="mid strong right" style={{ overflowWrap: 'anywhere' }}>{v}</dd></div>)}</dl>
        {d.receiptId && method.needsReceipt && <div className="card row g12" style={{ padding: 12 }}><Thumb src={d.thumb} /><span className="stack g2"><strong>Comprobante adjunto</strong><span className="dim small">Quedará guardado con esta venta</span></span></div>}</>}
      <Problem>{error}</Problem>
      {waiting && error && <p className="dim mid">Mientras tanto, no cierres esta pantalla ni repitas la venta desde otro teléfono.</p>}
    </main>
    <footer><button type="button" className="pri block" disabled={!!stop || busy || shooting} onClick={d.step === 4 ? confirm : next}>{busy ? 'Guardando la venta…' : shooting ? 'Subiendo la foto…' : stop || (d.step === 4 ? waiting && error ? 'Reintentar' : `Confirmar venta de ${usd(pay!.usd)}` : 'Continuar')}</button></footer>
  </div>;
}
export const Thumb = ({ src }: { src: string }) => src ? <img src={src} alt="Comprobante del pago" style={{ width: 60, height: 80, objectFit: 'cover', borderRadius: 8 }} /> : <span className="card" style={{ width: 60, height: 80, padding: 0 }} />;

/** `keep`: en la compra pública la foto no se sube sola, viaja con el pedido */
export function Payment({ o, type, d, set, shopId, onBusy, keep }: { o: Pick<Options, 'methods'>; type: Type; d: Pick<Draft, 'method' | 'reference' | 'receiptId' | 'thumb'>; set: (x: Partial<Draft>) => void; shopId?: string; onBusy: (b: boolean) => void; keep?: (b: Blob) => void }) {
  const m = o.methods.find((x) => x.key === d.method), pay = type.payments.find((p) => p.method === d.method), [state, setState] = useState(''), blob = useRef<Blob | null>(null);
  useEffect(() => { if (!d.method) { const ok = o.methods.filter((x) => type.payments.find((p) => p.method === x.key)?.allowed); if (ok.length === 1) set({ method: ok[0]!.key }); } }, []);
  const upload = async (b: Blob) => {
    if (keep) { keep(b); set({ receiptId: 'foto' }); setState(''); return; }
    blob.current = b; onBusy(true); setState('Subiendo la foto…');
    try { const form = new FormData(); form.append('file', b, 'comprobante.jpg'); const r = await api<{ id: string }>('POST', '/receipts?shopId=' + shopId, undefined, { form, safe: true }); set({ receiptId: r.id }); setState(''); }
    catch (e) { setState(say(e)); } finally { onBusy(false); }
  };
  const take = async (f: File | undefined) => { if (!f) return; try { const { full, thumb } = await shrink(f); set({ thumb, receiptId: '' }); await upload(full); } catch { setState('No pudimos leer esa imagen. Toma la foto otra vez.'); } };
  const failed = !!d.thumb && !d.receiptId && !!state && state !== 'Subiendo la foto…';
  if (!o.methods.length) return <p className="note">No hay métodos de pago activos. Avisa a administración.</p>;
  return <>
    <div className="two" style={{ gap: 8 }}>{o.methods.map((x) => { const p = type.payments.find((y) => y.method === x.key), closed = !p?.allowed; return <button key={x.key} type="button" className="pick" style={{ fontSize: 15 }} disabled={closed} aria-pressed={d.method === x.key} onClick={() => set({ method: x.key })}>{x.label}{closed && (type.priceUsd! < x.minUsd ? `, desde ${usd(x.minUsd)}` : ', falta la tasa')}</button>; })}</div>
    {m && pay && <>
      <section className="card" style={{ padding: 0, overflow: 'hidden' }}>
        <div className="row between g12" style={{ padding: '14px 16px', background: 'var(--wash)' }}><span className="mid" style={{ color: '#f5d3e5' }}>{pay.bs !== null ? `${usd(pay.usd)} a tasa del día` : m.surchargePct ? `Con ${m.surchargePct} % de recargo` : m.needsReceipt ? 'Enviar a esta cuenta' : 'Recibe'}</span>
          <button type="button" className="plain num" style={{ fontSize: 26, textDecoration: 'none' }} aria-label="Copiar el monto" onClick={() => copy((pay.bs ?? pay.usd).toFixed(2).replace('.', ','), 'Monto copiado')}>{pay.bs !== null ? bs(pay.bs) : usd(pay.usd)}</button></div>
        {m.account.length > 0 && <div className="stack" style={{ padding: '2px 6px 2px 16px' }}>{m.account.map((a, i) => <div key={i} className="row g8" style={{ minHeight: 52, borderTop: i ? '1px solid var(--line)' : 0 }}><span className="stack grow"><span className="dim" style={{ fontSize: 13 }}>{a.label}</span><strong style={{ overflowWrap: 'anywhere' }}>{a.value}</strong></span><button type="button" className="btn link" aria-label={`Copiar ${a.label}`} onClick={() => copy(a.value, `${a.label} copiado`)}>Copiar</button></div>)}</div>}
        {m.instructions && <p className="mid soft" style={{ padding: '12px 16px', borderTop: m.account.length ? '1px solid var(--line)' : 0 }}>{m.instructions}</p>}
        {!m.account.length && m.needsReceipt && !m.instructions && <p className="mid" style={{ padding: '12px 16px', color: '#ffd4a3' }}>Administración todavía no cargó los datos de esta cuenta.</p>}
      </section>
      {m.needsReference && <Field label={m.key === 'cashea' ? 'Número de orden de Cashea' : 'Referencia del pago'} value={d.reference} onChange={(e) => set({ reference: e.target.value })} maxLength={80} autoComplete="off" />}
      {m.needsReceipt && (d.thumb || d.receiptId ? <div className="row g12" style={{ padding: 10, border: `2px solid ${d.receiptId ? 'var(--ok)' : failed ? 'var(--bad)' : 'var(--edge)'}`, borderRadius: 14 }}><Thumb src={d.thumb} /><span className="stack grow g2" role="status"><strong>{d.receiptId ? 'Comprobante listo' : failed ? 'No se subió' : 'Subiendo…'}</strong><span className="dim small">{d.receiptId ? 'Revisa que se lea bien' : state}</span></span>{failed && blob.current && <button type="button" className="btn link" onClick={() => upload(blob.current!)}>Reintentar</button>}<button type="button" className="btn link" onClick={() => { setState(''); set({ thumb: '', receiptId: '' }); }}>{d.receiptId ? 'Repetir' : 'Quitar'}</button></div>
        : <div className="stack g8"><span className="mid strong soft">Comprobante del pago</span><div style={{ display: 'grid', gridTemplateColumns: '3fr 2fr', gap: 8 }}><FileButton camera take={take} style={{ border: '2px dashed var(--hot)', fontWeight: 700, fontSize: 16 }}><span style={{ color: 'var(--link)', display: 'flex' }}><Icon d={ICON.cam} size={26} /></span>Tomar foto</FileButton><FileButton take={take}>Subir imagen</FileButton></div>{state && <Problem>{state}</Problem>}</div>)}
    </>}</>;
}
const FileButton = ({ camera, take, children, style }: { camera?: boolean; take: (f?: File) => void; children: ReactNode; style?: React.CSSProperties }) => <label className="btn" style={{ position: 'relative', minHeight: 60, borderRadius: 14, ...style }}>{children}<input type="file" accept="image/*" {...(camera ? { capture: 'environment' as const } : {})} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', opacity: 0 }} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; take(f); }} /></label>;
/** Reduce la foto antes de enviarla: con mala señal, 300 KB llegan y 8 MB no. */
async function shrink(f: File) {
  const img = await createImageBitmap(f, { imageOrientation: 'from-image' }), draw = (max: number) => { const k = Math.min(1, max / Math.max(img.width, img.height)), c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k); c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height); return c; };
  const full = await new Promise<Blob>((ok, no) => draw(1600).toBlob((b) => b ? ok(b) : no(new Error('imagen')), 'image/jpeg', 0.85));
  return { full, thumb: draw(240).toDataURL('image/jpeg', 0.7) };
}

function Done({ sale, email, again, home }: { sale: Sold; email: string; again: () => void; home: string }) {
  const many = sale.entries.length > 1, [pdf, setPdf] = useState<Blob | null>(null), [error, setError] = useState('');
  // Se prepara de una vez: el teléfono solo deja compartir justo después de un toque
  const load = () => { setError(''); api<Blob>('GET', `/sales/${sale.id}/ticket.pdf`, undefined, { blob: true }).then(setPdf, (e) => setError(say(e))); };
  useEffect(load, []);
  const file = pdf && new File([pdf], `boleto-${sale.opCode}.pdf`, { type: 'application/pdf' }), share = async () => {
    if (file && navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file], title: 'Tu boleto de Isekai World' }).catch((e) => { if (e.name !== 'AbortError') toast('No se pudo compartir: usa Descargar PDF'); });
    else if (pdf) save(pdf, `boleto-${sale.opCode}.pdf`);
  };
  return <div className="phone"><Header title="Venta confirmada" over={sale.opCode} /><main>
    {sale.entries.map((e, i) => <article key={e.id} className="pass"><div><span className="stack"><span className="small">{many ? `Entrada ${i + 1} de ${sale.entries.length}` : 'Entrada'}</span><strong className="display" style={{ fontWeight: 800, fontSize: 24, lineHeight: 1.1 }}>{e.type}</strong></span><span className="small strong right" style={{ maxWidth: 120 }}>{e.date}</span></div>
      <div className="row g16" style={{ padding: '16px 18px' }}><div className="q" style={{ width: many ? 118 : 150 }}>{e.qr && <Qr value={e.qr} label={`Código QR de ${e.attendee.name}`} />}</div><span className="stack grow g4"><span className="small" style={{ color: '#55515e' }}>Asistente</span><strong style={{ fontSize: 18, lineHeight: 1.2 }}>{e.attendee.name}</strong><span className="mid">{e.attendee.document}</span><span className="display" style={{ fontWeight: 700 }}>{e.code}</span></span></div></article>)}
    <p className="soft mid">Enviaremos {many ? 'las entradas' : 'el boleto'} a <strong>{email}</strong>. También puedes {many ? 'entregarlas' : 'entregarlo'} ahora:</p>
    <div className="two"><button type="button" className="btn" style={{ minHeight: 52 }} disabled={!pdf} onClick={() => save(pdf!, `boleto-${sale.opCode}.pdf`)}>{pdf ? 'Descargar PDF' : error ? 'PDF no disponible' : 'Preparando PDF…'}</button><button type="button" className="btn" style={{ minHeight: 52 }} disabled={!pdf} onClick={share}>Compartir</button></div>
    {error && <p className="mid"><button type="button" className="plain" onClick={load}>Volver a preparar el PDF</button></p>}
  </main><footer className="stack g8"><button type="button" className="pri block" onClick={again}>Hacer otra venta</button><button type="button" className="btn link" onClick={() => go(home)}>Terminar</button></footer></div>;
}
