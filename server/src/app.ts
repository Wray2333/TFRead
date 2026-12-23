import fs from 'node:fs';
import path from 'node:path';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import type { AppConfig } from './config.js';
import { closeDatabase, initDatabase, type DB } from './db/index.js';
import { BookRepository, SettingsRepository } from './db/repositories.js';
import { AuthService } from './middleware/auth.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerBookRoutes } from './routes/books.js';
import { registerProgressRoutes } from './routes/progress.js';
import { registerSettingsRoutes } from './routes/settings.js';
import { EpubArchiveManager } from './services/epubService.js';
import { ProgressService } from './services/progressService.js';

const PUBLIC_API_PATHS = new Set(['/api/health', '/api/auth/status', '/api/auth/login']);

export interface AppInstance {
  app: FastifyInstance;
  db: DB;
}

export async function buildApp(
  config: AppConfig,
  options?: { webDistDir?: string; logger?: boolean },
): Promise<AppInstance> {
  const db = initDatabase(config.dbPath);
  const auth = new AuthService(config);
  const books = new BookRepository(db);
  const progress = new ProgressService(db);
  const settings = new SettingsRepository(db);
  const epubManager = new EpubArchiveManager();

  const app = Fastify({
    logger: options?.logger ?? false,
    trustProxy: config.trustProxy,
    bodyLimit: 2 * 1024 * 1024,
  });

  await app.register(cookie);
  await app.register(multipart, {
    limits: {
      fileSize: config.maxUploadBytes,
      files: 30,
    },
  });

  // Auth gate for all protected /api/* endpoints
  app.addHook('onRequest', async (req, reply) => {
    const urlPath = req.url.split('?')[0];
    if (!urlPath.startsWith('/api/')) return;
    if (PUBLIC_API_PATHS.has(urlPath)) return;

    if (!auth.isRequestAuthenticated(req, reply)) {
      return reply.code(401).send({ error: '未登录或会话已过期' });
    }
  });

  app.get('/api/health', async () => ({ status: 'ok', time: Date.now() }));

  registerAuthRoutes(app, auth);
  registerBookRoutes(app, { config, books, progress, epubManager });
  registerProgressRoutes(app, { books, progress });
  registerSettingsRoutes(app, settings);

  // Serve built frontend SPA static assets when available
  const webDistDir = options?.webDistDir;
  if (webDistDir && fs.existsSync(webDistDir)) {
    await app.register(fastifyStatic, {
      root: webDistDir,
      prefix: '/',
      wildcard: false,
      setHeaders(res, filePath) {
        if (filePath.endsWith('sw.js') || filePath.endsWith('index.html')) {
          res.setHeader('Cache-Control', 'no-cache');
        }
      },
    });

    app.setNotFoundHandler(async (req, reply) => {
      if (req.url.startsWith('/api/')) {
        return reply.code(404).send({ error: '接口不存在' });
      }
      return reply.sendFile('index.html');
    });
  }

  app.addHook('onClose', async () => {
    closeDatabase(db);
  });

  return { app, db };
}
