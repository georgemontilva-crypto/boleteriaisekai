import '@fontsource-variable/inter/wght.css';
import '@fontsource-variable/saira/standard.css';
import './styles.css';
import { Component, lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { Account, homeFor, Invitation, Login, Privacy, StepUp, TicketLink } from './access.tsx';
import { ApiError, get, OFFLINE, onSessionLost, onStepUp, post, say, session } from './api.ts';
import { startOffline } from './offline.ts';
import { forgetPass, PassScreen } from './pass.tsx';
import { go, Loading, MeContext, Modal, Toaster, toast, usePath, type Me, type User } from './ui.tsx';

// Cada rol descarga solo sus pantallas
const Admin = lazy(() => import('./admin/index.tsx')), Sale = lazy(() => import('./sale.tsx').then((m) => ({ default: m.Sale }))), CheckIn = lazy(() => import('./checkin.tsx').then((m) => ({ default: m.CheckIn })));
const Buy = lazy(() => import('./buy.tsx').then((m) => ({ default: m.Buy }))), OrderStatus = lazy(() => import('./buy.tsx').then((m) => ({ default: m.OrderStatus })));
const ShopHome = lazy(() => import('./shop.tsx').then((m) => ({ default: m.ShopHome }))), Award = lazy(() => import('./shop.tsx').then((m) => ({ default: m.Award })));

class Guard extends Component<{ children: ReactNode }, { bad: boolean }> {
  override state = { bad: false };
  static getDerivedStateFromError() { return { bad: true }; }
  override render() { return this.state.bad ? <div className="loading"><div className="stack g12" style={{ alignItems: 'center' }}><p>Esta pantalla tuvo un problema.</p><button className="btn" onClick={() => location.reload()}>Recargar</button></div></div> : this.props.children; }
}

function App() {
  const path = usePath(), [s, set] = useState<{ ready: boolean; kind: Me['kind']; user: User | null; error?: string }>({ ready: false, kind: null, user: null }), [asking, setAsking] = useState(false), answer = useRef<((ok: boolean) => void) | null>(null);
  const refresh = useCallback(async () => {
    try { const kind = await session(); set({ ready: true, kind, user: kind === 'user' ? await get<User>('/auth/me') : null }); }
    // Sin señal, un asistente que ya había entrado puede ver el pase guardado en su teléfono
    catch (e) { if (e instanceof ApiError && e.code === OFFLINE && localStorage.getItem('iw-pase')) set({ ready: true, kind: 'participant', user: null }); else set((o) => o.ready ? o : { ...o, error: say(e) }); }
  }, []);
  const logout = useCallback(async () => { try { await post('/auth/logout'); } catch (e) { toast(say(e)); return; } forgetPass(); sessionStorage.clear(); set({ ready: true, kind: null, user: null }); go('/entrar', { replace: true }); }, []);
  useEffect(() => {
    refresh();
    onSessionLost(() => { set({ ready: true, kind: null, user: null }); forgetPass(); toast('Tu sesión terminó. Entra de nuevo.'); go('/entrar', { replace: true }); });
    onStepUp(() => new Promise((ok) => { answer.current = ok; setAsking(true); }));
  }, [refresh]);
  const close = (ok: boolean) => { setAsking(false); answer.current?.(ok); answer.current = null; };
  const me: Me = { ...s, refresh, logout };
  if (!s.ready) return <Loading error={s.error} retry={refresh} />;
  return <MeContext.Provider value={me}><Guard key={path.split('/')[1]}><Suspense fallback={<Loading />}><Screen path={path} me={me} /></Suspense></Guard>{asking && <Modal title="Confirma que eres tú" close={() => close(false)}><StepUp done={close} /></Modal>}<Toaster /></MeContext.Provider>;
}
function Screen({ path, me }: { path: string; me: Me }) {
  if (path === '/privacidad') return <Privacy />;
  if (path === '/invitacion') return <Invitation />;
  if (path === '/mi-boleto') return <TicketLink />;
  if (path === '/entrar') return <Login />;
  if (path === '/comprar') return <Buy />;
  if (path === '/pedido') return <OrderStatus />;
  if (me.kind === 'participant') return path === '/pase' ? <PassScreen /> : <Go to="/pase" />;
  if (!me.user) return <Go to="/entrar" />;
  const u = me.user;
  if (path === '/cuenta') return <Account />;
  if (u.mustEnrollTotp) return <Go to="/cuenta" />;
  if (path === '/vender') return <Sale />;
  if (path === '/otorgar') return <Award />;
  if (path === '/tienda') return <ShopHome />;
  if (path === '/check-in') return <CheckIn />;
  if (path.startsWith('/admin')) return <Admin path={path} />;
  return <Go to={homeFor(u)} />;
}
function Go({ to }: { to: string }) { useEffect(() => { go(to, { replace: true }); }, [to]); return null; }

createRoot(document.getElementById('root')!).render(<App />);
startOffline();
