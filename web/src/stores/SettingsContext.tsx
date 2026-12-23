import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_USER_SETTINGS,
  type AllUserSettings,
  type DeviceType,
  type ThemePreference,
  type TypographySettings,
} from '../../../shared/types';
import { api } from '../api/client';
import { useDeviceType } from '../utils/device';

const THEME_STORAGE_KEY = 'tfread_theme';
const SETTINGS_CACHE_KEY = 'tfread_settings_cache';

function loadCachedSettings(): AllUserSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_CACHE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AllUserSettings>;
      return {
        theme: parsed.theme ?? DEFAULT_USER_SETTINGS.theme,
        typographyMobile: {
          ...DEFAULT_USER_SETTINGS.typographyMobile,
          ...(parsed.typographyMobile || {}),
        },
        typographyDesktop: {
          ...DEFAULT_USER_SETTINGS.typographyDesktop,
          ...(parsed.typographyDesktop || {}),
        },
      };
    }
  } catch {
    // ignore
  }
  return DEFAULT_USER_SETTINGS;
}

function resolveEffectiveTheme(pref: ThemePreference): 'light' | 'dark' {
  if (pref === 'light' || pref === 'dark') return pref;
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
    return 'dark';
  }
  return 'light';
}

interface SettingsContextValue {
  settings: AllUserSettings;
  deviceType: DeviceType;
  effectiveTheme: 'light' | 'dark';
  typography: TypographySettings;
  refreshFromServer: () => Promise<void>;
  setTheme: (theme: ThemePreference) => void;
  cycleTheme: () => void;
  updateTypography: (patch: Partial<TypographySettings>) => void;
}

const SettingsContext = createContext<SettingsContextValue | null>(null);

export function SettingsProvider({ children }: { children: React.ReactNode }) {
  const deviceType = useDeviceType();
  const [settings, setSettings] = useState<AllUserSettings>(loadCachedSettings);
  const [systemDark, setSystemDark] = useState<boolean>(() =>
    typeof window !== 'undefined'
      ? window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false
      : false,
  );
  const saveTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    if (!mq) return;
    const handler = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener?.('change', handler);
    return () => mq.removeEventListener?.('change', handler);
  }, []);

  const effectiveTheme: 'light' | 'dark' = useMemo(() => {
    if (settings.theme === 'system') return systemDark ? 'dark' : 'light';
    return settings.theme;
  }, [settings.theme, systemDark]);

  // Sync DOM data-theme and PWA status-bar theme-color
  useEffect(() => {
    document.documentElement.dataset.theme = effectiveTheme;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute('content', effectiveTheme === 'dark' ? '#262624' : '#F5F4ED');
    }
    try {
      localStorage.setItem(THEME_STORAGE_KEY, settings.theme);
      localStorage.setItem(SETTINGS_CACHE_KEY, JSON.stringify(settings));
    } catch {
      // ignore
    }
  }, [effectiveTheme, settings]);

  const refreshFromServer = useCallback(async () => {
    try {
      const { settings: remote } = await api.getSettings();
      setSettings(remote);
    } catch {
      // offline or unauthenticated
    }
  }, []);

  const setTheme = useCallback((theme: ThemePreference) => {
    setSettings((prev) => ({ ...prev, theme }));
    void api.saveSetting('theme', theme).catch(() => {});
  }, []);

  const cycleTheme = useCallback(() => {
    setSettings((prev) => {
      const next: ThemePreference =
        prev.theme === 'system'
          ? resolveEffectiveTheme('system') === 'dark'
            ? 'light'
            : 'dark'
          : prev.theme === 'light'
            ? 'dark'
            : 'light';
      void api.saveSetting('theme', next).catch(() => {});
      return { ...prev, theme: next };
    });
  }, []);

  const updateTypography = useCallback(
    (patch: Partial<TypographySettings>) => {
      const settingKey = deviceType === 'mobile' ? 'typography_mobile' : 'typography_desktop';
      const stateProp = deviceType === 'mobile' ? 'typographyMobile' : 'typographyDesktop';

      setSettings((prev) => {
        const merged: TypographySettings = { ...prev[stateProp], ...patch };
        if (saveTimerRef.current !== null) {
          window.clearTimeout(saveTimerRef.current);
        }
        saveTimerRef.current = window.setTimeout(() => {
          saveTimerRef.current = null;
          void api.saveSetting(settingKey, merged).catch(() => {});
        }, 300);
        return { ...prev, [stateProp]: merged };
      });
    },
    [deviceType],
  );

  const typography =
    deviceType === 'mobile' ? settings.typographyMobile : settings.typographyDesktop;

  const value = useMemo(
    () => ({
      settings,
      deviceType,
      effectiveTheme,
      typography,
      refreshFromServer,
      setTheme,
      cycleTheme,
      updateTypography,
    }),
    [settings, deviceType, effectiveTheme, typography, refreshFromServer, setTheme, cycleTheme, updateTypography],
  );

  return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>;
}

export function useSettings(): SettingsContextValue {
  const ctx = useContext(SettingsContext);
  if (!ctx) throw new Error('useSettings must be used inside SettingsProvider');
  return ctx;
}
