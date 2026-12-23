import type { FastifyInstance } from 'fastify';
import type { AuthStatusResponse } from '../../../shared/types.js';
import type { AuthService } from '../middleware/auth.js';

export function registerAuthRoutes(app: FastifyInstance, auth: AuthService): void {
  app.get('/api/auth/status', async (req, reply): Promise<AuthStatusResponse> => {
    const authenticated = auth.isRequestAuthenticated(req, reply);
    return {
      authenticated,
      passwordConfigured: auth.isPasswordConfigured(),
    };
  });

  app.post<{ Body: { password?: string } }>('/api/auth/login', async (req, reply) => {
    const rate = auth.checkRateLimit(req);
    if (!rate.allowed) {
      reply.header('Retry-After', String(rate.retryAfterSeconds));
      return reply.code(429).send({
        error: '尝试次数过多，请稍后再试',
        retryAfterSeconds: rate.retryAfterSeconds,
      });
    }

    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!auth.verifyPassword(password)) {
      const fail = auth.recordLoginFailure(req);
      if (fail.retryAfterSeconds > 0) {
        reply.header('Retry-After', String(fail.retryAfterSeconds));
        return reply.code(429).send({
          error: '密码错误次数过多，已临时锁定',
          retryAfterSeconds: fail.retryAfterSeconds,
        });
      }
      return reply.code(401).send({
        error: `密码错误，还可以尝试 ${fail.remaining} 次`,
        remainingAttempts: fail.remaining,
      });
    }

    auth.clearLoginFailures(req);
    auth.setSessionCookie(req, reply);
    return { ok: true };
  });

  app.post('/api/auth/logout', async (_req, reply) => {
    auth.clearSessionCookie(reply);
    return { ok: true };
  });
}
