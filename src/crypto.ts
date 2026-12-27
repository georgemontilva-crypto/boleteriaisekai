import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import type { Config } from './config.ts';

export const sha256 = (v: string | Buffer) => createHash('sha256').update(v).digest();
/** 256 bits aleatorios, seguros para una URL o un QR */
export const newToken = () => randomBytes(32).toString('base64url');

// Sin 0/O, 1/I/L ni U: se dictan y se teclean sin confusiones
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
export const newCode = (prefix: string, n = 8) => prefix + '-' + Array.from({ length: n }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');

export type Crypto = ReturnType<typeof makeCrypto>;
export function makeCrypto(cfg: Pick<Config, 'ENC_KEYS' | 'HASH_KEY'>) {
  const hashKey = Buffer.from(cfg.HASH_KEY, 'base64');
  const main = cfg.ENC_KEYS[0]!;
  return {
    /** Huella con clave: permite buscar sin guardar el dato. `kind` separa los usos. */
    hash: (kind: string, value: string) => createHmac('sha256', hashKey).update(kind + '\0' + value).digest(),
    /** AES-256-GCM: [id de clave][iv 12][tag 16][datos] */
    encrypt(value: string | Buffer) {
      const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', main.key, iv);
      const data = Buffer.concat([c.update(value), c.final()]);
      return Buffer.concat([Buffer.from([main.id]), iv, c.getAuthTag(), data]);
    },
    decryptBytes(blob: Buffer) {
      const k = cfg.ENC_KEYS.find((x) => x.id === blob[0]);
      if (!k) throw new Error('No está la clave de cifrado ' + blob[0]);
      const d = createDecipheriv('aes-256-gcm', k.key, blob.subarray(1, 13));
      d.setAuthTag(blob.subarray(13, 29));
      return Buffer.concat([d.update(blob.subarray(29)), d.final()]);
    },
    decrypt(blob: Buffer) { return this.decryptBytes(blob).toString('utf8'); },
  };
}

// ── Segundo factor (TOTP, RFC 6238: SHA-1, 6 dígitos, 30 s)
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function base32(buf: Buffer) {
  let bits = '';
  for (const b of buf) bits += b.toString(2).padStart(8, '0');
  return (bits.match(/.{1,5}/g) ?? []).map((g) => B32[parseInt(g.padEnd(5, '0'), 2)]).join('');
}
export function totpAt(secret: Buffer, step: number) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', secret).update(msg).digest(), o = h[19]! & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}
/** Devuelve el intervalo del código, o null. Acepta ±30 s y nunca un intervalo ya usado. */
export function verifyTotp(secret: Buffer, code: string, now: Date, lastStep: number) {
  const step = Math.floor(now.getTime() / 30_000);
  for (const s of [step, step - 1, step + 1]) {
    if (s > lastStep && /^\d{6}$/.test(code) && timingSafeEqual(Buffer.from(totpAt(secret, s)), Buffer.from(code))) return s;
  }
  return null;
}
