// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { migrateLegacyHistory } from '../legacyHistoryMigration';
import { loadSessionLedger, writeSessions } from '../idbSessionStore';
import { LEGACY_LEDGER_STORAGE_KEY, LEGACY_STATS_STORAGE_KEY } from '../sessionLedger';
import { deleteSessionDatabase, readRawStore, sessionEntry } from './sessionDbTestUtils';

const legacyStats = { todayMinutes: 17, todayBreaths: 44, currentStreak: 8, lastPracticeDate: '2026-07-29' };

describe('migrateLegacyHistory', () => {
  beforeEach(async () => {
    localStorage.clear();
    await deleteSessionDatabase();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('does nothing when no legacy keys exist', async () => {
    expect(await migrateLegacyHistory()).toBe('none');
    expect(await readRawStore('sessions')).toHaveLength(0);
  });

  it('moves the old daily counters into the stored baseline and removes the key', async () => {
    localStorage.setItem(LEGACY_STATS_STORAGE_KEY, JSON.stringify(legacyStats));

    expect(await migrateLegacyHistory()).toBe('migrated');

    expect((await loadSessionLedger()).legacyBaseline).toEqual(legacyStats);
    expect(localStorage.getItem(LEGACY_STATS_STORAGE_KEY)).toBeNull();
  });

  it('moves a legacy ledger blob row by row, then frees the localStorage key', async () => {
    const rows = [sessionEntry('2026-07-28T10:00:00.000Z'), sessionEntry('2026-07-29T10:00:00.000Z', { breaths: 30 })];
    localStorage.setItem(LEGACY_LEDGER_STORAGE_KEY, JSON.stringify({ version: 1, sessions: rows, legacyBaseline: legacyStats }));

    expect(await migrateLegacyHistory()).toBe('migrated');

    const ledger = await loadSessionLedger();
    expect(ledger.sessions.map((row) => row.endedAt)).toEqual(['2026-07-29T10:00:00.000Z', '2026-07-28T10:00:00.000Z']);
    expect(ledger.sessions[0].breaths).toBe(30);
    expect(ledger.legacyBaseline).toEqual(legacyStats);
    expect(localStorage.getItem(LEGACY_LEDGER_STORAGE_KEY)).toBeNull();
  });

  it('is one-time: a second run finds nothing to do', async () => {
    localStorage.setItem(LEGACY_STATS_STORAGE_KEY, JSON.stringify(legacyStats));
    await migrateLegacyHistory();
    expect(await migrateLegacyHistory()).toBe('none');
  });

  it('never overwrites history IndexedDB already has', async () => {
    const existingBaseline = { todayMinutes: 1, todayBreaths: 2, currentStreak: 3, lastPracticeDate: '2026-07-28' };
    await writeSessions([sessionEntry('2026-07-29T10:00:00.000Z', { breaths: 99 })], { legacyBaseline: existingBaseline });
    localStorage.setItem(
      LEGACY_LEDGER_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        sessions: [sessionEntry('2026-07-29T10:00:00.000Z', { breaths: 1 }), sessionEntry('2026-07-27T10:00:00.000Z')],
        legacyBaseline: legacyStats,
      }),
    );

    await migrateLegacyHistory();

    const ledger = await loadSessionLedger();
    expect(ledger.sessions).toHaveLength(2);
    expect(ledger.sessions.find((row) => row.endedAt === '2026-07-29T10:00:00.000Z')?.breaths).toBe(99);
    expect(ledger.legacyBaseline).toEqual(existingBaseline);
  });

  it('discards unreadable payloads immediately, since there is nothing to keep', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    localStorage.setItem(LEGACY_LEDGER_STORAGE_KEY, '{not json');
    localStorage.setItem(LEGACY_STATS_STORAGE_KEY, JSON.stringify({ todayMinutes: 'a lot' }));

    expect(await migrateLegacyHistory()).toBe('discarded');

    expect(localStorage.getItem(LEGACY_LEDGER_STORAGE_KEY)).toBeNull();
    expect(localStorage.getItem(LEGACY_STATS_STORAGE_KEY)).toBeNull();
    expect(await readRawStore('sessions')).toHaveLength(0);
  });

  it('keeps the legacy keys when the IndexedDB write fails, so the next visit can retry', async () => {
    localStorage.setItem(LEGACY_STATS_STORAGE_KEY, JSON.stringify(legacyStats));
    vi.stubGlobal('indexedDB', undefined);

    await expect(migrateLegacyHistory()).rejects.toThrow(/not available/);

    expect(localStorage.getItem(LEGACY_STATS_STORAGE_KEY)).not.toBeNull();
  });
});
