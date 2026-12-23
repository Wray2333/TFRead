import fs from 'node:fs';
import path from 'node:path';
import * as cheerio from 'cheerio';
import JSZip from 'jszip';

export interface EpubMetadata {
  title: string;
  author: string;
  chapterCount: number;
  coverData: Buffer | null;
  coverExt: string | null;
}

const MIME_MAP: Record<string, string> = {
  '.xhtml': 'application/xhtml+xml; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.opf': 'application/oebps-package+xml; charset=utf-8',
  '.ncx': 'application/x-dtbncx+xml; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
};

const SCRIPT_FILTER_EXTS = new Set(['.xhtml', '.html', '.htm', '.svg']);
const BLOCKED_ELEMENTS =
  'script, noscript, iframe, frame, frameset, object, embed, applet, base, form, input, button, textarea, select';

function resolveZipPath(baseDir: string, relativeHref: string): string {
  const cleanHref = relativeHref.split('#')[0].split('?')[0];
  let decoded = cleanHref;
  try {
    decoded = decodeURIComponent(cleanHref);
  } catch {
    // keep raw
  }
  if (!baseDir) return decoded.replace(/^\/+/, '');
  const joined = path.posix.normalize(path.posix.join(baseDir, decoded));
  return joined.replace(/^\/+/, '');
}

function getExtFromMime(mime?: string, href?: string): string {
  const lower = (mime || '').toLowerCase();
  if (lower.includes('png')) return 'png';
  if (lower.includes('webp')) return 'webp';
  if (lower.includes('gif')) return 'gif';
  if (lower.includes('svg')) return 'svg';
  if (lower.includes('jpeg') || lower.includes('jpg')) return 'jpg';
  if (href) {
    const ext = path.posix.extname(href).replace('.', '').toLowerCase();
    if (ext) return ext;
  }
  return 'jpg';
}

function isDangerousUri(val: string): boolean {
  // Decode simple numeric HTML entities so obfuscated &#106;avascript: is caught
  const decoded = val
    .replace(/&#x([0-9a-f]+);?/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&#(\d+);?/g, (_, dec) => String.fromCharCode(parseInt(dec, 10)));
  const trimmed = decoded.replace(/[\u0000-\u0020]+/g, '').toLowerCase();
  return (
    trimmed.startsWith('javascript:') ||
    trimmed.startsWith('vbscript:') ||
    trimmed.startsWith('data:text/html') ||
    trimmed.startsWith('data:application/xhtml')
  );
}

/**
 * Deterministic XHTML/HTML/SVG sanitizer:
 * - Removes <script>, <iframe>, <object>, <embed>, inline on* handlers, javascript: URIs, meta refresh
 * - Preserves valid XML structure for application/xhtml+xml (EPUB 3) so EPUB CFI stays consistent
 * - Injects a CSP meta tag (script-src 'none') as defense-in-depth inside blob iframes
 */
export function sanitizeEpubMarkup(raw: string, ext: string): string {
  const isXml = ext === '.xhtml' || ext === '.svg' || raw.trimStart().startsWith('<?xml');

  const $ = cheerio.load(raw, {
    xml: { xmlMode: isXml, decodeEntities: false },
  });

  // Remove dangerous elements
  $(BLOCKED_ELEMENTS).remove();

  // Remove meta http-equiv (refresh, set-cookie, etc.) while keeping charset
  $('meta[http-equiv]').remove();

  // Sanitize inline CSS blocks
  $('style').each((_, el) => {
    const css = $(el).text();
    if (css) {
      const cleaned = css
        .replace(/expression\s*\([^)]*\)/gi, '')
        .replace(/javascript\s*:/gi, '')
        .replace(/@import\s+url\s*\(\s*['"]?https?:[^)]*\)/gi, '');
      $(el).text(cleaned);
    }
  });

  // Strip event handlers & dangerous URI attributes on all elements
  $('*').each((_, el) => {
    if (el.type !== 'tag') return;
    const attribs = el.attribs;
    if (!attribs) return;
    for (const [attrName, attrVal] of Object.entries(attribs)) {
      const lower = attrName.toLowerCase();
      if (lower.startsWith('on')) {
        $(el).removeAttr(attrName);
        continue;
      }
      if (
        (lower === 'href' ||
          lower === 'xlink:href' ||
          lower === 'src' ||
          lower === 'poster' ||
          lower === 'action' ||
          lower === 'formaction' ||
          lower === 'background') &&
        isDangerousUri(attrVal)
      ) {
        $(el).removeAttr(attrName);
        continue;
      }
      if (lower === 'style' && /expression\s*\(|javascript\s*:/i.test(attrVal)) {
        $(el).attr(
          attrName,
          attrVal.replace(/expression\s*\([^)]*\)/gi, '').replace(/javascript\s*:/gi, ''),
        );
      }
    }
  });

  // Inject strict CSP meta into <head> for HTML/XHTML documents
  if (ext !== '.svg') {
    const head = $('head').first();
    if (head.length > 0) {
      head.prepend(
        '<meta http-equiv="Content-Security-Policy" content="script-src \'none\'; object-src \'none\'; base-uri \'none\';" />',
      );
    }
  }

  return $.html();
}

export function getEpubEntryMime(entryPath: string): string {
  const ext = path.posix.extname(entryPath).toLowerCase();
  return MIME_MAP[ext] || 'application/octet-stream';
}

export async function extractEpubMetadata(epubBuffer: Buffer, fallbackTitle: string): Promise<EpubMetadata> {
  const zip = await JSZip.loadAsync(epubBuffer);

  // Locate OPF via META-INF/container.xml
  const containerFile = zip.file('META-INF/container.xml');
  if (!containerFile) {
    throw new Error('无效的 EPUB 文件：缺少 META-INF/container.xml');
  }

  const containerXml = await containerFile.async('string');
  const $container = cheerio.load(containerXml, { xml: true });
  const opfPath = $container('rootfile').attr('full-path');
  if (!opfPath) {
    throw new Error('无效的 EPUB 文件：无法定位 OPF 清单路径');
  }

  const opfFile = zip.file(opfPath);
  if (!opfFile) {
    throw new Error(`无效的 EPUB 文件：缺少 ${opfPath}`);
  }

  const opfXml = await opfFile.async('string');
  const $opf = cheerio.load(opfXml, { xml: true });
  const opfDir = path.posix.dirname(opfPath) === '.' ? '' : path.posix.dirname(opfPath);

  const title =
    $opf('dc\\:title, title').first().text().trim() || fallbackTitle;
  const author =
    $opf('dc\\:creator, creator').first().text().trim() || '';

  const spineCount = $opf('spine itemref').length || 1;

  // Locate cover image (EPUB 3 properties="cover-image" or EPUB 2 <meta name="cover">)
  let coverHref: string | undefined;
  let coverMime: string | undefined;

  const epub3Cover = $opf('manifest item[properties~="cover-image"]').first();
  if (epub3Cover.length > 0) {
    coverHref = epub3Cover.attr('href');
    coverMime = epub3Cover.attr('media-type');
  }

  if (!coverHref) {
    const coverMetaId = $opf('metadata meta[name="cover"]').attr('content')?.trim();
    if (coverMetaId) {
      const item = $opf(`manifest item[id="${coverMetaId}"]`).first();
      if (item.length > 0) {
        coverHref = item.attr('href');
        coverMime = item.attr('media-type');
      }
    }
  }

  // Fallback: look for manifest item whose id/href mentions cover and is an image
  if (!coverHref) {
    $opf('manifest item').each((_, el) => {
      if (coverHref) return;
      const mt = $opf(el).attr('media-type') || '';
      const id = ($opf(el).attr('id') || '').toLowerCase();
      const href = ($opf(el).attr('href') || '').toLowerCase();
      if (mt.startsWith('image/') && (id.includes('cover') || href.includes('cover'))) {
        coverHref = $opf(el).attr('href');
        coverMime = mt;
      }
    });
  }

  let coverData: Buffer | null = null;
  let coverExt: string | null = null;

  if (coverHref) {
    const fullCoverPath = resolveZipPath(opfDir, coverHref);
    const coverZipEntry = zip.file(fullCoverPath);
    if (coverZipEntry) {
      coverData = await coverZipEntry.async('nodebuffer');
      coverExt = getExtFromMime(coverMime, coverHref);
    }
  }

  return {
    title,
    author,
    chapterCount: spineCount,
    coverData,
    coverExt,
  };
}

interface CachedZip {
  zip: JSZip;
  mtimeMs: number;
  entries: Array<{ path: string; size: number }>;
  lastUsedAt: number;
}

/**
 * In-memory LRU cache of opened JSZip handles so lazy chapter/image requests
 * don't re-read the zip central directory on every single resource fetch.
 */
export class EpubArchiveManager {
  private readonly cache = new Map<string, CachedZip>();
  private readonly maxOpenBooks = 12;

  private async getArchive(bookId: string, epubPath: string): Promise<CachedZip> {
    const stat = fs.statSync(epubPath);
    const existing = this.cache.get(bookId);
    if (existing && existing.mtimeMs === stat.mtimeMs) {
      existing.lastUsedAt = Date.now();
      return existing;
    }

    const buf = fs.readFileSync(epubPath);
    const zip = await JSZip.loadAsync(buf);
    const entries: Array<{ path: string; size: number }> = [];
    zip.forEach((relativePath, file) => {
      if (!file.dir) {
        // JSZip stores uncompressed size on internal _data when available
        const internalData = (file as unknown as { _data?: { uncompressedSize?: number } })._data;
        entries.push({
          path: relativePath,
          size: internalData?.uncompressedSize ?? 0,
        });
      }
    });

    const record: CachedZip = {
      zip,
      mtimeMs: stat.mtimeMs,
      entries,
      lastUsedAt: Date.now(),
    };
    this.cache.set(bookId, record);

    // Evict LRU if above limit
    if (this.cache.size > this.maxOpenBooks) {
      let oldestKey: string | null = null;
      let oldestTime = Infinity;
      for (const [k, v] of this.cache.entries()) {
        if (v.lastUsedAt < oldestTime) {
          oldestTime = v.lastUsedAt;
          oldestKey = k;
        }
      }
      if (oldestKey) this.cache.delete(oldestKey);
    }

    return record;
  }

  evict(bookId: string): void {
    this.cache.delete(bookId);
  }

  async getManifest(bookId: string, epubPath: string): Promise<Array<{ path: string; size: number }>> {
    const archive = await this.getArchive(bookId, epubPath);
    return archive.entries;
  }

  async readEntry(
    bookId: string,
    epubPath: string,
    requestedPath: string,
  ): Promise<{ data: Buffer; mime: string } | null> {
    // Prevent path traversal and normalize slashes
    const normalized = path.posix.normalize(requestedPath.replace(/\\/g, '/')).replace(/^\/+/, '');
    if (!normalized || normalized.startsWith('..')) {
      return null;
    }

    const archive = await this.getArchive(bookId, epubPath);
    const entry = archive.zip.file(normalized);
    if (!entry || entry.dir) {
      return null;
    }

    const ext = path.posix.extname(normalized).toLowerCase();
    // Never serve JavaScript files from inside an EPUB
    if (ext === '.js' || ext === '.mjs') {
      return { data: Buffer.from('/* scripts blocked */', 'utf8'), mime: 'text/plain; charset=utf-8' };
    }

    const mime = getEpubEntryMime(normalized);

    if (SCRIPT_FILTER_EXTS.has(ext)) {
      const raw = await entry.async('string');
      const cleaned = sanitizeEpubMarkup(raw, ext);
      return { data: Buffer.from(cleaned, 'utf8'), mime };
    }

    const data = await entry.async('nodebuffer');
    return { data, mime };
  }
}
