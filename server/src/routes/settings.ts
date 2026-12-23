import type { FastifyInstance } from 'fastify';
import type { SettingsRepository } from '../db/repositories.js';

const ALLOWED_KEYS = new Set(['theme', 'typography_mobile', 'typography_desktop']);

export function registerSettingsRoutes(app: FastifyInstance, settings: SettingsRepository): void {
  app.get('/api/settings', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    return { settings: settings.getAll() };
  });

  app.put<{ Params: { key: string }; Body: { value: unknown } }>(
    '/api/settings/:key',
    async (req, reply) => {
      const key = req.params.key;
      if (!ALLOWED_KEYS.has(key)) {
        return reply.code(400).send({ error: '不支持的配置项' });
      }
      if (!req.body || !('value' in req.body)) {
        return reply.code(400).send({ error: '缺少 value 字段' });
      }
      const updated = settings.saveKey(
        key as 'theme' | 'typography_mobile' | 'typography_desktop',
        req.body.value,
      );
      return { settings: updated };
    },
  );
}
