import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Clock, List, Monitor, Search, Smartphone, X } from 'lucide-react';
import type { ProgressHistoryItem, TxtChapterMeta } from '../../../shared/types';
import type { EpubTocItem } from '../reader/EpubReader';
import { formatRelativeTime } from '../utils/device';

interface TocHistoryDrawerProps {
  open: boolean;
  initialTab?: 'toc' | 'history';
  format: 'txt' | 'epub';
  txtChapters: TxtChapterMeta[];
  epubToc: EpubTocItem[];
  currentChapterIndex: number;
  currentChapterTitle: string;
  history: ProgressHistoryItem[];
  onClose: () => void;
  onSelectTxtChapter: (chapterIndex: number) => void;
  onSelectEpubToc: (href: string, label: string) => void;
  onSelectHistory: (item: ProgressHistoryItem) => void;
}

const REASON_LABELS: Record<string, string> = {
  jump: '跳转前',
  sync: '同步前',
  milestone: '阅读记录',
  manual: '手动保存',
};

export function TocHistoryDrawer({
  open,
  initialTab = 'toc',
  format,
  txtChapters,
  epubToc,
  currentChapterIndex,
  currentChapterTitle,
  history,
  onClose,
  onSelectTxtChapter,
  onSelectEpubToc,
  onSelectHistory,
}: TocHistoryDrawerProps) {
  const [tab, setTab] = useState<'toc' | 'history'>(initialTab);
  const [query, setQuery] = useState('');
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (open) {
      setTab(initialTab);
    }
  }, [open, initialTab]);

  const filteredTxt = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return txtChapters;
    return txtChapters.filter((c) => c.title.toLowerCase().includes(q));
  }, [query, txtChapters]);

  const filteredEpub = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return epubToc;
    return epubToc.filter((c) => c.label.toLowerCase().includes(q));
  }, [query, epubToc]);

  const itemCount = format === 'txt' ? filteredTxt.length : filteredEpub.length;

  const virtualizer = useVirtualizer({
    count: itemCount,
    getScrollElement: () => listRef.current,
    estimateSize: () => 48,
    overscan: 10,
  });

  // Auto-scroll to active chapter when opening TOC tab without a search query
  useEffect(() => {
    if (!open || tab !== 'toc' || query.trim()) return;
    const timer = window.setTimeout(() => {
      if (format === 'txt') {
        const idx = filteredTxt.findIndex((c) => c.chapterIndex === currentChapterIndex);
        if (idx >= 0) {
          virtualizer.scrollToIndex(idx, { align: 'center' });
        }
      } else {
        const idx = filteredEpub.findIndex((c) => c.label === currentChapterTitle);
        if (idx >= 0) {
          virtualizer.scrollToIndex(idx, { align: 'center' });
        }
      }
    }, 60);
    return () => window.clearTimeout(timer);
  }, [open, tab, query, format, filteredTxt, filteredEpub, currentChapterIndex, currentChapterTitle, virtualizer]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-start">
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-black/35 backdrop-blur-[1px] transition-opacity"
        onClick={onClose}
      />

      {/* Drawer Panel */}
      <aside className="relative z-10 flex h-full w-[86vw] max-w-[380px] flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-xl pt-safe pb-safe">
        {/* Header Tabs */}
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-4 py-3">
          <div className="flex items-center gap-1 rounded-lg bg-[var(--bg-muted)] p-1">
            <button
              type="button"
              onClick={() => setTab('toc')}
              className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition ${
                tab === 'toc'
                  ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <List className="h-3.5 w-3.5" />
              目录 ({format === 'txt' ? txtChapters.length : epubToc.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('history')}
              className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition ${
                tab === 'history'
                  ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Clock className="h-3.5 w-3.5" />
              足迹 ({history.length})
            </button>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="rounded-lg p-1.5 text-[var(--text-secondary)] transition hover:bg-[var(--bg-muted)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* TOC Tab */}
        {tab === 'toc' ? (
          <>
            <div className="border-b border-[var(--border-subtle)] px-4 py-2.5">
              <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-tertiary)]" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="搜索章节名称..."
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-page)] py-1.5 pl-8 pr-3 text-sm text-[var(--text-primary)] outline-none transition focus:border-[var(--accent)]"
                />
              </div>
            </div>

            <div ref={listRef} className="flex-1 overflow-y-auto px-2 py-2">
              {itemCount === 0 ? (
                <div className="py-16 text-center text-sm text-[var(--text-secondary)]">
                  没有匹配的章节
                </div>
              ) : (
                <div
                  style={{
                    height: `${virtualizer.getTotalSize()}px`,
                    width: '100%',
                    position: 'relative',
                  }}
                >
                  {virtualizer.getVirtualItems().map((vRow) => {
                    if (format === 'txt') {
                      const ch = filteredTxt[vRow.index];
                      const active = ch.chapterIndex === currentChapterIndex;
                      return (
                        <button
                          key={ch.chapterIndex}
                          type="button"
                          onClick={() => {
                            onSelectTxtChapter(ch.chapterIndex);
                            onClose();
                          }}
                          style={{
                            position: 'absolute',
                            top: 0,
                            left: 0,
                            width: '100%',
                            height: `${vRow.size}px`,
                            transform: `translateY(${vRow.start}px)`,
                          }}
                          className={`flex items-center justify-between rounded-lg px-3 text-left text-sm transition ${
                            active
                              ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent)]'
                              : 'text-[var(--text-primary)] hover:bg-[var(--bg-muted)]'
                          }`}
                        >
                          <span className="truncate pr-2">{ch.title}</span>
                          <span className="shrink-0 text-[11px] tabular-nums text-[var(--text-tertiary)]">
                            {ch.chapterIndex + 1}
                          </span>
                        </button>
                      );
                    }

                    const item = filteredEpub[vRow.index];
                    const active = item.label === currentChapterTitle;
                    return (
                      <button
                        key={`${item.href}-${vRow.index}`}
                        type="button"
                        onClick={() => {
                          onSelectEpubToc(item.href, item.label);
                          onClose();
                        }}
                        style={{
                          position: 'absolute',
                          top: 0,
                          left: 0,
                          width: '100%',
                          height: `${vRow.size}px`,
                          transform: `translateY(${vRow.start}px)`,
                          paddingLeft: `${12 + Math.min(3, item.depth) * 14}px`,
                        }}
                        className={`flex items-center rounded-lg pr-3 text-left text-sm transition ${
                          active
                            ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent)]'
                            : 'text-[var(--text-primary)] hover:bg-[var(--bg-muted)]'
                        }`}
                      >
                        <span className="truncate">{item.label}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </>
        ) : (
          /* History Tab */
          <div className="flex-1 overflow-y-auto px-3 py-3">
            {history.length === 0 ? (
              <div className="py-16 text-center text-sm text-[var(--text-secondary)]">
                暂无阅读足迹
                <p className="mt-1 text-xs text-[var(--text-tertiary)]">
                  跳章、拖动进度条或跨设备同步前会自动记录位置
                </p>
              </div>
            ) : (
              <div className="space-y-2">
                {history.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      onSelectHistory(item);
                      onClose();
                    }}
                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-page)] p-3 text-left transition hover:border-[var(--accent)]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-sm font-medium text-[var(--text-primary)]">
                        {item.chapterTitle || `第 ${item.chapterIndex + 1} 章`}
                      </span>
                      <span className="shrink-0 text-xs font-medium tabular-nums text-[var(--accent)]">
                        {(item.percentage * 100).toFixed(1)}%
                      </span>
                    </div>
                    {item.excerpt && (
                      <p className="mt-1 line-clamp-1 text-xs text-[var(--text-secondary)]">
                        “{item.excerpt}”
                      </p>
                    )}
                    <div className="mt-2 flex items-center justify-between text-[11px] text-[var(--text-tertiary)]">
                      <span className="inline-flex items-center gap-1">
                        {item.deviceType === 'mobile' ? (
                          <Smartphone className="h-3 w-3" />
                        ) : (
                          <Monitor className="h-3 w-3" />
                        )}
                        {REASON_LABELS[item.reason] || '记录'}
                      </span>
                      <span>{formatRelativeTime(item.createdAt)}</span>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </aside>
    </div>
  );
}
