import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { Config } from './config.ts';
import type { Crypto } from './crypto.ts';

/** Archivos privados. Se cifran antes de salir del servidor: quien vea el almacén no ve los comprobantes. */
export interface Storage { put(key: string, data: Buffer): Promise<void>; get(key: string): Promise<Buffer> }

export function makeStorage(cfg: Config, crypto: Crypto): Storage {
  if (cfg.STORAGE_DRIVER === 's3') {
    const s3 = new S3Client({
      endpoint: cfg.S3_ENDPOINT!, region: cfg.S3_REGION, forcePathStyle: cfg.S3_PATH_STYLE, requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED',
      credentials: { accessKeyId: cfg.S3_ACCESS_KEY_ID!, secretAccessKey: cfg.S3_SECRET_ACCESS_KEY! },
    });
    return {
      async put(Key, data) { await s3.send(new PutObjectCommand({ Bucket: cfg.S3_BUCKET!, Key, Body: crypto.encrypt(data), ContentType: 'application/octet-stream' })); },
      async get(Key) {
        const r = await s3.send(new GetObjectCommand({ Bucket: cfg.S3_BUCKET!, Key }));
        return crypto.decryptBytes(Buffer.from(await r.Body!.transformToByteArray()));
      },
    };
  }
  // Solo desarrollo o una única copia del servidor: el disco no se comparte entre copias
  const path = (key: string) => join(cfg.STORAGE_DIR, key.replaceAll('/', '_'));
  return {
    async put(key, data) { await mkdir(cfg.STORAGE_DIR, { recursive: true }); await writeFile(path(key), crypto.encrypt(data), { mode: 0o600 }); },
    async get(key) { return crypto.decryptBytes(await readFile(path(key))); },
  };
}
