import React, { useState } from 'react';
import type { BookSummary } from '../../../shared/types';

// Muted, warm, scholarly paperbound book cover palettes
const COVER_PALETTES = [
  { bg: '#B95E45', accent: '#E8C5B5', spine: '#9A4B35', ink: '#FAF6F0' }, // Terracotta
  { bg: '#4E6B60', accent: '#C6D9D0', spine: '#3D564C', ink: '#F5F7F4' }, // Bamboo green
  { bg: '#485B73', accent: '#C2CEDD', spine: '#38485C', ink: '#F4F6F9' }, // Indigo slate
  { bg: '#8B6D4E', accent: '#E0D1BC', spine: '#72573C', ink: '#FAF7F2' }, // Ochre walnut
  { bg: '#6E5A70', accent: '#D8CBD9', spine: '#59475B', ink: '#F8F5F8' }, // Smoky plum
  { bg: '#5C6B54', accent: '#D0DBC9', spine: '#485641', ink: '#F6F7F3' }, // Moss sage
  { bg: '#7E574C', accent: '#DFC7BF', spine: '#66443B', ink: '#FAF5F3' }, // Chestnut clay
  { bg: '#4D6570', accent: '#C3D3DA', spine: '#3C505A', ink: '#F3F7F8' }, // Porcelain teal
];

function hashTitle(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

interface BookCoverProps {
  book: BookSummary;
  className?: string;
}

export function BookCover({ book, className = '' }: BookCoverProps) {
  const [imgFailed, setImgFailed] = useState(false);

  if (book.hasCover && !imgFailed) {
    return (
      <div
        className={`relative overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-muted)] shadow-sm ${className}`}
      >
        <img
          src={`/api/books/${encodeURIComponent(book.id)}/cover`}
          alt={book.title}
          loading="lazy"
          onError={() => setImgFailed(true)}
          className="h-full w-full object-cover"
        />
        {/* Subtle book spine crease */}
        <div
          className="pointer-events-none absolute inset-y-0 left-0 w-2.5"
          style={{
            background:
              'linear-gradient(90deg, rgba(0,0,0,0.16) 0%, rgba(255,255,255,0.12) 45%, rgba(0,0,0,0.04) 100%)',
          }}
        />
      </div>
    );
  }

  const palette = COVER_PALETTES[hashTitle(book.title + book.id) % COVER_PALETTES.length];
  const displayTitle = book.title.length > 18 ? `${book.title.slice(0, 18)}…` : book.title;

  return (
    <div
      className={`relative flex flex-col justify-between overflow-hidden rounded-lg shadow-sm select-none ${className}`}
      style={{ backgroundColor: palette.bg, color: palette.ink }}
    >
      {/* Left spine band */}
      <div
        className="pointer-events-none absolute inset-y-0 left-0 w-3"
        style={{ backgroundColor: palette.spine, opacity: 0.72 }}
      />
      {/* Delicate inner frame */}
      <div
        className="pointer-events-none absolute inset-2.5 left-4 rounded-[4px] border"
        style={{ borderColor: palette.accent, opacity: 0.38 }}
      />

      {/* Top badge */}
      <div className="relative z-10 flex items-center justify-end px-3.5 pt-3.5">
        <span
          className="rounded px-1.5 py-0.5 text-[10px] font-medium tracking-wider uppercase"
          style={{
            backgroundColor: 'rgba(255,255,255,0.14)',
            color: palette.ink,
          }}
        >
          {book.format}
        </span>
      </div>

      {/* Center book title */}
      <div className="relative z-10 flex flex-1 flex-col justify-center pl-5 pr-3.5 py-2">
        <h3
          className="line-clamp-3 break-words font-semibold leading-snug tracking-wide"
          style={{
            fontFamily: 'var(--font-serif)',
            fontSize: displayTitle.length > 10 ? '0.92rem' : '1.05rem',
          }}
        >
          {displayTitle}
        </h3>
        {book.author && (
          <p className="mt-1.5 truncate text-[11px] opacity-80">{book.author}</p>
        )}
      </div>

      {/* Bottom decorative rule */}
      <div className="relative z-10 flex items-center gap-2 pb-3.5 pl-5 pr-3.5 opacity-60">
        <span className="h-[1px] flex-1" style={{ backgroundColor: palette.accent }} />
        <span className="text-[9px] tracking-widest">藏书</span>
      </div>
    </div>
  );
}
