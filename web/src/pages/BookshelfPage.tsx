import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  BookOpen,
  Edit3,
  LogOut,
  Moon,
  MoreVertical,
  Search,
  SlidersHorizontal,
  Sun,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { BookSummary } from '../../../shared/types';
import { api } from '../api/client';
import { BookCover } from '../components/BookCover';
import { ReparseModal } from '../components/ReparseModal';
import { clearLocalDirtyFlag, invalidateBookCache, listAllDirtyProgressRecords } from '../reader/cache';
import { useSettings } from '../stores/SettingsContext';
import { detectDeviceType, formatFileSize, formatRelativeTime, getDeviceId } from '../utils/device';

interface BookshelfPageProps {
  passwordConfigured: boolean;
  onLogout: () => void;
}

export function BookshelfPage({ passwordConfigured, onLogout }: BookshelfPageProps) {
  const navigate = useNavigate();
  const { effectiveTheme, cycleTheme } = useSettings();

  const [books, setBooks] = useState<BookSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [dragActive, setDragActive] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadPercent, setUploadPercent] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);

  // Per-book actions
  const [menuBookId, setMenuBookId] = useState<string | null>(null);
  const [renameTarget, setRenameTarget] = useState<BookSummary | null>(null);
  const [renameTitle, setRenameTitle] = useState('');
  const [renameAuthor, setRenameAuthor] = useState('');
  const [reparseTarget, setReparseTarget] = useState<BookSummary | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<BookSummary | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const dragDepthRef = useRef(0);

  const showNotice = useCallback((msg: string) => {
    setNotice(msg);
    window.setTimeout(() => {
      setNotice((curr) => (curr === msg ? null : curr));
    }, 4500);
  }, []);

  const fetchBooks = useCallback(async () => {
    try {
      const { books: list } = await api.listBooks();
      setBooks(list);
    } catch (err) {
      showNotice((err as Error).message || '加载书架失败');
    } finally {
      setLoading(false);
    }
  }, [showNotice]);

  // Flush any offline-queued reading progress when returning to bookshelf online
  const replayOfflineProgress = useCallback(async () => {
    const pending = listAllDirtyProgressRecords();
    if (pending.length === 0) return;
    let syncedAny = false;
    for (const item of pending) {
      try {
        const res = await api.updateProgress(item.bookId, {
          baseVersion: item.baseVersion,
          locatorType: item.locatorType,
          chapterIndex: item.chapterIndex,
          chapterTitle: item.chapterTitle,
          charOffset: item.charOffset,
          globalCharOffset: item.globalCharOffset,
          cfi: item.cfi,
          percentage: item.percentage,
          excerpt: item.excerpt,
          deviceId: getDeviceId(),
          deviceType: detectDeviceType(),
          preJumpSnapshot: item.pendingPreJump,
        });
        if (res.status === 'ok') {
          clearLocalDirtyFlag(item.bookId, res.progress);
          syncedAny = true;
        } else if (res.status === 'conflict') {
          clearLocalDirtyFlag(item.bookId, res.serverProgress);
          syncedAny = true;
        }
      } catch {
        // still offline
      }
    }
    if (syncedAny) {
      void fetchBooks();
    }
  }, [fetchBooks]);

  useEffect(() => {
    void replayOfflineProgress().then(() => fetchBooks());
    const onOnline = () => void replayOfflineProgress();
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void fetchBooks();
      }
    };
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [fetchBooks, replayOfflineProgress]);

  // Close action menu on outside click
  useEffect(() => {
    if (!menuBookId) return;
    const close = () => setMenuBookId(null);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [menuBookId]);

  const handleUploadFiles = useCallback(
    async (fileList: FileList | File[]) => {
      const files = Array.from(fileList).filter((f) =>
        /\.(txt|epub)$/i.test(f.name),
      );
      if (files.length === 0) {
        showNotice('请选择 .txt 或 .epub 格式的电子书');
        return;
      }

      setUploading(true);
      setUploadPercent(0);
      try {
        const res = await api.uploadBooks(files, setUploadPercent);
        await fetchBooks();
        const added = res.imported.filter((i) => !i.duplicate).length;
        const dupes = res.imported.filter((i) => i.duplicate).length;
        const failed = res.errors.length;

        const parts: string[] = [];
        if (added > 0) parts.push(`成功导入 ${added} 本`);
        if (dupes > 0) parts.push(`${dupes} 本已存在书架`);
        if (failed > 0) parts.push(`${failed} 本失败（${res.errors[0].error}）`);
        showNotice(parts.join('，') || '上传完成');
      } catch (err) {
        showNotice((err as Error).message || '上传失败');
      } finally {
        setUploading(false);
        setUploadPercent(0);
        if (fileInputRef.current) fileInputRef.current.value = '';
      }
    },
    [fetchBooks, showNotice],
  );

  // Full-page drag & drop handlers
  const handleDragEnter = (e: React.DragEvent) => {
    e.preventDefault();
    dragDepthRef.current += 1;
    if (e.dataTransfer.types.includes('Files')) {
      setDragActive(true);
    }
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setDragActive(false);
    }
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    dragDepthRef.current = 0;
    setDragActive(false);
    if (e.dataTransfer.files?.length) {
      void handleUploadFiles(e.dataTransfer.files);
    }
  };

  const handleConfirmRename = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renameTarget || !renameTitle.trim()) return;
    try {
      const { book } = await api.renameBook(renameTarget.id, renameTitle.trim(), renameAuthor.trim());
      setBooks((prev) => prev.map((b) => (b.id === book.id ? book : b)));
      setRenameTarget(null);
      showNotice('书籍信息已更新');
    } catch (err) {
      showNotice((err as Error).message || '修改失败');
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    const id = deleteTarget.id;
    try {
      await api.deleteBook(id);
      await invalidateBookCache(id);
      setBooks((prev) => prev.filter((b) => b.id !== id));
      setDeleteTarget(null);
      showNotice('已删除书籍');
    } catch (err) {
      showNotice((err as Error).message || '删除失败');
    }
  };

  const filteredBooks = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return books;
    return books.filter(
      (b) =>
        b.title.toLowerCase().includes(q) ||
        b.author.toLowerCase().includes(q),
    );
  }, [books, search]);

  return (
    <div
      className="min-h-[100dvh] w-full bg-[var(--bg-page)] pb-12 pb-safe"
      onDragEnter={handleDragEnter}
      onDragLeave={handleDragLeave}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
    >
      {/* Hidden multi-file input */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".txt,.epub"
        className="hidden"
        onChange={(e) => {
          if (e.target.files?.length) void handleUploadFiles(e.target.files);
        }}
      />

      {/* Sticky Top Header */}
      <header className="sticky top-0 z-30 border-b border-[var(--border-subtle)] bg-[var(--bg-page)]/92 backdrop-blur-md pt-safe">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
              <BookOpen className="h-4 w-4" />
            </div>
            <div className="leading-tight">
              <h1
                className="text-base font-semibold tracking-wide text-[var(--text-primary)]"
                style={{ fontFamily: 'var(--font-serif)' }}
              >
                TFRead
              </h1>
              <p className="hidden text-[11px] text-[var(--text-tertiary)] sm:block">
                共 {books.length} 本藏书
              </p>
            </div>
          </div>

          {/* Search box (desktop inline) */}
          <div className="relative hidden flex-1 max-w-sm sm:block">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[var(--text-tertiary)]" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索书名或作者..."
              className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] py-1.5 pl-9 pr-8 text-sm text-[var(--text-primary)] outline-none transition focus:border-[var(--accent)]"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute top-1/2 right-2.5 -translate-y-1/2 text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {/* Right actions */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={uploading}
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent)] px-3.5 py-2 text-xs font-medium text-white shadow-xs transition hover:bg-[var(--accent-hover)] disabled:opacity-50 sm:text-sm"
            >
              <Upload className="h-4 w-4" />
              <span>导入书籍</span>
            </button>

            <button
              type="button"
              onClick={cycleTheme}
              title={effectiveTheme === 'dark' ? '切换暖纸浅色' : '切换暖灰深色'}
              className="flex h-9 w-9 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] transition hover:border-[var(--accent)] hover:text-[var(--text-primary)]"
            >
              {effectiveTheme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>

            {passwordConfigured && (
              <button
                type="button"
                onClick={() => void api.logout().then(onLogout)}
                title="退出登录"
                className="flex h-9 w-9 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] transition hover:border-[var(--accent)] hover:text-[var(--text-primary)]"
              >
                <LogOut className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>

        {/* Mobile Search Bar */}
        <div className="px-4 pb-3 sm:hidden">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[var(--text-tertiary)]" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={`搜索 ${books.length} 本藏书...`}
              className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] py-2 pl-9 pr-8 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute top-1/2 right-2.5 -translate-y-1/2 text-[var(--text-tertiary)]"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Upload Progress Banner */}
      {uploading && (
        <div className="mx-auto max-w-6xl px-4 pt-4 sm:px-6">
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5 shadow-xs">
            <div className="mb-1.5 flex items-center justify-between text-xs text-[var(--text-secondary)]">
              <span>正在上传并解析书籍...</span>
              <span className="tabular-nums font-medium text-[var(--accent)]">{uploadPercent}%</span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-[var(--bg-muted)]">
              <div
                className="h-full rounded-full bg-[var(--accent)] transition-all duration-200"
                style={{ width: `${Math.max(8, uploadPercent)}%` }}
              />
            </div>
          </div>
        </div>
      )}

      {/* Toast Notice */}
      {notice && (
        <div className="fixed bottom-6 left-1/2 z-40 -translate-x-1/2 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2 text-xs text-[var(--text-primary)] shadow-[var(--shadow-float)]">
          {notice}
        </div>
      )}

      {/* Main Bookshelf Grid */}
      <main className="mx-auto max-w-6xl px-4 pt-6 sm:px-6">
        {loading ? (
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
            {Array.from({ length: 5 }).map((_, i) => (
              <div
                key={i}
                className="h-64 animate-pulse rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
              />
            ))}
          </div>
        ) : filteredBooks.length === 0 ? (
          <div className="mx-auto my-12 flex max-w-md flex-col items-center rounded-2xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface)] px-6 py-14 text-center">
            <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent)]">
              <Upload className="h-6 w-6" />
            </div>
            <h2
              className="text-base font-semibold text-[var(--text-primary)]"
              style={{ fontFamily: 'var(--font-serif)' }}
            >
              {search ? '未找到匹配的书籍' : '书架还是空的'}
            </h2>
            <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-secondary)]">
              {search
                ? '换个关键词试试，或清空搜索条件查看全部藏书。'
                : '支持直接将 TXT / EPUB 小说拖拽到页面任意位置，或点击下方按钮批量导入。'}
            </p>
            {!search && (
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="mt-5 rounded-xl bg-[var(--accent)] px-5 py-2.5 text-xs font-medium text-white transition hover:bg-[var(--accent-hover)]"
              >
                选择小说文件
              </button>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-3 sm:gap-5 md:grid-cols-4 lg:grid-cols-5">
            {filteredBooks.map((book) => {
              const pct = book.progress ? Math.round(book.progress.percentage * 1000) / 10 : 0;
              return (
                <div
                  key={book.id}
                  onClick={() => navigate(`/read/${encodeURIComponent(book.id)}`)}
                  className="group relative flex cursor-pointer flex-col rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5 shadow-[var(--shadow-soft)] transition hover:-translate-y-0.5 hover:border-[var(--accent)]/60 sm:p-3"
                >
                  {/* Cover */}
                  <div className="relative aspect-[3/4.2] w-full">
                    <BookCover book={book} className="h-full w-full" />

                    {/* Top-right context menu trigger */}
                    <button
                      type="button"
                      aria-label="书籍操作"
                      onClick={(e) => {
                        e.stopPropagation();
                        setMenuBookId((curr) => (curr === book.id ? null : book.id));
                      }}
                      className="absolute top-2 right-2 flex h-7 w-7 items-center justify-center rounded-full bg-black/45 text-white backdrop-blur-xs transition hover:bg-black/65 sm:opacity-0 sm:group-hover:opacity-100"
                    >
                      <MoreVertical className="h-3.5 w-3.5" />
                    </button>

                    {/* Dropdown menu */}
                    {menuBookId === book.id && (
                      <div
                        onClick={(e) => e.stopPropagation()}
                        className="absolute top-10 right-2 z-20 w-36 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1 shadow-[var(--shadow-float)]"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setMenuBookId(null);
                            setRenameTarget(book);
                            setRenameTitle(book.title);
                            setRenameAuthor(book.author);
                          }}
                          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs text-[var(--text-primary)] hover:bg-[var(--bg-muted)]"
                        >
                          <Edit3 className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                          重命名
                        </button>
                        {book.format === 'txt' && (
                          <button
                            type="button"
                            onClick={() => {
                              setMenuBookId(null);
                              setReparseTarget(book);
                            }}
                            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs text-[var(--text-primary)] hover:bg-[var(--bg-muted)]"
                          >
                            <SlidersHorizontal className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                            重新分章
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setMenuBookId(null);
                            setDeleteTarget(book);
                          }}
                          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs text-red-600 hover:bg-red-500/10 dark:text-red-400"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          删除书籍
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Metadata */}
                  <div className="mt-2.5 flex flex-1 flex-col justify-between px-0.5">
                    <div>
                      <h2 className="line-clamp-2 text-sm font-medium leading-snug text-[var(--text-primary)]">
                        {book.title}
                      </h2>
                      <p className="mt-1 truncate text-[11px] text-[var(--text-secondary)]">
                        {book.progress?.chapterTitle ||
                          `${book.chapterCount} 章 · ${formatFileSize(book.fileSize)}`}
                      </p>
                    </div>

                    <div className="mt-2.5">
                      <div className="h-1 overflow-hidden rounded-full bg-[var(--bg-muted)]">
                        <div
                          className="h-full rounded-full bg-[var(--accent)] transition-all"
                          style={{ width: `${Math.min(100, pct)}%` }}
                        />
                      </div>
                      <div className="mt-1.5 flex items-center justify-between text-[11px] text-[var(--text-tertiary)]">
                        <span className="tabular-nums font-medium text-[var(--text-secondary)]">
                          {book.progress ? `${pct.toFixed(1)}%` : '未读'}
                        </span>
                        <span className="truncate pl-2">
                          {formatRelativeTime(book.lastReadAt)}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </main>

      {/* Drag & Drop Fullscreen Overlay */}
      {dragActive && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-page)]/85 backdrop-blur-xs">
          <div className="flex flex-col items-center rounded-3xl border-2 border-dashed border-[var(--accent)] bg-[var(--bg-surface)] px-12 py-10 text-center shadow-xl">
            <Upload className="mb-3 h-10 w-10 text-[var(--accent)]" />
            <p className="text-base font-semibold text-[var(--text-primary)]">
              松开鼠标即可导入书架
            </p>
            <p className="mt-1 text-xs text-[var(--text-secondary)]">
              支持批量上传 TXT 与 EPUB 文件
            </p>
          </div>
        </div>
      )}

      {/* Rename Modal */}
      {renameTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="fixed inset-0 bg-black/40" onClick={() => setRenameTarget(null)} />
          <form
            onSubmit={(e) => void handleConfirmRename(e)}
            className="relative z-10 w-full max-w-sm rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 shadow-xl"
          >
            <h3 className="mb-4 text-sm font-semibold text-[var(--text-primary)]">修改书籍信息</h3>
            <div className="space-y-3">
              <div>
                <label className="mb-1 block text-xs text-[var(--text-secondary)]">书名</label>
                <input
                  type="text"
                  autoFocus
                  value={renameTitle}
                  onChange={(e) => setRenameTitle(e.target.value)}
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-page)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-[var(--text-secondary)]">作者（可选）</label>
                <input
                  type="text"
                  value={renameAuthor}
                  onChange={(e) => setRenameAuthor(e.target.value)}
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-page)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                />
              </div>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRenameTarget(null)}
                className="rounded-lg border border-[var(--border-subtle)] px-3.5 py-2 text-xs text-[var(--text-secondary)]"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={!renameTitle.trim()}
                className="rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50"
              >
                保存
              </button>
            </div>
          </form>
        </div>
      )}

      {/* TXT Reparse Modal */}
      {reparseTarget && (
        <ReparseModal
          book={reparseTarget}
          onClose={() => setReparseTarget(null)}
          onApplied={(updated) => {
            setBooks((prev) => prev.map((b) => (b.id === updated.id ? updated : b)));
            showNotice(`已重新分章，共 ${updated.chapterCount} 章`);
          }}
        />
      )}

      {/* Delete Confirmation Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="fixed inset-0 bg-black/40" onClick={() => setDeleteTarget(null)} />
          <div className="relative z-10 w-full max-w-sm rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 shadow-xl">
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">确认删除书籍？</h3>
            <p className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)]">
              将永久删除《{deleteTarget.title}》的原始文件、阅读进度和足迹记录，此操作无法撤销。
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="rounded-lg border border-[var(--border-subtle)] px-3.5 py-2 text-xs text-[var(--text-secondary)]"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmDelete()}
                className="rounded-lg bg-red-600 px-4 py-2 text-xs font-medium text-white hover:bg-red-700"
              >
                确认删除
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
