import { useEffect, useState } from 'react';
import type { DeviceType, FontFamilyKey } from '../../../shared/types';

const DEVICE_ID_KEY = 'tfread_device_id';

export function getDeviceId(): string {
  try {
    let id = localStorage.getItem(DEVICE_ID_KEY);
    if (!id) {
      id =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `dev-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      localStorage.setItem(DEVICE_ID_KEY, id);
    }
    return id;
  } catch {
    return 'ephemeral-device';
  }
}

export function detectDeviceType(): DeviceType {
  if (typeof window === 'undefined') return 'desktop';
  const isCoarse = window.matchMedia?.('(pointer: coarse)').matches ?? false;
  const noHover = window.matchMedia?.('(hover: none)').matches ?? false;
  const mobileUa = /Android|iPhone|iPad|iPod|Mobile|HarmonyOS|Mobi/i.test(
    navigator.userAgent || '',
  );
  // Only classify as mobile on genuine touch/mobile devices (not narrow desktop windows)
  return isCoarse || noHover || mobileUa ? 'mobile' : 'desktop';
}

export function useDeviceType(): DeviceType {
  const [deviceType, setDeviceType] = useState<DeviceType>(() => detectDeviceType());

  useEffect(() => {
    const update = () => setDeviceType(detectDeviceType());
    const mqPointer = window.matchMedia?.('(pointer: coarse)');
    const mqHover = window.matchMedia?.('(hover: none)');
    mqPointer?.addEventListener?.('change', update);
    mqHover?.addEventListener?.('change', update);
    return () => {
      mqPointer?.removeEventListener?.('change', update);
      mqHover?.removeEventListener?.('change', update);
    };
  }, []);

  return deviceType;
}

export function getFontFamilyCss(key: FontFamilyKey): string {
  switch (key) {
    case 'serif':
      return 'var(--font-serif)';
    case 'kaiti':
      return 'var(--font-kaiti)';
    case 'sans':
    default:
      return 'var(--font-sans)';
  }
}

export function getRawFontFamilyValue(key: FontFamilyKey): string {
  switch (key) {
    case 'serif':
      return '"Songti SC", "STSong", "Noto Serif CJK SC", "Source Han Serif SC", "SimSun", Georgia, serif';
    case 'kaiti':
      return '"Kaiti SC", "STKaiti", "KaiTi", "BiauKai", serif';
    case 'sans':
    default:
      return '-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans SC", sans-serif';
  }
}

export function formatRelativeTime(ts: number | null | undefined): string {
  if (!ts) return '尚未阅读';
  const diff = Date.now() - ts;
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  const days = Math.floor(diff / 86_400_000);
  if (days === 1) return '昨天';
  if (days < 7) return `${days} 天前`;
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}/${m}/${day}`;
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
