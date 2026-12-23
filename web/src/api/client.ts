import type {
  AllUserSettings,
  AuthStatusResponse,
  BookSummary,
  EpubManifestResponse,
  ProgressHistoryItem,
  ReadingProgress,
  ReparseApplyResponse,
  ReparsePreviewResponse,
  ReparseRequest,
  TxtChapterContent,
  TxtChapterMeta,
  UpdateProgressPayload,
  UpdateProgressResponse,
} from '../../../shared/types';

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly data?: unknown,
  ) {
    super(message);
  }
}

let unauthorizedListener: (() => void) | null = null;

export function setUnauthorizedListener(fn: (() => void) | null): void {
  unauthorizedListener = fn;
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'same-origin',
    ...init,
    headers: {
      ...(init?.body && !(init.body instanceof FormData)
        ? { 'Content-Type': 'application/json' }
        : {}),
      ...(init?.headers || {}),
    },
  });

  if (res.status === 401 && !url.startsWith('/api/auth/')) {
    unauthorizedListener?.();
  }

  const text = await res.text();
  let json: unknown = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = { error: text };
    }
  }

  if (!res.ok) {
    const msg =
      (json && typeof json === 'object' && 'error' in json && typeof json.error === 'string'
        ? json.error
        : null) || `请求失败 (${res.status})`;
    throw new ApiError(msg, res.status, json);
  }

  return json as T;
}

export const api = {
  authStatus(): Promise<AuthStatusResponse> {
    return requestJson('/api/auth/status');
  },

  login(password: string): Promise<{ ok: boolean }> {
    return requestJson('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ password }),
    });
  },

  logout(): Promise<{ ok: boolean }> {
    return requestJson('/api/auth/logout', { method: 'POST' });
  },

  listBooks(q?: string): Promise<{ books: BookSummary[] }> {
    const qs = q && q.trim() ? `?q=${encodeURIComponent(q.trim())}` : '';
    return requestJson(`/api/books${qs}`);
  },

  getBook(id: string): Promise<{ book: BookSummary }> {
    return requestJson(`/api/books/${encodeURIComponent(id)}`);
  },

  renameBook(id: string, title: string, author?: string): Promise<{ book: BookSummary }> {
    return requestJson(`/api/books/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ title, author }),
    });
  },

  deleteBook(id: string): Promise<{ ok: boolean }> {
    return requestJson(`/api/books/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  uploadBooks(
    files: File[],
    onProgress?: (percent: number) => void,
  ): Promise<{
    imported: Array<{ book: BookSummary; duplicate?: boolean }>;
    errors: Array<{ filename: string; error: string }>;
  }> {
    return new Promise((resolve, reject) => {
      const form = new FormData();
      for (const file of files) {
        form.append('files', file, file.name);
      }
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/books/upload');
      xhr.withCredentials = true;

      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable && onProgress) {
          onProgress(Math.round((ev.loaded / ev.total) * 100));
        }
      };

      xhr.onload = () => {
        if (xhr.status === 401) {
          unauthorizedListener?.();
        }
        try {
          const data = JSON.parse(xhr.responseText || '{}');
          if (xhr.status >= 200 && xhr.status < 300) {
            resolve(data);
          } else {
            reject(new ApiError(data.error || `上传失败 (${xhr.status})`, xhr.status, data));
          }
        } catch {
          reject(new ApiError(`上传失败 (${xhr.status})`, xhr.status));
        }
      };

      xhr.onerror = () => reject(new ApiError('网络异常，上传中断', 0));
      xhr.send(form);
    });
  },

  getTxtChapters(bookId: string): Promise<{ chapters: TxtChapterMeta[] }> {
    return requestJson(`/api/books/${encodeURIComponent(bookId)}/chapters`);
  },

  getTxtChapter(bookId: string, index: number): Promise<TxtChapterContent> {
    return requestJson(`/api/books/${encodeURIComponent(bookId)}/chapters/${index}`);
  },

  reparseTxt<T extends ReparseRequest>(
    bookId: string,
    req: T,
  ): Promise<T['preview'] extends true ? ReparsePreviewResponse : ReparseApplyResponse> {
    return requestJson(`/api/books/${encodeURIComponent(bookId)}/reparse`, {
      method: 'POST',
      body: JSON.stringify(req),
    });
  },

  getEpubManifest(bookId: string): Promise<EpubManifestResponse> {
    return requestJson(`/api/books/${encodeURIComponent(bookId)}/epub/manifest`);
  },

  getProgress(bookId: string): Promise<{ progress: ReadingProgress | null }> {
    return requestJson(`/api/books/${encodeURIComponent(bookId)}/progress`, {
      cache: 'no-store',
    });
  },

  async updateProgress(
    bookId: string,
    payload: UpdateProgressPayload,
    opts?: { keepalive?: boolean },
  ): Promise<UpdateProgressResponse> {
    const res = await fetch(`/api/books/${encodeURIComponent(bookId)}/progress`, {
      method: 'PUT',
      credentials: 'same-origin',
      keepalive: opts?.keepalive ?? false,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    if (res.status === 401) {
      unauthorizedListener?.();
      throw new ApiError('未登录', 401);
    }

    const data = (await res.json()) as UpdateProgressResponse | { error?: string };
    if (res.status === 200 || res.status === 409) {
      return data as UpdateProgressResponse;
    }

    throw new ApiError(
      ('error' in data && data.error) || `进度同步失败 (${res.status})`,
      res.status,
      data,
    );
  },

  getProgressHistory(bookId: string): Promise<{ history: ProgressHistoryItem[] }> {
    return requestJson(`/api/books/${encodeURIComponent(bookId)}/progress/history`, {
      cache: 'no-store',
    });
  },

  getSettings(): Promise<{ settings: AllUserSettings }> {
    return requestJson('/api/settings', { cache: 'no-store' });
  },

  saveSetting(
    key: 'theme' | 'typography_mobile' | 'typography_desktop',
    value: unknown,
  ): Promise<{ settings: AllUserSettings }> {
    return requestJson(`/api/settings/${key}`, {
      method: 'PUT',
      body: JSON.stringify({ value }),
    });
  },
};
