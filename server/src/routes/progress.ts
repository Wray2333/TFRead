import type { FastifyInstance } from 'fastify';
import type { UpdateProgressPayload } from '../../../shared/types.js';
import type { BookRepository } from '../db/repositories.js';
import type { ProgressService } from '../services/progressService.js';

export function registerProgressRoutes(
  app: FastifyInstance,
  deps: { books: BookRepository; progress: ProgressService },
): void {
  const { books, progress } = deps;

  app.get<{ Params: { id: string } }>('/api/books/:id/progress', async (req, reply) => {
    const book = books.getBookRow(req.params.id);
    if (!book) {
      return reply.code(404).send({ error: '书籍不存在' });
    }
    reply.header('Cache-Control', 'no-store');
    return { progress: progress.getProgress(req.params.id) };
  });

  app.put<{ Params: { id: string }; Body: UpdateProgressPayload }>(
    '/api/books/:id/progress',
    async (req, reply) => {
      const book = books.getBookRow(req.params.id);
      if (!book) {
        return reply.code(404).send({ error: '书籍不存在' });
      }

      const body = req.body;
      if (
        !body ||
        typeof body.baseVersion !== 'number' ||
        !Number.isInteger(body.baseVersion) ||
        body.baseVersion < 0
      ) {
        return reply.code(400).send({ error: '缺少有效的 baseVersion' });
      }

      const result = progress.updateProgress(req.params.id, {
        ...body,
        locatorType: book.format,
      });

      reply.header('Cache-Control', 'no-store');
      if (result.status === 'conflict') {
        return reply.code(409).send(result);
      }
      return reply.code(200).send(result);
    },
  );

  app.get<{ Params: { id: string } }>('/api/books/:id/progress/history', async (req, reply) => {
    const book = books.getBookRow(req.params.id);
    if (!book) {
      return reply.code(404).send({ error: '书籍不存在' });
    }
    reply.header('Cache-Control', 'no-store');
    return { history: progress.getHistory(req.params.id) };
  });
}
