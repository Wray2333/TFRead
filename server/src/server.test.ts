import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import iconv from 'iconv-lite';
import JSZip from 'jszip';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AppConfig } from './config.js';
import { buildApp, type AppInstance } from './app.js';
import { detectTextEncoding, decodeBuffer } from './services/encoding.js';
import { parseTxtBuffer } from './services/txtParser.js';
import { sanitizeEpubMarkup } from './services/epubService.js';

function createMultipartPayload(
  files: Array<{ filename: string; content: Buffer; mime?: string }>,
): { body: Buffer; contentType: string } {
  const boundary = '----TFReadTestBoundary7MA4YWxkTrZu0gW';
  const parts: Buffer[] = [];

  for (const file of files) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\n` +
          `Content-Disposition: form-data; name="files"; filename="${file.filename}"\r\n` +
          `Content-Type: ${file.mime || 'application/octet-stream'}\r\n\r\n`,
        'utf8',
      ),
    );
    parts.push(file.content);
    parts.push(Buffer.from('\r\n', 'utf8'));
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'));

  return {
    body: Buffer.concat(parts),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

async function createSampleEpubBuffer(): Promise<Buffer> {
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file(
    'META-INF/container.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`,
  );
  zip.file(
    'OEBPS/content.opf',
    `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>山海测试集</dc:title>
    <dc:creator>测试作者</dc:creator>
    <dc:language>zh-CN</dc:language>
    <meta name="cover" content="cover-img"/>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="cover-img" href="cover.png" media-type="image/png" properties="cover-image"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>`,
  );
  zip.file(
    'OEBPS/nav.xhtml',
    `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
  <head><title>目录</title></head>
  <body>
    <nav epub:type="toc"><ol><li><a href="ch1.xhtml">第一章 初见</a></li></ol></nav>
  </body>
</html>`,
  );
  zip.file(
    'OEBPS/ch1.xhtml',
    `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
  <head>
    <title>第一章 初见</title>
    <script>alert('xss')</script>
  </head>
  <body onload="evil()">
    <h1 onclick="steal()">第一章 初见</h1>
    <p>云雾缭绕，山峦叠翠。</p>
    <a href="javascript:alert(1)">危险链接</a>
    <img src="cover.png" alt="插图" />
  </body>
</html>`,
  );
  // 1x1 transparent PNG
  const pngBytes = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
    'base64',
  );
  zip.file('OEBPS/cover.png', pngBytes);

  return zip.generateAsync({ type: 'nodebuffer' });
}

describe('Encoding & TXT Parser', () => {
  it('detects GBK/GB18030, UTF-8, Big5, and UTF-16LE accurately', () => {
    const scSample =
      '第一章 风起云涌\n这是一个关于江湖与少年的长篇小说，天地苍茫，风雪夜归人，他在古道边停下脚步。'.repeat(
        10,
      );
    const gbkBuf = iconv.encode(scSample, 'gbk');
    expect(detectTextEncoding(gbkBuf)).toBe('gb18030');
    expect(decodeBuffer(gbkBuf).text).toContain('第一章 风起云涌');

    const utf8Buf = Buffer.from(scSample, 'utf8');
    expect(detectTextEncoding(utf8Buf)).toBe('utf-8');

    const utf16Buf = Buffer.concat([Buffer.from([0xff, 0xfe]), iconv.encode(scSample, 'utf-16le')]);
    expect(detectTextEncoding(utf16Buf)).toBe('utf-16le');
    expect(decodeBuffer(utf16Buf).text).toContain('江湖与少年');

    const tcSample =
      '第一章 煙雨江南\n這是一段繁體中文小說測試文本，我們在這裡記錄他們的故事與時間。'.repeat(15);
    const big5Buf = iconv.encode(tcSample, 'big5');
    expect(detectTextEncoding(big5Buf)).toBe('big5');
    expect(decodeBuffer(big5Buf).text).toContain('煙雨江南');
  });

  it('splits Chinese & English chapters and falls back to length when unsplit', () => {
    const novel = [
      '本书简介：一段传奇故事。',
      '序章 缘起',
      '很久很久以前。',
      '第一章 少年出山',
      '清晨的微风拂过山谷。',
      '第2回 江湖初遇',
      '客栈里灯火通明。',
      'Chapter 3 The Storm',
      'Rain poured down.',
      '番外 故人归',
      '十年之后，桃花依旧。',
    ].join('\r\n');

    const parsed = parseTxtBuffer(iconv.encode(novel, 'gbk'));
    expect(parsed.encoding).toBe('gb18030');
    expect(parsed.chapters.map((c) => c.title)).toEqual([
      '前言 / 简介',
      '序章 缘起',
      '第一章 少年出山',
      '第2回 江湖初遇',
      'Chapter 3 The Storm',
      '番外 故人归',
    ]);

    // Fallback by character count when no chapter markers exist
    const plain = '这是一段没有章节标题的纯文本段落，用于验证按字数自动切分能力。'.repeat(400);
    const fallbackParsed = parseTxtBuffer(Buffer.from(plain, 'utf8'), {
      rule: { preset: 'default', fallbackChars: 3000, maxTitleLength: 50 },
    });
    expect(fallbackParsed.chapters.length).toBeGreaterThan(2);
    expect(fallbackParsed.chapters[0].title).toBe('第 1 节');
  });

  it('sanitizes EPUB XHTML scripts while preserving XML well-formedness', () => {
    const dirty = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><script>alert(1)</script></head><body onload="x()"><p onclick="y()">安全正文</p><a href="javascript:void(0)">点我</a><img src="a.png"/></body></html>`;
    const clean = sanitizeEpubMarkup(dirty, '.xhtml');
    expect(clean).not.toContain('<script');
    expect(clean).not.toContain('onload');
    expect(clean).not.toContain('onclick');
    expect(clean).not.toContain('javascript:');
    expect(clean).toContain('Content-Security-Policy');
    expect(clean).toContain('安全正文');
    expect(clean).toContain('xmlns="http://www.w3.org/1999/xhtml"');
  });
});

describe('TFRead API Integration', () => {
  let tmpDir: string;
  let instance: AppInstance;
  let sessionCookie = '';

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tfread-test-'));
    const booksDir = path.join(tmpDir, 'books');
    fs.mkdirSync(booksDir, { recursive: true });

    const config: AppConfig = {
      port: 0,
      host: '127.0.0.1',
      dataDir: tmpDir,
      booksDir,
      dbPath: path.join(tmpDir, 'tfread.db'),
      authPassword: 'my-secret-password',
      sessionSecret: 'test-session-secret-0123456789abcdef',
      trustProxy: false,
      maxUploadBytes: 50 * 1024 * 1024,
      sessionMaxAgeSeconds: 3600,
      loginMaxAttempts: 5,
      loginLockWindowMs: 60_000,
    };

    instance = await buildApp(config);
  });

  afterAll(async () => {
    await instance.app.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('enforces auth gate, login rate limiting, and cookie session', async () => {
    const unauth = await instance.app.inject({ method: 'GET', url: '/api/books' });
    expect(unauth.statusCode).toBe(401);

    // 5 wrong attempts from same IP triggers 429 lockout
    for (let i = 0; i < 4; i++) {
      const fail = await instance.app.inject({
        method: 'POST',
        url: '/api/auth/login',
        remoteAddress: '10.0.0.99',
        payload: { password: 'wrong' },
      });
      expect(fail.statusCode).toBe(401);
    }
    const locked = await instance.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      remoteAddress: '10.0.0.99',
      payload: { password: 'wrong' },
    });
    expect(locked.statusCode).toBe(429);

    // Valid login from normal IP
    const login = await instance.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      remoteAddress: '127.0.0.1',
      payload: { password: 'my-secret-password' },
    });
    expect(login.statusCode).toBe(200);
    const setCookie = login.headers['set-cookie'];
    sessionCookie = Array.isArray(setCookie) ? setCookie[0].split(';')[0] : String(setCookie).split(';')[0];
    expect(sessionCookie).toContain('tfread_session=');
  });

  it('uploads GBK TXT, reads chapter O(1), enforces optimistic-lock sync, and remaps progress on reparse', async () => {
    const gbkContent = iconv.encode(
      [
        '第一章 开端',
        '第一段内容非常清晰，用于测试跨设备字符偏移同步。',
        '第二段内容继续展开故事。',
        '第二章 旅途',
        '主角踏上了前往远方的旅程，风沙漫天。',
        '第三章 归途',
        '夜幕降临，远处亮起了温暖的灯光。',
      ].join('\n'),
      'gbk',
    );

    const mp = createMultipartPayload([{ filename: '江湖行.txt', content: gbkContent }]);
    const uploadRes = await instance.app.inject({
      method: 'POST',
      url: '/api/books/upload',
      headers: { cookie: sessionCookie, 'content-type': mp.contentType },
      payload: mp.body,
    });
    expect(uploadRes.statusCode).toBe(200);
    const { imported } = uploadRes.json();
    expect(imported).toHaveLength(1);
    const bookId = imported[0].book.id as string;
    expect(imported[0].book.encoding).toBe('gb18030');
    expect(imported[0].book.chapterCount).toBe(3);

    // Fetch single chapter content
    const ch1 = await instance.app.inject({
      method: 'GET',
      url: `/api/books/${bookId}/chapters/1`,
      headers: { cookie: sessionCookie },
    });
    expect(ch1.statusCode).toBe(200);
    expect(ch1.json().content).toContain('主角踏上了前往远方的旅程');

    // Phone updates progress v0 -> v1
    const phoneSync = await instance.app.inject({
      method: 'PUT',
      url: `/api/books/${bookId}/progress`,
      headers: { cookie: sessionCookie },
      payload: {
        baseVersion: 0,
        locatorType: 'txt',
        chapterIndex: 1,
        chapterTitle: '第二章 旅途',
        charOffset: 5,
        globalCharOffset: 45,
        percentage: 0.5,
        excerpt: '前往远方的旅程',
        deviceId: 'phone-1',
        deviceType: 'mobile',
        preJumpSnapshot: {
          locatorType: 'txt',
          chapterIndex: 0,
          chapterTitle: '第一章 开端',
          charOffset: 0,
          globalCharOffset: 0,
          percentage: 0,
          excerpt: '第一段内容',
          reason: 'jump',
        },
      },
    });
    expect(phoneSync.statusCode).toBe(200);
    expect(phoneSync.json().progress.version).toBe(1);

    // Stale PC tab tries to overwrite with baseVersion=0 -> MUST return 409 Conflict!
    const stalePc = await instance.app.inject({
      method: 'PUT',
      url: `/api/books/${bookId}/progress`,
      headers: { cookie: sessionCookie },
      payload: {
        baseVersion: 0,
        locatorType: 'txt',
        chapterIndex: 0,
        chapterTitle: '第一章 开端',
        charOffset: 2,
        globalCharOffset: 2,
        percentage: 0.05,
        excerpt: '旧页面',
        deviceId: 'pc-old',
        deviceType: 'desktop',
      },
    });
    expect(stalePc.statusCode).toBe(409);
    expect(stalePc.json().status).toBe('conflict');
    expect(stalePc.json().serverProgress.version).toBe(1);
    expect(stalePc.json().serverProgress.chapterIndex).toBe(1);

    // Verify history was recorded
    const histRes = await instance.app.inject({
      method: 'GET',
      url: `/api/books/${bookId}/progress/history`,
      headers: { cookie: sessionCookie },
    });
    expect(histRes.statusCode).toBe(200);
    expect(histRes.json().history.length).toBeGreaterThanOrEqual(1);

    // Reparse into length mode and ensure progress remaps cleanly
    const reparseRes = await instance.app.inject({
      method: 'POST',
      url: `/api/books/${bookId}/reparse`,
      headers: { cookie: sessionCookie },
      payload: {
        encoding: 'gb18030',
        rule: { preset: 'length', fallbackChars: 1000, maxTitleLength: 50 },
        preview: false,
      },
    });
    expect(reparseRes.statusCode).toBe(200);
    expect(reparseRes.json().progress.version).toBe(2);
  });

  it('uploads EPUB, extracts cover & metadata, and sanitizes served XHTML', async () => {
    const epubBuf = await createSampleEpubBuffer();
    const mp = createMultipartPayload([{ filename: 'sample.epub', content: epubBuf }]);
    const uploadRes = await instance.app.inject({
      method: 'POST',
      url: '/api/books/upload',
      headers: { cookie: sessionCookie, 'content-type': mp.contentType },
      payload: mp.body,
    });
    expect(uploadRes.statusCode).toBe(200);
    const book = uploadRes.json().imported[0].book;
    expect(book.title).toBe('山海测试集');
    expect(book.author).toBe('测试作者');
    expect(book.hasCover).toBe(true);

    // Cover endpoint works
    const coverRes = await instance.app.inject({
      method: 'GET',
      url: `/api/books/${book.id}/cover`,
      headers: { cookie: sessionCookie },
    });
    expect(coverRes.statusCode).toBe(200);
    expect(coverRes.headers['content-type']).toContain('image/png');

    // Manifest & sanitized XHTML
    const manifestRes = await instance.app.inject({
      method: 'GET',
      url: `/api/books/${book.id}/epub/manifest`,
      headers: { cookie: sessionCookie },
    });
    expect(manifestRes.statusCode).toBe(200);
    expect(manifestRes.json().entries.some((e: { path: string }) => e.path === 'OEBPS/ch1.xhtml')).toBe(true);

    const chRes = await instance.app.inject({
      method: 'GET',
      url: `/api/books/${book.id}/epub/file?path=OEBPS/ch1.xhtml`,
      headers: { cookie: sessionCookie },
    });
    expect(chRes.statusCode).toBe(200);
    expect(chRes.headers['content-security-policy']).toContain("script-src 'none'");
    expect(chRes.body).not.toContain('<script');
    expect(chRes.body).not.toContain('onload=');
    expect(chRes.body).not.toContain('javascript:');
    expect(chRes.body).toContain('云雾缭绕');
  });

  it('stores mobile and desktop typography settings separately', async () => {
    const res1 = await instance.app.inject({
      method: 'PUT',
      url: '/api/settings/typography_mobile',
      headers: { cookie: sessionCookie },
      payload: {
        value: {
          fontSize: 21,
          lineHeight: 1.9,
          paragraphSpacing: 1.0,
          pageWidth: 16,
          fontFamily: 'sans',
          readingMode: 'paginated',
        },
      },
    });
    expect(res1.statusCode).toBe(200);

    const res2 = await instance.app.inject({
      method: 'GET',
      url: '/api/settings',
      headers: { cookie: sessionCookie },
    });
    expect(res2.statusCode).toBe(200);
    const settings = res2.json().settings;
    expect(settings.typographyMobile.fontSize).toBe(21);
    expect(settings.typographyDesktop.fontSize).toBe(19);
  });
});
