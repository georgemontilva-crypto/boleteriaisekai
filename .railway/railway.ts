// Infraestructura de producción en Railway. Se revisa con `railway config plan` y se aplica con `railway config apply`.
// Aquí no hay ningún secreto: Railway los genera la primera vez o los conserva como estén en el panel.
import { bucket, defineRailway, github, postgres, preserve, project, ref, service, type VariableConfig } from 'railway/iac';

/** Dirección definitiva, sin https (por ejemplo, 'boletos.midominio.com'). Vacía: usa la que asigne Railway. */
const DOMAIN = 'boletos.isekaiworld.co';
/** Direcciones anteriores: sus enlaces llevan a DOMAIN */
const OLD_HOSTS = 'web-production-92cde1e7.up.railway.app';
/** Copias de la web. Los días del evento se sube: ver docs/produccion.md */
const WEB_COPIES = 2;
const REGION = 'us-east4-eqdc4a'; // Virginia: la más cercana a Venezuela

const secret = (generator: string): VariableConfig => ({ generator });
const KEY32 = '${{secret(43, "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789+/")}}'; // 32 bytes en base64

export default defineRailway(() => {
  const db = postgres('Postgres', { region: REGION, volume: { backupSchedules: ['DAILY', 'WEEKLY'] } });
  const files = bucket('comprobantes', { region: 'iad' });
  const source = github('georgemontilva-crypto/boleteriaisekai', { branch: 'main', checkSuites: true }); // solo despliega si pasan las pruebas
  const build = { builder: 'DOCKERFILE' as const, dockerfilePath: 'Dockerfile' };
  const origin = DOMAIN ? `https://${DOMAIN}` : 'https://${{web.RAILWAY_PUBLIC_DOMAIN}}';
  const common = {
    NODE_ENV: 'production', APP_ORIGIN: origin,
    STORAGE_DRIVER: 's3', S3_ENDPOINT: ref(files, 'ENDPOINT'), S3_REGION: ref(files, 'REGION'), S3_BUCKET: ref(files, 'BUCKET'), S3_ACCESS_KEY_ID: ref(files, 'ACCESS_KEY_ID'), S3_SECRET_ACCESS_KEY: ref(files, 'SECRET_ACCESS_KEY'),
  };
  const url = (password: string) => 'postgresql://isekai_app:' + password + '@${{Postgres.RAILWAY_PRIVATE_DOMAIN}}:5432/${{Postgres.PGDATABASE}}';

  // Sin acceso público. Antes de arrancar aplica las migraciones: por eso es el único con la conexión de dueño.
  const jobs = service('correos', {
    source, build, start: 'node dist/worker.js', preDeploy: 'npm run release', replicas: { [REGION]: 1 },
    deploy: { restartPolicyType: 'ALWAYS', drainingSeconds: 30 },
    env: {
      ...common, DB_POOL_MAX: '3',
      APP_DB_PASSWORD: secret('${{secret(40)}}'), ENC_KEYS: secret(KEY32), HASH_KEY: secret(KEY32),
      STANDS_URL: 'https://www.isekaiworld.co/api/boleteria/stands', STANDS_KEY: secret(KEY32), // la clave pública sale en el registro y va en la web
      MIGRATION_DATABASE_URL: db.env.DATABASE_URL, DATABASE_URL: url('${{APP_DB_PASSWORD}}'),
      ADMIN_EMAIL: preserve(), ADMIN_NAME: preserve(), RESEND_API_KEY: preserve(), MAIL_FROM: preserve(),
    },
  });
  const web = service('web', {
    source, build, start: 'node dist/server.js', healthcheck: '/api/v1/health', healthcheckTimeout: 300, replicas: { [REGION]: WEB_COPIES },
    deploy: { restartPolicyType: 'ALWAYS', overlapSeconds: 20, drainingSeconds: 40 },
    ...(DOMAIN ? { domains: [{ domain: DOMAIN, port: 3000 }] } : {}),
    env: {
      ...common, OLD_HOSTS, PORT: '3000', DB_POOL_MAX: '10', CLIENT_IP_HEADER: 'x-real-ip', RATE_LIMIT_PER_IP: '6000',
      ENC_KEYS: jobs.env.ENC_KEYS!, HASH_KEY: jobs.env.HASH_KEY!, DATABASE_URL: url('${{correos.APP_DB_PASSWORD}}'),
    },
  });
  return project('isekai-boleteria', { resources: [db, files, jobs, web] });
});
