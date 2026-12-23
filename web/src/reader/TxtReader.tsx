import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type {
  BookSummary,
  DeviceType,
  TxtChapterContent,
  TxtChapterMeta,
  TypographySettings,
} from '../../../shared/types';
import { api } from '../api/client';
import { getFontFamilyCss } from '../utils/device';
import {
  getCachedTxtChapter,
  setCachedTxtChapter,
} from './cache';
import type { PositionSnapshot } from './SyncManager';

export interface ReaderJumpTarget {
  chapterIndex: number;
  charOffset?: number;
  cfi?: string | null;
  href?: string;
  percentage?: number;
  /** Jump to end of chapter (e.g. when flipping back from page 0 of next chapter) */
  atEnd?: boolean;
}

export interface ReaderHandle {
  goTo: (target: ReaderJumpTarget, opts?: { userInitiated?: boolean }) => Promise<void>;
  nextPage: () => void;
  prevPage: () => void;
  nextChapter: () => void;
  prevChapter: () => void;
  getCurrentSnapshot: () => PositionSnapshot | null;
}

interface TxtReaderProps {
  book: BookSummary;
  chapters: TxtChapterMeta[];
  initialTarget: ReaderJumpTarget;
  typography: TypographySettings;
  deviceType: DeviceType;
  chromeVisible: boolean;
  onRelocate: (snapshot: PositionSnapshot, meta: { userInitiated: boolean; chapterChanged?: boolean }) => void;
  onToggleChrome: () => void;
  onHideChrome: () => void;
}

interface ParagraphItem {
  text: string;
  charStart: number;
  charEnd: number;
}

function splitParagraphs(content: string): ParagraphItem[] {
  if (!content) return [];
  const lines = content.split('\n');
  const items: ParagraphItem[] = [];
  let cursor = 0;
  for (let i = 0; i < lines.length; i++) {
    const text = lines[i];
    const start = cursor;
    const end = cursor + text.length;
    if (text.trim().length > 0) {
      items.push({ text, charStart: start, charEnd: end });
    }
    cursor = end + 1; // +1 for '\n'
  }
  return items;
}

function extractExcerpt(content: string, charOffset: number): string {
  const safe = Math.max(0, Math.min(content.length, charOffset));
  return content
    .slice(safe, safe + 45)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 32);
}

/** Binary-search exact character offset inside a text node given a comparator against rect */
function findCharIndexInParagraph(
  pEl: HTMLElement,
  mode: 'scroll' | 'paginated',
  boundary: number,
): number {
  const textNode = pEl.firstChild;
  if (!textNode || textNode.nodeType !== Node.TEXT_NODE) return 0;
  const len = textNode.textContent?.length ?? 0;
  if (len <= 1) return 0;

  let lo = 0;
  let hi = len - 1;
  let ans = 0;
  const range = document.createRange();

  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    range.setStart(textNode, mid);
    range.setEnd(textNode, Math.min(len, mid + 1));
    const rect = range.getBoundingClientRect();
    const coord = mode === 'scroll' ? rect.bottom : rect.left;
    if (coord >= boundary) {
      ans = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }
  return ans;
}

function getCharRectInContainer(container: HTMLElement, targetOffset: number): DOMRect | null {
  const paragraphs = container.querySelectorAll<HTMLElement>('p[data-char-start]');
  if (paragraphs.length === 0) return null;

  let matched: HTMLElement = paragraphs[0];
  for (let i = 0; i < paragraphs.length; i++) {
    const el = paragraphs[i];
    const start = Number(el.dataset.charStart || 0);
    const end = Number(el.dataset.charEnd || 0);
    if (targetOffset <= end) {
      matched = el;
      break;
    }
    if (i === paragraphs.length - 1) {
      matched = el;
    }
  }

  const pStart = Number(matched.dataset.charStart || 0);
  const textNode = matched.firstChild;
  if (textNode && textNode.nodeType === Node.TEXT_NODE) {
    const len = textNode.textContent?.length ?? 0;
    const local = Math.max(0, Math.min(len - 1, targetOffset - pStart));
    if (len > 0) {
      const range = document.createRange();
      range.setStart(textNode, local);
      range.setEnd(textNode, Math.min(len, local + 1));
      const rect = range.getBoundingClientRect();
      if (rect.width > 0 || rect.height > 0) {
        return rect;
      }
    }
  }
  return matched.getBoundingClientRect();
}

export const TxtReader = forwardRef<ReaderHandle, TxtReaderProps>(function TxtReader(
  {
    book,
    chapters,
    initialTarget,
    typography,
    deviceType,
    chromeVisible,
    onRelocate,
    onToggleChrome,
    onHideChrome,
  },
  ref,
) {
  const [chapterData, setChapterData] = useState<TxtChapterContent | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Paginated state
  const [pageIndex, setPageIndex] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [stageWidth, setStageWidth] = useState(0);
  const [stageHeight, setStageHeight] = useState(0);
  const [dragOffsetX, setDragOffsetX] = useState(0);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const paginatedContentRef = useRef<HTMLDivElement | null>(null);

  const currentChapterRef = useRef<TxtChapterContent | null>(null);
  const currentCharOffsetRef = useRef<number>(initialTarget.charOffset ?? 0);
  const pendingRestoreRef = useRef<{ charOffset: number; atEnd?: boolean } | null>({
    charOffset: initialTarget.charOffset ?? 0,
    atEnd: initialTarget.atEnd,
  });
  const suppressScrollReportUntilRef = useRef<number>(0);
  const touchStartRef = useRef<{ x: number; y: number; time: number; dragging: boolean } | null>(null);
  const lastSwipeAtRef = useRef<number>(0);
  const wheelLockUntilRef = useRef<number>(0);
  const memCacheRef = useRef<Map<number, TxtChapterContent>>(new Map());
  const loadSeqRef = useRef(0);

  const columnGap = deviceType === 'mobile' ? 28 : 48;
  const pageStride = Math.max(1, stageWidth + columnGap);

  const paragraphs = useMemo(
    () => (chapterData ? splitParagraphs(chapterData.content) : []),
    [chapterData],
  );

  const fetchChapter = useCallback(
    async (index: number): Promise<TxtChapterContent> => {
      const mem = memCacheRef.current.get(index);
      if (mem) return mem;

      const cached = await getCachedTxtChapter(book.id, index);
      if (cached) {
        memCacheRef.current.set(index, cached);
        return cached;
      }

      const fresh = await api.getTxtChapter(book.id, index);
      memCacheRef.current.set(index, fresh);
      void setCachedTxtChapter(book.id, fresh);
      return fresh;
    },
    [book.id],
  );

  const prefetchNeighbors = useCallback(
    (index: number) => {
      if (index + 1 < chapters.length) {
        void fetchChapter(index + 1).catch(() => {});
      }
      if (index - 1 >= 0) {
        void fetchChapter(index - 1).catch(() => {});
      }
    },
    [chapters.length, fetchChapter],
  );

  const buildSnapshot = useCallback(
    (ch: TxtChapterContent, charOffset: number): PositionSnapshot => {
      const safeOffset = Math.max(0, Math.min(ch.charLength, Math.floor(charOffset)));
      const globalCharOffset = ch.charOffset + safeOffset;
      const percentage =
        book.totalChars > 0
          ? Math.min(1, Math.max(0, globalCharOffset / book.totalChars))
          : chapters.length > 0
            ? ch.chapterIndex / chapters.length
            : 0;

      return {
        locatorType: 'txt',
        chapterIndex: ch.chapterIndex,
        chapterTitle: ch.title,
        charOffset: safeOffset,
        globalCharOffset,
        cfi: null,
        percentage,
        excerpt: extractExcerpt(ch.content, safeOffset),
      };
    },
    [book.totalChars, chapters.length],
  );

  const measureCurrentCharOffset = useCallback((): number => {
    const ch = currentChapterRef.current;
    if (!ch) return 0;

    if (typography.readingMode === 'scroll') {
      const scroller = scrollContainerRef.current;
      const body = contentRef.current;
      if (!scroller || !body) return currentCharOffsetRef.current;

      const topLine = scroller.getBoundingClientRect().top + 24;
      const nodes = body.querySelectorAll<HTMLElement>('p[data-char-start]');
      for (let i = 0; i < nodes.length; i++) {
        const el = nodes[i];
        const rect = el.getBoundingClientRect();
        if (rect.bottom > topLine) {
          const pStart = Number(el.dataset.charStart || 0);
          if (rect.top >= topLine - 8) {
            return pStart;
          }
          const delta = findCharIndexInParagraph(el, 'scroll', topLine);
          return pStart + delta;
        }
      }
      return ch.charLength;
    }

    // Paginated mode
    const stage = stageRef.current;
    const body = paginatedContentRef.current;
    if (!stage || !body) return currentCharOffsetRef.current;
    const stageRect = stage.getBoundingClientRect();
    const leftBound = stageRect.left + 2;
    const rightBound = stageRect.right - 2;

    const nodes = body.querySelectorAll<HTMLElement>('p[data-char-start]');
    for (let i = 0; i < nodes.length; i++) {
      const el = nodes[i];
      const rect = el.getBoundingClientRect();
      if (rect.right > leftBound && rect.left < rightBound) {
        const pStart = Number(el.dataset.charStart || 0);
        if (rect.left >= leftBound - 4) {
          return pStart;
        }
        const delta = findCharIndexInParagraph(el, 'paginated', leftBound);
        return pStart + delta;
      }
    }
    return currentCharOffsetRef.current;
  }, [typography.readingMode]);

  const loadChapterAndPosition = useCallback(
    async (
      target: ReaderJumpTarget,
      opts?: { userInitiated?: boolean },
    ) => {
      const clampedIdx = Math.max(0, Math.min(Math.max(0, chapters.length - 1), target.chapterIndex));
      const seq = ++loadSeqRef.current;
      const prevIdx = currentChapterRef.current?.chapterIndex;

      setLoading(true);
      setError(null);
      try {
        const data = await fetchChapter(clampedIdx);
        if (seq !== loadSeqRef.current) return;

        const targetOffset = target.atEnd
          ? Math.max(0, data.charLength - 1)
          : Math.max(0, Math.min(data.charLength, target.charOffset ?? 0));

        currentChapterRef.current = data;
        currentCharOffsetRef.current = targetOffset;
        pendingRestoreRef.current = { charOffset: targetOffset, atEnd: target.atEnd };
        suppressScrollReportUntilRef.current = performance.now() + 450;

        setChapterData(data);
        setLoading(false);
        prefetchNeighbors(clampedIdx);

        onRelocate(buildSnapshot(data, targetOffset), {
          userInitiated: Boolean(opts?.userInitiated),
          chapterChanged: prevIdx !== undefined && prevIdx !== clampedIdx,
        });
      } catch (err) {
        if (seq !== loadSeqRef.current) return;
        setLoading(false);
        setError((err as Error).message || '加载章节失败');
      }
    },
    [buildSnapshot, chapters.length, fetchChapter, onRelocate, prefetchNeighbors],
  );

  // Initial load on mount
  useEffect(() => {
    void loadChapterAndPosition(initialTarget, { userInitiated: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book.id]);

  // Measure paginated stage dimensions with ResizeObserver
  useEffect(() => {
    if (typography.readingMode !== 'paginated') return;
    const el = stageRef.current;
    if (!el) return;

    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      const nextW = Math.floor(rect.width);
      const nextH = Math.floor(rect.height);
      if (nextW > 0 && nextH > 0) {
        setStageWidth(nextW);
        setStageHeight(nextH);
      }
    };
    updateSize();

    const ro = new ResizeObserver(() => {
      // Preserve current charOffset across resizes without marking dirty
      pendingRestoreRef.current = { charOffset: currentCharOffsetRef.current };
      updateSize();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [typography.readingMode]);

  // Keep charOffset anchored BEFORE the restore layout effect whenever typography or reading mode changes
  const prevLayoutSigRef = useRef<string>('');
  const layoutSig = `${typography.fontSize}|${typography.lineHeight}|${typography.paragraphSpacing}|${typography.pageWidth}|${typography.fontFamily}|${typography.readingMode}`;

  // Restore exact scroll or paginated column after render / layout change
  useLayoutEffect(() => {
    if (!chapterData) return;

    if (prevLayoutSigRef.current && prevLayoutSigRef.current !== layoutSig) {
      pendingRestoreRef.current = { charOffset: currentCharOffsetRef.current };
      suppressScrollReportUntilRef.current = performance.now() + 450;
    }
    prevLayoutSigRef.current = layoutSig;

    if (typography.readingMode === 'scroll') {
      const scroller = scrollContainerRef.current;
      const body = contentRef.current;
      const restore = pendingRestoreRef.current;
      if (!scroller || !body || !restore) return;
      pendingRestoreRef.current = null;
      suppressScrollReportUntilRef.current = performance.now() + 400;

      if (restore.charOffset <= 0 && !restore.atEnd) {
        scroller.scrollTop = 0;
        return;
      }

      const rect = getCharRectInContainer(body, restore.charOffset);
      if (rect) {
        const scrollerTop = scroller.getBoundingClientRect().top;
        const nextTop = scroller.scrollTop + (rect.top - scrollerTop) - 24;
        scroller.scrollTop = Math.max(0, nextTop);
      }
      return;
    }

    // Paginated layout calculation & column restoration
    const stage = stageRef.current;
    const body = paginatedContentRef.current;
    if (!stage || !body || stageWidth <= 0 || stageHeight <= 0) return;

    // Wait a frame for CSS multi-column layout to settle cleanly
    const rafId = requestAnimationFrame(() => {
      const scrollW = body.scrollWidth;
      const computedPages = Math.max(1, Math.round((scrollW + columnGap) / pageStride));
      setTotalPages(computedPages);

      const restore = pendingRestoreRef.current;
      if (restore) {
        pendingRestoreRef.current = null;
        if (restore.atEnd) {
          setPageIndex(computedPages - 1);
          return;
        }
        if (restore.charOffset <= 0) {
          setPageIndex(0);
          return;
        }
        const bodyLeft = body.getBoundingClientRect().left;
        const charRect = getCharRectInContainer(body, restore.charOffset);
        if (charRect) {
          const offsetFromContentStart = charRect.left - bodyLeft;
          const targetPage = Math.max(
            0,
            Math.min(computedPages - 1, Math.floor((offsetFromContentStart + 4) / pageStride)),
          );
          setPageIndex(targetPage);
        } else {
          setPageIndex(0);
        }
      } else {
        setPageIndex((prev) => Math.min(prev, computedPages - 1));
      }
    });

    return () => cancelAnimationFrame(rafId);
  }, [
    chapterData,
    typography.readingMode,
    typography.fontSize,
    typography.lineHeight,
    typography.paragraphSpacing,
    typography.pageWidth,
    typography.fontFamily,
    stageWidth,
    stageHeight,
    columnGap,
    pageStride,
  ]);

  // Report paginated charOffset after user flips page
  const commitPaginatedPage = useCallback(
    (nextPage: number) => {
      const clamped = Math.max(0, Math.min(totalPages - 1, nextPage));
      setPageIndex(clamped);
      onHideChrome();

      requestAnimationFrame(() => {
        const ch = currentChapterRef.current;
        if (!ch) return;
        const offset = measureCurrentCharOffset();
        currentCharOffsetRef.current = offset;
        onRelocate(buildSnapshot(ch, offset), { userInitiated: true });
      });
    },
    [buildSnapshot, measureCurrentCharOffset, onHideChrome, onRelocate, totalPages],
  );

  const goNextChapter = useCallback(() => {
    const ch = currentChapterRef.current;
    if (!ch || ch.chapterIndex + 1 >= chapters.length) return;
    onHideChrome();
    void loadChapterAndPosition(
      { chapterIndex: ch.chapterIndex + 1, charOffset: 0 },
      { userInitiated: true },
    );
  }, [chapters.length, loadChapterAndPosition, onHideChrome]);

  const goPrevChapter = useCallback(
    (atEnd = false) => {
      const ch = currentChapterRef.current;
      if (!ch || ch.chapterIndex <= 0) return;
      onHideChrome();
      void loadChapterAndPosition(
        { chapterIndex: ch.chapterIndex - 1, charOffset: 0, atEnd },
        { userInitiated: true },
      );
    },
    [loadChapterAndPosition, onHideChrome],
  );

  const goNextPage = useCallback(() => {
    if (typography.readingMode === 'scroll') {
      const scroller = scrollContainerRef.current;
      if (!scroller) return;
      onHideChrome();
      scroller.scrollBy({ top: Math.floor(scroller.clientHeight * 0.85), behavior: 'smooth' });
      return;
    }
    if (pageIndex + 1 < totalPages) {
      commitPaginatedPage(pageIndex + 1);
    } else {
      goNextChapter();
    }
  }, [commitPaginatedPage, goNextChapter, onHideChrome, pageIndex, totalPages, typography.readingMode]);

  const goPrevPage = useCallback(() => {
    if (typography.readingMode === 'scroll') {
      const scroller = scrollContainerRef.current;
      if (!scroller) return;
      onHideChrome();
      scroller.scrollBy({ top: -Math.floor(scroller.clientHeight * 0.85), behavior: 'smooth' });
      return;
    }
    if (pageIndex > 0) {
      commitPaginatedPage(pageIndex - 1);
    } else {
      goPrevChapter(true);
    }
  }, [commitPaginatedPage, goPrevChapter, onHideChrome, pageIndex, typography.readingMode]);

  // Expose imperative handle to ReaderPage
  useImperativeHandle(
    ref,
    () => ({
      async goTo(target, opts) {
        const ch = currentChapterRef.current;
        if (ch && ch.chapterIndex === target.chapterIndex) {
          const targetOffset = target.atEnd
            ? Math.max(0, ch.charLength - 1)
            : Math.max(0, Math.min(ch.charLength, target.charOffset ?? 0));
          currentCharOffsetRef.current = targetOffset;
          pendingRestoreRef.current = { charOffset: targetOffset, atEnd: target.atEnd };
          suppressScrollReportUntilRef.current = performance.now() + 400;

          if (typography.readingMode === 'scroll' && scrollContainerRef.current && contentRef.current) {
            const rect = getCharRectInContainer(contentRef.current, targetOffset);
            if (rect) {
              const scrollerTop = scrollContainerRef.current.getBoundingClientRect().top;
              scrollContainerRef.current.scrollTop = Math.max(
                0,
                scrollContainerRef.current.scrollTop + (rect.top - scrollerTop) - 24,
              );
            }
          } else if (typography.readingMode === 'paginated' && paginatedContentRef.current) {
            const bodyLeft = paginatedContentRef.current.getBoundingClientRect().left;
            const charRect = getCharRectInContainer(paginatedContentRef.current, targetOffset);
            if (charRect) {
              const targetPage = Math.max(
                0,
                Math.min(totalPages - 1, Math.floor((charRect.left - bodyLeft + 4) / pageStride)),
              );
              setPageIndex(targetPage);
            }
          }
          onRelocate(buildSnapshot(ch, targetOffset), {
            userInitiated: Boolean(opts?.userInitiated),
          });
          return;
        }
        await loadChapterAndPosition(target, opts);
      },
      nextPage: goNextPage,
      prevPage: goPrevPage,
      nextChapter: goNextChapter,
      prevChapter: () => goPrevChapter(false),
      getCurrentSnapshot() {
        const ch = currentChapterRef.current;
        if (!ch) return null;
        return buildSnapshot(ch, currentCharOffsetRef.current);
      },
    }),
    [
      buildSnapshot,
      goNextChapter,
      goNextPage,
      goPrevChapter,
      goPrevPage,
      loadChapterAndPosition,
      onRelocate,
      pageStride,
      totalPages,
      typography.readingMode,
    ],
  );

  // Scroll mode listener (debounced RAF, strictly gated against programmatic scroll)
  const scrollRafRef = useRef<number | null>(null);
  const handleScroll = useCallback(() => {
    if (performance.now() < suppressScrollReportUntilRef.current) return;
    onHideChrome();
    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = null;
      const ch = currentChapterRef.current;
      if (!ch) return;
      const offset = measureCurrentCharOffset();
      if (offset !== currentCharOffsetRef.current) {
        currentCharOffsetRef.current = offset;
        onRelocate(buildSnapshot(ch, offset), { userInitiated: true });
      }
    });
  }, [buildSnapshot, measureCurrentCharOffset, onHideChrome, onRelocate]);

  // Desktop keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) {
        return;
      }
      if (typography.readingMode === 'paginated') {
        if (e.key === 'ArrowRight' || e.key === 'PageDown' || (e.key === ' ' && !e.shiftKey)) {
          e.preventDefault();
          goNextPage();
        } else if (e.key === 'ArrowLeft' || e.key === 'PageUp' || (e.key === ' ' && e.shiftKey)) {
          e.preventDefault();
          goPrevPage();
        }
      } else {
        if (e.key === 'ArrowRight' || e.key === ']') {
          e.preventDefault();
          goNextChapter();
        } else if (e.key === 'ArrowLeft' || e.key === '[') {
          e.preventDefault();
          goPrevChapter(false);
        } else if (e.key === ' ' && !e.shiftKey) {
          e.preventDefault();
          goNextPage();
        } else if (e.key === ' ' && e.shiftKey) {
          e.preventDefault();
          goPrevPage();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [goNextChapter, goNextPage, goPrevChapter, goPrevPage, typography.readingMode]);

  // Tap zone click handler
  const handleStageClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      // Suppress synthetic click emitted right after a horizontal swipe gesture
      if (performance.now() - lastSwipeAtRef.current < 380) return;

      // Ignore if user selected text or clicked an explicit button/link
      const selection = window.getSelection();
      if (selection && selection.toString().trim().length > 0) return;
      if ((e.target as HTMLElement).closest('button, a')) return;

      // If toolbar is already open, tapping anywhere simply dismisses it without turning page
      if (chromeVisible) {
        onHideChrome();
        return;
      }

      const rect = e.currentTarget.getBoundingClientRect();
      const relX = rect.width > 0 ? (e.clientX - rect.left) / rect.width : 0.5;
      const relY = rect.height > 0 ? (e.clientY - rect.top) / rect.height : 0.5;

      // Top 12% of screen always opens the menu (never accidentally flips page when reaching for back/header)
      if (relY < 0.12) {
        onToggleChrome();
        return;
      }

      if (typography.readingMode === 'paginated' && typography.tapToTurn !== false) {
        if (relX < 0.25) {
          goPrevPage();
        } else if (relX > 0.75) {
          goNextPage();
        } else {
          onToggleChrome();
        }
      } else {
        onToggleChrome();
      }
    },
    [chromeVisible, goNextPage, goPrevPage, onHideChrome, onToggleChrome, typography.readingMode, typography.tapToTurn],
  );

  // Mobile horizontal swipe for paginated mode
  const handleTouchStart = useCallback(
    (e: React.TouchEvent<HTMLDivElement>) => {
      if (typography.readingMode !== 'paginated' || e.touches.length !== 1) return;
      const t = e.touches[0];
      touchStartRef.current = { x: t.clientX, y: t.clientY, time: Date.now(), dragging: false };
    },
    [typography.readingMode],
  );

  const handleTouchMove = useCallback((e: React.TouchEvent<HTMLDivElement>) => {
    const start = touchStartRef.current;
    if (!start || e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - start.x;
    const dy = e.touches[0].clientY - start.y;
    if (!start.dragging && Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) * 1.2) {
      start.dragging = true;
    }
    if (start.dragging) {
      setDragOffsetX(dx);
    }
  }, []);

  const handleTouchEnd = useCallback(
    (e: React.TouchEvent<HTMLDivElement>) => {
      const start = touchStartRef.current;
      touchStartRef.current = null;
      if (!start) return;
      if (!start.dragging) {
        setDragOffsetX(0);
        return;
      }
      const dx = (e.changedTouches[0]?.clientX ?? start.x) - start.x;
      const dt = Math.max(1, Date.now() - start.time);
      const velocity = Math.abs(dx) / dt;
      setDragOffsetX(0);
      lastSwipeAtRef.current = performance.now();

      if (dx < -45 || (dx < -20 && velocity > 0.45)) {
        goNextPage();
      } else if (dx > 45 || (dx > 20 && velocity > 0.45)) {
        goPrevPage();
      }
    },
    [goNextPage, goPrevPage],
  );

  // Mouse wheel page flip in paginated mode (throttled so 1 notch = 1 page)
  const handlePaginatedWheel = useCallback(
    (e: React.WheelEvent<HTMLDivElement>) => {
      if (typography.readingMode !== 'paginated') return;
      const now = performance.now();
      if (now < wheelLockUntilRef.current) return;
      const delta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
      if (Math.abs(delta) < 12) return;
      wheelLockUntilRef.current = now + 260;
      if (delta > 0) goNextPage();
      else goPrevPage();
    },
    [goNextPage, goPrevPage, typography.readingMode],
  );

  const fontFamilyCss = getFontFamilyCss(typography.fontFamily);
  const mobilePadX = Math.min(36, Math.max(12, typography.pageWidth));
  const desktopMaxW = Math.min(960, Math.max(520, typography.pageWidth));

  if (error) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-3 px-6 text-center">
        <p className="text-sm text-[var(--text-secondary)]">{error}</p>
        <button
          type="button"
          onClick={() =>
            void loadChapterAndPosition(
              { chapterIndex: currentChapterRef.current?.chapterIndex ?? initialTarget.chapterIndex },
              { userInitiated: false },
            )
          }
          className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm text-white"
        >
          重试加载
        </button>
      </div>
    );
  }

  // ---- SCROLL MODE ----
  if (typography.readingMode === 'scroll') {
    return (
      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        onClick={handleStageClick}
        className="h-full w-full overflow-y-auto overflow-x-hidden scroll-auto"
        style={{ WebkitOverflowScrolling: 'touch' }}
      >
        <article
          ref={contentRef}
          className="mx-auto min-h-full pt-safe pb-safe"
          style={{
            maxWidth: deviceType === 'desktop' ? `${desktopMaxW}px` : '100%',
            paddingLeft: deviceType === 'desktop' ? 'clamp(16px, 4vw, 32px)' : `${mobilePadX}px`,
            paddingRight: deviceType === 'desktop' ? 'clamp(16px, 4vw, 32px)' : `${mobilePadX}px`,
            paddingTop: 'calc(env(safe-area-inset-top, 0px) + 48px)',
            paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 72px)',
            fontFamily: fontFamilyCss,
            fontSize: `${typography.fontSize}px`,
            lineHeight: typography.lineHeight,
            color: 'var(--text-primary)',
          }}
        >
          {loading && !chapterData ? (
            <div className="py-24 text-center text-sm text-[var(--text-secondary)]">正在加载章节...</div>
          ) : chapterData ? (
            <>
              <header className="mb-8 border-b border-[var(--border-subtle)] pb-4">
                <h1
                  className="font-semibold tracking-wide text-[var(--text-primary)]"
                  style={{ fontSize: `${Math.min(30, typography.fontSize + 5)}px`, lineHeight: 1.4 }}
                >
                  {chapterData.title}
                </h1>
              </header>

              <div className="select-text">
                {paragraphs.map((p) => (
                  <p
                    key={p.charStart}
                    data-char-start={p.charStart}
                    data-char-end={p.charEnd}
                    className="break-words text-justify"
                    style={{
                      textIndent: '2em',
                      marginTop: 0,
                      marginBottom: `${typography.paragraphSpacing}em`,
                    }}
                  >
                    {p.text}
                  </p>
                ))}
              </div>

              <nav className="mt-12 flex items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-6 font-sans text-sm">
                <button
                  type="button"
                  disabled={chapterData.chapterIndex <= 0}
                  onClick={(e) => {
                    e.stopPropagation();
                    goPrevChapter(false);
                  }}
                  className="flex items-center gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2.5 text-[var(--text-primary)] transition hover:border-[var(--accent)] disabled:opacity-35"
                >
                  <ChevronLeft className="h-4 w-4" />
                  上一章
                </button>
                <span className="text-xs text-[var(--text-secondary)]">
                  {chapterData.chapterIndex + 1} / {chapters.length}
                </span>
                <button
                  type="button"
                  disabled={chapterData.chapterIndex >= chapters.length - 1}
                  onClick={(e) => {
                    e.stopPropagation();
                    goNextChapter();
                  }}
                  className="flex items-center gap-1 rounded-xl bg-[var(--accent)] px-4 py-2.5 text-white transition hover:bg-[var(--accent-hover)] disabled:opacity-35"
                >
                  下一章
                  <ChevronRight className="h-4 w-4" />
                </button>
              </nav>
            </>
          ) : null}
        </article>
      </div>
    );
  }

  // ---- PAGINATED MODE (CSS Multi-Column) ----
  const translateX = -pageIndex * pageStride + dragOffsetX;

  return (
    <div
      className="relative flex h-full w-full flex-col overflow-hidden select-none"
      onClick={handleStageClick}
      onWheel={handlePaginatedWheel}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
    >
      {/* Subtle running header (tap anywhere on header to open menu) */}
      <div
        onClick={(e) => {
          e.stopPropagation();
          onToggleChrome();
        }}
        className="flex shrink-0 cursor-pointer items-center justify-between px-4 text-xs text-[var(--text-tertiary)]"
        style={{
          paddingTop: 'calc(env(safe-area-inset-top, 0px) + 10px)',
          paddingBottom: '6px',
          maxWidth: deviceType === 'desktop' ? `${desktopMaxW}px` : '100%',
          width: '100%',
          margin: '0 auto',
        }}
      >
        <span className="flex min-w-0 items-center gap-1 truncate pr-4">
          <ChevronLeft className="h-3.5 w-3.5 shrink-0 opacity-70" />
          <span className="truncate">{chapterData?.title || book.title}</span>
        </span>
        <span className="shrink-0 tabular-nums">
          {pageIndex + 1} / {totalPages}
        </span>
      </div>

      {/* Viewport Stage */}
      <div
        className="relative mx-auto flex-1 overflow-hidden"
        style={{
          width: '100%',
          maxWidth: deviceType === 'desktop' ? `${desktopMaxW}px` : '100%',
          paddingLeft: deviceType === 'desktop' ? 'clamp(16px, 4vw, 32px)' : `${mobilePadX}px`,
          paddingRight: deviceType === 'desktop' ? 'clamp(16px, 4vw, 32px)' : `${mobilePadX}px`,
          paddingTop: '6px',
          paddingBottom: '8px',
        }}
      >
        <div ref={stageRef} className="relative h-full w-full overflow-hidden">
          {loading && !chapterData ? (
            <div className="flex h-full items-center justify-center text-sm text-[var(--text-secondary)]">
              正在加载章节...
            </div>
          ) : chapterData && stageWidth > 0 && stageHeight > 0 ? (
            <div
              ref={paginatedContentRef}
              style={{
                height: `${stageHeight}px`,
                columnWidth: `${stageWidth}px`,
                columnGap: `${columnGap}px`,
                columnFill: 'auto',
                transform: `translate3d(${translateX}px, 0, 0)`,
                transition: dragOffsetX === 0 ? 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)' : 'none',
                fontFamily: fontFamilyCss,
                fontSize: `${typography.fontSize}px`,
                lineHeight: typography.lineHeight,
                color: 'var(--text-primary)',
                willChange: 'transform',
              }}
            >
              <h1
                className="mb-5 font-semibold text-[var(--text-primary)]"
                style={{
                  fontSize: `${Math.min(28, typography.fontSize + 4)}px`,
                  lineHeight: 1.4,
                  breakAfter: 'avoid',
                }}
              >
                {chapterData.title}
              </h1>

              {paragraphs.map((p) => (
                <p
                  key={p.charStart}
                  data-char-start={p.charStart}
                  data-char-end={p.charEnd}
                  className="break-words text-justify"
                  style={{
                    textIndent: '2em',
                    marginTop: 0,
                    marginBottom: `${typography.paragraphSpacing}em`,
                  }}
                >
                  {p.text}
                </p>
              ))}
            </div>
          ) : null}
        </div>
      </div>

      {/* Subtle running footer */}
      <div
        className="flex shrink-0 items-center justify-between px-5 text-[11px] text-[var(--text-tertiary)]"
        style={{
          paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 10px)',
          paddingTop: '4px',
          maxWidth: deviceType === 'desktop' ? `${desktopMaxW}px` : '100%',
          width: '100%',
          margin: '0 auto',
        }}
      >
        <span className="truncate">{book.title}</span>
        <span className="shrink-0 tabular-nums">
          第 {(chapterData?.chapterIndex ?? 0) + 1}/{chapters.length} 章
        </span>
      </div>
    </div>
  );
});
