import React, { useCallback, useEffect, useState } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { api, setUnauthorizedListener } from './api/client';
import { BookshelfPage } from './pages/BookshelfPage';
import { LoginPage } from './pages/LoginPage';
import { ReaderPage } from './pages/ReaderPage';
import { SettingsProvider, useSettings } from './stores/SettingsContext';

function AppRoutes() {
  const { refreshFromServer } = useSettings();
  const [authChecked, setAuthChecked] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);
  const [passwordConfigured, setPasswordConfigured] = useState(false);

  const checkAuth = useCallback(async () => {
    try {
      const status = await api.authStatus();
      setAuthenticated(status.authenticated);
      setPasswordConfigured(status.passwordConfigured);
      if (status.authenticated) {
        void refreshFromServer();
      }
    } catch {
      // Offline fallback: allow cached UI if offline
      setAuthenticated(true);
    } finally {
      setAuthChecked(true);
    }
  }, [refreshFromServer]);

  useEffect(() => {
    setUnauthorizedListener(() => setAuthenticated(false));
    void checkAuth();
    return () => setUnauthorizedListener(null);
  }, [checkAuth]);

  if (!authChecked) {
    return (
      <div className="flex h-[100dvh] w-full items-center justify-center bg-[var(--bg-page)] text-sm text-[var(--text-secondary)]">
        正在打开书房...
      </div>
    );
  }

  if (!authenticated) {
    return (
      <LoginPage
        onSuccess={() => {
          setAuthenticated(true);
          void refreshFromServer();
        }}
      />
    );
  }

  return (
    <Routes>
      <Route
        path="/"
        element={
          <BookshelfPage
            passwordConfigured={passwordConfigured}
            onLogout={() => setAuthenticated(false)}
          />
        }
      />
      <Route path="/read/:bookId" element={<ReaderPage />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

export function App() {
  return (
    <SettingsProvider>
      <BrowserRouter>
        <AppRoutes />
      </BrowserRouter>
    </SettingsProvider>
  );
}
