import React from 'react';
import {
  BookOpen,
  Laptop,
  Minus,
  Monitor,
  Moon,
  Plus,
  ScrollText,
  Smartphone,
  Sun,
  X,
} from 'lucide-react';
import type {
  DeviceType,
  FontFamilyKey,
  ThemePreference,
  TypographySettings,
} from '../../../shared/types';

interface TypographyPanelProps {
  open: boolean;
  deviceType: DeviceType;
  theme: ThemePreference;
  typography: TypographySettings;
  onClose: () => void;
  onChangeTheme: (theme: ThemePreference) => void;
  onChangeTypography: (patch: Partial<TypographySettings>) => void;
}

const FONT_OPTIONS: Array<{ key: FontFamilyKey; label: string }> = [
  { key: 'sans', label: '黑体' },
  { key: 'serif', label: '宋体' },
  { key: 'kaiti', label: '楷体' },
];

export function TypographyPanel({
  open,
  deviceType,
  theme,
  typography,
  onClose,
  onChangeTheme,
  onChangeTypography,
}: TypographyPanelProps) {
  if (!open) return null;

  const isMobile = deviceType === 'mobile';

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4">
      <div className="fixed inset-0 bg-black/30" onClick={onClose} />

      <div className="relative z-10 w-full max-w-md rounded-t-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 pt-4 pb-6 shadow-xl sm:rounded-2xl pb-safe">
        {/* Header */}
        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">排版与外观</h3>
            <span className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-muted)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)]">
              {isMobile ? <Smartphone className="h-3 w-3" /> : <Monitor className="h-3 w-3" />}
              {isMobile ? '手机独立保存' : '电脑独立保存'}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭排版面板"
            className="rounded-lg p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-muted)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 text-sm">
          {/* Reading Mode */}
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs text-[var(--text-secondary)]">翻页方式</span>
            <div className="grid flex-1 max-w-[230px] grid-cols-2 gap-1.5 rounded-xl bg-[var(--bg-muted)] p-1">
              <button
                type="button"
                onClick={() => onChangeTypography({ readingMode: 'paginated' })}
                className={`flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-medium transition ${
                  typography.readingMode === 'paginated'
                    ? 'bg-[var(--bg-surface)] text-[var(--accent)] shadow-xs'
                    : 'text-[var(--text-secondary)]'
                }`}
              >
                <BookOpen className="h-3.5 w-3.5" />
                左右翻页
              </button>
              <button
                type="button"
                onClick={() => onChangeTypography({ readingMode: 'scroll' })}
                className={`flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-medium transition ${
                  typography.readingMode === 'scroll'
                    ? 'bg-[var(--bg-surface)] text-[var(--accent)] shadow-xs'
                    : 'text-[var(--text-secondary)]'
                }`}
              >
                <ScrollText className="h-3.5 w-3.5" />
                上下滚动
              </button>
            </div>
          </div>

          {/* Tap-to-turn toggle for paginated mode */}
          {typography.readingMode === 'paginated' && (
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs text-[var(--text-secondary)]">点击两侧翻页</span>
              <div className="grid flex-1 max-w-[230px] grid-cols-2 gap-1.5 rounded-xl bg-[var(--bg-muted)] p-1">
                <button
                  type="button"
                  onClick={() => onChangeTypography({ tapToTurn: true })}
                  className={`rounded-lg py-1.5 text-xs font-medium transition ${
                    typography.tapToTurn !== false
                      ? 'bg-[var(--bg-surface)] text-[var(--accent)] shadow-xs'
                      : 'text-[var(--text-secondary)]'
                  }`}
                >
                  开启
                </button>
                <button
                  type="button"
                  onClick={() => onChangeTypography({ tapToTurn: false })}
                  className={`rounded-lg py-1.5 text-xs font-medium transition ${
                    typography.tapToTurn === false
                      ? 'bg-[var(--bg-surface)] text-[var(--accent)] shadow-xs'
                      : 'text-[var(--text-secondary)]'
                  }`}
                >
                  仅滑动
                </button>
              </div>
            </div>
          )}

          {/* Font Size */}
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs text-[var(--text-secondary)]">字号</span>
            <div className="flex flex-1 max-w-[230px] items-center justify-between gap-2">
              <button
                type="button"
                onClick={() =>
                  onChangeTypography({ fontSize: Math.max(14, typography.fontSize - 1) })
                }
                className="flex h-8 w-10 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-page)] text-[var(--text-primary)] hover:border-[var(--accent)]"
              >
                <Minus className="h-3.5 w-3.5" />
              </button>
              <span className="w-12 text-center text-xs font-medium tabular-nums text-[var(--text-primary)]">
                {typography.fontSize}px
              </span>
              <button
                type="button"
                onClick={() =>
                  onChangeTypography({ fontSize: Math.min(28, typography.fontSize + 1) })
                }
                className="flex h-8 w-10 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-page)] text-[var(--text-primary)] hover:border-[var(--accent)]"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {/* Font Family */}
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs text-[var(--text-secondary)]">字体</span>
            <div className="grid flex-1 max-w-[230px] grid-cols-3 gap-1.5">
              {FONT_OPTIONS.map((f) => (
                <button
                  key={f.key}
                  type="button"
                  onClick={() => onChangeTypography({ fontFamily: f.key })}
                  className={`rounded-lg border py-1.5 text-xs transition ${
                    typography.fontFamily === f.key
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-medium text-[var(--accent)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-page)] text-[var(--text-primary)]'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          {/* Line Height */}
          <div className="flex items-center justify-between gap-3">
            <span className="w-16 text-xs text-[var(--text-secondary)]">行距</span>
            <input
              type="range"
              min={1.4}
              max={2.4}
              step={0.05}
              value={typography.lineHeight}
              onChange={(e) => onChangeTypography({ lineHeight: Number(e.target.value) })}
              className="tf-range flex-1"
            />
            <span className="w-10 text-right text-xs tabular-nums text-[var(--text-secondary)]">
              {typography.lineHeight.toFixed(2)}
            </span>
          </div>

          {/* Paragraph Spacing */}
          <div className="flex items-center justify-between gap-3">
            <span className="w-16 text-xs text-[var(--text-secondary)]">段距</span>
            <input
              type="range"
              min={0.4}
              max={1.8}
              step={0.1}
              value={typography.paragraphSpacing}
              onChange={(e) => onChangeTypography({ paragraphSpacing: Number(e.target.value) })}
              className="tf-range flex-1"
            />
            <span className="w-10 text-right text-xs tabular-nums text-[var(--text-secondary)]">
              {typography.paragraphSpacing.toFixed(1)}em
            </span>
          </div>

          {/* Page Width / Margin */}
          <div className="flex items-center justify-between gap-3">
            <span className="w-16 text-xs text-[var(--text-secondary)]">
              {isMobile ? '左右边距' : '页面宽度'}
            </span>
            {isMobile ? (
              <>
                <input
                  type="range"
                  min={12}
                  max={32}
                  step={2}
                  value={Math.min(32, Math.max(12, typography.pageWidth))}
                  onChange={(e) => onChangeTypography({ pageWidth: Number(e.target.value) })}
                  className="tf-range flex-1"
                />
                <span className="w-10 text-right text-xs tabular-nums text-[var(--text-secondary)]">
                  {Math.min(32, Math.max(12, typography.pageWidth))}px
                </span>
              </>
            ) : (
              <>
                <input
                  type="range"
                  min={560}
                  max={960}
                  step={20}
                  value={Math.min(960, Math.max(560, typography.pageWidth))}
                  onChange={(e) => onChangeTypography({ pageWidth: Number(e.target.value) })}
                  className="tf-range flex-1"
                />
                <span className="w-12 text-right text-xs tabular-nums text-[var(--text-secondary)]">
                  {Math.min(960, Math.max(560, typography.pageWidth))}px
                </span>
              </>
            )}
          </div>

          {/* Theme Switch */}
          <div className="flex items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-3.5">
            <span className="text-xs text-[var(--text-secondary)]">主题</span>
            <div className="grid flex-1 max-w-[230px] grid-cols-3 gap-1.5 rounded-xl bg-[var(--bg-muted)] p-1">
              <button
                type="button"
                onClick={() => onChangeTheme('system')}
                className={`flex items-center justify-center gap-1 rounded-lg py-1.5 text-xs transition ${
                  theme === 'system'
                    ? 'bg-[var(--bg-surface)] font-medium text-[var(--accent)] shadow-xs'
                    : 'text-[var(--text-secondary)]'
                }`}
              >
                <Laptop className="h-3.5 w-3.5" />
                系统
              </button>
              <button
                type="button"
                onClick={() => onChangeTheme('light')}
                className={`flex items-center justify-center gap-1 rounded-lg py-1.5 text-xs transition ${
                  theme === 'light'
                    ? 'bg-[var(--bg-surface)] font-medium text-[var(--accent)] shadow-xs'
                    : 'text-[var(--text-secondary)]'
                }`}
              >
                <Sun className="h-3.5 w-3.5" />
                暖纸
              </button>
              <button
                type="button"
                onClick={() => onChangeTheme('dark')}
                className={`flex items-center justify-center gap-1 rounded-lg py-1.5 text-xs transition ${
                  theme === 'dark'
                    ? 'bg-[var(--bg-surface)] font-medium text-[var(--accent)] shadow-xs'
                    : 'text-[var(--text-secondary)]'
                }`}
              >
                <Moon className="h-3.5 w-3.5" />
                深灰
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
