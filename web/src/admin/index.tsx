import { useEffect, useState, type ReactNode } from 'react';
import { placesFor } from '../access.tsx';
import { ROLE } from '../format.ts';
import { A, can, ICON, Icon, Logo, useUser } from '../ui.tsx';
import { Batches } from './batches.tsx';
import { Accounts, Schedule } from './config.tsx';
import { LevelPass, Raffle } from './game.tsx';
import { Orders } from './orders.tsx';
import { Reports, Summary } from './reports.tsx';
import { Sales } from './sales.tsx';
import { Team } from './team.tsx';
import { Template } from './template.tsx';

const NAV: { group: string; items: { to: string; label: string; perm: string; el: () => ReactNode }[] }[] = [
  { group: '', items: [{ to: '/admin', label: 'Resumen', perm: 'reports.read', el: () => <Summary /> }] },
  { group: 'Boletería', items: [
    { to: '/admin/lotes', label: 'Generador de boletería', perm: 'tickets.manage', el: () => <Batches /> }, { to: '/admin/boleto', label: 'Diseño del boleto', perm: 'tickets.manage', el: () => <Template /> },
    { to: '/admin/pedidos', label: 'Pedidos de la web', perm: 'payments.review', el: () => <Orders /> },
    { to: '/admin/ventas', label: 'Ventas y asistentes', perm: 'sales.read_all', el: () => <Sales /> }, { to: '/admin/cobros', label: 'Cuentas de cobro', perm: 'payments.manage', el: () => <Accounts /> }] },
  { group: 'Evento', items: [
    { to: '/admin/fechas', label: 'Fechas y módulos', perm: 'events.manage', el: () => <Schedule /> }, { to: '/admin/level-pass', label: 'Level Pass', perm: 'missions.manage', el: () => <LevelPass /> }, { to: '/admin/sorteo', label: 'Sorteo final', perm: 'raffle.manage', el: () => <Raffle /> }] },
  { group: 'Control', items: [
    { to: '/admin/equipo', label: 'Tiendas y permisos', perm: 'shops.manage', el: () => <Team /> }, { to: '/admin/personas', label: 'Personas', perm: 'users.manage', el: () => <Team people /> }, { to: '/admin/reportes', label: 'Reportes y auditoría', perm: 'reports.read', el: () => <Reports /> }] },
];

export default function Admin({ path }: { path: string }) {
  const u = useUser(), [open, setOpen] = useState(false), groups = NAV.map((g) => ({ ...g, items: g.items.filter((i) => can(u, i.perm)) })).filter((g) => g.items.length), all = groups.flatMap((g) => g.items), here = all.find((i) => i.to === path) ?? (path === '/admin' ? all[0] : undefined);
  useEffect(() => { setOpen(false); document.title = `${here?.label ?? 'Administración'} · Isekai World`; return () => { document.title = 'Isekai World'; }; }, [path]);
  return <div className={'admin' + (open ? ' open' : '')}>
    <div className="topbar"><button type="button" className="btn icon" aria-expanded={open} aria-label="Menú" onClick={() => setOpen(!open)}><Icon d={open ? ICON.close : ICON.menu} /></button><strong className="display grow" style={{ fontSize: 18 }}>{here?.label ?? 'Administración'}</strong><Logo size={40} /></div>
    <nav aria-label="Administración"><div className="row g12" style={{ padding: '0 8px 12px' }}><Logo size={40} /><strong className="display" style={{ fontWeight: 800, fontSize: 18 }}>Isekai World</strong></div>
      {groups.map((g) => <div key={g.group} className="stack g2">{g.group && <span className="group">{g.group}</span>}{g.items.map((i) => <A key={i.to} href={i.to} aria-current={i === here ? 'page' : undefined} onClick={() => setOpen(false)}>{i.label}</A>)}</div>)}
      <div className="stack g2" style={{ marginTop: 'auto', paddingTop: 16 }}>{can(u, 'sales.create') && <A href="/vender">Nueva venta</A>}{placesFor(u).filter((p) => p.to !== '/admin').map((p) => <A key={p.to} href={p.to}>{p.label}</A>)}<A href="/cuenta">Mi cuenta</A><span className="dim small" style={{ padding: '8px 12px 0' }}>{u.name}<br />{u.roles.map((r) => ROLE[r] ?? r).join(', ')}</span></div></nav>
    <main key={path}>{here ? here.el() : <><h1>No encontramos esa página</h1><p className="soft">Puede que no tengas permiso para verla. Elige otra en el menú.</p></>}</main>
  </div>;
}
