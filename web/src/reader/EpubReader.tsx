import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { BookSummary, DeviceType, TypographySettings } from '../../../shared/types';
import { api } from '../api/client';
import { getRawFontFamilyValue } from '../utils/device';
import type { PositionSnapshot } from './SyncManager';
import type { ReaderHandle, ReaderJumpTarget } from './TxtReader';

export interface EpubTocItem {
  label: string;
  href: string;
  depth: number;
}

interface EpubReaderProps {
  book: BookSummary;
  initialTarget: ReaderJumpTarget;
  typography: TypographySettings;
  effectiveTheme: 'light' | 'dark';
  deviceType: DeviceType;
  chromeVisible: boolean;
  onTocLoaded: (items: EpubTocItem[]) => void;
  onRelocate: (snapshot: PositionSnapshot, meta: { userInitiated: boolean; chapterChanged?: boolean }) => void;
  onToggleChrome: () => void;
  onHideChrome: () => void;
}

interface FoliateRelocateDetail {
  fraction?: number;
  cfi?: string;
  index?: number;
  tocItem?: { label?: string; href?: string };
  range?: Range;
}

interface FoliateViewElement extends HTMLElement {
  book: {
    toc?: Array<{ label?: string; href?: string; subitems?: unknown[] }>;
    sections?: Array<{ id: string }>;
  };
  renderer: {
    setAttribute: (k: string, v: string) => void;
    setStyles?: (css: string) => void;
    next: () => Promise<void>;
    prev: () => Promise<void>;
    goTo: (target: unknown) => Promise<void>;
    addEventListener: (type: string, listener: EventListener) => void;
    removeEventListener: (type: string, listener: EventListener) => void;
    size?: number;
    viewSize?: number;
    end?: number;
  };
  open: (book: unknown) => Promise<void>;
  init: (opts: { lastLocation?: string; showTextStart?: boolean }) => Promise<void>;
  goTo: (target: unknown) => Promise<void>;
  goToFraction: (fraction: number) => Promise<void>;
  next: () => Promise<void>;
  prev: () => Promise<void>;
  close: () => void;
}

function flattenToc(
  items: Array<{ label?: string; href?: string; subitems?: unknown[] }> | undefined,
  depth = 0,
): EpubTocItem[] {
  if (!items) return [];
  const out: EpubTocItem[] = [];
  for (const item of items) {
    if (item.label && item.href) {
      out.push({ label: item.label.trim(), href: item.href, depth });
    }
    if (Array.isArray(item.subitems) && item.subitems.length > 0) {
      out.push(
        ...flattenToc(
          item.subitems as Array<{ label?: string; href?: string; subitems?: unknown[] }>,
          depth + 1,
        ),
      );
    }
  }
  return out;
}

function buildEpubStylesheet(
  typography: TypographySettings,
  theme: 'light' | 'dark',
): string {
  const bg = theme === 'dark' ? '#262624' : '#F5F4ED';
  const fg = theme === 'dark' ? '#D6D3C9' : '#141413';
  const link = theme === 'dark' ? '#E08668' : '#D97757';
  const font = getRawFontFamilyValue(typography.fontFamily);

  return `
    @namespace epub "http://www.idpf.org/2007/ops";
    html, body {
      background-color: ${bg} !important;
      color: ${fg} !important;
      font-family: ${font} !important;
      font-size: ${typography.fontSize}px !important;
      line-height: ${typography.lineHeight} !important;
      overflow-wrap: break-word !important;
      word-break: break-word !important;
      -webkit-font-smoothing: antialiased;
    }
    p, li, dd, blockquote {
      color: ${fg} !important;
      font-family: ${font} !important;
      line-height: ${typography.lineHeight} !important;
    }
    p {
      margin-top: 0 !important;
      margin-bottom: ${typography.paragraphSpacing}em !important;
    }
    h1, h2, h3, h4, h5, h6 {
      color: ${fg} !important;
    }
    a, a:visited {
      color: ${link} !important;
    }
    img, svg {
      max-width: 100% !important;
      height: auto !important;
    }
  `;
}

export const EpubReader = forwardRef<ReaderHandle, EpubReaderProps>(function EpubReader(
  {
    book,
    initialTarget,
    typography,
    effectiveTheme,
    deviceType,
    chromeVisible,
    onTocLoaded,
    onRelocate,
    onToggleChrome,
    onHideChrome,
  },
  ref,
) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<FoliateViewElement | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [runningTitle, setRunningTitle] = useState(book.title);
  const [runningPct, setRunningPct] = useState(0);
  const [currentSectionIdx, setCurrentSectionIdx] = useState(0);
  const [totalSections, setTotalSections] = useState(Math.max(1, book.chapterCount));
  const [atChapterEnd, setAtChapterEnd] = useState(false);

  const currentSnapshotRef = useRef<PositionSnapshot | null>(null);
  const userInteractUntilRef = useRef<number>(0);
  const programmaticUntilRef = useRef<number>(0);
  const sectionCountRef = useRef<number>(Math.max(1, book.chapterCount));
  const typographyRef = useRef(typography);
  const themeRef = useRef(effectiveTheme);
  const chromeVisibleRef = useRef(chromeVisible);
  typographyRef.current = typography;
  themeRef.current = effectiveTheme;
  chromeVisibleRef.current = chromeVisible;

  const markUserInteraction = useCallback(() => {
    userInteractUntilRef.current = performance.now() + 2500;
  }, []);

  const applyRendererLayout = useCallback((view: FoliateViewElement) => {
    const renderer = view.renderer;
    if (!renderer) return;
    const t = typographyRef.current;
    const isScroll = t.readingMode === 'scroll';

    renderer.setAttribute('flow', isScroll ? 'scrolled' : 'paginated');
    renderer.setAttribute('max-column-count', '1');
    if (deviceType === 'desktop') {
      const responsiveMargin = Math.min(28, Math.max(14, Math.floor(window.innerWidth * 0.04)));
      renderer.setAttribute('max-inline-size', `${Math.min(960, Math.max(520, t.pageWidth))}px`);
      renderer.setAttribute('margin', `${responsiveMargin}px`);
      renderer.setAttribute('gap', '6%');
    } else {
      // IMPORTANT: foliate-js parses --_max-inline-size with parseFloat() as px!
      // Never pass "100%" or it collapses scrolled mode to 100px wide.
      const pad = Math.min(32, Math.max(12, t.pageWidth));
      const vw = Math.max(320, window.innerWidth || 390);
      // In scrolled mode gap = left/right padding; in paginated mode gap/2 = left/right padding
      const desiredGapPx = isScroll ? pad : pad * 2;
      const gapPct = Math.min(18, Math.max(2, (desiredGapPx / (vw + desiredGapPx)) * 100));

      renderer.setAttribute('max-inline-size', '720px');
      renderer.setAttribute('margin', '16px');
      renderer.setAttribute('gap', `${gapPct.toFixed(2)}%`);
    }
    renderer.setStyles?.(buildEpubStylesheet(t, themeRef.current));
  }, [deviceType]);

  // Re-apply responsive mobile gap on orientation change / window resize
  useEffect(() => {
    const onResize = () => {
      const view = viewRef.current;
      if (!view) return;
      programmaticUntilRef.current = performance.now() + 900;
      applyRendererLayout(view);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [applyRendererLayout]);

  // Re-apply layout/theme whenever typography or theme changes (without triggering user dirty state)
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    if (typography.readingMode !== 'scroll') {
      setAtChapterEnd(false);
    }
    programmaticUntilRef.current = performance.now() + 900;
    applyRendererLayout(view);
  }, [
    applyRendererLayout,
    effectiveTheme,
    typography.fontFamily,
    typography.fontSize,
    typography.lineHeight,
    typography.pageWidth,
    typography.paragraphSpacing,
    typography.readingMode,
  ]);

  // Mount foliate-js view with lazy server-backed EPUB loader
  useEffect(() => {
    let cancelled = false;
    let mountedView: FoliateViewElement | null = null;

    async function mount() {
      setLoading(true);
      setError(null);

      try {
        const [{ EPUB }, _viewMod, manifest] = await Promise.all([
          import('../vendor/foliate-js/epub.js'),
          import('../vendor/foliate-js/view.js'),
          api.getEpubManifest(book.id),
        ]);
        if (cancelled) return;

        const sizeMap = new Map<string, number>();
        for (const item of manifest.entries) {
          sizeMap.set(item.path, item.size);
        }

        const textCache = new Map<string, string>();
        const blobCache = new Map<string, Blob>();

        const fetchEntry = async (entryPath: string): Promise<Response | null> => {
          const clean = entryPath.replace(/^\/+/, '');
          const res = await fetch(
            `/api/books/${encodeURIComponent(book.id)}/epub/file?path=${encodeURIComponent(clean)}`,
            { credentials: 'same-origin' },
          );
          if (!res.ok) return null;
          return res;
        };

        const loader = {
          entries: manifest.entries.map((e) => ({ filename: e.path })),
          async loadText(name: string): Promise<string | null> {
            const clean = name.replace(/^\/+/, '');
            if (textCache.has(clean)) return textCache.get(clean)!;
            const res = await fetchEntry(clean);
            if (!res) return null;
            const text = await res.text();
            textCache.set(clean, text);
            return text;
          },
          async loadBlob(name: string): Promise<Blob | null> {
            const clean = name.replace(/^\/+/, '');
            if (blobCache.has(clean)) return blobCache.get(clean)!;
            const res = await fetchEntry(clean);
            if (!res) return null;
            const blob = await res.blob();
            blobCache.set(clean, blob);
            return blob;
          },
          getSize(name: string): number {
            return sizeMap.get(name.replace(/^\/+/, '')) ?? 0;
          },
        };

        const epubBook = await new EPUB(loader).init();
        if (cancelled) return;

        const container = containerRef.current;
        if (!container) return;
        container.innerHTML = '';

        const view = document.createElement('foliate-view') as FoliateViewElement;
        view.style.width = '100%';
        view.style.height = '100%';
        view.style.display = 'block';
        container.appendChild(view);
        mountedView = view;
        viewRef.current = view;

        // Forward events from inside EPUB chapter iframes
        view.addEventListener('load', ((ev: CustomEvent<{ doc: Document; index: number }>) => {
          const doc = ev.detail?.doc;
          if (!doc) return;

          // Wheel / touch scroll inside iframe marks genuine user interaction
          let wheelLockUntil = 0;
          doc.addEventListener('wheel', (we: WheelEvent) => {
            markUserInteraction();
            onHideChrome();
            if (typographyRef.current.readingMode === 'paginated') {
              const now = performance.now();
              if (now < wheelLockUntil) return;
              const delta = Math.abs(we.deltaY) >= Math.abs(we.deltaX) ? we.deltaY : we.deltaX;
              if (Math.abs(delta) < 12) return;
              wheelLockUntil = now + 260;
              if (delta > 0) void view.next();
              else void view.prev();
            }
          }, { passive: true });

          let touchStart: { x: number; y: number; time: number } | null = null;
          let lastSwipeAt = 0;
          doc.addEventListener('touchstart', (te: TouchEvent) => {
            if (te.touches.length === 1) {
              touchStart = {
                x: te.touches[0].clientX,
                y: te.touches[0].clientY,
                time: Date.now(),
              };
            }
          }, { passive: true });

          doc.addEventListener('touchmove', () => {
            markUserInteraction();
          }, { passive: true });

          doc.addEventListener('touchend', (te: TouchEvent) => {
            if (!touchStart || te.changedTouches.length !== 1) return;
            const dx = te.changedTouches[0].clientX - touchStart.x;
            const dy = te.changedTouches[0].clientY - touchStart.y;
            touchStart = null;

            // foliate-js paginator already handles horizontal swipe snap natively;
            // only record swipe/scroll gestures here to suppress synthetic trailing click.
            if (Math.abs(dx) > 20 || Math.abs(dy) > 20) {
              lastSwipeAt = performance.now();
              markUserInteraction();
              onHideChrome();
            }
          }, { passive: true });

          doc.addEventListener('click', (ce: MouseEvent) => {
            if (performance.now() - lastSwipeAt < 380) return;
            const sel = doc.getSelection?.();
            if (sel && sel.toString().trim().length > 0) return;
            const targetEl = ce.target as HTMLElement | null;
            if (targetEl?.closest('a')) {
              markUserInteraction();
              return;
            }

            if (chromeVisibleRef.current) {
              onHideChrome();
              return;
            }

            // Convert coordinates from foliate-js expanded iframe into true outer viewport coordinates
            const frameEl = doc.defaultView?.frameElement as HTMLElement | null;
            const frameRect = frameEl?.getBoundingClientRect();
            const screenX = frameRect ? frameRect.left + ce.clientX : ce.clientX;
            const screenY = frameRect ? frameRect.top + ce.clientY : ce.clientY;
            const relX = window.innerWidth > 0 ? screenX / window.innerWidth : 0.5;
            const relY = window.innerHeight > 0 ? screenY / window.innerHeight : 0.5;

            if (relY < 0.12) {
              onToggleChrome();
              return;
            }

            if (
              typographyRef.current.readingMode === 'paginated' &&
              typographyRef.current.tapToTurn !== false
            ) {
              if (relX < 0.25) {
                markUserInteraction();
                onHideChrome();
                void view.prev();
              } else if (relX > 0.75) {
                markUserInteraction();
                onHideChrome();
                void view.next();
              } else {
                onToggleChrome();
              }
            } else {
              onToggleChrome();
            }
          });

          doc.addEventListener('keydown', (ke: KeyboardEvent) => {
            if (typographyRef.current.readingMode === 'paginated') {
              if (ke.key === 'ArrowRight' || ke.key === 'PageDown' || (ke.key === ' ' && !ke.shiftKey)) {
                ke.preventDefault();
                markUserInteraction();
                onHideChrome();
                void view.next();
              } else if (ke.key === 'ArrowLeft' || ke.key === 'PageUp' || (ke.key === ' ' && ke.shiftKey)) {
                ke.preventDefault();
                markUserInteraction();
                onHideChrome();
                void view.prev();
              }
            }
          });
        }) as EventListener);

        view.addEventListener('relocate', ((ev: CustomEvent<FoliateRelocateDetail>) => {
          const detail = ev.detail;
          if (!detail) return;
          const prevIdx = currentSnapshotRef.current?.chapterIndex;
          const chapterIndex = detail.index ?? 0;
          const chapterTitle = detail.tocItem?.label?.trim() || `第 ${chapterIndex + 1} 节`;
          const percentage = Math.min(1, Math.max(0, detail.fraction ?? 0));
          const cfi = detail.cfi ?? null;
          let excerpt = '';
          try {
            excerpt = (detail.range?.toString() || '').replace(/\s+/g, ' ').trim().slice(0, 36);
          } catch {
            // ignore
          }

          const snapshot: PositionSnapshot = {
            locatorType: 'epub',
            chapterIndex,
            chapterTitle,
            charOffset: 0,
            globalCharOffset: 0,
            cfi,
            percentage,
            excerpt,
          };

          currentSnapshotRef.current = snapshot;
          setRunningTitle(chapterTitle);
          setRunningPct(percentage);
          setCurrentSectionIdx(chapterIndex);

          const now = performance.now();
          const isUser =
            now <= userInteractUntilRef.current && now > programmaticUntilRef.current;

          onRelocate(snapshot, {
            userInitiated: isUser,
            chapterChanged: prevIdx !== undefined && prevIdx !== chapterIndex,
          });
        }) as EventListener);

        programmaticUntilRef.current = performance.now() + 1800;
        await view.open(epubBook);
        if (cancelled) {
          view.close();
          return;
        }

        sectionCountRef.current = epubBook.sections?.length || Math.max(1, book.chapterCount);
        setTotalSections(sectionCountRef.current);
        onTocLoaded(flattenToc(epubBook.toc));
        applyRendererLayout(view);

        const checkChapterEnd = () => {
          if (typographyRef.current.readingMode !== 'scroll') {
            setAtChapterEnd(false);
            return;
          }
          const r = view.renderer;
          const size = r?.size ?? 0;
          const viewSize = r?.viewSize ?? 0;
          const end = r?.end ?? 0;
          const reached = viewSize > 0 && (viewSize <= size + 24 || end >= viewSize - 48);
          setAtChapterEnd(reached);
        };
        view.renderer?.addEventListener('scroll', checkChapterEnd);
        view.addEventListener('relocate', checkChapterEnd);

        if (initialTarget.cfi) {
          await view.init({ lastLocation: initialTarget.cfi });
        } else if (initialTarget.percentage && initialTarget.percentage > 0) {
          await view.init({ showTextStart: true });
          await view.goToFraction(initialTarget.percentage);
        } else {
          await view.init({ showTextStart: true });
        }

        if (!cancelled) {
          setLoading(false);
        }
      } catch (err) {
        if (!cancelled) {
          setLoading(false);
          setError((err as Error).message || 'EPUB 加载失败');
        }
      }
    }

    void mount();

    return () => {
      cancelled = true;
      if (mountedView) {
        try {
          mountedView.close();
        } catch {
          // ignore
        }
      }
      viewRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book.id]);

  // Parent window keyboard shortcuts (when focus is outside iframe)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      const view = viewRef.current;
      if (!view) return;
      if (typography.readingMode === 'paginated') {
        if (e.key === 'ArrowRight' || e.key === 'PageDown' || (e.key === ' ' && !e.shiftKey)) {
          e.preventDefault();
          markUserInteraction();
          onHideChrome();
          void view.next();
        } else if (e.key === 'ArrowLeft' || e.key === 'PageUp' || (e.key === ' ' && e.shiftKey)) {
          e.preventDefault();
          markUserInteraction();
          onHideChrome();
          void view.prev();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [markUserInteraction, onHideChrome, typography.readingMode]);

  useImperativeHandle(
    ref,
    () => ({
      async goTo(target, opts) {
        const view = viewRef.current;
        if (!view) return;
        if (opts?.userInitiated) {
          programmaticUntilRef.current = 0;
          markUserInteraction();
        } else {
          programmaticUntilRef.current = performance.now() + 1200;
        }
        if (target.cfi) {
          await view.goTo(target.cfi);
        } else if (target.href) {
          await view.goTo(target.href);
        } else if (typeof target.percentage === 'number') {
          await view.goToFraction(Math.min(1, Math.max(0, target.percentage)));
        } else if (typeof target.chapterIndex === 'number') {
          await view.goTo(Math.max(0, Math.min(sectionCountRef.current - 1, target.chapterIndex)));
        }
      },
      nextPage() {
        const view = viewRef.current;
        if (!view) return;
        markUserInteraction();
        onHideChrome();
        void view.next();
      },
      prevPage() {
        const view = viewRef.current;
        if (!view) return;
        markUserInteraction();
        onHideChrome();
        void view.prev();
      },
      nextChapter() {
        const view = viewRef.current;
        const curr = currentSnapshotRef.current?.chapterIndex ?? 0;
        if (!view || curr + 1 >= sectionCountRef.current) return;
        markUserInteraction();
        onHideChrome();
        void view.goTo(curr + 1);
      },
      prevChapter() {
        const view = viewRef.current;
        const curr = currentSnapshotRef.current?.chapterIndex ?? 0;
        if (!view || curr <= 0) return;
        markUserInteraction();
        onHideChrome();
        void view.goTo(curr - 1);
      },
      getCurrentSnapshot() {
        return currentSnapshotRef.current;
      },
    }),
    [markUserInteraction, onHideChrome],
  );

  if (error) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-3 px-6 text-center">
        <p className="text-sm text-[var(--text-secondary)]">{error}</p>
      </div>
    );
  }

  return (
    <div className="relative flex h-full w-full flex-col overflow-hidden bg-[var(--bg-page)]">
      {/* Subtle top running header (tap to open menu) */}
      <div
        onClick={onToggleChrome}
        className="flex shrink-0 cursor-pointer items-center justify-between px-4 text-xs text-[var(--text-tertiary)]"
        style={{ paddingTop: 'calc(env(safe-area-inset-top, 0px) + 8px)', paddingBottom: '4px' }}
      >
        <span className="flex min-w-0 items-center gap-1 truncate pr-4">
          <ChevronLeft className="h-3.5 w-3.5 shrink-0 opacity-70" />
          <span className="truncate">{runningTitle}</span>
        </span>
        <span className="shrink-0 tabular-nums">{(runningPct * 100).toFixed(1)}%</span>
      </div>

      {/* foliate-js stage */}
      <div className="relative flex-1 overflow-hidden">
        {loading && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-[var(--bg-page)] text-sm text-[var(--text-secondary)]">
            正在打开 EPUB...
          </div>
        )}
        <div ref={containerRef} className="h-full w-full" />

        {/* Only show minimal chapter switch pill when scrolled to the very end of the chapter */}
        {typography.readingMode === 'scroll' && atChapterEnd && !chromeVisible && !loading && (
          <div
            className="pointer-events-none absolute inset-x-0 bottom-0 z-20 flex justify-center px-4"
            style={{ paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 14px)' }}
          >
            <div className="pointer-events-auto flex items-center gap-2 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 px-2.5 py-1.5 text-xs shadow-[var(--shadow-float)] backdrop-blur-md">
              <button
                type="button"
                disabled={currentSectionIdx <= 0}
                onClick={() => {
                  const view = viewRef.current;
                  if (!view || currentSectionIdx <= 0) return;
                  setAtChapterEnd(false);
                  markUserInteraction();
                  onHideChrome();
                  void view.goTo(currentSectionIdx - 1);
                }}
                className="flex items-center gap-0.5 rounded-full px-2.5 py-1 text-[var(--text-primary)] transition hover:bg-[var(--bg-muted)] disabled:opacity-35"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                上一章
              </button>
              <span className="h-3 w-[1px] bg-[var(--border-subtle)]" />
              <button
                type="button"
                disabled={currentSectionIdx >= totalSections - 1}
                onClick={() => {
                  const view = viewRef.current;
                  if (!view || currentSectionIdx + 1 >= totalSections) return;
                  setAtChapterEnd(false);
                  markUserInteraction();
                  onHideChrome();
                  void view.goTo(currentSectionIdx + 1);
                }}
                className="flex items-center gap-0.5 rounded-full bg-[var(--accent)] px-3 py-1 font-medium text-white transition hover:bg-[var(--accent-hover)] disabled:opacity-35"
              >
                下一章
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Clean safe-area bottom spacer */}
      <div style={{ paddingBottom: 'env(safe-area-inset-bottom, 0px)' }} />
    </div>
  );
});
