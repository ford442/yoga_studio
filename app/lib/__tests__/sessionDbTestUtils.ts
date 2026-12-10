import { SESSION_DB_NAME, loadSessionLedger } from '../idbSessionStore';
import type { SessionLogEntry } from '../sessionLedger';

/**
 * Wipes the fake database between tests. The store's `versionchange` handler
 * closes its cached connection, so this resolves without a `blocked` stall and
 * the next call reopens a fresh database.
 */
export const deleteSessionDatabase = (): Promise<void> =>
  new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(SESSION_DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });

export const sessionEntry = (endedAt = '2026-07-29T10:00:00.000Z', overrides: Partial<SessionLogEntry> = {}): SessionLogEntry => ({
  endedAt,
  durationSec: 300,
  breaths: 12,
  modeId: 'ujjayi',
  techniqueId: 'ujjayi',
  programId: 'calm-week',
  settings: { inhale: 4, hold1: 2, exhale: 6, hold2: 2 },
  ...overrides,
});

/** `count` sessions, one per day, newest first: day 1 is 2026-07-29, day 2 is 2026-07-28, ... */
export const dailySessions = (count: number): SessionLogEntry[] =>
  Array.from({ length: count }, (_, index) =>
    sessionEntry(new Date(Date.UTC(2026, 6, 29) - index * 86_400_000 + 10 * 3_600_000).toISOString()),
  );

/**
 * Opens a second, raw connection. The module under test runs first so the
 * database exists with its real schema (a bare `open()` would auto-create an
 * empty one), and every failure rejects rather than leaving the test hanging.
 */
const withRawDatabase = async <T>(work: (db: IDBDatabase, done: (value: T) => void, fail: (error: unknown) => void) => void): Promise<T> => {
  await loadSessionLedger();
  return new Promise<T>((resolve, reject) => {
    const open = indexedDB.open(SESSION_DB_NAME);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const done = (value: T) => {
        db.close();
        resolve(value);
      };
      const fail = (error: unknown) => {
        db.close();
        reject(error);
      };
      try {
        work(db, done, fail);
      } catch (error) {
        fail(error);
      }
    };
  });
};

/** Reads a store straight through the raw IndexedDB API, bypassing the module under test. */
export const readRawStore = <T = unknown>(storeName: 'sessions' | 'meta'): Promise<T[]> =>
  withRawDatabase<T[]>((db, done, fail) => {
    const request = db.transaction(storeName, 'readonly').objectStore(storeName).getAll();
    request.onsuccess = () => done(request.result as T[]);
    request.onerror = () => fail(request.error);
  });

/** Writes a record straight into a store, for planting corrupt rows. */
export const writeRawRecord = (storeName: 'sessions' | 'meta', record: unknown): Promise<void> =>
  withRawDatabase<void>((db, done, fail) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).put(record);
    tx.oncomplete = () => done();
    tx.onerror = () => fail(tx.error);
  });
