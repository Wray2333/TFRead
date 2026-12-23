import crypto from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { AppConfig } from '../config.js';

export const SESSION_COOKIE_NAME = 'tfread_session';

interface AttemptRecord {
  failures: number;
  lockedUntil: number;
  lastAttemptAt: number;
}

export class AuthService {
  private readonly attempts = new Map<string, AttemptRecord>();

  constructor(private readonly config: AppConfig) {}

  isPasswordConfigured(): boolean {
    return this.config.authPassword.length > 0;
  }

  private hashValue(value: string): Buffer {
    return crypto.createHash('sha256').update(value, 'utf8').digest();
  }

  verifyPassword(candidate: string): boolean {
    if (!this.isPasswordConfigured()) {
      return true;
    }
    const a = this.hashValue(candidate);
    const b = this.hashValue(this.config.authPassword);
    return crypto.timingSafeEqual(a, b);
  }

  private getClientIp(req: FastifyRequest): string {
    return req.ip || 'unknown';
  }

  checkRateLimit(req: FastifyRequest): { allowed: boolean; retryAfterSeconds: number } {
    const ip = this.getClientIp(req);
    const now = Date.now();
    const record = this.attempts.get(ip);
    if (!record) {
      return { allowed: true, retryAfterSeconds: 0 };
    }
    if (record.lockedUntil > now) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((record.lockedUntil - now) / 1000)),
      };
    }
    if (now - record.lastAttemptAt > this.config.loginLockWindowMs) {
      this.attempts.delete(ip);
    }
    return { allowed: true, retryAfterSeconds: 0 };
  }

  recordLoginFailure(req: FastifyRequest): { remaining: number; retryAfterSeconds: number } {
    const ip = this.getClientIp(req);
    const now = Date.now();
    const prev = this.attempts.get(ip);
    const failures =
      prev && now - prev.lastAttemptAt <= this.config.loginLockWindowMs ? prev.failures + 1 : 1;

    let lockedUntil = 0;
    if (failures >= this.config.loginMaxAttempts) {
      lockedUntil = now + this.config.loginLockWindowMs;
    }

    this.attempts.set(ip, { failures, lockedUntil, lastAttemptAt: now });

    // Periodic cleanup to keep map tiny
    if (this.attempts.size > 1000) {
      for (const [key, val] of this.attempts.entries()) {
        if (now - val.lastAttemptAt > this.config.loginLockWindowMs && val.lockedUntil <= now) {
          this.attempts.delete(key);
        }
      }
    }

    return {
      remaining: Math.max(0, this.config.loginMaxAttempts - failures),
      retryAfterSeconds: lockedUntil > now ? Math.ceil((lockedUntil - now) / 1000) : 0,
    };
  }

  clearLoginFailures(req: FastifyRequest): void {
    this.attempts.delete(this.getClientIp(req));
  }

  createSessionToken(): string {
    const issuedAt = Math.floor(Date.now() / 1000);
    const expiresAt = issuedAt + this.config.sessionMaxAgeSeconds;
    const nonce = crypto.randomBytes(12).toString('base64url');
    // Bind session to current password hash prefix so changing AUTH_PASSWORD invalidates old sessions
    const pwdDigest = crypto
      .createHash('sha256')
      .update(this.config.authPassword)
      .digest('base64url')
      .slice(0, 12);
    const payload = `${expiresAt}.${nonce}.${pwdDigest}`;
    const sig = crypto
      .createHmac('sha256', this.config.sessionSecret)
      .update(payload)
      .digest('base64url');
    return `${payload}.${sig}`;
  }

  verifySessionToken(token: string | undefined): { valid: boolean; shouldRenew: boolean } {
    if (!this.isPasswordConfigured()) {
      return { valid: true, shouldRenew: false };
    }
    if (!token) {
      return { valid: false, shouldRenew: false };
    }
    const parts = token.split('.');
    if (parts.length !== 4) {
      return { valid: false, shouldRenew: false };
    }
    const [expStr, nonce, pwdDigest, sig] = parts;
    const expiresAt = Number(expStr);
    const nowSec = Math.floor(Date.now() / 1000);
    if (!Number.isFinite(expiresAt) || expiresAt <= nowSec) {
      return { valid: false, shouldRenew: false };
    }

    const expectedPwdDigest = crypto
      .createHash('sha256')
      .update(this.config.authPassword)
      .digest('base64url')
      .slice(0, 12);
    if (pwdDigest !== expectedPwdDigest) {
      return { valid: false, shouldRenew: false };
    }

    const payload = `${expStr}.${nonce}.${pwdDigest}`;
    const expectedSig = crypto
      .createHmac('sha256', this.config.sessionSecret)
      .update(payload)
      .digest('base64url');

    const a = Buffer.from(sig);
    const b = Buffer.from(expectedSig);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return { valid: false, shouldRenew: false };
    }

    // Sliding renewal when less than 60 days remain
    const shouldRenew = expiresAt - nowSec < this.config.sessionMaxAgeSeconds * 0.67;
    return { valid: true, shouldRenew };
  }

  private isSecureRequest(req: FastifyRequest): boolean {
    const proto = req.headers['x-forwarded-proto'];
    if (typeof proto === 'string' && proto.split(',')[0].trim() === 'https') {
      return true;
    }
    return req.protocol === 'https';
  }

  setSessionCookie(req: FastifyRequest, reply: FastifyReply): void {
    const token = this.createSessionToken();
    reply.setCookie(SESSION_COOKIE_NAME, token, {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      secure: this.isSecureRequest(req),
      maxAge: this.config.sessionMaxAgeSeconds,
    });
  }

  clearSessionCookie(reply: FastifyReply): void {
    reply.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
  }

  isRequestAuthenticated(req: FastifyRequest, reply?: FastifyReply): boolean {
    const token = req.cookies?.[SESSION_COOKIE_NAME];
    const check = this.verifySessionToken(token);
    if (check.valid && check.shouldRenew && reply) {
      this.setSessionCookie(req, reply);
    }
    return check.valid;
  }
}
