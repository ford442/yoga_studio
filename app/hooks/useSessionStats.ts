import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  aggregateSessionStats,
  appendSession,
  createEmptyLedger,
  getRollingDailyTrends,
  getTechniqueTotals,
  mergeLedgers,
  parseLedgerJson,
  type LegacyStatsBaseline,
  type MergeResult,
  type SessionLedgerEnvelope,
  type SessionLogEntry,
} from '../lib/sessionLedger';
import { isSessionStoreAvailable, loadSessionLedger, writeSessions } from '../lib/idbSessionStore';
import { migrateLegacyHistory } from '../lib/legacyHistoryMigration';

export const STORAGE_UNAVAILABLE_MESSAGE =
  'This browser is not allowing practice history to be saved, so your stats will only last until you close the page.';

// Duck-typed: a DOMException from another realm is not `instanceof Error`.
const describeError = (error: unknown): string => {
  const { message, name } = (typeof error === 'object' && error !== null ? error : {}) as {
    message?: unknown;
    name?: unknown;
  };
  if (typeof message === 'string' && message) return message;
  if (typeof name === 'string' && name) return name;
  return 'unknown error';
};

/**
 * Practice history: an in-memory ledger that mirrors an IndexedDB log.
 *
 * - The ledger starts empty and `hasLoadedStats` flips once IndexedDB has been
 *   read, so UI can hold back numbers instead of flashing zeros.
 * - `recordSession` / `importLedgerJson` update memory immediately, then write
 *   to IndexedDB through a serial queue (hydration is the first item on it, so
 *   nothing can write before the stored history has loaded).
 * - Nothing here throws into React. Storage failures are logged and surface as
 *   `lastWriteError`; the session still counts in memory for this visit.
 * - If a write hits the browser quota the store drops the oldest sessions until
 *   it fits (see `writeSessions`); memory is pruned to match.
 */
export const useSessionStats = () => {
  const [ledger, setLedger] = useState<SessionLedgerEnvelope>(createEmptyLedger);
  const [hasLoadedStats, setHasLoadedStats] = useState(false);
  const [lastWriteError, setLastWriteError] = useState<string | null>(null);
  // Mirrors `ledger` so async work reads the latest value, not a stale closure.
  const ledgerRef = useRef(ledger);
  // Always-resolving tail of the work queue; every storage task chains on it.
  const queueRef = useRef<Promise<unknown>>(Promise.resolve());

  const enqueue = useCallback(<T,>(task: () => Promise<T>): Promise<T> => {
    const run = queueRef.current.then(task);
    queueRef.current = run.catch(() => undefined);
    return run;
  }, []);

  const commitLedger = useCallback((next: SessionLedgerEnvelope) => {
    ledgerRef.current = next;
    setLedger(next);
  }, []);

  /** Writes to IndexedDB and reconciles memory/UI with the outcome. Never rejects. */
  const persist = useCallback(async (entries: SessionLogEntry[], legacyBaseline?: LegacyStatsBaseline) => {
    try {
      const { evictedForQuota } = await writeSessions(entries, legacyBaseline ? { legacyBaseline } : {});
      if (evictedForQuota.length === 0) {
        setLastWriteError(null);
        return;
      }
      const gone = new Set(evictedForQuota);
      const current = ledgerRef.current;
      commitLedger({ ...current, sessions: current.sessions.filter((entry) => !gone.has(entry.endedAt)) });
      setLastWriteError(
        `Device storage was full, so the ${evictedForQuota.length} oldest session${evictedForQuota.length === 1 ? ' was' : 's were'} removed from your history to make room.`,
      );
    } catch (error) {
      console.warn('Unable to persist session history to IndexedDB.', error);
      setLastWriteError(`Your practice history could not be saved on this device (${describeError(error)}).`);
    }
  }, [commitLedger]);

  useEffect(() => {
    void enqueue(async () => {
      if (!isSessionStoreAvailable()) {
        console.warn('IndexedDB is unavailable; practice history will not persist.');
        setLastWriteError(STORAGE_UNAVAILABLE_MESSAGE);
        setHasLoadedStats(true);
        return;
      }
      try {
        // One-time: fold any pre-IndexedDB localStorage history in, then free the keys.
        await migrateLegacyHistory();
      } catch (error) {
        console.warn('Legacy session history migration failed; it will be retried next visit.', error);
      }
      try {
        const stored = await loadSessionLedger();
        // Whatever was recorded while loading is already queued to persist.
        commitLedger(mergeLedgers(stored, ledgerRef.current).envelope);
      } catch (error) {
        console.warn('Unable to load session history from IndexedDB.', error);
      } finally {
        setHasLoadedStats(true);
      }
    });
  }, [enqueue, commitLedger]);

  const recordSession = useCallback((entry: SessionLogEntry) => {
    const next = appendSession(ledgerRef.current, entry);
    // Same reference back = invalid, duplicate, or older than the whole 500-row window.
    const stored = next === ledgerRef.current ? undefined : next.sessions.find((row) => row.endedAt === entry.endedAt);
    if (!stored) return;
    commitLedger(next);
    void enqueue(() => persist([stored]));
  }, [commitLedger, enqueue, persist]);

  /**
   * Validates, merges into history and persists. Rejects (changing nothing) on
   * a malformed file; resolves once the merge has been written.
   */
  const importLedgerJson = useCallback(async (json: string): Promise<MergeResult> => {
    const imported = parseLedgerJson(json);
    return enqueue(async () => {
      const before = ledgerRef.current;
      const result = mergeLedgers(before, imported);
      commitLedger(result.envelope);
      const known = new Set(before.sessions.map((entry) => entry.endedAt));
      await persist(
        result.envelope.sessions.filter((entry) => !known.has(entry.endedAt)),
        result.baseline === 'adopted' ? result.envelope.legacyBaseline : undefined,
      );
      return result;
    });
  }, [commitLedger, enqueue, persist]);

  /** Reads history back out of IndexedDB (plus anything not yet written) as a JSON backup. */
  const exportLedgerJson = useCallback((): Promise<string> => enqueue(async () => {
    let envelope = ledgerRef.current;
    if (isSessionStoreAvailable()) {
      try {
        envelope = mergeLedgers(await loadSessionLedger(), envelope).envelope;
      } catch (error) {
        console.warn('Unable to read session history from IndexedDB for export; using memory.', error);
      }
    }
    return JSON.stringify(envelope, null, 2);
  }), [enqueue]);

  const stats = useMemo(() => aggregateSessionStats(ledger), [ledger]);
  const trends = useMemo(() => getRollingDailyTrends(ledger), [ledger]);
  const techniqueTotals = useMemo(() => getTechniqueTotals(ledger), [ledger]);

  return {
    stats,
    ledger,
    trends,
    techniqueTotals,
    hasLoadedStats,
    lastWriteError,
    recordSession,
    exportLedgerJson,
    importLedgerJson,
  };
};
