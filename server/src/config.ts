import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface AppConfig {
  port: number;
  host: string;
  dataDir: string;
  booksDir: string;
  dbPath: string;
  authPassword: string;
  sessionSecret: string;
  trustProxy: boolean;
  maxUploadBytes: number;
  sessionMaxAgeSeconds: number;
  loginMaxAttempts: number;
  loginLockWindowMs: number;
}

function loadOrCreateSessionSecret(dataDir: string, envSecret?: string): string {
  if (envSecret && envSecret.trim().length >= 16) {
    return envSecret.trim();
  }
  fs.mkdirSync(dataDir, { recursive: true });
  const secretFile = path.join(dataDir, '.secret');
  try {
    const existing = fs.readFileSync(secretFile, 'utf8').trim();
    if (existing.length >= 32) {
      return existing;
    }
  } catch {
    // file does not exist yet
  }
  const generated = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(secretFile, generated, { mode: 0o600 });
  return generated;
}

export function loadConfig(): AppConfig {
  const dataDir = path.resolve(process.env.DATA_DIR || path.join(process.cwd(), 'data'));
  const booksDir = path.join(dataDir, 'books');
  const dbPath = path.join(dataDir, 'tfread.db');

  fs.mkdirSync(booksDir, { recursive: true });

  const port = Number(process.env.PORT) || 3000;
  const maxUploadMb = Math.max(10, Number(process.env.MAX_UPLOAD_MB) || 100);
  const authPassword = (process.env.AUTH_PASSWORD ?? '').trim();
  const sessionSecret = loadOrCreateSessionSecret(dataDir, process.env.SESSION_SECRET);
  const trustProxy = (process.env.TRUST_PROXY ?? 'true').toLowerCase() !== 'false';

  return {
    port,
    host: process.env.HOST || '0.0.0.0',
    dataDir,
    booksDir,
    dbPath,
    authPassword,
    sessionSecret,
    trustProxy,
    maxUploadBytes: maxUploadMb * 1024 * 1024,
    sessionMaxAgeSeconds: 90 * 24 * 60 * 60, // 90 days rolling session
    loginMaxAttempts: 5,
    loginLockWindowMs: 15 * 60 * 1000, // 15 minutes
  };
}
