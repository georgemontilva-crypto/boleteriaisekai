import { useEffect, useRef, useState } from 'react';
import { api, save } from '../api.ts';
import { Check, Field, Loading, Problem, Select, State, Ticket, toast, useAction, useData, type Design, type Layout } from '../ui.tsx';
import { Page, Panel } from './kit.tsx';

type Key = 'qr' | 'type' | 'date' | 'name' | 'code';
const PARTS: [Key, string][] = [['qr', 'Código QR'], ['type', 'Tipo de entrada'], ['date', 'Fecha del evento'], ['name', 'Nombre del asistente'], ['code', 'Identificador del boleto']];
const SAMPLE = 'IW1.' + 'MUESTRA-SIN-VALIDEZ-'.repeat(3).slice(0, 43);

export function Template() {
  const { data, error: loadError, reload } = useData<{ typeId: string; name: string; singleDay: boolean; saved: boolean; design: Design }[]>('/tickets/templates'), [id, setId] = useState(''), t = data?.find((x) => x.typeId === id) ?? data?.[1] ?? data?.[0];
  const [design, setDesign] = useState<Design | null>(null), [dirty, setDirty] = useState(false), [part, setPart] = useState<Key>('qr'), { busy, error, run, setError } = useAction(), box = useRef<HTMLDivElement>(null);
  useEffect(() => { if (t) { setDesign(t.design); setDirty(false); setError(''); } }, [t?.typeId, data]);
  if (!t || !design) return <Loading error={loadError} retry={reload} />;
  const l = design.layout, edit = (x: Partial<Layout>) => { setDesign({ ...design, layout: { ...l, ...x } }); setDirty(true); }, cur = l[part], move = (x: object) => edit({ [part]: { ...cur, ...x } });
  const drag = (e: React.PointerEvent) => { if (e.type === 'pointerdown') (e.target as Element).setPointerCapture(e.pointerId); else if (!e.buttons) return; const b = box.current!.getBoundingClientRect(), r = (v: number) => Math.round(Math.max(0, Math.min(100, v)) * 2) / 2; move({ x: r((e.clientX - b.left) / b.width * 100), y: r((e.clientY - b.top) / b.height * 100) }); };
  const upload = (f?: File) => f && run(async () => { const form = new FormData(); form.append('file', await toImage(f), 'arte'); const x = await api<Design>('POST', `/tickets/templates/${t.typeId}/art`, undefined, { form }); setDesign({ ...x, layout: l }); toast(dirty ? 'Arte subido. Guarda la plantilla para conservar las posiciones.' : 'Arte subido'); if (!dirty) reload(); });
  const range = (label: string, k: 'x' | 'y' | 'size', min: number, max: number) => <label className="field"><span className="row between">{label}<span style={{ fontVariantNumeric: 'tabular-nums' }}>{cur[k]} %</span></span><input type="range" min={min} max={max} step={0.5} value={cur[k]} onChange={(e) => move({ [k]: Number(e.target.value) })} /></label>;
  return <Page title="Diseño del boleto" sub="El arte original no se modifica: el QR y los datos se colocan encima." actions={<><button type="button" className="btn" disabled={busy} onClick={() => run(async () => save(await api<Blob>('POST', `/tickets/templates/${t.typeId}/preview.pdf`, l, { blob: true }), 'prueba-de-boleto.pdf'))}>Descargar prueba</button><button type="button" className="pri sm" disabled={busy || !dirty} onClick={() => run(async () => { await api('PUT', '/tickets/templates/' + t.typeId, l); toast('Plantilla guardada'); reload(); })}>{dirty ? 'Guardar plantilla' : 'Guardada'}</button></>}>
    <Problem>{error}</Problem>
    <div className="cols" style={{ ['--min' as any]: '340px' }}>
      <div className="panel" style={{ alignItems: 'center' }}><div ref={box} style={{ width: '100%', maxWidth: 360, touchAction: 'none', cursor: 'move', userSelect: 'none' }} onPointerDown={drag} onPointerMove={drag} aria-hidden="true"><Ticket design={design} qr={SAMPLE} name="Luis Fernández" type={t.name} code="IW-MUESTRA" date={t.singleDay ? 'Sábado 14 de agosto de 2027' : '14 y 15 de agosto de 2027'} /></div><span className="dim small">Datos de muestra. Toca o arrastra para mover: «{PARTS.find((p) => p[0] === part)![1]}»</span></div>
      <div className="stack g20">
        <Panel title="Arte"><Select label="Boleto" value={t.typeId} onChange={(e) => { if (!dirty || confirm('Hay cambios sin guardar en esta plantilla. ¿Descartarlos?')) setId(e.target.value); }} options={data!.map((x) => [x.typeId, x.name + (x.design.artUrl ? '' : ' (diseño provisional)')])} />
          <label className="btn" style={{ position: 'relative', minHeight: 52 }}>{busy ? 'Trabajando…' : design.artUrl ? 'Cambiar el diseño' : 'Subir diseño'}<input type="file" accept="image/png,image/jpeg,image/webp,application/pdf" disabled={busy} style={{ position: 'absolute', inset: 0, opacity: 0, width: '100%' }} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; upload(f); }} /></label><p className="dim small">PNG, JPG, WEBP o PDF (primera página). Recomendado: 1080 por 1920 píxeles.{design.artUrl ? ` Actual: ${design.width} por ${design.height}.` : ''}</p></Panel>
        <Panel title="Posición"><Select label="Qué mover" value={part} onChange={(e) => setPart(e.target.value as Key)} options={PARTS} />{range('Tamaño', 'size', part === 'qr' ? 28 : 2, part === 'qr' ? 80 : 16)}{range('Horizontal', 'x', 0, 100)}{range('Vertical', 'y', 0, 100)}<button type="button" className="btn" onClick={() => move({ x: 50 })}>Centrar a lo ancho</button>
          {part === 'qr' && (l.qr.size >= 38 ? <State tone="ok">Tamaño cómodo para la puerta</State> : <State tone="warn">Pequeño: obliga a acercar el teléfono</State>)}</Panel>
        <Panel title="Datos impresos"><div>{PARTS.slice(1).map(([k, n]) => <Check key={k} on={l[k as 'name'].on} set={(on) => edit({ [k]: { ...l[k], on } })}>{n}</Check>)}</div><Field label="Color del texto"><input type="color" className="input" style={{ padding: 6 }} value={l.color} onChange={(e) => edit({ color: e.target.value })} /></Field></Panel>
      </div></div></Page>;
}
/** Un PDF se convierte en imagen aquí mismo; el servidor solo recibe imágenes. */
async function toImage(f: File): Promise<Blob> {
  if (f.type !== 'application/pdf') return f;
  const pdfjs = await import('pdfjs-dist'); pdfjs.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
  const page = await (await pdfjs.getDocument({ data: await f.arrayBuffer() }).promise).getPage(1), v = page.getViewport({ scale: 1 }), view = page.getViewport({ scale: 1600 / v.width }), c = document.createElement('canvas');
  c.width = view.width; c.height = view.height;
  await page.render({ canvas: c, viewport: view, background: '#ffffff' }).promise;
  return new Promise((ok, no) => c.toBlob((b) => b ? ok(b) : no(new Error('pdf')), 'image/jpeg', 0.92));
}
