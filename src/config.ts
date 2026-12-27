import { z } from 'zod';

const key32 = z.string().refine((v) => Buffer.from(v, 'base64').length === 32, 'debe ser una clave de 32 bytes en base64');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().default(3000),
  /** Conexión de la aplicación: un usuario SIN permisos de dueño */
  DATABASE_URL: z.string().min(1),
  DB_POOL_MAX: z.coerce.number().default(10),
  /** Dirección pública de la plataforma; las peticiones de otro origen se rechazan */
  APP_ORIGIN: z.url(),
  /** Claves de cifrado "id:base64", separadas por coma. La primera cifra; todas descifran (rotación) */
  ENC_KEYS: z.string().transform((v, ctx) => {
    const keys = v.split(',').map((p) => { const [id, k] = p.trim().split(':'); return { id: Number(id), key: Buffer.from(k ?? '', 'base64') }; });
    if (!keys.length || keys.some((k) => !Number.isInteger(k.id) || k.id < 1 || k.id > 255 || k.key.length !== 32)) {
      ctx.addIssue({ code: 'custom', message: 'formato "1:<32 bytes en base64>"' });
      return z.NEVER;
    }
    return keys;
  }),
  /** Clave de huellas (cédulas, tokens). No se puede rotar sin recalcular las huellas */
  HASH_KEY: key32,
  /** Solicitudes por minuto y por dirección IP. Súbelo los días del evento: todo el recinto puede salir por una sola */
  RATE_LIMIT_PER_IP: z.coerce.number().default(6000),
  /** Proxies de confianza delante de la aplicación (Railway: 1; con Cloudflare delante: 2) */
  TRUST_PROXY: z.coerce.number().default(1),
  STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
  STORAGE_DIR: z.string().default('./storage'),
  S3_ENDPOINT: z.string().optional(),
  S3_REGION: z.string().default('auto'),
  S3_BUCKET: z.string().optional(),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
  RESEND_API_KEY: z.string().optional(),
  MAIL_FROM: z.string().default('Isekai World <boletos@isekaiworld.co>'),
}).superRefine((c, ctx) => {
  if (c.STORAGE_DRIVER === 's3' && !(c.S3_ENDPOINT && c.S3_BUCKET && c.S3_ACCESS_KEY_ID && c.S3_SECRET_ACCESS_KEY)) {
    ctx.addIssue({ code: 'custom', message: 'STORAGE_DRIVER=s3 necesita S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID y S3_SECRET_ACCESS_KEY' });
  }
  if (c.NODE_ENV === 'production' && !c.APP_ORIGIN.startsWith('https://')) ctx.addIssue({ code: 'custom', message: 'APP_ORIGIN debe usar https en producción' });
});

export type Config = z.output<typeof schema>;

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const r = schema.safeParse(env);
  if (!r.success) throw new Error('Configuración inválida:\n' + r.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n'));
  return r.data;
}
