import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Clock,
  Cloud,
  CloudOff,
  List,
  Moon,
  RotateCcw,
  SlidersHorizontal,
  Sun,
  Type,
} from 'lucide-react';
import type {
  BookSummary,
  ProgressHistoryItem,
  ReadingProgress,
  TxtChapterMeta,
} from '../../../shared/types';
import { api } from '../api/client';
import { ReparseModal } from '../components/ReparseModal';
import { TocHistoryDrawer } from '../components/TocHistoryDrawer';
import { TypographyPanel } from '../components/TypographyPanel';
import { getCachedTxtToc, setCachedTxtToc } from '../reader/cache';
import { EpubReader, type EpubTocItem } from '../reader/EpubReader';
import {
  progressToSnapshot,
  SyncManager,
  type PositionSnapshot,
  type SyncStatusState,
} from '../reader/SyncManager';
import { TxtReader, type ReaderHandle, type ReaderJumpTarget } from '../reader/TxtReader';
import { useSettings } from '../stores/SettingsContext';

export function ReaderPage() {
  const { bookId } = useParams<{ bookId: string }>();
  const navigate = useNavigate();
  const { settings, deviceType, effectiveTheme, typography, setTheme, cycleTheme, updateTypography } =
    useSettings();

  const [book, setBook] = useState<BookSummary | null>(null);
  const [txtChapters, setTxtChapters] = useState<TxtChapterMeta[]>([]);
  const [epubToc, setEpubToc] = useState<EpubTocItem[]>([]);
  const [initialTarget, setInitialTarget] = useState<ReaderJumpTarget | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reparseRevision, setReparseRevision] = useState(0);

  // Live reader state
  const [currentSnapshot, setCurrentSnapshot] = useState<PositionSnapshot | null>(null);
  const [syncStatus, setSyncStatus] = useState<SyncStatusState>('idle');
  const [chromeVisible, setChromeVisible] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<'toc' | 'history'>('toc');
  const [typographyOpen, setTypographyOpen] = useState(false);
  const [reparseOpen, setReparseOpen] = useState(false);
  const [history, setHistory] = useState<ProgressHistoryItem[]>([]);

  // Scrubber preview state
  const [scrubberVal, setScrubberVal] = useState<number | null>(null);

  // Undo jump pill & remote sync toast
  const [undoSnapshot, setUndoSnapshot] = useState<{
    label: string;
    snapshot: PositionSnapshot;
  } | null>(null);
  const [syncToast, setSyncToast] = useState<string | null>(null);

  const readerRef = useRef<ReaderHandle | null>(null);
  const syncManagerRef = useRef<SyncManager | null>(null);
  const undoTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((msg: string) => {
    setSyncToast(msg);
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setSyncToast(null);
      toastTimerRef.current = null;
    }, 4500);
  }, []);

  const offerUndo = useCallback((label: string, snapshot: PositionSnapshot) => {
    setUndoSnapshot({ label, snapshot });
    if (undoTimerRef.current !== null) window.clearTimeout(undoTimerRef.current);
    undoTimerRef.current = window.setTimeout(() => {
      setUndoSnapshot(null);
      undoTimerRef.current = null;
    }, 8000);
  }, []);

  const loadHistory = useCallback(async () => {
    if (!bookId) return;
    try {
      const { history: rows } = await api.getProgressHistory(bookId);
      setHistory(rows);
    } catch {
      // ignore offline
    }
  }, [bookId]);

  // Bootstrap book metadata, TXT TOC, and pull authoritative progress BEFORE positioning reader
  useEffect(() => {
    if (!bookId) return;
    let cancelled = false;

    async function init() {
      setLoading(true);
      setError(null);
      try {
        const { book: loadedBook } = await api.getBook(bookId!);
        if (cancelled) return;
        setBook(loadedBook);

        if (loadedBook.format === 'txt') {
          let chapters = await getCachedTxtToc(loadedBook.id);
          try {
            const fresh = await api.getTxtChapters(loadedBook.id);
            chapters = fresh.chapters;
            void setCachedTxtToc(loadedBook.id, chapters);
          } catch {
            if (!chapters) throw new Error('无法加载目录');
          }
          if (cancelled) return;
          setTxtChapters(chapters);
        }

        const manager = new SyncManager(loadedBook.id, loadedBook.format, {
          onStatusChange: (status) => {
            if (!cancelled) setSyncStatus(status);
          },
          onRemoteSync: (serverProgress: ReadingProgress, discardedLocal) => {
            if (cancelled) return;
            const prevLocal = discardedLocal ?? readerRef.current?.getCurrentSnapshot();
            const target = progressToSnapshot(serverProgress);
            setCurrentSnapshot(target);
            void readerRef.current?.goTo(
              {
                chapterIndex: target.chapterIndex,
                charOffset: target.charOffset,
                cfi: target.cfi,
                percentage: target.percentage,
              },
              { userInitiated: false },
            );
            showToast(`已同步最新进度 · ${target.chapterTitle || `第 ${target.chapterIndex + 1} 章`}`);
            if (prevLocal) {
              offerUndo(
                discardedLocal ? '恢复离线阅读位置' : '回到同步前位置',
                prevLocal,
              );
            }
          },
        });
        syncManagerRef.current = manager;

        // Always pull latest progress from server before mounting reader
        const reconciled = await manager.pullAndReconcile(false);
        if (cancelled) return;

        if (reconciled.target) {
          setCurrentSnapshot(reconciled.target);
          setInitialTarget({
            chapterIndex: reconciled.target.chapterIndex,
            charOffset: reconciled.target.charOffset,
            cfi: reconciled.target.cfi,
            percentage: reconciled.target.percentage,
          });
          if (reconciled.discardedOffline) {
            showToast('检测到其他设备的新进度，已同步到最新位置');
            offerUndo('恢复离线阅读位置', reconciled.discardedOffline);
          }
        } else {
          setInitialTarget({ chapterIndex: 0, charOffset: 0, cfi: null, percentage: 0 });
        }

        setLoading(false);
      } catch (err) {
        if (!cancelled) {
          setLoading(false);
          setError((err as Error).message || '打开书籍失败');
        }
      }
    }

    void init();

    return () => {
      cancelled = true;
      syncManagerRef.current?.dispose();
      syncManagerRef.current = null;
    };
  }, [bookId, offerUndo, showToast]);

  // Lifecycle sync hooks: background save, foreground pull, close save, online replay
  useEffect(() => {
    const onVisibilityChange = () => {
      const mgr = syncManagerRef.current;
      if (!mgr) return;
      if (document.visibilityState === 'hidden') {
        mgr.handleBackground();
      } else if (document.visibilityState === 'visible') {
        void mgr.pullAndReconcile(true);
      }
    };

    const onPageHide = () => {
      syncManagerRef.current?.handleBackground();
    };

    const onOnline = () => {
      void syncManagerRef.current?.pullAndReconcile(true);
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('online', onOnline);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('online', onOnline);
    };
  }, []);

  // First-time mobile gesture hint
  useEffect(() => {
    if (loading || deviceType !== 'mobile') return;
    try {
      if (!localStorage.getItem('tfread_mobile_hint_seen')) {
        localStorage.setItem('tfread_mobile_hint_seen', '1');
        showToast('轻点顶部或屏幕中间呼出菜单 · 左右滑动翻页');
      }
    } catch {
      // ignore
    }
  }, [deviceType, loading, showToast]);

  // Esc key closes open panels
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setDrawerOpen(false);
        setTypographyOpen(false);
        setReparseOpen(false);
        setChromeVisible(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Called by TxtReader / EpubReader on position updates
  const handleRelocate = useCallback(
    (snapshot: PositionSnapshot, meta: { userInitiated: boolean; chapterChanged?: boolean }) => {
      setCurrentSnapshot(snapshot);
      const mgr = syncManagerRef.current;
      if (!mgr) return;

      if (meta.userInitiated) {
        mgr.markUserPosition(snapshot, { immediate: Boolean(meta.chapterChanged) });
      } else if (!mgr.hasDirtyChanges()) {
        // Hydrate without marking dirty (initial mount / resize / remote sync)
        mgr.hydratePosition(snapshot, mgr.getServerVersion());
      }
    },
    [],
  );

  const performExplicitJump = useCallback(
    async (target: ReaderJumpTarget, undoLabel = '返回跳转前位置') => {
      const prev = readerRef.current?.getCurrentSnapshot() ?? currentSnapshot;
      if (prev) {
        offerUndo(undoLabel, prev);
      }

      // Navigate reader and mark user-initiated
      await readerRef.current?.goTo(target, { userInitiated: true });

      // Ensure preJumpSnapshot is recorded on server immediately
      const mgr = syncManagerRef.current;
      const after = readerRef.current?.getCurrentSnapshot();
      if (mgr && after) {
        mgr.markUserPosition(after, {
          immediate: true,
          preJumpSnapshot: prev ? { ...prev, reason: 'jump' } : undefined,
        });
      }
    },
    [currentSnapshot, offerUndo],
  );

  const handleOpenDrawer = useCallback(
    (tab: 'toc' | 'history') => {
      setDrawerTab(tab);
      setDrawerOpen(true);
      setTypographyOpen(false);
      void loadHistory();
    },
    [loadHistory],
  );

  const handleBackToShelf = useCallback(() => {
    syncManagerRef.current?.handleBackground();
    navigate('/');
  }, [navigate]);

  const handleHistoryRestore = useCallback(
    async (item: ProgressHistoryItem) => {
      await performExplicitJump(
        {
          chapterIndex: item.chapterIndex,
          charOffset: item.charOffset,
          cfi: item.cfi,
          percentage: item.percentage,
        },
        '撤销回退',
      );
    },
    [performExplicitJump],
  );

  const handleUndoClick = useCallback(async () => {
    if (!undoSnapshot) return;
    const snap = undoSnapshot.snapshot;
    setUndoSnapshot(null);
    await readerRef.current?.goTo(
      {
        chapterIndex: snap.chapterIndex,
        charOffset: snap.charOffset,
        cfi: snap.cfi,
        percentage: snap.percentage,
      },
      { userInitiated: true },
    );
    await syncManagerRef.current?.commitExplicitJump(snap, 'manual');
    showToast('已恢复到之前的位置');
  }, [showToast, undoSnapshot]);

  // Scrubber commit
  const handleScrubberCommit = useCallback(
    async (val: number) => {
      setScrubberVal(null);
      if (!book) return;
      if (book.format === 'txt') {
        const targetIdx = Math.max(0, Math.min(txtChapters.length - 1, Math.round(val)));
        await performExplicitJump({ chapterIndex: targetIdx, charOffset: 0 });
      } else {
        await performExplicitJump({ chapterIndex: 0, percentage: val / 1000 });
      }
    },
    [book, performExplicitJump, txtChapters.length],
  );

  if (loading) {
    return (
      <div className="flex h-[100dvh] w-full items-center justify-center bg-[var(--bg-page)] text-sm text-[var(--text-secondary)]">
        正在同步阅读进度...
      </div>
    );
  }

  if (error || !book || !initialTarget) {
    return (
      <div className="flex h-[100dvh] w-full flex-col items-center justify-center gap-4 bg-[var(--bg-page)] px-6 text-center">
        <p className="text-sm text-[var(--text-secondary)]">{error || '书籍加载失败'}</p>
        <button
          type="button"
          onClick={() => navigate('/')}
          className="rounded-xl bg-[var(--accent)] px-4 py-2 text-xs font-medium text-white"
        >
          返回书架
        </button>
      </div>
    );
  }

  const scrubberMax = book.format === 'txt' ? Math.max(1, txtChapters.length - 1) : 1000;
  const currentScrubberValue =
    scrubberVal !== null
      ? scrubberVal
      : book.format === 'txt'
        ? currentSnapshot?.chapterIndex ?? 0
        : Math.round((currentSnapshot?.percentage ?? 0) * 1000);

  const scrubberLabel =
    book.format === 'txt'
      ? txtChapters[Math.min(txtChapters.length - 1, Math.round(currentScrubberValue))]?.title || ''
      : `${(currentScrubberValue / 10).toFixed(1)}%`;

  return (
    <div className="relative h-[100dvh] w-full overflow-hidden bg-[var(--bg-page)]">
      {/* Main Reader Canvas */}
      {book.format === 'txt' ? (
        <TxtReader
          key={`${book.id}-${reparseRevision}`}
          ref={readerRef}
          book={book}
          chapters={txtChapters}
          initialTarget={initialTarget}
          typography={typography}
          deviceType={deviceType}
          chromeVisible={chromeVisible}
          onRelocate={handleRelocate}
          onToggleChrome={() => setChromeVisible((v) => !v)}
          onHideChrome={() => setChromeVisible(false)}
        />
      ) : (
        <EpubReader
          key={book.id}
          ref={readerRef}
          book={book}
          initialTarget={initialTarget}
          typography={typography}
          effectiveTheme={effectiveTheme}
          deviceType={deviceType}
          chromeVisible={chromeVisible}
          onTocLoaded={setEpubToc}
          onRelocate={handleRelocate}
          onToggleChrome={() => setChromeVisible((v) => !v)}
          onHideChrome={() => setChromeVisible(false)}
        />
      )}

      {/* Top Auto-Hiding Toolbar */}
      <header
        className={`fixed inset-x-0 top-0 z-30 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 backdrop-blur-md transition-transform duration-200 pt-safe ${
          chromeVisible ? 'translate-y-0' : '-translate-y-full pointer-events-none'
        }`}
      >
        <div className="mx-auto flex max-w-4xl items-center justify-between gap-2 px-3 py-2.5 sm:px-5">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              onClick={handleBackToShelf}
              aria-label="返回书架"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[var(--text-primary)] hover:bg-[var(--bg-muted)]"
            >
              <ArrowLeft className="h-5 w-5" />
            </button>
            <div className="min-w-0">
              <h1 className="truncate text-sm font-medium text-[var(--text-primary)]">
                {book.title}
              </h1>
              <p className="truncate text-[11px] text-[var(--text-secondary)]">
                {currentSnapshot?.chapterTitle || ''}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {/* Sync status badge */}
            <span
              title={
                syncStatus === 'offline'
                  ? '离线模式，进度已暂存本地，联网自动补传'
                  : syncStatus === 'syncing'
                    ? '正在同步进度'
                    : '进度已云端同步'
              }
              className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-muted)] px-2.5 py-1 text-[11px] text-[var(--text-secondary)]"
            >
              {syncStatus === 'offline' ? (
                <>
                  <CloudOff className="h-3.5 w-3.5 text-[var(--accent)]" />
                  <span className="hidden sm:inline">已存本地</span>
                </>
              ) : (
                <>
                  <Cloud className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">
                    {syncStatus === 'syncing' ? '同步中' : '已同步'}
                  </span>
                </>
              )}
            </span>

            {book.format === 'txt' && (
              <button
                type="button"
                onClick={() => {
                  setChromeVisible(false);
                  setReparseOpen(true);
                }}
                title="重新分章 / 编码"
                className="flex h-9 w-9 items-center justify-center rounded-xl text-[var(--text-secondary)] hover:bg-[var(--bg-muted)] hover:text-[var(--text-primary)]"
              >
                <SlidersHorizontal className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Floating Undo-Jump Pill */}
      {undoSnapshot && (
        <div
          className="fixed left-1/2 z-40 -translate-x-1/2"
          style={{
            bottom: chromeVisible
              ? 'calc(env(safe-area-inset-bottom, 0px) + 146px)'
              : 'calc(env(safe-area-inset-bottom, 0px) + 28px)',
          }}
        >
          <button
            type="button"
            onClick={() => void handleUndoClick()}
            className="flex items-center gap-1.5 rounded-full border border-[var(--accent)]/40 bg-[var(--bg-surface)] px-4 py-2 text-xs font-medium text-[var(--accent)] shadow-[var(--shadow-float)] transition hover:bg-[var(--accent)] hover:text-white"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            {undoSnapshot.label}
          </button>
        </div>
      )}

      {/* Subtle Sync Toast */}
      {syncToast && (
        <div
          className="fixed left-1/2 z-40 max-w-[90vw] -translate-x-1/2 truncate rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-1.5 text-xs text-[var(--text-primary)] shadow-[var(--shadow-float)]"
          style={{ top: 'calc(env(safe-area-inset-top, 0px) + 58px)' }}
        >
          {syncToast}
        </div>
      )}

      {/* Bottom Auto-Hiding Control Bar (One-hand friendly on mobile) */}
      <footer
        className={`fixed inset-x-0 bottom-0 z-30 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 backdrop-blur-md transition-transform duration-200 pb-safe ${
          chromeVisible ? 'translate-y-0' : 'translate-y-full pointer-events-none'
        }`}
      >
        <div className="mx-auto max-w-3xl px-4 pt-3 pb-3">
          {/* Progress Scrubber Row */}
          <div className="mb-3 flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => readerRef.current?.prevChapter()}
              className="flex h-8 shrink-0 items-center gap-0.5 rounded-lg px-2 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-muted)] hover:text-[var(--text-primary)]"
            >
              <ChevronLeft className="h-4 w-4" />
              上一章
            </button>

            <div className="flex flex-1 flex-col items-center">
              {scrubberVal !== null && (
                <div className="mb-1 max-w-full truncate text-[11px] font-medium text-[var(--accent)]">
                  {scrubberLabel}
                </div>
              )}
              <input
                type="range"
                min={0}
                max={scrubberMax}
                value={currentScrubberValue}
                onChange={(e) => setScrubberVal(Number(e.target.value))}
                onMouseUp={(e) => void handleScrubberCommit(Number((e.target as HTMLInputElement).value))}
                onTouchEnd={(e) => void handleScrubberCommit(Number((e.target as HTMLInputElement).value))}
                onKeyUp={(e) => void handleScrubberCommit(Number((e.target as HTMLInputElement).value))}
                className="tf-range w-full"
              />
            </div>

            <button
              type="button"
              onClick={() => readerRef.current?.nextChapter()}
              className="flex h-8 shrink-0 items-center gap-0.5 rounded-lg px-2 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-muted)] hover:text-[var(--text-primary)]"
            >
              下一章
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>

          {/* Bottom 4 Action Buttons */}
          <div className="grid grid-cols-4 gap-1 text-[11px] text-[var(--text-secondary)]">
            <button
              type="button"
              onClick={() => handleOpenDrawer('toc')}
              className="flex flex-col items-center justify-center gap-1 rounded-xl py-1.5 transition hover:bg-[var(--bg-muted)] hover:text-[var(--text-primary)]"
            >
              <List className="h-4 w-4" />
              <span>目录</span>
            </button>

            <button
              type="button"
              onClick={() => handleOpenDrawer('history')}
              className="flex flex-col items-center justify-center gap-1 rounded-xl py-1.5 transition hover:bg-[var(--bg-muted)] hover:text-[var(--text-primary)]"
            >
              <Clock className="h-4 w-4" />
              <span>足迹</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setChromeVisible(false);
                setTypographyOpen(true);
              }}
              className="flex flex-col items-center justify-center gap-1 rounded-xl py-1.5 transition hover:bg-[var(--bg-muted)] hover:text-[var(--text-primary)]"
            >
              <Type className="h-4 w-4" />
              <span>排版</span>
            </button>

            <button
              type="button"
              onClick={cycleTheme}
              className="flex flex-col items-center justify-center gap-1 rounded-xl py-1.5 transition hover:bg-[var(--bg-muted)] hover:text-[var(--text-primary)]"
            >
              {effectiveTheme === 'dark' ? (
                <>
                  <Sun className="h-4 w-4" />
                  <span>暖纸</span>
                </>
              ) : (
                <>
                  <Moon className="h-4 w-4" />
                  <span>深灰</span>
                </>
              )}
            </button>
          </div>
        </div>
      </footer>

      {/* TOC & Reading History Drawer */}
      <TocHistoryDrawer
        open={drawerOpen}
        initialTab={drawerTab}
        format={book.format}
        txtChapters={txtChapters}
        epubToc={epubToc}
        currentChapterIndex={currentSnapshot?.chapterIndex ?? 0}
        currentChapterTitle={currentSnapshot?.chapterTitle ?? ''}
        history={history}
        onClose={() => setDrawerOpen(false)}
        onSelectTxtChapter={(idx) =>
          void performExplicitJump({ chapterIndex: idx, charOffset: 0 })
        }
        onSelectEpubToc={(href) =>
          void performExplicitJump({ chapterIndex: 0, href })
        }
        onSelectHistory={(item) => void handleHistoryRestore(item)}
      />

      {/* Per-device Typography & Theme Panel */}
      <TypographyPanel
        open={typographyOpen}
        deviceType={deviceType}
        theme={settings.theme}
        typography={typography}
        onClose={() => setTypographyOpen(false)}
        onChangeTheme={setTheme}
        onChangeTypography={updateTypography}
      />

      {/* TXT Reparse Modal */}
      {reparseOpen && book.format === 'txt' && (
        <ReparseModal
          book={book}
          onClose={() => setReparseOpen(false)}
          onApplied={async (updatedBook, updatedProgress) => {
            setBook(updatedBook);
            const { chapters: newChapters } = await api.getTxtChapters(updatedBook.id);
            void setCachedTxtToc(updatedBook.id, newChapters);
            setTxtChapters(newChapters);
            if (updatedProgress) {
              const snap = progressToSnapshot(updatedProgress);
              syncManagerRef.current?.hydratePosition(snap, updatedProgress.version);
              setCurrentSnapshot(snap);
              setInitialTarget({
                chapterIndex: snap.chapterIndex,
                charOffset: snap.charOffset,
              });
            } else {
              setInitialTarget({ chapterIndex: 0, charOffset: 0 });
            }
            setReparseRevision((r) => r + 1);
            showToast(`分章已更新（共 ${updatedBook.chapterCount} 章）`);
          }}
        />
      )}
    </div>
  );
}
