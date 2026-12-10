/**
 * IndexedDB backing store for the practice-history ledger.
 *
 * History is an append-only log, which is exactly what localStorage is bad at:
 * one 500-entry JSON string had to be re-serialised and re-written on every
 * session, counted against the same ~5-10 MB origin quota as every other
 * preference, and a full quota made unrelated `setItem` calls throw (the Edge
 * crash behind #91/#92). Here each session is its own record keyed by
 * `endedAt`, so a write touches one row and the log can never starve the small
 * localStorage prefs.
 *
 * Layout (database `sacred-breath-history`, version 1):
 *   sessions  keyPath `endedAt`  one record per `SessionLogEntry`
 *   meta      keyPath `key`      singleton `{ key: 'ledger', version, legacyBaseline? }`
 *
 * Every function here rejects on failure. The one place that turns rejections
 * into UI state is `useSessionStats`, so nothing in this file can throw into a
 * React render or effect on its own.
 */
import {
  SESSION_LEDGER_LIMIT,
  SESSION_LEDGER_VERSION,
  compareSessionsNewestFirst,
  createEmptyLedger,
  parseLegacyBaseline,
  parseSessionEntry,
  sortAndCap,
  type LegacyStatsBaseline,
  type SessionLedgerEnvelope,
  type SessionLogEntry,
} from './sessionLedger';
import { isQuotaExceededError } from './safeStorage';

export const SESSION_DB_NAME = 'sacred-breath-history';
export const SESSION_DB_VERSION = 1;
const SESSIONS_STORE = 'sessions';
const META_STORE = 'meta';
const META_KEY = 'ledger';

interface MetaRecord {
  key: typeof META_KEY;
  version: typeof SESSION_LEDGER_VERSION;
  legacyBaseline?: LegacyStatsBaseline;
}

export interface SessionWriteResult {
  /**
   * `endedAt` of rows deleted *because a write hit the storage quota*. The
   * caller must drop these from memory too. Rows pruned by the 500-session cap
   * are not listed: the in-memory ledger already applies the same cap.
   */
  evictedForQuota: string[];
}

export interface SessionWriteOptions {
  /** Replaces the stored legacy baseline. Omit to leave it untouched. */
  legacyBaseline?: LegacyStatsBaseline;
}

export const isSessionStoreAvailable = (): boolean =>
  typeof indexedDB !== 'undefined' && indexedDB !== null;

// --- connection -------------------------------------------------------------

let dbPromise: Promise<IDBDatabase> | null = null;

/** `onLost` runs when the connection goes away so the next call reopens it. */
const openDatabase = (onLost: () => void): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(SESSION_DB_NAME, SESSION_DB_VERSION);
    } catch (error) {
      reject(error);
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(SESSIONS_STORE)) {
        db.createObjectStore(SESSIONS_STORE, { keyPath: 'endedAt' });
      }
      if (!db.objectStoreNames.contains(META_STORE)) {
        db.createObjectStore(META_STORE, { keyPath: 'key' });
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      // Another tab is upgrading/deleting the database: let go so it can.
      db.onversionchange = () => {
        db.close();
        onLost();
      };
      db.onclose = onLost; // The browser dropped the connection (e.g. storage cleared).
      resolve(db);
    };
    request.onerror = () => reject(request.error ?? new Error('Unable to open session history database.'));
  });

const getDatabase = (): Promise<IDBDatabase> => {
  if (!isSessionStoreAvailable()) return Promise.reject(new Error('IndexedDB is not available.'));
  if (!dbPromise) {
    const forget = () => {
      if (dbPromise === opening) dbPromise = null;
    };
    const opening = openDatabase(forget);
    dbPromise = opening;
    // A failed open must not be cached, or one transient error would disable
    // history for the rest of the visit.
    opening.catch(forget);
  }
  return dbPromise;
};

// --- helpers ----------------------------------------------------------------

const requestFailure = (tx: IDBTransaction): unknown =>
  tx.error ?? new DOMException('The session history transaction was aborted.', 'AbortError');

/** Row keys ordered newest instant first (not by string: offsets can differ). */
const keysNewestFirst = (keys: IDBValidKey[]): string[] =>
  (keys as string[])
    .map((endedAt) => ({ endedAt }))
    .sort(compareSessionsNewestFirst)
    .map((row) => row.endedAt);

/** Everything older than the `limit` newest rows. */
const keysBeyondLimit = (keys: IDBValidKey[], limit: number): string[] => keysNewestFirst(keys).slice(limit);

/** The `count` oldest rows, oldest first. */
const oldestKeys = (keys: IDBValidKey[], count: number): string[] =>
  keysNewestFirst(keys).reverse().slice(0, count);

// --- reads ------------------------------------------------------------------

/**
 * Reads the whole ledger. A row that fails validation is skipped (and logged)
 * instead of poisoning the load: one bad record must not hide the other 499.
 */
export const loadSessionLedger = async (): Promise<SessionLedgerEnvelope> => {
  const db = await getDatabase();
  const { rows, meta } = await new Promise<{ rows: unknown[]; meta: unknown }>((resolve, reject) => {
    const tx = db.transaction([SESSIONS_STORE, META_STORE], 'readonly');
    let rows: unknown[] = [];
    let meta: unknown;
    tx.oncomplete = () => resolve({ rows, meta });
    tx.onabort = () => reject(requestFailure(tx));
    const rowsRequest = tx.objectStore(SESSIONS_STORE).getAll();
    rowsRequest.onsuccess = () => {
      rows = rowsRequest.result as unknown[];
    };
    const metaRequest = tx.objectStore(META_STORE).get(META_KEY);
    metaRequest.onsuccess = () => {
      meta = metaRequest.result;
    };
  });

  const sessions: SessionLogEntry[] = [];
  let skipped = 0;
  for (const row of rows) {
    const parsed = parseSessionEntry(row);
    if (parsed) sessions.push(parsed);
    else skipped += 1;
  }
  if (skipped > 0) console.warn(`Skipped ${skipped} unreadable session history record(s).`);

  const baseline = (meta as Partial<MetaRecord> | undefined)?.legacyBaseline;
  const legacyBaseline = baseline === undefined ? null : parseLegacyBaseline(baseline);
  return sortAndCap({
    ...createEmptyLedger(),
    sessions,
    ...(legacyBaseline ? { legacyBaseline } : {}),
  });
};

// --- writes -----------------------------------------------------------------

/**
 * One atomic transaction: put the rows, optionally replace the baseline, then
 * prune everything past the 500-session cap. Resolves with the keys the cap
 * pruned; rejects (leaving the store untouched) on any failure.
 */
const writeOnce = async (
  entries: SessionLogEntry[],
  options: SessionWriteOptions,
): Promise<string[]> => {
  const db = await getDatabase();
  return new Promise<string[]>((resolve, reject) => {
    let tx: IDBTransaction;
    try {
      tx = db.transaction([SESSIONS_STORE, META_STORE], 'readwrite');
    } catch (error) {
      reject(error);
      return;
    }
    const pruned: string[] = [];
    tx.oncomplete = () => resolve(pruned);
    tx.onabort = () => reject(requestFailure(tx));
    try {
      const sessions = tx.objectStore(SESSIONS_STORE);
      for (const entry of entries) sessions.put(entry);
      if (options.legacyBaseline) {
        const record: MetaRecord = {
          key: META_KEY,
          version: SESSION_LEDGER_VERSION,
          legacyBaseline: options.legacyBaseline,
        };
        tx.objectStore(META_STORE).put(record);
      }
      const keysRequest = sessions.getAllKeys();
      keysRequest.onsuccess = () => {
        for (const key of keysBeyondLimit(keysRequest.result, SESSION_LEDGER_LIMIT)) {
          sessions.delete(key);
          pruned.push(key);
        }
      };
    } catch (error) {
      // A synchronous throw (DataCloneError, a quota error some engines raise
      // from put()) leaves earlier requests queued: abort so none of them land.
      try {
        tx.abort();
      } catch {
        // Already finished/aborted.
      }
      reject(error);
    }
  });
};

/** Deletes the `count` oldest rows in their own transaction; returns their keys. */
const evictOldest = async (count: number): Promise<string[]> => {
  const db = await getDatabase();
  return new Promise<string[]>((resolve, reject) => {
    const evicted: string[] = [];
    const tx = db.transaction(SESSIONS_STORE, 'readwrite');
    tx.oncomplete = () => resolve(evicted);
    tx.onabort = () => reject(requestFailure(tx));
    const store = tx.objectStore(SESSIONS_STORE);
    const keysRequest = store.getAllKeys();
    keysRequest.onsuccess = () => {
      for (const key of oldestKeys(keysRequest.result, count)) {
        store.delete(key);
        evicted.push(key);
      }
    };
  });
};

/**
 * Appends/merges `entries`. If the browser reports the origin out of storage
 * (`QuotaExceededError`), drops the oldest sessions — 1, 2, 4, ... rows per
 * attempt, so even a pathological store converges in a handful of
 * transactions — and retries until the write fits. Throws only when the error
 * is not a quota error, or there is nothing left to drop.
 */
export const writeSessions = async (
  entries: SessionLogEntry[],
  options: SessionWriteOptions = {},
): Promise<SessionWriteResult> => {
  if (entries.length === 0 && !options.legacyBaseline) return { evictedForQuota: [] };
  const evictedForQuota: string[] = [];
  for (let batch = 1; ; batch *= 2) {
    try {
      await writeOnce(entries, options);
      return { evictedForQuota };
    } catch (error) {
      if (!isQuotaExceededError(error)) throw error;
      const evicted = await evictOldest(batch);
      if (evicted.length === 0) throw error;
      evictedForQuota.push(...evicted);
    }
  }
};
