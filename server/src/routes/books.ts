import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import {
  DEFAULT_TXT_RULE,
  type BookSummary,
  type EpubManifestResponse,
  type ReparseApplyResponse,
  type ReparsePreviewResponse,
  type ReparseRequest,
  type TxtChapterContent,
} from '../../../shared/types.js';
import type { AppConfig } from '../config.js';
import type { BookRepository } from '../db/repositories.js';
import {
  EpubArchiveManager,
  extractEpubMetadata,
  getEpubEntryMime,
} from '../services/epubService.js';
import type { ProgressService } from '../services/progressService.js';
import {
  parseTxtBuffer,
  readTxtChapterSlice,
  remapTxtPosition,
  sanitizeRule,
} from '../services/txtParser.js';

function cleanBaseTitle(filename: string): string {
  const base = path.basename(filename, path.extname(filename)).trim();
  return base || '未命名书籍';
}

function decodeMultipartFilename(rawName: string): string {
  // Handle UTF-8 filenames that some browsers/parsers decode as latin1
  try {
    if (/[\u0080-\u00ff]/.test(rawName) && !/[\u4e00-\u9fff]/.test(rawName)) {
      const converted = Buffer.from(rawName, 'latin1').toString('utf8');
      if (!converted.includes('\ufffd')) {
        return converted;
      }
    }
  } catch {
    // ignore
  }
  return rawName;
}

export function registerBookRoutes(
  app: FastifyInstance,
  deps: {
    config: AppConfig;
    books: BookRepository;
    progress: ProgressService;
    epubManager: EpubArchiveManager;
  },
): void {
  const { config, books, progress, epubManager } = deps;

  app.get<{ Querystring: { q?: string } }>('/api/books', async (req) => {
    return { books: books.listBooks(req.query.q) };
  });

  app.get<{ Params: { id: string } }>('/api/books/:id', async (req, reply) => {
    const book = books.getBookById(req.params.id);
    if (!book) {
      return reply.code(404).send({ error: '书籍不存在' });
    }
    return { book };
  });

  app.post('/api/books/upload', async (req, reply) => {
    const parts = req.parts();
    const imported: Array<{ book: BookSummary; duplicate?: boolean }> = [];
    const errors: Array<{ filename: string; error: string }> = [];

    for await (const part of parts) {
      if (part.type !== 'file') continue;
      const filename = decodeMultipartFilename(part.filename || 'unknown');
      const ext = path.extname(filename).toLowerCase();

      if (ext !== '.txt' && ext !== '.epub') {
        // Drain stream so multipart parser continues cleanly
        await part.toBuffer();
        errors.push({ filename, error: '仅支持 .txt 和 .epub 格式' });
        continue;
      }

      try {
        const buf = await part.toBuffer();
        if (buf.length === 0) {
          errors.push({ filename, error: '文件内容为空' });
          continue;
        }

        const hash = crypto.createHash('sha256').update(buf).digest('hex');
        const existing = books.findByHash(hash);
        if (existing) {
          const summary = books.getBookById(existing.id);
          if (summary) {
            imported.push({ book: summary, duplicate: true });
            continue;
          }
        }

        const bookId = crypto.randomUUID();
        const bookDir = path.join(config.booksDir, bookId);
        fs.mkdirSync(bookDir, { recursive: true });
        const now = Date.now();

        try {
          if (ext === '.txt') {
            const rule = sanitizeRule(DEFAULT_TXT_RULE);
            const parsed = parseTxtBuffer(buf, { rule });

            fs.writeFileSync(path.join(bookDir, 'original.txt'), buf);
            fs.writeFileSync(path.join(bookDir, 'normalized.txt'), parsed.normalizedText, 'utf8');

            books.insertBookWithChapters(
              {
                id: bookId,
                title: cleanBaseTitle(filename),
                author: '',
                format: 'txt',
                file_hash: hash,
                file_size: buf.length,
                has_cover: 0,
                cover_ext: null,
                encoding: parsed.encoding,
                chapter_rule: JSON.stringify(rule),
                chapter_count: parsed.chapters.length,
                total_chars: parsed.totalChars,
                created_at: now,
                updated_at: now,
              },
              parsed.chapters,
            );
          } else {
            const meta = await extractEpubMetadata(buf, cleanBaseTitle(filename));
            fs.writeFileSync(path.join(bookDir, 'original.epub'), buf);

            let hasCover = 0;
            let coverExt: string | null = null;
            if (meta.coverData && meta.coverExt) {
              fs.writeFileSync(path.join(bookDir, `cover.${meta.coverExt}`), meta.coverData);
              hasCover = 1;
              coverExt = meta.coverExt;
            }

            books.insertBookWithChapters(
              {
                id: bookId,
                title: meta.title,
                author: meta.author,
                format: 'epub',
                file_hash: hash,
                file_size: buf.length,
                has_cover: hasCover,
                cover_ext: coverExt,
                encoding: null,
                chapter_rule: null,
                chapter_count: meta.chapterCount,
                total_chars: 0,
                created_at: now,
                updated_at: now,
              },
              [],
            );
          }

          const summary = books.getBookById(bookId);
          if (summary) {
            imported.push({ book: summary });
          }
        } catch (innerErr) {
          fs.rmSync(bookDir, { recursive: true, force: true });
          throw innerErr;
        }
      } catch (err) {
        errors.push({ filename, error: (err as Error).message || '解析失败' });
      }
    }

    if (imported.length === 0 && errors.length > 0) {
      return reply.code(400).send({ imported, errors, error: errors[0].error });
    }

    return { imported, errors };
  });

  app.patch<{ Params: { id: string }; Body: { title?: string; author?: string } }>(
    '/api/books/:id',
    async (req, reply) => {
      const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
      const author = typeof req.body?.author === 'string' ? req.body.author.trim() : undefined;
      if (!title) {
        return reply.code(400).send({ error: '书名不能为空' });
      }
      const updated = books.renameBook(req.params.id, title, author);
      if (!updated) {
        return reply.code(404).send({ error: '书籍不存在' });
      }
      return { book: updated };
    },
  );

  app.delete<{ Params: { id: string } }>('/api/books/:id', async (req, reply) => {
    const existing = books.getBookRow(req.params.id);
    if (!existing) {
      return reply.code(404).send({ error: '书籍不存在' });
    }
    epubManager.evict(req.params.id);
    books.deleteBook(req.params.id);
    const bookDir = path.join(config.booksDir, req.params.id);
    fs.rmSync(bookDir, { recursive: true, force: true });
    return { ok: true };
  });

  app.get<{ Params: { id: string } }>('/api/books/:id/cover', async (req, reply) => {
    const row = books.getBookRow(req.params.id);
    if (!row || !row.has_cover || !row.cover_ext) {
      return reply.code(404).send({ error: '无封面' });
    }
    const coverPath = path.join(config.booksDir, row.id, `cover.${row.cover_ext}`);
    if (!fs.existsSync(coverPath)) {
      return reply.code(404).send({ error: '封面文件缺失' });
    }
    const data = fs.readFileSync(coverPath);
    reply.header('Cache-Control', 'private, max-age=604800, immutable');
    reply.type(getEpubEntryMime(`cover.${row.cover_ext}`));
    return reply.send(data);
  });

  // ---- TXT Chapters & Reparse ----

  app.get<{ Params: { id: string } }>('/api/books/:id/chapters', async (req, reply) => {
    const row = books.getBookRow(req.params.id);
    if (!row) return reply.code(404).send({ error: '书籍不存在' });
    if (row.format !== 'txt') return reply.code(400).send({ error: '非 TXT 书籍' });
    return { chapters: books.listChapters(row.id) };
  });

  app.get<{ Params: { id: string; index: string } }>(
    '/api/books/:id/chapters/:index',
    async (req, reply): Promise<TxtChapterContent | ReturnType<typeof reply.send>> => {
      const row = books.getBookRow(req.params.id);
      if (!row) return reply.code(404).send({ error: '书籍不存在' });
      if (row.format !== 'txt') return reply.code(400).send({ error: '非 TXT 书籍' });

      const chapterIndex = Number(req.params.index);
      if (!Number.isInteger(chapterIndex) || chapterIndex < 0) {
        return reply.code(400).send({ error: '无效章节序号' });
      }

      const chapter = books.getChapterRecord(row.id, chapterIndex);
      if (!chapter) {
        return reply.code(404).send({ error: '章节不存在' });
      }

      const normalizedPath = path.join(config.booksDir, row.id, 'normalized.txt');
      const content = readTxtChapterSlice(normalizedPath, chapter.byteOffset, chapter.byteLength);

      reply.header('Cache-Control', 'private, max-age=3600');
      return {
        chapterIndex: chapter.chapterIndex,
        title: chapter.title,
        charOffset: chapter.charOffset,
        charLength: chapter.charLength,
        content,
      };
    },
  );

  app.post<{ Params: { id: string }; Body: ReparseRequest }>(
    '/api/books/:id/reparse',
    async (req, reply) => {
      const row = books.getBookRow(req.params.id);
      if (!row) return reply.code(404).send({ error: '书籍不存在' });
      if (row.format !== 'txt') return reply.code(400).send({ error: '仅 TXT 支持重新分章' });

      const originalPath = path.join(config.booksDir, row.id, 'original.txt');
      if (!fs.existsSync(originalPath)) {
        return reply.code(404).send({ error: '原始 TXT 文件不存在' });
      }

      const rule = sanitizeRule(req.body?.rule);
      const rawBuf = fs.readFileSync(originalPath);
      const requestedEncoding =
        req.body?.encoding && req.body.encoding !== 'auto' ? req.body.encoding : undefined;

      let parsed;
      try {
        parsed = parseTxtBuffer(rawBuf, { encoding: requestedEncoding, rule });
      } catch (err) {
        return reply.code(400).send({ error: (err as Error).message });
      }

      if (req.body?.preview) {
        const total = parsed.chapters.length;
        const sampleIndices = new Set<number>();
        for (let i = 0; i < Math.min(12, total); i++) sampleIndices.add(i);
        if (total > 20) {
          const mid = Math.floor(total / 2);
          sampleIndices.add(mid - 1);
          sampleIndices.add(mid);
          sampleIndices.add(mid + 1);
        }
        for (let i = Math.max(0, total - 5); i < total; i++) sampleIndices.add(i);

        const samples = Array.from(sampleIndices)
          .sort((a, b) => a - b)
          .map((idx) => ({
            chapterIndex: parsed.chapters[idx].chapterIndex,
            title: parsed.chapters[idx].title,
            charLength: parsed.chapters[idx].charLength,
          }));

        const resp: ReparsePreviewResponse = {
          preview: true,
          encoding: parsed.encoding,
          chapterCount: total,
          totalChars: parsed.totalChars,
          samples,
        };
        return resp;
      }

      // Apply reparse & remap existing reading progress by globalCharOffset
      const oldProgress = progress.getProgress(row.id);
      fs.writeFileSync(path.join(config.booksDir, row.id, 'normalized.txt'), parsed.normalizedText, 'utf8');
      books.replaceChapters(row.id, parsed.encoding, rule, parsed.totalChars, parsed.chapters);

      let newProgress = oldProgress;
      if (oldProgress) {
        const mapped = remapTxtPosition(parsed.chapters, oldProgress.globalCharOffset);
        newProgress = progress.migrateTxtProgressAfterReparse(row.id, mapped, parsed.totalChars);
      }

      const updatedBook = books.getBookById(row.id)!;
      const resp: ReparseApplyResponse = {
        preview: false,
        book: updatedBook,
        progress: newProgress,
      };
      return resp;
    },
  );

  // ---- EPUB Lazy Manifest & Sanitized Entry Serving ----

  app.get<{ Params: { id: string } }>('/api/books/:id/epub/manifest', async (req, reply) => {
    const row = books.getBookRow(req.params.id);
    if (!row) return reply.code(404).send({ error: '书籍不存在' });
    if (row.format !== 'epub') return reply.code(400).send({ error: '非 EPUB 书籍' });

    const epubPath = path.join(config.booksDir, row.id, 'original.epub');
    if (!fs.existsSync(epubPath)) {
      return reply.code(404).send({ error: 'EPUB 文件缺失' });
    }

    const entries = await epubManager.getManifest(row.id, epubPath);
    const resp: EpubManifestResponse = { bookId: row.id, entries };
    reply.header('Cache-Control', 'private, max-age=3600');
    return resp;
  });

  app.get<{ Params: { id: string }; Querystring: { path?: string } }>(
    '/api/books/:id/epub/file',
    async (req, reply) => {
      const row = books.getBookRow(req.params.id);
      if (!row) return reply.code(404).send({ error: '书籍不存在' });
      if (row.format !== 'epub') return reply.code(400).send({ error: '非 EPUB 书籍' });

      const entryPath = req.query.path;
      if (!entryPath) {
        return reply.code(400).send({ error: '缺少 path 参数' });
      }

      const epubPath = path.join(config.booksDir, row.id, 'original.epub');
      const result = await epubManager.readEntry(row.id, epubPath, entryPath);
      if (!result) {
        return reply.code(404).send({ error: 'EPUB 内部资源不存在' });
      }

      reply.header(
        'Content-Security-Policy',
        "default-src 'self' blob: data:; script-src 'none'; object-src 'none'; style-src 'self' 'unsafe-inline' blob: data:; img-src 'self' blob: data:;",
      );
      reply.header('Cache-Control', 'private, max-age=86400');
      reply.type(result.mime);
      return reply.send(result.data);
    },
  );
}
