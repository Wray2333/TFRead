import {
  DEFAULT_TYPOGRAPHY_DESKTOP,
  DEFAULT_TYPOGRAPHY_MOBILE,
  DEFAULT_USER_SETTINGS,
  type AllUserSettings,
  type BookFormat,
  type BookSummary,
  type ReadingProgress,
  type ThemePreference,
  type TxtChapterMeta,
  type TxtChapterRule,
  type TypographySettings,
} from '../../../shared/types.js';
import type { DB } from './index.js';
import type { ParsedChapterRow } from '../services/txtParser.js';

export interface BookRow {
  id: string;
  title: string;
  author: string;
  format: BookFormat;
  file_hash: string;
  file_size: number;
  has_cover: number;
  cover_ext: string | null;
  encoding: string | null;
  chapter_rule: string | null;
  chapter_count: number;
  total_chars: number;
  last_read_at: number | null;
  created_at: number;
  updated_at: number;
}

interface BookWithProgressRow extends BookRow {
  p_version: number | null;
  p_locator_type: BookFormat | null;
  p_chapter_index: number | null;
  p_chapter_title: string | null;
  p_char_offset: number | null;
  p_global_char_offset: number | null;
  p_cfi: string | null;
  p_percentage: number | null;
  p_excerpt: string | null;
  p_device_id: string | null;
  p_device_type: 'mobile' | 'desktop' | null;
  p_updated_at: number | null;
}

function mapBookWithProgress(row: BookWithProgressRow): BookSummary {
  let chapterRule: TxtChapterRule | null = null;
  if (row.chapter_rule) {
    try {
      chapterRule = JSON.parse(row.chapter_rule) as TxtChapterRule;
    } catch {
      chapterRule = null;
    }
  }

  let progress: ReadingProgress | null = null;
  if (row.p_version !== null && row.p_locator_type !== null) {
    progress = {
      bookId: row.id,
      version: row.p_version,
      locatorType: row.p_locator_type,
      chapterIndex: row.p_chapter_index ?? 0,
      chapterTitle: row.p_chapter_title ?? '',
      charOffset: row.p_char_offset ?? 0,
      globalCharOffset: row.p_global_char_offset ?? 0,
      cfi: row.p_cfi ?? null,
      percentage: row.p_percentage ?? 0,
      excerpt: row.p_excerpt ?? '',
      deviceId: row.p_device_id ?? '',
      deviceType: row.p_device_type ?? 'desktop',
      updatedAt: row.p_updated_at ?? row.updated_at,
    };
  }

  return {
    id: row.id,
    title: row.title,
    author: row.author,
    format: row.format,
    fileSize: row.file_size,
    hasCover: row.has_cover === 1,
    encoding: row.encoding,
    chapterRule,
    chapterCount: row.chapter_count,
    totalChars: row.total_chars,
    lastReadAt: row.last_read_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    progress,
  };
}

const BOOK_SELECT_SQL = `
  SELECT
    b.*,
    p.version AS p_version,
    p.locator_type AS p_locator_type,
    p.chapter_index AS p_chapter_index,
    p.chapter_title AS p_chapter_title,
    p.char_offset AS p_char_offset,
    p.global_char_offset AS p_global_char_offset,
    p.cfi AS p_cfi,
    p.percentage AS p_percentage,
    p.excerpt AS p_excerpt,
    p.device_id AS p_device_id,
    p.device_type AS p_device_type,
    p.updated_at AS p_updated_at
  FROM books b
  LEFT JOIN reading_progress p ON p.book_id = b.id
`;

export class BookRepository {
  constructor(private readonly db: DB) {}

  listBooks(query?: string): BookSummary[] {
    if (query && query.trim()) {
      const like = `%${query.trim()}%`;
      const rows = this.db
        .prepare(
          `${BOOK_SELECT_SQL}
           WHERE b.title LIKE ? OR b.author LIKE ?
           ORDER BY COALESCE(b.last_read_at, b.created_at) DESC`,
        )
        .all(like, like) as BookWithProgressRow[];
      return rows.map(mapBookWithProgress);
    }

    const rows = this.db
      .prepare(`${BOOK_SELECT_SQL} ORDER BY COALESCE(b.last_read_at, b.created_at) DESC`)
      .all() as BookWithProgressRow[];
    return rows.map(mapBookWithProgress);
  }

  getBookById(id: string): BookSummary | null {
    const row = this.db
      .prepare(`${BOOK_SELECT_SQL} WHERE b.id = ?`)
      .get(id) as BookWithProgressRow | undefined;
    return row ? mapBookWithProgress(row) : null;
  }

  getBookRow(id: string): BookRow | null {
    const row = this.db.prepare('SELECT * FROM books WHERE id = ?').get(id) as BookRow | undefined;
    return row ?? null;
  }

  findByHash(hash: string): BookRow | null {
    const row = this.db
      .prepare('SELECT * FROM books WHERE file_hash = ? LIMIT 1')
      .get(hash) as BookRow | undefined;
    return row ?? null;
  }

  insertBookWithChapters(
    book: Omit<BookRow, 'last_read_at'>,
    chapters: ParsedChapterRow[],
  ): void {
    const txn = this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO books (
            id, title, author, format, file_hash, file_size,
            has_cover, cover_ext, encoding, chapter_rule,
            chapter_count, total_chars, last_read_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
        )
        .run(
          book.id,
          book.title,
          book.author,
          book.format,
          book.file_hash,
          book.file_size,
          book.has_cover,
          book.cover_ext,
          book.encoding,
          book.chapter_rule,
          book.chapter_count,
          book.total_chars,
          book.created_at,
          book.updated_at,
        );

      if (chapters.length > 0) {
        const stmt = this.db.prepare(
          `INSERT INTO chapters (
            book_id, chapter_index, title, byte_offset, byte_length, char_offset, char_length
          ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const ch of chapters) {
          stmt.run(
            book.id,
            ch.chapterIndex,
            ch.title,
            ch.byteOffset,
            ch.byteLength,
            ch.charOffset,
            ch.charLength,
          );
        }
      }
    });
    txn();
  }

  replaceChapters(
    bookId: string,
    encoding: string,
    rule: TxtChapterRule,
    totalChars: number,
    chapters: ParsedChapterRow[],
  ): void {
    const now = Date.now();
    const txn = this.db.transaction(() => {
      this.db.prepare('DELETE FROM chapters WHERE book_id = ?').run(bookId);
      const stmt = this.db.prepare(
        `INSERT INTO chapters (
          book_id, chapter_index, title, byte_offset, byte_length, char_offset, char_length
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const ch of chapters) {
        stmt.run(
          bookId,
          ch.chapterIndex,
          ch.title,
          ch.byteOffset,
          ch.byteLength,
          ch.charOffset,
          ch.charLength,
        );
      }
      this.db
        .prepare(
          `UPDATE books
           SET encoding = ?, chapter_rule = ?, chapter_count = ?, total_chars = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(encoding, JSON.stringify(rule), chapters.length, totalChars, now, bookId);
    });
    txn();
  }

  renameBook(id: string, title: string, author?: string): BookSummary | null {
    const existing = this.getBookRow(id);
    if (!existing) return null;
    const now = Date.now();
    this.db
      .prepare('UPDATE books SET title = ?, author = ?, updated_at = ? WHERE id = ?')
      .run(
        title.trim() || existing.title,
        author !== undefined ? author.trim() : existing.author,
        now,
        id,
      );
    return this.getBookById(id);
  }

  deleteBook(id: string): boolean {
    const result = this.db.prepare('DELETE FROM books WHERE id = ?').run(id);
    return result.changes > 0;
  }

  listChapters(bookId: string): TxtChapterMeta[] {
    const rows = this.db
      .prepare(
        `SELECT chapter_index, title, char_offset, char_length
         FROM chapters WHERE book_id = ? ORDER BY chapter_index ASC`,
      )
      .all(bookId) as Array<{
      chapter_index: number;
      title: string;
      char_offset: number;
      char_length: number;
    }>;
    return rows.map((r) => ({
      chapterIndex: r.chapter_index,
      title: r.title,
      charOffset: r.char_offset,
      charLength: r.char_length,
    }));
  }

  getChapterRecord(bookId: string, chapterIndex: number): ParsedChapterRow | null {
    const r = this.db
      .prepare(
        `SELECT chapter_index, title, byte_offset, byte_length, char_offset, char_length
         FROM chapters WHERE book_id = ? AND chapter_index = ?`,
      )
      .get(bookId, chapterIndex) as
      | {
          chapter_index: number;
          title: string;
          byte_offset: number;
          byte_length: number;
          char_offset: number;
          char_length: number;
        }
      | undefined;
    if (!r) return null;
    return {
      chapterIndex: r.chapter_index,
      title: r.title,
      byteOffset: r.byte_offset,
      byteLength: r.byte_length,
      charOffset: r.char_offset,
      charLength: r.char_length,
    };
  }
}

export class SettingsRepository {
  constructor(private readonly db: DB) {}

  getAll(): AllUserSettings {
    const rows = this.db.prepare('SELECT key, value FROM user_settings').all() as Array<{
      key: string;
      value: string;
    }>;
    const map = new Map(rows.map((r) => [r.key, r.value]));

    let theme: ThemePreference = DEFAULT_USER_SETTINGS.theme;
    const rawTheme = map.get('theme');
    if (rawTheme) {
      try {
        const parsed = JSON.parse(rawTheme);
        if (parsed === 'system' || parsed === 'light' || parsed === 'dark') {
          theme = parsed;
        }
      } catch {
        // default
      }
    }

    const parseTypography = (raw: string | undefined, fallback: TypographySettings): TypographySettings => {
      if (!raw) return { ...fallback };
      try {
        const parsed = JSON.parse(raw) as Partial<TypographySettings>;
        return {
          fontSize: clampNum(parsed.fontSize, 14, 28, fallback.fontSize),
          lineHeight: clampNum(parsed.lineHeight, 1.4, 2.4, fallback.lineHeight),
          paragraphSpacing: clampNum(parsed.paragraphSpacing, 0.4, 1.8, fallback.paragraphSpacing),
          pageWidth: clampNum(parsed.pageWidth, 12, 960, fallback.pageWidth),
          fontFamily:
            parsed.fontFamily === 'sans' ||
            parsed.fontFamily === 'serif' ||
            parsed.fontFamily === 'kaiti'
              ? parsed.fontFamily
              : fallback.fontFamily,
          readingMode:
            parsed.readingMode === 'scroll' || parsed.readingMode === 'paginated'
              ? parsed.readingMode
              : fallback.readingMode,
          tapToTurn: typeof parsed.tapToTurn === 'boolean' ? parsed.tapToTurn : true,
        };
      } catch {
        return { ...fallback };
      }
    };

    return {
      theme,
      typographyMobile: parseTypography(map.get('typography_mobile'), DEFAULT_TYPOGRAPHY_MOBILE),
      typographyDesktop: parseTypography(map.get('typography_desktop'), DEFAULT_TYPOGRAPHY_DESKTOP),
    };
  }

  saveKey(key: 'theme' | 'typography_mobile' | 'typography_desktop', value: unknown): AllUserSettings {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO user_settings (key, value, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(key, JSON.stringify(value), now);
    return this.getAll();
  }
}

function clampNum(val: unknown, min: number, max: number, fallback: number): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}
