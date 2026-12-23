export type BookFormat = 'txt' | 'epub';
export type DeviceType = 'mobile' | 'desktop';
export type ReadingMode = 'scroll' | 'paginated';
export type ThemePreference = 'system' | 'light' | 'dark';
export type FontFamilyKey = 'sans' | 'serif' | 'kaiti';

export interface TxtChapterRule {
  preset: 'default' | 'numeric' | 'custom' | 'length';
  customPattern?: string;
  fallbackChars: number;
  maxTitleLength: number;
}

export interface BookSummary {
  id: string;
  title: string;
  author: string;
  format: BookFormat;
  fileSize: number;
  hasCover: boolean;
  encoding: string | null;
  chapterRule: TxtChapterRule | null;
  chapterCount: number;
  totalChars: number;
  lastReadAt: number | null;
  createdAt: number;
  updatedAt: number;
  progress: ReadingProgress | null;
}

export interface TxtChapterMeta {
  chapterIndex: number;
  title: string;
  charOffset: number;
  charLength: number;
}

export interface TxtChapterContent extends TxtChapterMeta {
  content: string;
}

export interface ReadingProgress {
  bookId: string;
  version: number;
  locatorType: BookFormat;
  chapterIndex: number;
  chapterTitle: string;
  charOffset: number;
  globalCharOffset: number;
  cfi: string | null;
  percentage: number;
  excerpt: string;
  deviceId: string;
  deviceType: DeviceType;
  updatedAt: number;
}

export type ProgressHistoryReason = 'jump' | 'sync' | 'milestone' | 'manual';

export interface ProgressHistoryItem {
  id: number;
  bookId: string;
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
}

export interface UpdateProgressPayload {
  baseVersion: number;
  locatorType: BookFormat;
  chapterIndex: number;
  chapterTitle: string;
  charOffset?: number;
  globalCharOffset?: number;
  cfi?: string | null;
  percentage: number;
  excerpt?: string;
  deviceId: string;
  deviceType: DeviceType;
  recordHistory?: boolean;
  historyReason?: ProgressHistoryReason;
  /** Optional snapshot of position BEFORE a jump, recorded in progress_history */
  preJumpSnapshot?: {
    locatorType: BookFormat;
    chapterIndex: number;
    chapterTitle: string;
    charOffset?: number;
    globalCharOffset?: number;
    cfi?: string | null;
    percentage: number;
    excerpt?: string;
    reason?: ProgressHistoryReason;
  };
}

export interface UpdateProgressOkResponse {
  status: 'ok';
  progress: ReadingProgress;
}

export interface UpdateProgressConflictResponse {
  status: 'conflict';
  serverProgress: ReadingProgress;
}

export type UpdateProgressResponse =
  | UpdateProgressOkResponse
  | UpdateProgressConflictResponse;

export interface TypographySettings {
  fontSize: number;          // px: 14 ~ 28
  lineHeight: number;        // 1.4 ~ 2.4
  paragraphSpacing: number;  // em: 0.4 ~ 1.8
  pageWidth: number;         // desktop px (560~960), mobile padding px (12~32)
  fontFamily: FontFamilyKey;
  readingMode: ReadingMode;
  tapToTurn?: boolean;       // paginated mode: tap left/right 25% to flip pages (default true)
}

export interface AllUserSettings {
  theme: ThemePreference;
  typographyMobile: TypographySettings;
  typographyDesktop: TypographySettings;
}

export interface ReparseRequest {
  encoding?: string;
  rule: TxtChapterRule;
  preview?: boolean;
}

export interface ReparsePreviewResponse {
  preview: true;
  encoding: string;
  chapterCount: number;
  totalChars: number;
  samples: Array<{ chapterIndex: number; title: string; charLength: number }>;
}

export interface ReparseApplyResponse {
  preview: false;
  book: BookSummary;
  progress: ReadingProgress | null;
}

export interface EpubManifestResponse {
  bookId: string;
  entries: Array<{ path: string; size: number }>;
}

export interface AuthStatusResponse {
  authenticated: boolean;
  passwordConfigured: boolean;
}

export const DEFAULT_TXT_RULE: TxtChapterRule = {
  preset: 'default',
  fallbackChars: 5000,
  maxTitleLength: 50,
};

export const DEFAULT_TYPOGRAPHY_DESKTOP: TypographySettings = {
  fontSize: 19,
  lineHeight: 1.85,
  paragraphSpacing: 0.9,
  pageWidth: 740,
  fontFamily: 'serif',
  readingMode: 'scroll',
  tapToTurn: true,
};

export const DEFAULT_TYPOGRAPHY_MOBILE: TypographySettings = {
  fontSize: 18,
  lineHeight: 1.8,
  paragraphSpacing: 0.85,
  pageWidth: 20, // horizontal padding in px on mobile
  fontFamily: 'sans',
  readingMode: 'paginated',
  tapToTurn: true,
};

export const DEFAULT_USER_SETTINGS: AllUserSettings = {
  theme: 'system',
  typographyMobile: DEFAULT_TYPOGRAPHY_MOBILE,
  typographyDesktop: DEFAULT_TYPOGRAPHY_DESKTOP,
};
