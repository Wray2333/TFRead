import type {
  BookFormat,
  DeviceType,
  ProgressHistoryItem,
  ProgressHistoryReason,
  ReadingProgress,
  UpdateProgressPayload,
  UpdateProgressResponse,
} from '../../../shared/types.js';
import type { DB } from '../db/index.js';

const MAX_HISTORY_PER_BOOK = 20;

interface ProgressRow {
  book_id: string;
  version: number;
  locator_type: BookFormat;
  chapter_index: number;
  chapter_title: string;
  char_offset: number;
  global_char_offset: number;
  cfi: string | null;
  percentage: number;
  excerpt: string;
  device_id: string;
  device_type: DeviceType;
  updated_at: number;
}

interface HistoryRow {
  id: number;
  book_id: string;
  locator_type: BookFormat;
  chapter_index: number;
  chapter_title: string;
  char_offset: number;
  global_char_offset: number;
  cfi: string | null;
  percentage: number;
  excerpt: string;
  reason: ProgressHistoryReason;
  device_type: DeviceType;
  created_at: number;
}

export function mapProgressRow(row: ProgressRow): ReadingProgress {
  return {
    bookId: row.book_id,
    version: row.version,
    locatorType: row.locator_type,
    chapterIndex: row.chapter_index,
    chapterTitle: row.chapter_title,
    charOffset: row.char_offset,
    globalCharOffset: row.global_char_offset,
    cfi: row.cfi,
    percentage: row.percentage,
    excerpt: row.excerpt,
    deviceId: row.device_id,
    deviceType: row.device_type,
    updatedAt: row.updated_at,
  };
}

function mapHistoryRow(row: HistoryRow): ProgressHistoryItem {
  return {
    id: row.id,
    bookId: row.book_id,
    locatorType: row.locator_type,
    chapterIndex: row.chapter_index,
    chapterTitle: row.chapter_title,
    charOffset: row.char_offset,
    globalCharOffset: row.global_char_offset,
    cfi: row.cfi,
    percentage: row.percentage,
    excerpt: row.excerpt,
    reason: row.reason,
    deviceType: row.device_type,
    createdAt: row.created_at,
  };
}

export class ProgressService {
  constructor(private readonly db: DB) {}

  getProgress(bookId: string): ReadingProgress | null {
    const row = this.db
      .prepare('SELECT * FROM reading_progress WHERE book_id = ?')
      .get(bookId) as ProgressRow | undefined;
    return row ? mapProgressRow(row) : null;
  }

  getHistory(bookId: string, limit = MAX_HISTORY_PER_BOOK): ProgressHistoryItem[] {
    const rows = this.db
      .prepare(
        'SELECT * FROM progress_history WHERE book_id = ? ORDER BY created_at DESC, id DESC LIMIT ?',
      )
      .all(bookId, limit) as HistoryRow[];
    return rows.map(mapHistoryRow);
  }

  private insertHistoryAndPrune(
    bookId: string,
    entry: {
      locatorType: BookFormat;
      chapterIndex: number;
      chapterTitle: string;
      charOffset: number;
      globalCharOffset: number;
      cfi: string | null;
      percentage: number;
      excerpt: string;
      reason: ProgressHistoryReason;
      deviceType: DeviceType;
      createdAt: number;
    },
  ): void {
    // Avoid duplicate consecutive history entries at virtually the same position
    const latest = this.db
      .prepare(
        'SELECT chapter_index, char_offset, cfi FROM progress_history WHERE book_id = ? ORDER BY id DESC LIMIT 1',
      )
      .get(bookId) as { chapter_index: number; char_offset: number; cfi: string | null } | undefined;

    if (latest) {
      if (entry.locatorType === 'epub' && latest.cfi && latest.cfi === entry.cfi) {
        return;
      }
      if (
        entry.locatorType === 'txt' &&
        latest.chapter_index === entry.chapterIndex &&
        Math.abs(latest.char_offset - entry.charOffset) < 120
      ) {
        return;
      }
    }

    this.db
      .prepare(
        `INSERT INTO progress_history (
          book_id, locator_type, chapter_index, chapter_title,
          char_offset, global_char_offset, cfi, percentage,
          excerpt, reason, device_type, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        bookId,
        entry.locatorType,
        entry.chapterIndex,
        entry.chapterTitle.slice(0, 120),
        entry.charOffset,
        entry.globalCharOffset,
        entry.cfi,
        entry.percentage,
        entry.excerpt.slice(0, 80),
        entry.reason,
        entry.deviceType,
        entry.createdAt,
      );

    // Keep only latest MAX_HISTORY_PER_BOOK records
    this.db
      .prepare(
        `DELETE FROM progress_history
         WHERE book_id = ?
           AND id NOT IN (
             SELECT id FROM progress_history
             WHERE book_id = ?
             ORDER BY created_at DESC, id DESC
             LIMIT ?
           )`,
      )
      .run(bookId, bookId, MAX_HISTORY_PER_BOOK);
  }

  /**
   * Optimistic-lock progress update inside an atomic SQLite transaction.
   * Rejects stale writes where baseVersion !== current.version and returns serverProgress.
   */
  updateProgress(bookId: string, payload: UpdateProgressPayload): UpdateProgressResponse {
    const txn = this.db.transaction((): UpdateProgressResponse => {
      const existing = this.db
        .prepare('SELECT * FROM reading_progress WHERE book_id = ?')
        .get(bookId) as ProgressRow | undefined;

      const currentVersion = existing ? existing.version : 0;

      if (payload.baseVersion !== currentVersion) {
        if (existing) {
          return {
            status: 'conflict',
            serverProgress: mapProgressRow(existing),
          };
        }
        // Edge case: no progress row exists yet (version 0), but client sent baseVersion != 0
        return {
          status: 'conflict',
          serverProgress: {
            bookId,
            version: 0,
            locatorType: payload.locatorType,
            chapterIndex: 0,
            chapterTitle: '',
            charOffset: 0,
            globalCharOffset: 0,
            cfi: null,
            percentage: 0,
            excerpt: '',
            deviceId: '',
            deviceType: payload.deviceType,
            updatedAt: Date.now(),
          },
        };
      }

      const now = Date.now();
      const nextVersion = currentVersion + 1;
      const percentage = Math.min(1, Math.max(0, Number(payload.percentage) || 0));
      const charOffset = Math.max(0, Math.floor(Number(payload.charOffset) || 0));
      const globalCharOffset = Math.max(0, Math.floor(Number(payload.globalCharOffset) || 0));
      const excerpt = (payload.excerpt || '').trim().slice(0, 80);
      const chapterTitle = (payload.chapterTitle || '').trim().slice(0, 120);
      const cfi = payload.cfi ?? null;

      // Record pre-jump snapshot into progress_history if provided
      if (payload.preJumpSnapshot) {
        const snap = payload.preJumpSnapshot;
        this.insertHistoryAndPrune(bookId, {
          locatorType: snap.locatorType,
          chapterIndex: snap.chapterIndex,
          chapterTitle: snap.chapterTitle || '',
          charOffset: Math.max(0, Math.floor(Number(snap.charOffset) || 0)),
          globalCharOffset: Math.max(0, Math.floor(Number(snap.globalCharOffset) || 0)),
          cfi: snap.cfi ?? null,
          percentage: Math.min(1, Math.max(0, Number(snap.percentage) || 0)),
          excerpt: (snap.excerpt || '').trim().slice(0, 80),
          reason: snap.reason || 'jump',
          deviceType: payload.deviceType,
          createdAt: now - 1,
        });
      }

      this.db
        .prepare(
          `INSERT INTO reading_progress (
            book_id, version, locator_type, chapter_index, chapter_title,
            char_offset, global_char_offset, cfi, percentage, excerpt,
            device_id, device_type, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(book_id) DO UPDATE SET
            version = excluded.version,
            locator_type = excluded.locator_type,
            chapter_index = excluded.chapter_index,
            chapter_title = excluded.chapter_title,
            char_offset = excluded.char_offset,
            global_char_offset = excluded.global_char_offset,
            cfi = excluded.cfi,
            percentage = excluded.percentage,
            excerpt = excluded.excerpt,
            device_id = excluded.device_id,
            device_type = excluded.device_type,
            updated_at = excluded.updated_at`,
        )
        .run(
          bookId,
          nextVersion,
          payload.locatorType,
          payload.chapterIndex,
          chapterTitle,
          charOffset,
          globalCharOffset,
          cfi,
          percentage,
          excerpt,
          payload.deviceId || '',
          payload.deviceType || 'desktop',
          now,
        );

      // Update book's last_read_at so bookshelf sorts by recently read
      this.db
        .prepare('UPDATE books SET last_read_at = ?, updated_at = ? WHERE id = ?')
        .run(now, now, bookId);

      // Optionally record milestone / explicit history snapshot
      if (payload.recordHistory) {
        this.insertHistoryAndPrune(bookId, {
          locatorType: payload.locatorType,
          chapterIndex: payload.chapterIndex,
          chapterTitle,
          charOffset,
          globalCharOffset,
          cfi,
          percentage,
          excerpt,
          reason: payload.historyReason || 'milestone',
          deviceType: payload.deviceType || 'desktop',
          createdAt: now,
        });
      }

      const updated: ReadingProgress = {
        bookId,
        version: nextVersion,
        locatorType: payload.locatorType,
        chapterIndex: payload.chapterIndex,
        chapterTitle,
        charOffset,
        globalCharOffset,
        cfi,
        percentage,
        excerpt,
        deviceId: payload.deviceId || '',
        deviceType: payload.deviceType || 'desktop',
        updatedAt: now,
      };

      return { status: 'ok', progress: updated };
    });

    return txn();
  }

  /** Used internally when TXT is reparsed so reading progress migrates cleanly */
  migrateTxtProgressAfterReparse(
    bookId: string,
    mapped: { chapterIndex: number; chapterTitle: string; charOffset: number; globalCharOffset: number },
    totalChars: number,
  ): ReadingProgress | null {
    const existing = this.getProgress(bookId);
    if (!existing) return null;

    const now = Date.now();
    const percentage = totalChars > 0 ? Math.min(1, mapped.globalCharOffset / totalChars) : 0;
    const nextVersion = existing.version + 1;

    this.db
      .prepare(
        `UPDATE reading_progress
         SET version = ?, chapter_index = ?, chapter_title = ?,
             char_offset = ?, global_char_offset = ?, percentage = ?, updated_at = ?
         WHERE book_id = ?`,
      )
      .run(
        nextVersion,
        mapped.chapterIndex,
        mapped.chapterTitle,
        mapped.charOffset,
        mapped.globalCharOffset,
        percentage,
        now,
        bookId,
      );

    return this.getProgress(bookId);
  }
}
