import type {
  BookFormat,
  ProgressHistoryReason,
  ReadingProgress,
  TxtChapterContent,
  TxtChapterMeta,
} from '../../../shared/types';

// ---- Synchronous localStorage cache for offline reading progress ----

const PENDING_KEY_PREFIX = 'tfread_progress_v1_';

export interface LocalProgressRecord {
  bookId: string;
  baseVersion: number;
  dirty: boolean;
  locatorType: BookFormat;
  chapterIndex: number;
  chapterTitle: string;
  charOffset: number;
  globalCharOffset: number;
  cfi: string | null;
  percentage: number;
  excerpt: string;
  updatedAt: number;
  pendingPreJump?: {
    locatorType: BookFormat;
    chapterIndex: number;
    chapterTitle: string;
    charOffset: number;
    globalCharOffset: number;
    cfi: string | null;
    percentage: number;
    excerpt: string;
    reason?: ProgressHistoryReason;
  };
}

export function loadLocalProgress(bookId: string): LocalProgressRecord | null {
  try {
    const raw = localStorage.getItem(PENDING_KEY_PREFIX + bookId);
    if (!raw) return null;
    return JSON.parse(raw) as LocalProgressRecord;
  } catch {
    return null;
  }
}

export function saveLocalProgress(record: LocalProgressRecord): void {
  try {
    localStorage.setItem(PENDING_KEY_PREFIX + record.bookId, JSON.stringify(record));
  } catch {
    // ignore quota error
  }
}

export function clearLocalDirtyFlag(bookId: string, synced: ReadingProgress): void {
  saveLocalProgress({
    bookId,
    baseVersion: synced.version,
    dirty: false,
    locatorType: synced.locatorType,
    chapterIndex: synced.chapterIndex,
    chapterTitle: synced.chapterTitle,
    charOffset: synced.charOffset,
    globalCharOffset: synced.globalCharOffset,
    cfi: synced.cfi,
    percentage: synced.percentage,
    excerpt: synced.excerpt,
    updatedAt: synced.updatedAt,
  });
}

export function listAllDirtyProgressRecords(): LocalProgressRecord[] {
  const result: LocalProgressRecord[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith(PENDING_KEY_PREFIX)) continue;
      const raw = localStorage.getItem(k);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as LocalProgressRecord;
      if (parsed.dirty) {
        result.push(parsed);
      }
    }
  } catch {
    // ignore
  }
  return result;
}

// ---- IndexedDB cache for TXT chapters & TOC ----

const IDB_NAME = 'tfread_cache_v1';
const IDB_VERSION = 1;
const STORE_CHAPTERS = 'txt_chapters';
const STORE_TOC = 'txt_toc';

let dbPromise: Promise<IDBDatabase> | null = null;

function openCacheDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_CHAPTERS)) {
        db.createObjectStore(STORE_CHAPTERS, { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains(STORE_TOC)) {
        db.createObjectStore(STORE_TOC, { keyPath: 'bookId' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

export async function getCachedTxtChapter(
  bookId: string,
  chapterIndex: number,
): Promise<TxtChapterContent | null> {
  try {
    const db = await openCacheDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(STORE_CHAPTERS, 'readonly');
      const req = tx.objectStore(STORE_CHAPTERS).get(`${bookId}:${chapterIndex}`);
      req.onsuccess = () => resolve(req.result?.data ?? null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

export async function setCachedTxtChapter(
  bookId: string,
  chapter: TxtChapterContent,
): Promise<void> {
  try {
    const db = await openCacheDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_CHAPTERS, 'readwrite');
      tx.objectStore(STORE_CHAPTERS).put({
        key: `${bookId}:${chapter.chapterIndex}`,
        bookId,
        data: chapter,
        savedAt: Date.now(),
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // ignore cache failures
  }
}

export async function getCachedTxtToc(bookId: string): Promise<TxtChapterMeta[] | null> {
  try {
    const db = await openCacheDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(STORE_TOC, 'readonly');
      const req = tx.objectStore(STORE_TOC).get(bookId);
      req.onsuccess = () => resolve(req.result?.chapters ?? null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

export async function setCachedTxtToc(bookId: string, chapters: TxtChapterMeta[]): Promise<void> {
  try {
    const db = await openCacheDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_TOC, 'readwrite');
      tx.objectStore(STORE_TOC).put({ bookId, chapters, savedAt: Date.now() });
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // ignore
  }
}

export async function invalidateBookCache(bookId: string): Promise<void> {
  try {
    const db = await openCacheDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction([STORE_CHAPTERS, STORE_TOC], 'readwrite');
      tx.objectStore(STORE_TOC).delete(bookId);
      const store = tx.objectStore(STORE_CHAPTERS);
      const cursorReq = store.openCursor();
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (!cursor) return;
        if (String(cursor.key).startsWith(`${bookId}:`)) {
          cursor.delete();
        }
        cursor.continue();
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // ignore
  }
}
