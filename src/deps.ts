import { loadConfig } from './config.ts';
import type { Deps } from './context.ts';
import { makeCrypto } from './crypto.ts';
import { makeDb } from './db.ts';
import { makeStorage } from './storage.ts';

export function makeDeps(): Deps {
  const cfg = loadConfig(), crypto = makeCrypto(cfg);
  return { cfg, crypto, db: makeDb(cfg.DATABASE_URL, cfg.DB_POOL_MAX), storage: makeStorage(cfg, crypto), now: () => new Date() };
}
