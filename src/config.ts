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
  /** Direcciones anteriores, separadas por coma y sin https: sus enlaces llevan a APP_ORIGIN */
  OLD_HOSTS: z.string().default('').transform((v) => v.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean)),
  /** Claves de cifrado "id:base64", separadas por coma; una sola clave sin id vale como la 1. La primera cifra; todas descifran (rotación) */
  ENC_KEYS: z.string().transform((v, ctx) => {
    const keys = v.split(',').map((p) => { const [id, k] = p.includes(':') ? p.trim().split(':') : ['1', p.trim()]; return { id: Number(id), key: Buffer.from(k ?? '', 'base64') }; });
    if (!keys.length || new Set(keys.map((k) => k.id)).size !== keys.length || keys.some((k) => !Number.isInteger(k.id) || k.id < 1 || k.id > 255 || k.key.length !== 32)) {
      ctx.addIssue({ code: 'custom', message: 'formato "1:<32 bytes en base64>"' });
      return z.NEVER;
    }
    return keys;
  }),
  /** Clave de huellas (cédulas, tokens). No se puede rotar sin recalcular las huellas */
  HASH_KEY: key32,
  /** Solicitudes por minuto y por dirección IP. Súbelo los días del evento: todo el recinto puede salir por una sola */
  RATE_LIMIT_PER_IP: z.coerce.number().default(6000),
  /** Cabecera donde el proxy de confianza pone la IP real (Railway: x-real-ip). Vacía: se usa la de la conexión */
  CLIENT_IP_HEADER: z.string().toLowerCase().optional(),
  STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
  STORAGE_DIR: z.string().default('./storage'),
  /** Solo para probar la imagen de producción: el disco del servidor se borra en cada despliegue */
  ALLOW_LOCAL_STORAGE: z.stringbool().default(false),
  S3_ENDPOINT: z.string().optional(),
  S3_REGION: z.string().default('auto'),
  /** Railway, AWS y R2 usan el nombre del almacén como subdominio (false). Algunos antiguos lo piden en la ruta (true) */
  S3_PATH_STYLE: z.stringbool().default(false),
  S3_BUCKET: z.string().optional(),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
  /** Stands pagados en la web. Los dos van solo en el servicio de correos; sin ellos la conexión queda apagada */
  STANDS_URL: z.url().optional(),
  STANDS_KEY: key32.optional(),
  RESEND_API_KEY: z.string().optional(),
  MAIL_FROM: z.string().default('Isekai World <boletos@isekaiworld.co>'),
}).superRefine((c, ctx) => {
  if (c.STORAGE_DRIVER === 's3' && !(c.S3_ENDPOINT && c.S3_BUCKET && c.S3_ACCESS_KEY_ID && c.S3_SECRET_ACCESS_KEY)) {
    ctx.addIssue({ code: 'custom', message: 'STORAGE_DRIVER=s3 necesita S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID y S3_SECRET_ACCESS_KEY' });
  }
  if (c.NODE_ENV === 'production' && c.STORAGE_DRIVER === 'local' && !c.ALLOW_LOCAL_STORAGE) ctx.addIssue({ code: 'custom', message: 'STORAGE_DRIVER=local perdería los comprobantes en cada despliegue: usa s3' });
  if (!c.STANDS_URL !== !c.STANDS_KEY) ctx.addIssue({ code: 'custom', message: 'STANDS_URL y STANDS_KEY van juntas' });
  if (c.NODE_ENV === 'production' && c.STANDS_URL && !c.STANDS_URL.startsWith('https://')) ctx.addIssue({ code: 'custom', message: 'STANDS_URL debe usar https en producción' });
  if (c.APP_ORIGIN.endsWith('/')) ctx.addIssue({ code: 'custom', message: 'APP_ORIGIN va sin barra al final' });
  if (c.NODE_ENV === 'production' && !c.APP_ORIGIN.startsWith('https://')) ctx.addIssue({ code: 'custom', message: 'APP_ORIGIN debe usar https en producción' });
});

export type Config = z.output<typeof schema>;

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const r = schema.safeParse(env);
  if (!r.success) throw new Error('Configuración inválida:\n' + r.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n'));
  return r.data;
}
