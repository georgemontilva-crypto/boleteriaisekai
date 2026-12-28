import { isIP } from 'node:net';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import Fastify from 'fastify';
import { hasZodFastifySchemaValidationErrors, jsonSchemaTransform, serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import type { App, Deps } from './context.ts';
import { AppError } from './errors.ts';
import { adminRoutes } from './modules/admin.ts';
import { authRoutes } from './modules/auth.ts';
import { checkinRoutes } from './modules/checkin.ts';
import { levelPassRoutes } from './modules/levelpass.ts';
import { reportRoutes } from './modules/reports.ts';
import { salesRoutes } from './modules/sales.ts';
import { standRoutes } from './modules/stands.ts';
import { templateRoutes } from './modules/templates.ts';
import { webSaleRoutes } from './modules/websales.ts';
import { ticketRoutes } from './modules/tickets.ts';
import { sessionGuard } from './session.ts';
import { serveWeb, webPage } from './web.ts';

export async function buildApp(d: Deps, opts: { logger?: boolean | { stream: { write(s: string): void } }; rateLimit?: boolean } = {}) {
  // La IP real la da el proxy en una cabecera que él mismo reescribe. No se usa X-Forwarded-For: la puede traer el cliente.
  const header = d.cfg.CLIENT_IP_HEADER;
  const proxyIp = (r: { headers: Record<string, unknown> }) => { const ip = header ? r.headers[header] : undefined; return typeof ip === 'string' && isIP(ip.trim()) ? ip.trim() : null; };
  const app = Fastify({
    // Sin lo que va después de «?»: ahí viajan nombres y cédulas cuando administración busca
    logger: opts.logger ? { redact: ['err.detail', 'err.where'], ...(typeof opts.logger === 'object' ? opts.logger : {}), serializers: { req: (r: any) => ({ method: r.method, url: r.url.split('?')[0], ip: proxyIp(r) ?? r.ip }) } } : false,
    bodyLimit: 256 * 1024, requestTimeout: 30_000,
    genReqId: () => crypto.randomUUID(),
  }) as unknown as App;
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  if (header) app.addHook('onRequest', async (r) => { const ip = proxyIp(r); if (ip) Object.defineProperty(r, 'ip', { value: ip }); });

  // Al cambiar de dirección, los enlaces ya enviados siguen sirviendo: el navegador conserva lo que va después de «#».
  // Solo páginas. El destino es siempre APP_ORIGIN, así que nadie puede usarlo para mandar a otra web.
  const old = new Set(d.cfg.OLD_HOSTS);
  if (old.size) app.addHook('onRequest', async (r, reply) => {
    const path = r.url.split('?')[0]!;
    if ((r.method === 'GET' || r.method === 'HEAD') && old.has(String(r.headers.host ?? '').toLowerCase()) && path.startsWith('/') && !/^\/(api|assets)\/|\./.test(path)) return reply.header('cache-control', 'no-store').redirect(new URL(r.url.replace(/^\/+/, '/'), d.cfg.APP_ORIGIN).href, 302);
  });

  await app.register(helmet, { contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } }, hsts: { maxAge: 31_536_000, includeSubDomains: true }, crossOriginResourcePolicy: { policy: 'same-origin' } });
  await app.register(cookie);
  // Por conexión solo se corta lo desmedido: en el recinto miles de teléfonos comparten una dirección.
  // Los límites finos van por cuenta (en la base) y en las rutas de acceso.
  if (opts.rateLimit !== false) await app.register(rateLimit, { allowList: (r) => !r.url.startsWith('/api/'), max: d.cfg.RATE_LIMIT_PER_IP, timeWindow: 60_000, errorResponseBuilder: () => new AppError(429, 'too_many_requests', 'Demasiadas solicitudes. Espera un momento.') });
  await app.register(swagger, { openapi: { info: { title: 'Isekai World API', version: '1.0.0', description: 'Las escrituras necesitan la cookie de sesión y la cabecera X-CSRF-Token.' } }, transform: jsonSchemaTransform });

  app.setErrorHandler((e: any, r, reply) => {
    if (e instanceof AppError) return reply.status(e.status).send({ error: e.code, message: e.message, ...e.extra });
    if (hasZodFastifySchemaValidationErrors(e)) {
      return reply.status(400).send({ error: 'validation', message: 'Revisa los datos', fields: e.validation.map((v: any) => ({ field: v.instancePath.replace(/^\//, '').replaceAll('/', '.'), message: v.message })) });
    }
    if (e.statusCode && e.statusCode < 500) return reply.status(e.statusCode).send({ error: 'bad_request', message: 'La solicitud no es válida' });
    // Nunca se filtran detalles internos: el identificador permite encontrarlos en el registro
    if (opts.logger) r.log.error(e); else if (d.cfg.NODE_ENV === 'test') console.error(e);
    return reply.status(500).send({ error: 'internal', message: 'Algo falló de nuestro lado. Inténtalo de nuevo.', requestId: r.id });
  });
  const web = await serveWeb(app);
  app.setNotFoundHandler((r, reply) => web && (r.method === 'GET' || r.method === 'HEAD') && !/^\/(api|assets)\/|\./.test(r.url.split('?')[0]!) ? webPage(reply) : reply.status(404).send({ error: 'not_found', message: 'Esa ruta no existe' }));

  await app.register(async (api) => {
    sessionGuard(api as App, d);
    api.addHook('onSend', async (_r, reply) => { if (!reply.hasHeader('cache-control')) reply.header('cache-control', 'no-store'); });
    authRoutes(api as App, d);
    adminRoutes(api as App, d);
    standRoutes(api as App, d);
    ticketRoutes(api as App, d);
    checkinRoutes(api as App, d);
    levelPassRoutes(api as App, d);
    reportRoutes(api as App, d);
    await salesRoutes(api as App, d);
    webSaleRoutes(api as App, d); // después de salesRoutes: usa su lector de fotos
    templateRoutes(api as App, d);
    api.get('/openapi.json', { config: { access: { perm: 'events.manage' } }, schema: { hide: true } as object }, async () => app.swagger());
    api.get('/health', { config: { access: 'public' }, schema: { hide: true } as object }, async () => ({ ok: true }));
    // Aparte de /health a propósito: si la base falla un momento, reiniciar todas las copias a la vez lo empeoraría
    api.get('/ready', { config: { access: 'public' }, schema: { hide: true } as object }, async () => { await d.db.pool.query('SELECT 1'); return { ok: true }; });
  }, { prefix: '/api/v1' });
  await app.ready();
  return app;
}
