import Database from 'better-sqlite3';

export type DB = Database.Database;

export function initDatabase(dbPath: string): DB {
  const db = new Database(dbPath);

  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('synchronous = NORMAL');
  db.pragma('busy_timeout = 5000');

  db.exec(`
    CREATE TABLE IF NOT EXISTS books (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      author TEXT NOT NULL DEFAULT '',
      format TEXT NOT NULL CHECK(format IN ('txt', 'epub')),
      file_hash TEXT NOT NULL,
      file_size INTEGER NOT NULL,
      has_cover INTEGER NOT NULL DEFAULT 0,
      cover_ext TEXT,
      encoding TEXT,
      chapter_rule TEXT,
      chapter_count INTEGER NOT NULL DEFAULT 0,
      total_chars INTEGER NOT NULL DEFAULT 0,
      last_read_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_books_sort
      ON books(COALESCE(last_read_at, created_at) DESC);

    CREATE INDEX IF NOT EXISTS idx_books_hash
      ON books(file_hash);

    CREATE TABLE IF NOT EXISTS chapters (
      book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
      chapter_index INTEGER NOT NULL,
      title TEXT NOT NULL,
      byte_offset INTEGER NOT NULL,
      byte_length INTEGER NOT NULL,
      char_offset INTEGER NOT NULL,
      char_length INTEGER NOT NULL,
      PRIMARY KEY (book_id, chapter_index)
    );

    CREATE TABLE IF NOT EXISTS reading_progress (
      book_id TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
      version INTEGER NOT NULL DEFAULT 0,
      locator_type TEXT NOT NULL CHECK(locator_type IN ('txt', 'epub')),
      chapter_index INTEGER NOT NULL DEFAULT 0,
      chapter_title TEXT NOT NULL DEFAULT '',
      char_offset INTEGER NOT NULL DEFAULT 0,
      global_char_offset INTEGER NOT NULL DEFAULT 0,
      cfi TEXT,
      percentage REAL NOT NULL DEFAULT 0,
      excerpt TEXT NOT NULL DEFAULT '',
      device_id TEXT NOT NULL DEFAULT '',
      device_type TEXT NOT NULL DEFAULT 'desktop',
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS progress_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
      locator_type TEXT NOT NULL CHECK(locator_type IN ('txt', 'epub')),
      chapter_index INTEGER NOT NULL,
      chapter_title TEXT NOT NULL,
      char_offset INTEGER NOT NULL DEFAULT 0,
      global_char_offset INTEGER NOT NULL DEFAULT 0,
      cfi TEXT,
      percentage REAL NOT NULL DEFAULT 0,
      excerpt TEXT NOT NULL DEFAULT '',
      reason TEXT NOT NULL DEFAULT 'jump',
      device_type TEXT NOT NULL DEFAULT 'desktop',
      created_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_history_book_time
      ON progress_history(book_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS user_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);

  return db;
}

export function closeDatabase(db: DB): void {
  try {
    db.pragma('wal_checkpoint(TRUNCATE)');
  } catch {
    // ignore checkpoint error on shutdown
  }
  db.close();
}
