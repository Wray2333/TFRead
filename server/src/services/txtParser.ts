import fs from 'node:fs';
import {
  DEFAULT_TXT_RULE,
  type TxtChapterMeta,
  type TxtChapterRule,
} from '../../../shared/types.js';
import { decodeBuffer } from './encoding.js';

export interface ParsedChapterRow extends TxtChapterMeta {
  byteOffset: number;
  byteLength: number;
}

export interface ParsedTxtResult {
  encoding: string;
  normalizedText: string;
  totalChars: number;
  chapters: ParsedChapterRow[];
}

const DEFAULT_CHAPTER_PATTERNS: RegExp[] = [
  // Chinese standard chapters: 第一章 / 第123回 / 第十卷 / 正文 第一节 ...
  /^(?:正文\s*)?第\s*[零一二三四五六七八九十百千万两〇0-9]+\s*[章回节卷集部篇话幕](?:[\s:：·\-—\.、].*|$)/,
  // Special sections: 序章 / 序言 / 楔子 / 引子 / 前言 / 尾声 / 后记 / 终章 / 番外 ...
  /^(?:序章|序言|楔子|引子|前言|尾声|后记|终章|完本感言|大结局|番外)(?:[\s:：·\-—\.、].*|$)/,
  // English / bilingual chapters: Chapter 1 / CHAPTER XII / Part 2 / Vol. 3
  /^(?:Chapter|CHAPTER|Part|PART|Volume|VOLUME|VOL\.?)\s*[0-9IVXivx]+(?:[\s:：·\-—\.].*|$)/,
  // Volume prefix: 卷一 / 卷12
  /^卷\s*[零一二三四五六七八九十百千万两〇0-9]+(?:[\s:：·\-—\.、].*|$)/,
];

const NUMERIC_CHAPTER_PATTERN = /^\d{1,5}[\.、\s]\s*\S.*$/;

export function sanitizeRule(input?: Partial<TxtChapterRule> | null): TxtChapterRule {
  const preset =
    input?.preset === 'numeric' || input?.preset === 'custom' || input?.preset === 'length'
      ? input.preset
      : 'default';
  const fallbackChars = Math.min(
    50000,
    Math.max(1000, Math.floor(Number(input?.fallbackChars) || DEFAULT_TXT_RULE.fallbackChars)),
  );
  const maxTitleLength = Math.min(
    120,
    Math.max(15, Math.floor(Number(input?.maxTitleLength) || DEFAULT_TXT_RULE.maxTitleLength)),
  );
  const customPattern = typeof input?.customPattern === 'string' ? input.customPattern.trim() : undefined;

  return { preset, customPattern, fallbackChars, maxTitleLength };
}

export function compileCustomRegex(pattern: string): RegExp {
  if (!pattern || pattern.length > 300) {
    throw new Error('自定义正则不能为空且长度不能超过 300 字符');
  }
  // Basic ReDoS guard against nested quantifiers like (a+)+ or (.*)*
  if (/(\([^)]*[+*][^)]*\)[+*])|(\.\*.*\.\*.*\.\*)/.test(pattern)) {
    throw new Error('自定义正则包含高风险嵌套量词，请简化表达式');
  }
  try {
    return new RegExp(pattern);
  } catch (err) {
    throw new Error(`自定义正则语法错误: ${(err as Error).message}`);
  }
}

export function normalizeTxtLines(rawText: string): string[] {
  const unified = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const rawLines = unified.split('\n');
  const lines: string[] = [];

  for (let i = 0; i < rawLines.length; i++) {
    // Strip leading/trailing ASCII spaces, tabs, and full-width spaces
    const trimmed = rawLines[i].replace(/^[\s\u3000\u00a0]+|[\s\u3000\u00a0]+$/g, '');
    if (trimmed.length > 0) {
      lines.push(trimmed);
    }
  }
  return lines;
}

function isChapterHeading(line: string, rule: TxtChapterRule, customRegex: RegExp | null): boolean {
  if (line.length === 0 || line.length > rule.maxTitleLength) {
    return false;
  }
  if (rule.preset === 'length') {
    return false;
  }
  if (rule.preset === 'custom' && customRegex) {
    return customRegex.test(line);
  }
  if (rule.preset === 'numeric') {
    if (NUMERIC_CHAPTER_PATTERN.test(line)) return true;
  }
  for (let i = 0; i < DEFAULT_CHAPTER_PATTERNS.length; i++) {
    if (DEFAULT_CHAPTER_PATTERNS[i].test(line)) {
      return true;
    }
  }
  return false;
}

interface RawSection {
  title: string;
  lines: string[];
}

function splitByLength(lines: string[], targetChars: number): RawSection[] {
  const sections: RawSection[] = [];
  let currentLines: string[] = [];
  let currentChars = 0;

  const flush = () => {
    if (currentLines.length > 0) {
      sections.push({
        title: `第 ${sections.length + 1} 节`,
        lines: currentLines,
      });
      currentLines = [];
      currentChars = 0;
    }
  };

  for (const rawLine of lines) {
    // Handle abnormally long single lines without newlines by slicing near punctuation
    let remaining = rawLine;
    while (remaining.length > targetChars) {
      let cut = targetChars;
      const searchStart = Math.max(Math.floor(targetChars * 0.7), 0);
      for (let i = targetChars; i >= searchStart; i--) {
        const ch = remaining[i];
        if (ch === '。' || ch === '！' || ch === '？' || ch === '.' || ch === '!' || ch === '?') {
          cut = i + 1;
          break;
        }
      }
      const chunk = remaining.slice(0, cut).trim();
      if (chunk) {
        currentLines.push(chunk);
        currentChars += chunk.length + 1;
        if (currentChars >= targetChars) flush();
      }
      remaining = remaining.slice(cut).trim();
    }

    if (remaining) {
      currentLines.push(remaining);
      currentChars += remaining.length + 1;
      if (currentChars >= targetChars) {
        flush();
      }
    }
  }

  if (currentLines.length > 0) {
    sections.push({
      title: sections.length === 0 ? '正文' : `第 ${sections.length + 1} 节`,
      lines: currentLines,
    });
  }

  return sections;
}

export function parseTxtBuffer(
  rawBuffer: Buffer,
  options?: { encoding?: string; rule?: Partial<TxtChapterRule> },
): ParsedTxtResult {
  const rule = sanitizeRule(options?.rule);
  const customRegex =
    rule.preset === 'custom' && rule.customPattern ? compileCustomRegex(rule.customPattern) : null;

  const { text, encoding } = decodeBuffer(rawBuffer, options?.encoding);
  const lines = normalizeTxtLines(text);

  if (lines.length === 0) {
    return {
      encoding,
      normalizedText: '',
      totalChars: 0,
      chapters: [
        {
          chapterIndex: 0,
          title: '正文',
          byteOffset: 0,
          byteLength: 0,
          charOffset: 0,
          charLength: 0,
        },
      ],
    };
  }

  let sections: RawSection[] = [];

  if (rule.preset === 'length') {
    sections = splitByLength(lines, rule.fallbackChars);
  } else {
    const matchedHeadingIndices: number[] = [];
    for (let i = 0; i < lines.length; i++) {
      if (isChapterHeading(lines[i], rule, customRegex)) {
        matchedHeadingIndices.push(i);
      }
    }

    if (matchedHeadingIndices.length < 2 && rule.preset !== 'custom') {
      // Fallback to length-based splitting when headings aren't recognized
      sections = splitByLength(lines, rule.fallbackChars);
    } else if (matchedHeadingIndices.length === 0) {
      sections = splitByLength(lines, rule.fallbackChars);
    } else {
      // Pre-chapter prologue / book intro
      if (matchedHeadingIndices[0] > 0) {
        sections.push({
          title: '前言 / 简介',
          lines: lines.slice(0, matchedHeadingIndices[0]),
        });
      }

      for (let m = 0; m < matchedHeadingIndices.length; m++) {
        const startIdx = matchedHeadingIndices[m];
        const endIdx =
          m + 1 < matchedHeadingIndices.length ? matchedHeadingIndices[m + 1] : lines.length;
        const title = lines[startIdx];
        const bodyLines = lines.slice(startIdx + 1, endIdx);
        sections.push({
          title,
          lines: bodyLines.length > 0 ? bodyLines : [title],
        });
      }
    }
  }

  // Build normalized.txt content and exact byte/char index per chapter
  const chunks: string[] = [];
  const chapters: ParsedChapterRow[] = [];
  let byteCursor = 0;
  let charCursor = 0;

  for (let i = 0; i < sections.length; i++) {
    const sec = sections[i];
    const body = sec.lines.join('\n');
    const byteLength = Buffer.byteLength(body, 'utf8');
    const charLength = body.length;

    chapters.push({
      chapterIndex: i,
      title: sec.title,
      byteOffset: byteCursor,
      byteLength,
      charOffset: charCursor,
      charLength,
    });

    chunks.push(body);
    byteCursor += byteLength;
    charCursor += charLength;

    if (i < sections.length - 1) {
      chunks.push('\n');
      byteCursor += 1;
      charCursor += 1;
    }
  }

  const normalizedText = chunks.join('');

  return {
    encoding,
    normalizedText,
    totalChars: charCursor,
    chapters,
  };
}

/** O(1) chapter content read from normalized.txt using byte_offset and byte_length */
export function readTxtChapterSlice(
  normalizedPath: string,
  byteOffset: number,
  byteLength: number,
): string {
  if (byteLength <= 0) return '';
  const fd = fs.openSync(normalizedPath, 'r');
  try {
    const buf = Buffer.allocUnsafe(byteLength);
    let totalRead = 0;
    while (totalRead < byteLength) {
      const n = fs.readSync(fd, buf, totalRead, byteLength - totalRead, byteOffset + totalRead);
      if (n <= 0) break;
      totalRead += n;
    }
    return buf.subarray(0, totalRead).toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

/** Map an existing globalCharOffset into the newly parsed chapter table */
export function remapTxtPosition(
  chapters: ParsedChapterRow[],
  oldGlobalCharOffset: number,
): { chapterIndex: number; chapterTitle: string; charOffset: number; globalCharOffset: number } {
  if (chapters.length === 0) {
    return { chapterIndex: 0, chapterTitle: '', charOffset: 0, globalCharOffset: 0 };
  }
  const target = Math.max(0, oldGlobalCharOffset);
  for (let i = 0; i < chapters.length; i++) {
    const ch = chapters[i];
    if (target < ch.charOffset + ch.charLength || i === chapters.length - 1) {
      const localOffset = Math.min(ch.charLength, Math.max(0, target - ch.charOffset));
      return {
        chapterIndex: ch.chapterIndex,
        chapterTitle: ch.title,
        charOffset: localOffset,
        globalCharOffset: ch.charOffset + localOffset,
      };
    }
  }
  const last = chapters[chapters.length - 1];
  return {
    chapterIndex: last.chapterIndex,
    chapterTitle: last.title,
    charOffset: 0,
    globalCharOffset: last.charOffset,
  };
}
