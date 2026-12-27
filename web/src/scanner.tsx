import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ICON, Icon } from './ui.tsx';

type Reader = (v: HTMLVideoElement) => Promise<string | null>;
/** Usa el lector del propio teléfono si existe; si no, uno incluido en la aplicación. */
async function makeReader(): Promise<Reader> {
  const B = (window as any).BarcodeDetector;
  if (B && (await B.getSupportedFormats().catch(() => [])).includes('qr_code')) { const b = new B({ formats: ['qr_code'] }); return async (v) => (await b.detect(v).catch(() => []))[0]?.rawValue || null; }
  const read = await imageReader();
  return async (v) => { const s = Math.min(v.videoWidth, v.videoHeight); return s ? read(v, (v.videoWidth - s) / 2, (v.videoHeight - s) / 2, s, s, 640) : null; };
}
async function imageReader() {
  const jsQR = (await import('jsqr')).default as unknown as (d: Uint8ClampedArray, w: number, h: number, o?: object) => { data: string } | null;
  const c = document.createElement('canvas'), g = c.getContext('2d', { willReadFrequently: true })!;
  return async (src: CanvasImageSource, x: number, y: number, w: number, h: number, max: number) => { const k = Math.min(1, max / Math.max(w, h)); c.width = w * k; c.height = h * k; g.drawImage(src, x, y, w, h, 0, 0, c.width, c.height); return jsQR(g.getImageData(0, 0, c.width, c.height).data, c.width, c.height)?.data || null; };
}
/** Lee el QR de una foto o captura guardada en el teléfono */
export async function readImage(f: File) {
  const img = await createImageBitmap(f), read = await imageReader();
  for (const max of [1200, 700, 2000]) { const v = await read(img, 0, 0, img.width, img.height, max); if (v) return v; }
  return null;
}

/** Último código leído. Vive fuera de la pantalla: al volver del resultado, el mismo QR suele seguir ante la cámara. */
let last = { code: '', seen: 0 };

export function Scanner({ onCode, paused, hint }: { onCode: (code: string) => void; paused?: boolean; hint: ReactNode }) {
  const video = useRef<HTMLVideoElement>(null), [on, setOn] = useState(true), [problem, setProblem] = useState(''), [torch, setTorch] = useState<boolean | null>(null);
  const track = useRef<MediaStreamTrack | null>(null), live = useRef({ onCode, paused });
  live.current = { onCode, paused };
  useEffect(() => {
    if (!on) return;
    let stop = false, timer = 0, stream: MediaStream | null = null;
    const start = async () => {
      if (stream || document.hidden) return;
      try {
        if (!navigator.mediaDevices) throw new DOMException('', 'NotFoundError');
        const got = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 1280 } }, audio: false });
        if (stop) { got.getTracks().forEach((t) => t.stop()); return; }
        stream = got; track.current = got.getVideoTracks()[0]!; setProblem('');
        setTorch((track.current.getCapabilities?.() as any)?.torch ? false : null);
        const v = video.current!; v.srcObject = got; await v.play().catch(() => {});
        const read = await makeReader();
        const tick = async () => {
          if (stop) return;
          if (!live.current.paused && v.readyState >= 2 && stream) {
            const code = await read(v), now = Date.now();
            // El código recién leído se ignora hasta que salga de la cámara: si no, volvería a leerse al instante
            if (last.code && now - last.seen > 1500) last.code = '';
            if (code) { const again = code === last.code; last = { code, seen: now }; if (!again && !stop) { navigator.vibrate?.(40); live.current.onCode(code); } }
          } else if (live.current.paused) last.seen = Date.now();
          timer = window.setTimeout(tick, 110);
        };
        last.seen = Date.now();
        tick();
      } catch (e: any) {
        setProblem(e.name === 'NotAllowedError' ? 'La cámara está bloqueada. Permítela en los ajustes del navegador para este sitio, o escribe el código.' : e.name === 'NotReadableError' ? 'Otra aplicación está usando la cámara. Ciérrala e inténtalo de nuevo.' : 'No encontramos una cámara. Escribe el código.');
      }
    };
    const end = () => { clearTimeout(timer); stream?.getTracks().forEach((t) => t.stop()); stream = null; track.current = null; };
    // Al volver de otra aplicación, el teléfono suele haber apagado la cámara
    const back = () => { if (document.hidden) end(); else start(); };
    start(); document.addEventListener('visibilitychange', back);
    return () => { stop = true; end(); document.removeEventListener('visibilitychange', back); };
  }, [on]);
  return <div className="cam">
    {on && !problem && <video ref={video} playsInline muted aria-hidden="true" />}
    {problem || !on ? <div className="say stack g12" role="status"><span>{problem || 'Cámara apagada'}</span><button type="button" className="btn" onClick={() => { setProblem(''); setOn(false); setTimeout(() => setOn(true)); }}>Encender cámara</button></div>
      : <><div className="frame"><svg viewBox="0 0 230 230" fill="none" stroke="currentColor" strokeWidth="6" aria-hidden="true"><path d="M3 50V3h47M180 3h47v47M227 180v47h-47M50 227H3v-47" /></svg></div><span className="sr">{hint}</span>
        {torch !== null && <button type="button" className="btn icon torch" aria-pressed={torch} aria-label="Linterna" onClick={async () => { await track.current?.applyConstraints({ advanced: [{ torch: !torch } as any] }).catch(() => {}); setTorch(!torch); }}><Icon d={ICON.light} /></button>}</>}
  </div>;
}
export function CodeBox({ onCode, placeholder, label, busy }: { onCode: (c: string) => void; placeholder: string; label: string; busy?: boolean }) {
  const [v, set] = useState('');
  return <form className="row g8" onSubmit={(e) => { e.preventDefault(); if (v.trim()) { onCode(v.trim()); set(''); } }}>
    <input className="input grow" aria-label={label} placeholder={placeholder} value={v} onChange={(e) => set(e.target.value)} autoCapitalize="characters" autoComplete="off" spellCheck={false} enterKeyHint="go" /><button className="btn" style={{ minHeight: 50 }} disabled={busy}>Validar</button>
  </form>;
}
