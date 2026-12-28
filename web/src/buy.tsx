import { useEffect, useRef, useState } from 'react';
import { api, ApiError, OFFLINE } from './api.ts';
import { bs, dateTime, dayName, many, usd } from './format.ts';
import { docOf, emptyPerson, Header, nameOf, Payment, personFaults, PersonForm, Thumb, toPerson, TONES, type Method, type Person, type Type } from './sale.tsx';
import { A, copy, go, Loading, Problem, State, useAction, useData, type Tone } from './ui.tsx';

/** Compra para cualquiera, sin cuenta: elige, paga a la cuenta que ve y envía el comprobante. El QR llega por correo al confirmarse el pago. */
interface Catalog { event: { name: string; startsOn: string; endsOn: string; location: string | null }; state: string; opensAt: string | null; maxTickets: number; days: { day: string }[]; types: Type[]; methods: Method[] }
interface Cart { step: number; typeId: string; day: string; quantity: number; buyer: Person; forBuyer: boolean | null; people: Person[]; method: string; reference: string; receiptId: string; thumb: string; sent: { key: string; body: string } | null }
const empty = (): Cart => ({ step: 0, typeId: '', day: '', quantity: 1, buyer: emptyPerson(), forBuyer: null, people: [], method: '', reference: '', receiptId: '', thumb: '', sent: null });
const DRAFT = 'iw-compra', TITLES = ['Compra tu boleto', 'Tus datos', '¿Quién asistirá?', 'Paga', 'Revisa y envía'];
const round = (n: number) => Math.round(n * 100) / 100;

export function Buy() {
  const { data: o, error: loadError, reload } = useData<Catalog>('/public/catalog', { every: 30_000 });
  // La compra a medias sobrevive si el teléfono cierra la página al abrir el banco o la cámara. Vive solo en esta pestaña y la foto hay que elegirla otra vez.
  const [d, setD] = useState<Cart>(() => { try { return { ...empty(), ...JSON.parse(sessionStorage.getItem(DRAFT) ?? '{}'), receiptId: '', thumb: '' }; } catch { return empty(); } });
  const [tried, setTried] = useState(false), { busy, error, run, setError } = useAction(), photo = useRef<Blob | null>(null);
  const set = (x: Partial<Cart>) => { setD((c) => ({ ...c, ...x })); setError(''); };
  useEffect(() => { try { sessionStorage.setItem(DRAFT, JSON.stringify({ ...d, receiptId: '', thumb: '' })); } catch { /* sin espacio: sigue en memoria */ } }, [d]);
  useEffect(() => { scrollTo(0, 0); setTried(false); }, [d.step]);
  useEffect(() => { document.title = 'Comprar boletos · Isekai World'; return () => { document.title = 'Isekai World'; }; }, []);
  if (!o) return <Loading error={loadError} retry={reload} />;

  const type = o.types.find((t) => t.id === d.typeId), method = o.methods.find((m) => m.key === d.method), n = d.quantity, unit = type?.payments.find((p) => p.method === d.method);
  // Los importes de la pantalla de pago ya son el total de la compra
  const bulk = type && { ...type, payments: type.payments.map((p) => ({ ...p, usd: round(p.usd * n), bs: p.bs === null ? null : round(p.bs * n) })) }, total = bulk?.payments.find((p) => p.method === d.method);
  const seats = (type?.entries ?? 1) * n, people = Array.from({ length: Math.max(0, seats - (d.forBuyer ? 1 : 0)) }, (_, i) => d.people[i] ?? emptyPerson());
  const month = (x: string) => dayName(x, { month: true }).split(' de ')[1], dates = o.days.length ? `${o.days.map((x) => Number(x.day.slice(8))).join(' y ')} de ${month(o.days.at(-1)!.day)}` : '';
  const fine = (p: Person, mail = false) => !Object.keys(personFaults(p, mail)).length;

  if (o.state !== 'active' && !d.sent) return <div className="phone"><Header title={o.event.name} over={[dates, o.event.location].filter(Boolean).join(' · ')} /><main>
    <div className="card stack g8"><h2>{o.state === 'scheduled' ? 'La venta todavía no abre' : o.state === 'finished' ? 'La venta ya cerró' : 'La venta abre pronto'}</h2><p className="soft">{o.opensAt ? <>Abre el <strong>{dateTime(o.opensAt)}</strong>, hora de Venezuela. Esta página se activa sola.</> : o.state === 'finished' ? 'Gracias por el interés. Nos vemos en el evento.' : 'Aquí podrás comprar tu boleto. Vuelve a esta página en unos días.'}</p></div>
    {o.state !== 'finished' && o.types.map((t, i) => <div key={t.id} className="pick type" style={{ ['--tone' as any]: TONES[i % 5] }}><TypeText t={{ ...t, unavailable: null }} dates={dates} /></div>)}
    <p className="mid">¿Ya tienes un boleto? <A href="/entrar">Entra a verlo</A></p></main></div>;

  const stop = d.step === 0 ? !type || type.unavailable ? 'Elige un boleto' : type.needsDay && !d.day ? 'Elige el día' : ''
    : d.step === 2 && d.forBuyer === null ? 'Elige una respuesta'
    : d.step === 3 ? !method || !unit?.allowed ? 'Elige cómo pagas' : method.needsReference && !d.reference.trim() ? 'Falta la referencia' : method.needsReceipt && !d.receiptId ? 'Falta el comprobante' : ''
    : d.step === 4 && method?.needsReceipt && !d.receiptId ? 'Falta el comprobante' : '';
  const next = () => {
    if ((d.step === 1 && !fine(d.buyer, true)) || (d.step === 2 && !people.every((p) => fine(p)))) { setTried(true); setTimeout(() => document.querySelector<HTMLElement>('[aria-invalid=true]')?.focus()); return; }
    set({ step: d.step + 1, ...(d.step === 2 ? { people, method: unit?.allowed ? d.method : '' } : {}) });
  };
  const send = () => run(async () => {
    const body = { ticketTypeId: type!.id, quantity: n, ...(type!.needsDay ? { day: d.day } : {}), buyer: toPerson(d.buyer, true), forBuyer: d.forBuyer!, attendees: people.map((p) => toPerson(p, false)), payment: { method: d.method, ...(d.reference.trim() && method!.needsReference ? { reference: d.reference.trim() } : {}) }, acceptsPrivacy: true };
    // La misma compra usa siempre la misma llave: reintentar nunca aparta dos veces
    const sent = d.sent ?? { key: crypto.randomUUID(), body: JSON.stringify(body) }, form = new FormData();
    setD((x) => ({ ...x, sent }));
    form.append('order', sent.body); if (photo.current && method?.needsReceipt) form.append('file', photo.current, 'comprobante.jpg');
    try { const r = await api<{ token: string }>('POST', '/public/orders', undefined, { form, safe: true, headers: { 'idempotency-key': sent.key } }); setD(empty()); try { sessionStorage.removeItem(DRAFT); } catch { /* nada que limpiar */ } go('/pedido#' + r.token, { replace: true }); }
    catch (e) { if (e instanceof ApiError && e.status >= 400 && e.status < 500) setD((x) => ({ ...x, sent: null })); if (e instanceof ApiError && e.code === OFFLINE) throw new ApiError(0, OFFLINE, 'Se cortó la conexión y no sabemos si tu pedido llegó. Reintenta: no se cobrará ni se apartará dos veces.'); throw e; }
  });
  const waiting = !!d.sent, whose = (i: number) => (seats > 1 ? `Entrada ${i + 1 + (d.forBuyer ? 1 : 0)}: quién la usará` : 'Quién usará el boleto');
  return <div className="phone">
    <Header title={TITLES[d.step]!} over={d.step ? `Paso ${d.step + 1} de 5` : [o.event.name, dates].join(' · ')} back={waiting ? undefined : d.step ? () => set({ step: d.step - 1 }) : undefined} />
    <div className="steps" aria-hidden="true">{TITLES.map((t, i) => <span key={t} className={i <= d.step ? 'on' : ''} />)}</div>
    <main>
      {d.step === 0 && <>
        {o.types.map((t, i) => <button key={t.id} type="button" className="pick type" style={{ ['--tone' as any]: t.unavailable ? '#6e6978' : TONES[i % 5] }} disabled={!!t.unavailable} aria-pressed={t.id === d.typeId} onClick={() => set({ typeId: t.id, day: t.needsDay ? d.day : '' })}><TypeText t={t} dates={dates} /></button>)}
        {!o.types.length && <p className="soft">Todavía no hay boletos a la venta.</p>}
        {type?.needsDay && <div className="stack g8"><span className="strong mid">¿Qué día irás?</span><div className="two">{o.days.map((x) => <button key={x.day} type="button" className="pick" aria-pressed={d.day === x.day} onClick={() => set({ day: x.day })}>{dayName(x.day)}</button>)}</div></div>}
        {type && <div className="card row between g12"><span className="stack g2"><strong id="cuantos">¿Cuántos?</strong><span className="dim small">{type.entries > 1 ? `Cada uno trae ${type.entries} entradas` : `Hasta ${o.maxTickets} por compra`}</span></span>
          <span className="row g12" role="group" aria-labelledby="cuantos"><button type="button" className="btn icon" aria-label="Quitar uno" disabled={n <= 1} onClick={() => set({ quantity: n - 1 })}>−</button><strong className="num" style={{ fontSize: 26, minWidth: 28, textAlign: 'center' }} aria-live="polite">{n}</strong><button type="button" className="btn icon" aria-label="Agregar uno" disabled={n >= o.maxTickets} onClick={() => set({ quantity: n + 1 })}>+</button></span></div>}
        <p className="mid">¿Ya tienes un boleto? <A href="/entrar">Entra a verlo</A></p></>}
      {d.step === 1 && <><p className="soft mid">Al correo que escribas llega {seats > 1 ? 'cada boleto' : 'tu boleto'} con su código QR.</p><PersonForm p={d.buyer} set={(buyer) => set({ buyer })} mail tried={tried} /><p className="dim small">Al continuar aceptas el <A href="/privacidad">aviso de privacidad</A>.</p></>}
      {d.step === 2 && <>
        <h2 style={{ fontSize: 22 }}>{seats > 1 ? '¿Una de las entradas es para ti?' : '¿El boleto es para ti?'}</h2>{seats > 1 && <p className="dim mid">Cada persona entra con su propio QR, así que necesitamos los datos de las {seats}.</p>}
        <div className="two">{([[true, 'Sí'], [false, seats > 1 ? 'No, son para otras personas' : 'No, es para otra persona']] as const).map(([v, t]) => <button key={t} type="button" className="pick" style={{ minHeight: 64 }} aria-pressed={d.forBuyer === v} onClick={() => set({ forBuyer: v })}>{t}</button>)}</div>
        {d.forBuyer && <div className="card stack g2"><span className="dim small">{seats > 1 ? 'Entrada 1 a nombre de' : 'A nombre de'}</span><strong style={{ fontSize: 18 }}>{nameOf(d.buyer)}</strong><span className="soft mid">{docOf(d.buyer)}</span></div>}
        {d.forBuyer !== null && people.map((p, i) => <section key={i} className="stack g12" style={{ paddingTop: 8 }}><h3 style={{ color: 'var(--link)' }}>{whose(i)}</h3><PersonForm p={p} set={(x) => set({ people: people.map((y, j) => j === i ? x : y) })} tried={tried} /></section>)}</>}
      {d.step === 3 && bulk && <><p className="soft mid">{n > 1 ? `${n} × ${bulk.name}. Haz un solo pago por el total.` : `${bulk.name}. Paga primero y después adjunta el comprobante.`}</p><Payment o={o} type={bulk} d={d} set={set} onBusy={() => {}} keep={(b) => { photo.current = b; }} /></>}
      {d.step === 4 && type && total && method && <>
        <div className="card row between g12" style={{ alignItems: 'flex-end' }}><span className="stack g2"><strong className="display" style={{ fontSize: 22, lineHeight: 1.1 }}>{n > 1 ? `${n} × ` : ''}{type.name}</strong><span className="dim mid">{type.needsDay ? dayName(d.day, { month: true }) : dates}</span></span><strong className="num" style={{ fontSize: 36 }}>{usd(total.usd)}</strong></div>
        <Facts rows={[['Tu nombre', nameOf(d.buyer)], ['Correo', d.buyer.email], ...(d.forBuyer ? [[seats > 1 ? 'Entrada 1' : 'Asistente', nameOf(d.buyer)]] : []), ...people.map((p, i) => [seats > 1 ? `Entrada ${i + 1 + (d.forBuyer ? 1 : 0)}` : 'Asistente', nameOf(p)]), ['Pago', method.label + (method.needsReference ? `, ref. ${d.reference}` : '')], ...(total.bs !== null ? [['En bolívares', bs(total.bs)]] : [])] as [string, string][]} />
        {method.needsReceipt && (d.receiptId ? <div className="card row g12" style={{ padding: 12 }}><Thumb src={d.thumb} /><strong>Comprobante adjunto</strong></div> : <><p className="note">Vuelve a elegir la foto del comprobante: la página se cerró y no la guardamos.</p><Payment o={{ methods: [{ ...method, needsReference: false }] }} type={bulk!} d={d} set={set} onBusy={() => {}} keep={(b) => { photo.current = b; }} /></>)}
        <p className="dim mid">Revisa bien el correo: ahí llega {seats > 1 ? 'todo' : 'el boleto'} cuando confirmemos tu pago.</p></>}
      <Problem>{error}</Problem>
      {waiting && error && <p className="dim mid">No cierres esta pantalla ni hagas la compra desde otro teléfono.</p>}
    </main>
    <footer><button type="button" className="pri block" disabled={!!stop || busy} onClick={d.step === 4 ? send : next}>{busy ? 'Enviando tu pedido…' : stop || (d.step === 4 ? waiting && error ? 'Reintentar' : `Enviar pedido de ${usd(total!.usd)}` : 'Continuar')}</button></footer>
  </div>;
}
const TypeText = ({ t, dates }: { t: Type; dates: string }) => <><span className="stack grow g2"><span className="display" style={{ fontWeight: 700, fontSize: 19 }}>{t.name}</span><span className="dim small" style={{ fontWeight: 400 }}>{t.unavailable ?? t.perks ?? (t.needsDay ? 'Un día, el que elijas' : t.entries > 1 ? `${t.entries} entradas para el ${dates}` : dates)}</span></span><span className="num" style={{ fontSize: 24 }}>{usd(t.priceUsd)}</span></>;
const Facts = ({ rows }: { rows: [string, string][] }) => <dl>{rows.map(([k, v], i) => <div key={i} className="row between g16" style={{ padding: '10px 0', borderBottom: '1px solid var(--line)' }}><dt className="dim mid">{k}</dt><dd className="mid strong right" style={{ overflowWrap: 'anywhere' }}>{v}</dd></div>)}</dl>;

const LABEL: Record<string, [string, Tone]> = { pending: ['En revisión', 'warn'], approved: ['Confirmado', 'ok'], rejected: ['No confirmado', 'bad'] };
/** El enlace secreto que recibe quien compró: va después de «#», así que no viaja al servidor ni queda en registros */
export function OrderStatus() {
  const [token] = useState(() => location.hash.slice(1)), [o, setO] = useState<any>(null), { error, run } = useAction();
  const load = () => run(async () => { setO(await api('POST', '/public/orders/status', { token }, { safe: true })); });
  useEffect(() => { if (token) load(); }, []);
  useEffect(() => { if (o?.status !== 'pending') return; const t = setInterval(() => { if (!document.hidden) load(); }, 20_000); return () => clearInterval(t); }, [o?.status]);
  if (!token || (error && !o)) return <div className="phone"><Header title="Tu pedido" /><main><Problem>{error || 'Abre el enlace que te enviamos por correo para ver tu pedido.'}</Problem><A href="/comprar" className="btn">Comprar boletos</A></main></div>;
  if (!o) return <Loading />;
  const [label, tone] = LABEL[o.status]!, mine = o.quantity > 1 ? 'tus boletos' : 'tu boleto';
  return <div className="phone"><Header title={o.status === 'pending' ? 'Recibimos tu pedido' : o.status === 'approved' ? '¡Pago confirmado!' : 'No pudimos confirmar tu pago'} over={o.opCode} /><main>
    <div className="card stack g12"><State tone={tone}>{label}</State><p>{o.status === 'pending' ? <>Estamos revisando tu pago. Cuando lo confirmemos te enviamos {mine} con el código QR a <strong>{o.email}</strong>.</> : o.status === 'approved' ? <>Enviamos {mine} con el código QR a <strong>{o.email}</strong>. Si no lo ves, revisa el correo no deseado.</> : <>Motivo: {o.reason} Tus boletos apartados quedaron libres.</>}</p></div>
    <Facts rows={[['Boleto', (o.quantity > 1 ? `${o.quantity} × ` : '') + o.type], ...(o.day ? [['Día', dayName(o.day, { month: true })]] : []), ['Total', usd(o.totalUsd)], ...(o.totalBs !== null ? [['En bolívares', bs(o.totalBs)]] : []), ['Pago', o.method], ['Enviado', dateTime(o.createdAt)]] as [string, string][]} />
    {o.status === 'pending' && <><p className="soft mid">Tienes {many(o.quantity, 'boleto apartado', 'boletos apartados')} mientras tanto. Esta página se actualiza sola; también te enviamos el enlace por correo.</p><button type="button" className="btn" onClick={() => copy(location.href, 'Enlace copiado')}>Copiar el enlace de mi pedido</button></>}
  </main>{o.status !== 'pending' && <footer><A className="pri block" href={o.status === 'approved' ? '/entrar' : '/comprar'}>{o.status === 'approved' ? 'Ver mi boleto' : 'Volver a comprar'}</A></footer>}</div>;
}
