import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError, post, say } from './api.ts';
import { ROLE } from './format.ts';
import { readImage, Scanner } from './scanner.tsx';
import { A, can, copy, Field, go, ICON, Icon, Loading, Logo, Problem, Qr, toast, useAction, useMe, useUser, type User } from './ui.tsx';

/** Adónde va cada persona según lo que puede hacer */
export function placesFor(u: User) {
  const out: { to: string; label: string }[] = [];
  if (['reports.read', 'tickets.manage', 'sales.read_all', 'users.manage', 'shops.manage', 'events.manage', 'missions.manage', 'raffle.manage', 'payments.manage', 'audit.read'].some((p) => can(u, p))) out.push({ to: '/admin', label: 'Administración' });
  if (u.shops.some((s) => s.canSell || s.canGrantXp)) out.push({ to: '/tienda', label: u.shops.length === 1 ? u.shops[0]!.name : 'Mis tiendas' });
  if (can(u, 'checkin.scan')) out.push({ to: '/check-in', label: 'Isekai Check-in' });
  return out;
}
export const homeFor = (u: User) => u.mustEnrollTotp ? '/cuenta' : placesFor(u)[0]?.to ?? '/cuenta';

const Frame = ({ title, children, intro }: { title: string; intro?: string; children: React.ReactNode }) => <div className="phone"><main style={{ justifyContent: 'center', gap: 18, paddingTop: 32 }}>
  <Logo size={96} /><h1 style={{ fontSize: 36 }}>{title}</h1>{intro && <p className="soft" style={{ fontSize: 17 }}>{intro}</p>}{children}</main></div>;
const submit = (fn: () => void) => (e: FormEvent) => { e.preventDefault(); fn(); };

export function Login() {
  const me = useMe(), [team, setTeam] = useState(() => localStorage.getItem('iw-equipo') === '1'), [noMail, setNoMail] = useState(false);
  const pick = (v: boolean) => { setTeam(v); localStorage.setItem('iw-equipo', v ? '1' : '0'); };
  useEffect(() => { if (me.kind === 'participant') go('/pase', { replace: true }); else if (me.user) go(homeFor(me.user), { replace: true }); }, [me.kind, me.user]);
  if (noMail) return <NoMail back={() => setNoMail(false)} />;
  return <Frame title="Entra a Isekai World">
    <div className="two" role="radiogroup" aria-label="¿Quién eres?">{([[false, 'Tengo un boleto'], [true, 'Soy del equipo']] as const).map(([v, t]) => <button key={t} type="button" role="radio" aria-checked={team === v} className="pick" onClick={() => pick(v)}>{t}</button>)}</div>
    {team ? <TeamLogin /> : <><TicketLogin /><button type="button" className="btn link" style={{ alignSelf: 'flex-start', padding: 0 }} onClick={() => setNoMail(true)}>Tengo un boleto sin correo</button><A href="/comprar" className="btn">Comprar boletos</A></>}
    <A href="/privacidad" className="small">Aviso de privacidad</A>
  </Frame>;
}
function TeamLogin() {
  const me = useMe(), [email, setEmail] = useState(''), [password, setPassword] = useState(''), [totp, setTotp] = useState(''), [second, setSecond] = useState(false), { busy, error, run } = useAction();
  const enter = () => run(async () => {
    try { await post('/auth/login', { email, password, ...(second ? { totp: totp.replace(/\s/g, '') } : {}) }); await me.refresh(); }
    catch (e) { if (e instanceof ApiError && e.code === 'totp_required') { setSecond(true); return; } setTotp(''); throw e; }
  });
  return <form className="stack g16" onSubmit={submit(enter)}>
    {second ? <Field key="t" label="Código de tu aplicación de segundo factor" value={totp} onChange={(e) => setTotp(e.target.value)} inputMode="numeric" autoComplete="one-time-code" maxLength={7} autoFocus required />
      : <><Field key="e" label="Correo electrónico" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required /><Field key="p" label="Contraseña" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></>}
    <Problem>{error}</Problem><button className="pri" disabled={busy}>{busy ? 'Entrando…' : 'Entrar'}</button>
    {second && <button type="button" className="btn link" onClick={() => { setSecond(false); setPassword(''); }}>Usar otra cuenta</button>}
    {!second && <p className="dim mid">¿Olvidaste tu contraseña? Pide a administración un enlace nuevo.</p>}
  </form>;
}
export const DOCS: [string, string][] = [['V', 'V'], ['E', 'E'], ['P', 'Pasaporte'], ['M', 'Menor']];
function TicketLogin() {
  const me = useMe(), [f, set] = useState({ email: '', type: 'V', number: '', firstName: '', lastName: '' }), [sent, setSent] = useState(false), [code, setCode] = useState(''), { busy, error, run } = useAction();
  const minor = f.type === 'M', who = { email: f.email, document: { type: f.type, number: f.number }, ...(minor ? { firstName: f.firstName, lastName: f.lastName } : {}) };
  const ask = () => run(async () => { await post('/auth/participant/request-code', who); setSent(true); });
  if (sent) return <form className="stack g16" onSubmit={submit(() => run(async () => { await post('/auth/participant/verify', { ...who, code: code.trim() }); await me.refresh(); }))}>
    <p className="soft">Si los datos coinciden con un boleto, enviamos un código a <strong>{f.email}</strong>. Vence en 10 minutos.</p>
    <Field label="Código de 6 dígitos" value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" maxLength={6} autoFocus required />
    <Problem>{error}</Problem><button className="pri" disabled={busy}>Entrar</button><button type="button" className="btn link" onClick={() => { setSent(false); setCode(''); }}>Corregir los datos o pedir otro código</button></form>;
  return <form className="stack g16" onSubmit={submit(ask)}>
    <Field label="Correo electrónico" type="email" autoComplete="email" value={f.email} onChange={(e) => set({ ...f, email: e.target.value })} required hint="El que diste al comprar" />
    <DocumentInput type={f.type} number={f.number} set={(type, number) => set({ ...f, type, number })} />
    {minor && <div className="two"><Field label="Nombre del menor" value={f.firstName} onChange={(e) => set({ ...f, firstName: e.target.value })} required /><Field label="Apellido del menor" value={f.lastName} onChange={(e) => set({ ...f, lastName: e.target.value })} required /></div>}
    <Problem>{error}</Problem><button className="pri" disabled={busy}>{busy ? 'Enviando…' : 'Enviarme un código'}</button></form>;
}
export function DocumentInput({ type, number, set, error }: { type: string; number: string; set: (type: string, number: string) => void; error?: string }) {
  return <div className="field"><span>{type === 'P' ? 'Pasaporte' : type === 'M' ? 'Cédula del representante' : 'Cédula'}</span><div className="row g8">
    <select className="input" style={{ width: type === 'P' ? 122 : type === 'M' ? 104 : 74, flex: 'none', padding: '0 8px' }} aria-label="Tipo de documento" value={type} onChange={(e) => set(e.target.value, number)}>{DOCS.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select>
    <input className="input grow" aria-label="Número de documento" aria-invalid={!!error} value={number} onChange={(e) => set(type, e.target.value)} inputMode={type === 'P' ? 'text' : 'numeric'} autoComplete="off" minLength={4} maxLength={20} required /></div>{error && <span className="err">{error}</span>}</div>;
}
function NoMail({ back }: { back: () => void }) {
  const [error, setError] = useState('');
  const enter = (c: string) => /^IW1\.[\w-]{43}$/.test(c) ? (location.hash = c, go('/mi-boleto#' + c)) : setError(c.startsWith('IW-') ? 'Ese es el código escrito. Escanea el dibujo QR de tu boleto.' : 'Ese QR no es de un boleto de Isekai World.');
  return <div className="phone"><header><button type="button" className="back" aria-label="Volver" onClick={back}><Icon d={ICON.back} /></button><h1 className="grow">Boleto sin correo</h1><Logo /></header><main>
    <p className="soft">Escanea el QR de tu boleto. Si lo tienes en este teléfono, sube una captura.</p>
    <Scanner onCode={enter} hint="Apunta al código QR de tu boleto" /><Problem>{error}</Problem>
    <label className="btn" style={{ position: 'relative', minHeight: 52 }}>Subir una captura<input type="file" accept="image/*" style={{ position: 'absolute', inset: 0, opacity: 0, width: '100%' }} onChange={async (e) => { const f = e.target.files?.[0]; e.target.value = ''; if (!f) return; const c = await readImage(f).catch(() => null); if (c) enter(c); else setError('No encontramos un QR en esa imagen. Prueba con una captura donde se vea completo.'); }} /></label>
  </main></div>;
}

/** Enlace personal del correo o del PDF. La clave viaja en el #, que nunca llega a los registros del servidor. */
export function TicketLink() {
  const me = useMe(), [error, setError] = useState('');
  useEffect(() => {
    const token = location.hash.slice(1);
    history.replaceState(null, '', '/mi-boleto');
    if (!token) { go(me.kind === 'participant' ? '/pase' : '/entrar', { replace: true }); return; }
    if (me.user) { setError('Este teléfono tiene abierta una sesión del equipo. Ciérrala en «Mi cuenta» y vuelve a abrir el enlace.'); return; }
    post('/auth/participant/link', { token }, { safe: true }).then(async () => { await me.refresh(); go('/pase', { replace: true }); }).catch((e) => setError(say(e)));
  }, []);
  return error ? <Frame title="No pudimos abrir tu boleto"><Problem>{error}</Problem><A className="btn" href="/">Ir al inicio</A></Frame> : <Loading />;
}

export function Invitation() {
  const me = useMe(), [token] = useState(() => location.hash.slice(1)), [p, setP] = useState(''), [q, setQ] = useState(''), { busy, error, run, setError } = useAction();
  useEffect(() => { history.replaceState(null, '', '/invitacion'); }, []);
  if (!token) return <Frame title="Falta la invitación" intro="Abre de nuevo el enlace que te enviaron. Si ya creaste tu contraseña, entra normalmente."><A className="pri" href="/entrar">Entrar</A></Frame>;
  return <Frame title="Crea tu contraseña" intro="La usarás para entrar al equipo de Isekai World."><form className="stack g16" onSubmit={submit(() => p !== q ? setError('Las contraseñas no coinciden') : run(async () => { await post('/auth/invite/accept', { token, password: p }); localStorage.setItem('iw-equipo', '1'); await me.refresh(); go('/', { replace: true }); }))}>
    <Field label="Contraseña" type="password" autoComplete="new-password" minLength={12} value={p} onChange={(e) => setP(e.target.value)} required hint="Al menos 12 caracteres. Una frase corta funciona bien." />
    <Field label="Repítela" type="password" autoComplete="new-password" value={q} onChange={(e) => setQ(e.target.value)} required /><Problem>{error}</Problem><button className="pri" disabled={busy}>Guardar y entrar</button></form></Frame>;
}

export function Account() {
  const me = useMe(), u = useUser(), places = placesFor(u);
  return <div className="phone"><header><div className="stack grow g2"><h1>Mi cuenta</h1><span className="dim small">{u.name} · {u.roles.map((r) => ROLE[r] ?? r).join(', ')}</span></div><Logo /></header><main>
    {u.mustEnrollTotp && <p className="note">Tu rol necesita un segundo factor. Actívalo para usar el panel.</p>}
    {!u.mustEnrollTotp && places.map((p) => <A key={p.to} href={p.to} className="btn block" style={{ minHeight: 56 }}>{p.label}</A>)}
    {!u.mustEnrollTotp && !places.length && <p className="note">Tu cuenta todavía no tiene una tienda, un día de check-in ni permisos asignados. Avisa a administración.</p>}
    {u.totpEnabled ? <p className="note ok">Tu segundo factor está activo.</p> : <Enroll />}
    <button type="button" className="btn block" style={{ marginTop: 'auto' }} onClick={me.logout}>Cerrar sesión</button></main></div>;
}
function Enroll() {
  const me = useMe(), [password, setPassword] = useState(''), [k, setK] = useState<{ secret: string; uri: string } | null>(null), [totp, setTotp] = useState(''), { busy, error, run } = useAction();
  if (!k) return <form className="card stack g12" onSubmit={submit(() => run(async () => setK(await post('/auth/totp/enroll', { password }))))}><h2>Segundo factor</h2><p className="soft mid">Además de tu contraseña, pedirá un código de una aplicación como Google Authenticator.</p>
    <Field label="Confirma tu contraseña" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /><Problem>{error}</Problem><button className="pri sm" disabled={busy}>Mostrar código QR</button></form>;
  return <form className="card stack g12" onSubmit={submit(() => run(async () => { await post('/auth/totp/confirm', { totp: totp.replace(/\s/g, '') }); toast('Segundo factor activado'); await me.refresh(); go('/', { replace: true }); }))}><h2>Agrega la cuenta</h2>
    <p className="soft mid">Escanea este código desde la aplicación. Si estás en este mismo teléfono, ábrela con el botón o copia la clave.</p>
    <div style={{ width: 200, alignSelf: 'center' }}><Qr value={k.uri} label="Código para la aplicación de segundo factor" /></div>
    <div className="two"><a className="btn" href={k.uri}>Abrir aplicación</a><button type="button" className="btn" onClick={() => copy(k.secret, 'Clave copiada')}>Copiar clave</button></div>
    <Field label="Código de 6 dígitos" inputMode="numeric" autoComplete="one-time-code" maxLength={7} value={totp} onChange={(e) => setTotp(e.target.value)} required /><Problem>{error}</Problem><button className="pri sm" disabled={busy}>Confirmar</button></form>;
}

export function Privacy() {
  return <div className="phone"><header><button type="button" className="back" aria-label="Volver" onClick={() => history.length > 1 ? history.back() : go('/')}><Icon d={ICON.back} /></button><h1 className="grow">Aviso de privacidad</h1></header><main className="stack g16 soft">
    <p>Isekai World, C.A. usa tus datos para venderte el boleto, comprobar que eres tú al entrar y llevar tu Level Pass.</p>
    <h2 style={{ color: 'var(--ink)' }}>Qué guardamos</h2><p>Nombre, apellido, documento, teléfono y correo del comprador. De quien asiste, nombre, documento y teléfono. De los menores sin cédula, el nombre y documento de su representante. Del pago, el método, la referencia y la foto del comprobante.</p>
    <h2 style={{ color: 'var(--ink)' }}>Quién los ve</h2><p>La tienda que te vende ve los datos que le das y después solo los últimos dígitos de tu documento. El personal de la puerta ve tu nombre y documento para comprobar tu identidad. Los stands del Level Pass ven tu nombre, tu rango y tu XP. Administración puede verlos completos.</p>
    <h2 style={{ color: 'var(--ink)' }}>Cómo se protegen</h2><p>Documento, teléfono y comprobantes se guardan cifrados. Cada consulta o descarga de administración queda registrada.</p>
    <h2 style={{ color: 'var(--ink)' }}>Tus derechos</h2><p>Puedes pedir una copia, una corrección o que eliminemos tus datos escribiendo a Isekai World por sus canales oficiales.</p>
  </main></div>;
}

/** Ventana que pide el segundo factor cuando una acción delicada lo necesita */
export function StepUp({ done }: { done: (ok: boolean) => void }) {
  const [totp, set] = useState(''), { busy, error, run } = useAction(), me = useMe();
  if (me.user && !me.user.totpEnabled) return <div className="stack g16"><p>Esta acción necesita un segundo factor y tu cuenta todavía no lo tiene.</p><button type="button" className="pri sm" onClick={() => { done(false); go('/cuenta'); }}>Activarlo ahora</button></div>;
  return <form className="stack g16" onSubmit={submit(async () => { if (await run(() => api('POST', '/auth/step-up', { totp: totp.replace(/\s/g, '') }))) done(true); else set(''); })}>
    <p className="soft">Escribe el código de tu aplicación. No te lo volveremos a pedir durante 10 minutos.</p>
    <Field label="Código de 6 dígitos" value={totp} onChange={(e) => set(e.target.value)} inputMode="numeric" autoComplete="one-time-code" maxLength={7} autoFocus required /><Problem>{error}</Problem><button className="pri sm" disabled={busy}>Confirmar</button></form>;
}
