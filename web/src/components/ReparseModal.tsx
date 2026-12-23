import React, { useState } from 'react';
import { RefreshCw, X } from 'lucide-react';
import {
  DEFAULT_TXT_RULE,
  type BookSummary,
  type ReadingProgress,
  type ReparsePreviewResponse,
  type TxtChapterRule,
} from '../../../shared/types';
import { api } from '../api/client';
import { invalidateBookCache } from '../reader/cache';

interface ReparseModalProps {
  book: BookSummary;
  onClose: () => void;
  onApplied: (book: BookSummary, progress: ReadingProgress | null) => void;
}

const ENCODING_OPTIONS = [
  { value: 'auto', label: '自动识别' },
  { value: 'utf-8', label: 'UTF-8' },
  { value: 'gb18030', label: 'GB18030 / GBK' },
  { value: 'big5', label: 'Big5 (繁体)' },
  { value: 'utf-16le', label: 'UTF-16 LE' },
  { value: 'utf-16be', label: 'UTF-16 BE' },
];

export function ReparseModal({ book, onClose, onApplied }: ReparseModalProps) {
  const initialRule = book.chapterRule ?? DEFAULT_TXT_RULE;
  const [encoding, setEncoding] = useState<string>(book.encoding || 'auto');
  const [preset, setPreset] = useState<TxtChapterRule['preset']>(initialRule.preset);
  const [customPattern, setCustomPattern] = useState<string>(initialRule.customPattern || '');
  const [fallbackChars, setFallbackChars] = useState<number>(initialRule.fallbackChars || 5000);
  const [preview, setPreview] = useState<ReparsePreviewResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const buildRule = (): TxtChapterRule => ({
    preset,
    customPattern: preset === 'custom' ? customPattern.trim() : undefined,
    fallbackChars: Math.max(1000, Math.min(50000, fallbackChars)),
    maxTitleLength: 50,
  });

  const handlePreview = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.reparseTxt(book.id, {
        encoding,
        rule: buildRule(),
        preview: true,
      });
      setPreview(res);
    } catch (err) {
      setError((err as Error).message || '预览失败');
    } finally {
      setBusy(false);
    }
  };

  const handleApply = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.reparseTxt(book.id, {
        encoding,
        rule: buildRule(),
        preview: false,
      });
      await invalidateBookCache(book.id);
      onApplied(res.book, res.progress);
      onClose();
    } catch (err) {
      setError((err as Error).message || '重新解析失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="fixed inset-0 bg-black/40" onClick={onClose} />
      <div className="relative z-10 flex max-h-[88dvh] w-full max-w-lg flex-col rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-xl">
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
          <div>
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">重新分章与编码</h3>
            <p className="mt-0.5 truncate text-xs text-[var(--text-secondary)]">
              {book.title}（原阅读位置会自动迁移到新目录）
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-muted)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4 text-sm">
          {/* Encoding */}
          <div>
            <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
              文本编码（当前：{book.encoding || '未知'}）
            </label>
            <select
              value={encoding}
              onChange={(e) => setEncoding(e.target.value)}
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-page)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
            >
              {ENCODING_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>

          {/* Preset Rule */}
          <div>
            <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
              分章规则
            </label>
            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  { id: 'default', label: '默认中英文章回' },
                  { id: 'numeric', label: '包含纯数字序号' },
                  { id: 'custom', label: '自定义正则' },
                  { id: 'length', label: '按字数切分' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setPreset(opt.id)}
                  className={`rounded-lg border px-3 py-2 text-xs transition ${
                    preset === opt.id
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-medium text-[var(--accent)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-page)] text-[var(--text-primary)]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {preset === 'custom' && (
            <div>
              <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
                行匹配正则表达式（JS RegExp，匹配单行章节标题）
              </label>
              <input
                type="text"
                value={customPattern}
                onChange={(e) => setCustomPattern(e.target.value)}
                placeholder="例如：^【第.+章】|^第[0-9]+节"
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-page)] px-3 py-2 font-mono text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
              />
            </div>
          )}

          <div>
            <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
              {preset === 'length' ? '每节字数' : '无法识别章节时的兜底切分字数'}
            </label>
            <input
              type="number"
              min={1000}
              max={50000}
              step={500}
              value={fallbackChars}
              onChange={(e) => setFallbackChars(Number(e.target.value) || 5000)}
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-page)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
            />
          </div>

          {error && (
            <div className="rounded-lg border border-red-400/40 bg-red-500/10 px-3 py-2 text-xs text-red-600 dark:text-red-300">
              {error}
            </div>
          )}

          {preview && (
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-page)] p-3">
              <div className="mb-2 flex items-center justify-between text-xs text-[var(--text-secondary)]">
                <span>
                  预览结果：共 <strong className="text-[var(--accent)]">{preview.chapterCount}</strong> 章
                </span>
                <span>编码：{preview.encoding}</span>
              </div>
              <div className="max-h-40 space-y-1 overflow-y-auto text-xs text-[var(--text-primary)]">
                {preview.samples.map((s) => (
                  <div
                    key={s.chapterIndex}
                    className="flex items-center justify-between rounded px-2 py-1 odd:bg-[var(--bg-surface)]"
                  >
                    <span className="truncate pr-2">
                      {s.chapterIndex + 1}. {s.title}
                    </span>
                    <span className="shrink-0 tabular-nums text-[var(--text-tertiary)]">
                      {s.charLength} 字
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2.5 border-t border-[var(--border-subtle)] px-5 py-3">
          <button
            type="button"
            disabled={busy}
            onClick={() => void handlePreview()}
            className="flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-page)] px-3.5 py-2 text-xs font-medium text-[var(--text-primary)] transition hover:border-[var(--accent)] disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} />
            预览分章
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleApply()}
            className="rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-medium text-white transition hover:bg-[var(--accent-hover)] disabled:opacity-50"
          >
            确认应用
          </button>
        </div>
      </div>
    </div>
  );
}
