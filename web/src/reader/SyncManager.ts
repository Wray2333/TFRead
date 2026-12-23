import type {
  BookFormat,
  ProgressHistoryReason,
  ReadingProgress,
  UpdateProgressPayload,
} from '../../../shared/types';
import { api } from '../api/client';
import { detectDeviceType, getDeviceId } from '../utils/device';
import {
  clearLocalDirtyFlag,
  loadLocalProgress,
  saveLocalProgress,
  type LocalProgressRecord,
} from './cache';

export interface PositionSnapshot {
  locatorType: BookFormat;
  chapterIndex: number;
  chapterTitle: string;
  charOffset: number;
  globalCharOffset: number;
  cfi: string | null;
  percentage: number;
  excerpt: string;
}

export type SyncStatusState = 'idle' | 'syncing' | 'synced' | 'offline' | 'conflict';

export interface SyncManagerCallbacks {
  onStatusChange?: (status: SyncStatusState) => void;
  onRemoteSync?: (serverProgress: ReadingProgress, discardedLocal?: PositionSnapshot | null) => void;
  onVersionUpdated?: (progress: ReadingProgress) => void;
}

const SAVE_THROTTLE_MS = 4000;
const MILESTONE_MIN_INTERVAL_MS = 10 * 60 * 1000;
const MILESTONE_MIN_CHAR_DELTA = 2000;

/**
 * Reading progress sync state machine:
 * 1. User-interaction gate: NEVER uploads unless markUserPosition() was called by a genuine user action.
 * 2. Optimistic locking: every PUT sends baseVersion; server rejects stale writes with 409 Conflict,
 *    and client adopts serverProgress rather than overwriting it.
 * 3. Offline durability: every genuine user movement writes synchronously to localStorage first
 *    and replays automatically when network returns.
 */
export class SyncManager {
  private serverVersion = 0;
  private dirty = false;
  private latestPosition: PositionSnapshot | null = null;
  private pendingPreJump: (PositionSnapshot & { reason?: ProgressHistoryReason }) | null = null;
  private throttleTimer: number | null = null;
  private inFlight = false;
  private needsFollowUpFlush = false;
  private lastMilestoneAt = Date.now();
  private lastMilestoneChars = 0;
  private disposed = false;

  constructor(
    private readonly bookId: string,
    private readonly format: BookFormat,
    private readonly callbacks: SyncManagerCallbacks,
  ) {}

  getServerVersion(): number {
    return this.serverVersion;
  }

  getCurrentPosition(): PositionSnapshot | null {
    return this.latestPosition;
  }

  hasDirtyChanges(): boolean {
    return this.dirty;
  }

  /** Set current known position WITHOUT marking dirty (e.g., on book open or programmatic sync) */
  hydratePosition(pos: PositionSnapshot | null, version: number): void {
    this.serverVersion = version;
    this.latestPosition = pos;
    this.lastMilestoneChars = pos?.globalCharOffset ?? 0;
  }

  /**
   * Pull server progress on open or tab resume.
   * If local storage has unsynced offline reading, attempts to flush it under optimistic locking first.
   */
  async pullAndReconcile(isResume = false): Promise<{
    target: PositionSnapshot | null;
    version: number;
    didJumpFromRemote: boolean;
    discardedOffline: PositionSnapshot | null;
  }> {
    const localRecord = loadLocalProgress(this.bookId);

    // 1. If we have unsynced local changes (e.g., read offline), try flushing with original baseVersion first
    if (localRecord?.dirty && !this.inFlight) {
      this.serverVersion = localRecord.baseVersion;
      this.latestPosition = recordToSnapshot(localRecord);
      this.pendingPreJump = localRecord.pendingPreJump ?? null;
      this.dirty = true;

      const flushResult = await this.flushNow();
      if (flushResult.outcome === 'conflict' && flushResult.serverProgress) {
        return {
          target: progressToSnapshot(flushResult.serverProgress),
          version: flushResult.serverProgress.version,
          didJumpFromRemote: true,
          discardedOffline: flushResult.discardedLocal ?? null,
        };
      }
      if (flushResult.outcome === 'ok' && flushResult.progress) {
        return {
          target: progressToSnapshot(flushResult.progress),
          version: flushResult.progress.version,
          didJumpFromRemote: false,
          discardedOffline: null,
        };
      }
      if (flushResult.outcome === 'offline') {
        return {
          target: recordToSnapshot(localRecord),
          version: localRecord.baseVersion,
          didJumpFromRemote: false,
          discardedOffline: null,
        };
      }
    }

    // 2. Otherwise fetch authoritative progress from server
    try {
      const { progress: serverProgress } = await api.getProgress(this.bookId);
      if (this.disposed) {
        return { target: null, version: this.serverVersion, didJumpFromRemote: false, discardedOffline: null };
      }

      if (!serverProgress) {
        this.serverVersion = 0;
        this.callbacks.onStatusChange?.('synced');
        return {
          target: localRecord ? recordToSnapshot(localRecord) : null,
          version: 0,
          didJumpFromRemote: false,
          discardedOffline: null,
        };
      }

      const isNewerThanLocal = serverProgress.version > this.serverVersion;
      const shouldJump = !isResume || isNewerThanLocal;

      this.serverVersion = serverProgress.version;
      this.latestPosition = progressToSnapshot(serverProgress);
      this.dirty = false;
      clearLocalDirtyFlag(this.bookId, serverProgress);
      this.callbacks.onVersionUpdated?.(serverProgress);
      this.callbacks.onStatusChange?.('synced');

      if (isResume && isNewerThanLocal) {
        this.callbacks.onRemoteSync?.(serverProgress, null);
      }

      return {
        target: shouldJump ? progressToSnapshot(serverProgress) : null,
        version: serverProgress.version,
        didJumpFromRemote: isResume && isNewerThanLocal,
        discardedOffline: null,
      };
    } catch {
      // Offline fallback: use cached local progress without marking dirty
      this.callbacks.onStatusChange?.('offline');
      if (localRecord) {
        this.serverVersion = localRecord.baseVersion;
        this.latestPosition = recordToSnapshot(localRecord);
        return {
          target: recordToSnapshot(localRecord),
          version: localRecord.baseVersion,
          didJumpFromRemote: false,
          discardedOffline: null,
        };
      }
      return { target: null, version: this.serverVersion, didJumpFromRemote: false, discardedOffline: null };
    }
  }

  /**
   * Called ONLY when the user genuinely scrolled, flipped a page, switched chapter, or jumped.
   */
  markUserPosition(
    pos: PositionSnapshot,
    opts?: {
      immediate?: boolean;
      preJumpSnapshot?: PositionSnapshot & { reason?: ProgressHistoryReason };
    },
  ): void {
    if (this.disposed) return;

    this.latestPosition = pos;
    this.dirty = true;
    if (opts?.preJumpSnapshot) {
      this.pendingPreJump = opts.preJumpSnapshot;
    }

    // Persist synchronously to localStorage immediately for crash/offline safety
    saveLocalProgress({
      bookId: this.bookId,
      baseVersion: this.serverVersion,
      dirty: true,
      ...pos,
      updatedAt: Date.now(),
      pendingPreJump: this.pendingPreJump ?? undefined,
    });

    if (opts?.immediate) {
      this.clearTimer();
      void this.flushNow();
      return;
    }

    if (this.throttleTimer === null) {
      this.throttleTimer = window.setTimeout(() => {
        this.throttleTimer = null;
        void this.flushNow();
      }, SAVE_THROTTLE_MS);
    }
  }

  /**
   * Explicitly commit a user-chosen position (e.g., restoring history or offline draft)
   * using the latest known serverVersion so it legitimately advances the version.
   */
  async commitExplicitJump(
    target: PositionSnapshot,
    preJumpReason: ProgressHistoryReason = 'jump',
  ): Promise<void> {
    const prev = this.latestPosition;
    this.markUserPosition(target, {
      immediate: true,
      preJumpSnapshot: prev ? { ...prev, reason: preJumpReason } : undefined,
    });
  }

  async flushNow(opts?: { keepalive?: boolean }): Promise<{
    outcome: 'noop' | 'ok' | 'conflict' | 'offline';
    progress?: ReadingProgress;
    serverProgress?: ReadingProgress;
    discardedLocal?: PositionSnapshot;
  }> {
    if (!this.dirty || !this.latestPosition) {
      return { outcome: 'noop' };
    }

    if (this.inFlight) {
      this.needsFollowUpFlush = true;
      return { outcome: 'noop' };
    }

    const snapshotToSend = { ...this.latestPosition };
    const preJumpToSend = this.pendingPreJump ? { ...this.pendingPreJump } : undefined;
    const baseVersionToSend = this.serverVersion;

    const now = Date.now();
    const charDelta = Math.abs(snapshotToSend.globalCharOffset - this.lastMilestoneChars);
    const shouldRecordMilestone =
      now - this.lastMilestoneAt >= MILESTONE_MIN_INTERVAL_MS ||
      (this.format === 'txt' && charDelta >= MILESTONE_MIN_CHAR_DELTA);

    const payload: UpdateProgressPayload = {
      baseVersion: baseVersionToSend,
      locatorType: this.format,
      chapterIndex: snapshotToSend.chapterIndex,
      chapterTitle: snapshotToSend.chapterTitle,
      charOffset: snapshotToSend.charOffset,
      globalCharOffset: snapshotToSend.globalCharOffset,
      cfi: snapshotToSend.cfi,
      percentage: snapshotToSend.percentage,
      excerpt: snapshotToSend.excerpt,
      deviceId: getDeviceId(),
      deviceType: detectDeviceType(),
      recordHistory: shouldRecordMilestone,
      historyReason: shouldRecordMilestone ? 'milestone' : undefined,
      preJumpSnapshot: preJumpToSend,
    };

    this.inFlight = true;
    this.needsFollowUpFlush = false;
    this.callbacks.onStatusChange?.('syncing');

    try {
      const res = await api.updateProgress(this.bookId, payload, { keepalive: opts?.keepalive });
      this.inFlight = false;

      if (res.status === 'ok') {
        this.serverVersion = res.progress.version;
        this.pendingPreJump = null;
        if (shouldRecordMilestone) {
          this.lastMilestoneAt = now;
          this.lastMilestoneChars = snapshotToSend.globalCharOffset;
        }

        // Only clear dirty if user didn't move further while request was in flight
        const movedDuringFlight =
          this.needsFollowUpFlush ||
          (this.latestPosition && !sameSnapshot(this.latestPosition, snapshotToSend));

        if (!movedDuringFlight) {
          this.dirty = false;
          clearLocalDirtyFlag(this.bookId, res.progress);
          this.callbacks.onStatusChange?.('synced');
        } else {
          // Update stored baseVersion so follow-up flush uses the new version
          if (this.latestPosition) {
            saveLocalProgress({
              bookId: this.bookId,
              baseVersion: this.serverVersion,
              dirty: true,
              ...this.latestPosition,
              updatedAt: Date.now(),
            });
          }
          void this.flushNow();
        }

        this.callbacks.onVersionUpdated?.(res.progress);
        return { outcome: 'ok', progress: res.progress };
      }

      // 409 Conflict: server has newer progress -> NEVER overwrite! Adopt serverProgress.
      this.serverVersion = res.serverProgress.version;
      this.dirty = false;
      this.pendingPreJump = null;
      this.latestPosition = progressToSnapshot(res.serverProgress);
      clearLocalDirtyFlag(this.bookId, res.serverProgress);
      this.callbacks.onStatusChange?.('conflict');
      this.callbacks.onVersionUpdated?.(res.serverProgress);
      this.callbacks.onRemoteSync?.(res.serverProgress, snapshotToSend);

      return {
        outcome: 'conflict',
        serverProgress: res.serverProgress,
        discardedLocal: snapshotToSend,
      };
    } catch {
      this.inFlight = false;
      this.callbacks.onStatusChange?.('offline');
      // Keep dirty=true in localStorage so reconnect will replay with same baseVersion
      return { outcome: 'offline' };
    }
  }

  handleBackground(): void {
    this.clearTimer();
    if (this.dirty) {
      void this.flushNow({ keepalive: true });
    }
  }

  dispose(): void {
    this.disposed = true;
    this.clearTimer();
    if (this.dirty) {
      void this.flushNow({ keepalive: true });
    }
  }

  private clearTimer(): void {
    if (this.throttleTimer !== null) {
      window.clearTimeout(this.throttleTimer);
      this.throttleTimer = null;
    }
  }
}

export function progressToSnapshot(p: ReadingProgress): PositionSnapshot {
  return {
    locatorType: p.locatorType,
    chapterIndex: p.chapterIndex,
    chapterTitle: p.chapterTitle,
    charOffset: p.charOffset,
    globalCharOffset: p.globalCharOffset,
    cfi: p.cfi,
    percentage: p.percentage,
    excerpt: p.excerpt,
  };
}

function recordToSnapshot(r: LocalProgressRecord): PositionSnapshot {
  return {
    locatorType: r.locatorType,
    chapterIndex: r.chapterIndex,
    chapterTitle: r.chapterTitle,
    charOffset: r.charOffset,
    globalCharOffset: r.globalCharOffset,
    cfi: r.cfi,
    percentage: r.percentage,
    excerpt: r.excerpt,
  };
}

function sameSnapshot(a: PositionSnapshot, b: PositionSnapshot): boolean {
  if (a.locatorType === 'epub') {
    return a.cfi === b.cfi && a.chapterIndex === b.chapterIndex;
  }
  return a.chapterIndex === b.chapterIndex && a.charOffset === b.charOffset;
}
