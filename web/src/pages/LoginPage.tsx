import React, { useState } from 'react';
import { BookOpen, Lock } from 'lucide-react';
import { api, ApiError } from '../api/client';

interface LoginPageProps {
  onSuccess: () => void;
}

export function LoginPage({ onSuccess }: LoginPageProps) {
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password.trim() || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await api.login(password);
      onSuccess();
    } catch (err) {
      if (err instanceof ApiError && err.status === 429) {
        const retry =
          err.data && typeof err.data === 'object' && 'retryAfterSeconds' in err.data
            ? Number((err.data as { retryAfterSeconds?: number }).retryAfterSeconds)
            : 0;
        setError(
          retry > 0
            ? `密码错误次数过多，请在 ${Math.ceil(retry / 60)} 分钟后重试`
            : err.message,
        );
      } else {
        setError((err as Error).message || '登录失败');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-[100dvh] w-full flex-col items-center justify-center bg-[var(--bg-page)] px-5 py-10 pt-safe pb-safe">
      <div className="w-full max-w-sm rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-7 shadow-[var(--shadow-soft)]">
        <div className="mb-6 flex flex-col items-center text-center">
          <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent)]">
            <BookOpen className="h-6 w-6" />
          </div>
          <h1
            className="text-xl font-semibold tracking-wide text-[var(--text-primary)]"
            style={{ fontFamily: 'var(--font-serif)' }}
          >
            TFRead · 私人书房
          </h1>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">
            输入访问密码进入你的跨设备书架
          </p>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          <div className="relative">
            <Lock className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-[var(--text-tertiary)]" />
            <input
              type="password"
              autoFocus
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="请输入访问密码"
              className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-page)] py-2.5 pl-10 pr-4 text-sm text-[var(--text-primary)] outline-none transition focus:border-[var(--accent)]"
            />
          </div>

          {error && (
            <div className="rounded-xl border border-red-400/35 bg-red-500/10 px-3.5 py-2 text-xs text-red-600 dark:text-red-300">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting || !password.trim()}
            className="w-full rounded-xl bg-[var(--accent)] py-2.5 text-sm font-medium text-white transition hover:bg-[var(--accent-hover)] disabled:opacity-50"
          >
            {submitting ? '验证中...' : '进入书房'}
          </button>
        </form>
      </div>
    </div>
  );
}
