import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { App } from './context.ts';

const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; font-src 'self'; connect-src 'self'; media-src 'self' blob:; manifest-src 'self'; worker-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

/** Sirve la aplicación web ya compilada desde el mismo dominio que la API: una sola cookie y sin CORS. */
export async function serveWeb(app: App, root = fileURLToPath(new URL('../web-dist/', import.meta.url))) {
  if (!existsSync(root + 'index.html')) return false; // en desarrollo la sirve Vite
  await app.register(fastifyStatic, {
    root, wildcard: false, index: false, cacheControl: false,
    setHeaders: (r, path) => { r.header('cache-control', path.includes('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache'); r.header('content-security-policy', CSP); },
  });
  return true;
}
/** Cualquier dirección de la aplicación (por ejemplo /vender) entrega la misma página. */
export const webPage = (reply: any) => reply.header('content-security-policy', CSP).header('permissions-policy', 'camera=(self), microphone=(), geolocation=(), payment=()').header('cache-control', 'no-cache').sendFile('index.html');
