import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  isSessionStoreAvailable,
  loadSessionLedger,
  writeSessions,
} from '../idbSessionStore';
import { SESSION_LEDGER_LIMIT, type SessionLogEntry } from '../sessionLedger';
import {
  dailySessions,
  deleteSessionDatabase,
  readRawStore,
  sessionEntry,
  writeRawRecord,
} from './sessionDbTestUtils';

const quotaError = () => new DOMException('The quota has been exceeded.', 'QuotaExceededError');

describe('idbSessionStore', () => {
  beforeEach(async () => {
    await deleteSessionDatabase();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('is available when IndexedDB exists and unavailable otherwise', () => {
    expect(isSessionStoreAvailable()).toBe(true);
    vi.stubGlobal('indexedDB', undefined);
    expect(isSessionStoreAvailable()).toBe(false);
    vi.unstubAllGlobals();
  });

  it('loads an empty ledger from a fresh database', async () => {
    expect(await loadSessionLedger()).toEqual({ version: 1, sessions: [] });
  });

  it('stores one record per session, keyed by endedAt, and reads them back newest first', async () => {
    const older = sessionEntry('2026-07-28T10:00:00.000Z');
    const newer = sessionEntry('2026-07-29T10:00:00.000Z', { breaths: 20 });
    await writeSessions([older]);
    await writeSessions([newer]);

    const raw = await readRawStore<SessionLogEntry>('sessions');
    expect(raw.map((row) => row.endedAt).sort()).toEqual([older.endedAt, newer.endedAt]);

    const ledger = await loadSessionLedger();
    expect(ledger.sessions.map((row) => row.endedAt)).toEqual([newer.endedAt, older.endedAt]);
    expect(ledger.sessions[0]).toMatchObject({ breaths: 20, programId: 'calm-week' });
  });

  it('treats a repeated endedAt as the same session instead of adding a row', async () => {
    await writeSessions([sessionEntry()]);
    await writeSessions([sessionEntry()]);
    expect(await readRawStore('sessions')).toHaveLength(1);
  });

  it('persists the legacy baseline and keeps it across later writes that omit it', async () => {
    const legacyBaseline = { todayMinutes: 17, todayBreaths: 44, currentStreak: 8, lastPracticeDate: '2026-07-29' };
    await writeSessions([], { legacyBaseline });
    await writeSessions([sessionEntry()]);
    expect((await loadSessionLedger()).legacyBaseline).toEqual(legacyBaseline);
    expect(await readRawStore('meta')).toHaveLength(1);
  });

  it('skips unreadable records on load instead of failing the whole history', async () => {
    await writeSessions([sessionEntry('2026-07-29T10:00:00.000Z')]);
    await writeRawRecord('sessions', { endedAt: '2026-07-28T10:00:00.000Z', durationSec: 'lots' });
    await writeRawRecord('meta', { key: 'ledger', version: 1, legacyBaseline: { nope: true } });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const ledger = await loadSessionLedger();
    expect(ledger.sessions.map((row) => row.endedAt)).toEqual(['2026-07-29T10:00:00.000Z']);
    expect(ledger.legacyBaseline).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('1 unreadable'));
  });

  describe('500-session cap', () => {
    it('keeps only the newest sessions when a write brings the store over the cap', async () => {
      const all = dailySessions(SESSION_LEDGER_LIMIT + 2); // newest first
      await writeSessions(all);

      const raw = await readRawStore<SessionLogEntry>('sessions');
      expect(raw).toHaveLength(SESSION_LEDGER_LIMIT);
      const kept = new Set(raw.map((row) => row.endedAt));
      expect(kept.has(all[0].endedAt)).toBe(true);
      expect(kept.has(all[SESSION_LEDGER_LIMIT - 1].endedAt)).toBe(true);
      expect(kept.has(all[SESSION_LEDGER_LIMIT].endedAt)).toBe(false);
      expect(kept.has(all[SESSION_LEDGER_LIMIT + 1].endedAt)).toBe(false);
    });

    it('prunes the oldest row when appending to a full store, without reporting it as a quota eviction', async () => {
      const all = dailySessions(SESSION_LEDGER_LIMIT);
      await writeSessions(all);
      const next = sessionEntry('2026-07-30T10:00:00.000Z');

      expect(await writeSessions([next])).toEqual({ evictedForQuota: [] });
      const kept = (await readRawStore<SessionLogEntry>('sessions')).map((row) => row.endedAt);
      expect(kept).toHaveLength(SESSION_LEDGER_LIMIT);
      expect(kept).toContain(next.endedAt);
      expect(kept).not.toContain(all[SESSION_LEDGER_LIMIT - 1].endedAt);
    });
  });

  describe('quota exceeded', () => {
    /**
     * Models a full disk: `put` fails until `rowsToFree` rows have been deleted
     * from the sessions store. Deletes are never refused (they free space).
     */
    const fillDisk = (rowsToFree: number, flavour: 'throw' | 'abort') => {
      const realPut = IDBObjectStore.prototype.put;
      const realDelete = IDBObjectStore.prototype.delete;
      let deleted = 0;
      let putAttempts = 0;
      vi.spyOn(IDBObjectStore.prototype, 'delete').mockImplementation(function (this: IDBObjectStore, query) {
        if (this.name === 'sessions') deleted += 1;
        return realDelete.call(this, query);
      });
      vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value, key) {
        if (this.name !== 'sessions' || deleted >= rowsToFree) return realPut.call(this, value, key);
        putAttempts += 1;
        if (flavour === 'throw') throw quotaError();
        // Browsers usually report quota asynchronously: the transaction aborts with the error.
        const request = realPut.call(this, value, key);
        const tx = this.transaction;
        queueMicrotask(() => {
          Object.defineProperty(tx, 'error', { value: quotaError(), configurable: true });
          tx.abort();
        });
        return request;
      });
      return { putAttempts: () => putAttempts };
    };

    it.each(['throw', 'abort'] as const)(
      'drops the oldest sessions (%s flavour) until the write fits, and reports which',
      async (flavour) => {
        const existing = dailySessions(6); // newest first
        await writeSessions(existing);
        const incoming = sessionEntry('2026-07-30T10:00:00.000Z');
        const disk = fillDisk(3, flavour);

        const result = await writeSessions([incoming]);

        // Batches of 1 then 2: three oldest rows gone, third attempt lands.
        expect(disk.putAttempts()).toBe(2);
        expect(result.evictedForQuota.sort()).toEqual(existing.slice(-3).map((row) => row.endedAt).sort());
        const kept = (await readRawStore<SessionLogEntry>('sessions')).map((row) => row.endedAt);
        expect(kept).toContain(incoming.endedAt);
        expect(kept).toHaveLength(4);
        for (const survivor of existing.slice(0, 3)) expect(kept).toContain(survivor.endedAt);
      },
    );

    it('evicts by instant, not by string, when timestamps carry different UTC offsets', async () => {
      // 20:00Z on 07-29 is the older instant, yet its string sorts after '2026-07-29T23:00:00.000Z'.
      const olderInstant = sessionEntry('2026-07-30T01:00:00.000+05:00');
      const laterInstant = sessionEntry('2026-07-29T23:00:00.000Z');
      const newest = sessionEntry('2026-08-01T10:00:00.000Z');
      await writeSessions([laterInstant, olderInstant, newest]);
      fillDisk(1, 'throw');

      const result = await writeSessions([sessionEntry('2026-08-02T10:00:00.000Z')]);

      expect(result.evictedForQuota).toEqual([olderInstant.endedAt]);
    });

    it('rolls a failed multi-row write back completely before retrying', async () => {
      const existing = dailySessions(4);
      await writeSessions(existing);
      const batch = [sessionEntry('2026-07-30T10:00:00.000Z'), sessionEntry('2026-07-31T10:00:00.000Z')];
      fillDisk(1, 'throw');

      const result = await writeSessions(batch);

      expect(result.evictedForQuota).toEqual([existing[3].endedAt]);
      const kept = (await readRawStore<SessionLogEntry>('sessions')).map((row) => row.endedAt);
      expect(kept).toHaveLength(5);
      expect(kept).toEqual(expect.arrayContaining(batch.map((row) => row.endedAt)));
    });

    it('gives up (rejects) when nothing is left to drop', async () => {
      fillDisk(Number.POSITIVE_INFINITY, 'throw');
      await expect(writeSessions([sessionEntry()])).rejects.toMatchObject({ name: 'QuotaExceededError' });
    });

    it('does not evict anything for an error that is not a quota error', async () => {
      const existing = dailySessions(3);
      await writeSessions(existing);
      const realPut = IDBObjectStore.prototype.put;
      let calls = 0;
      vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value, key) {
        calls += 1;
        if (calls === 2) throw new DOMException('boom', 'DataError');
        return realPut.call(this, value, key);
      });

      await expect(
        writeSessions([sessionEntry('2026-08-01T10:00:00.000Z'), sessionEntry('2026-08-02T10:00:00.000Z')]),
      ).rejects.toMatchObject({ name: 'DataError' });

      // Atomic: the first put of the failed batch did not land either.
      expect((await readRawStore<SessionLogEntry>('sessions')).map((row) => row.endedAt).sort()).toEqual(
        existing.map((row) => row.endedAt).sort(),
      );
    });
  });

  describe('connection handling', () => {
    it('reopens after the database is deleted underneath it (e.g. site data cleared in another tab)', async () => {
      await writeSessions([sessionEntry()]);
      await deleteSessionDatabase();
      expect((await loadSessionLedger()).sessions).toEqual([]);
      await writeSessions([sessionEntry('2026-07-30T10:00:00.000Z')]);
      expect((await loadSessionLedger()).sessions).toHaveLength(1);
    });

    it('does not cache a failed open', async () => {
      const open = vi.spyOn(indexedDB, 'open').mockImplementationOnce(() => {
        throw new DOMException('denied', 'SecurityError');
      });
      await expect(loadSessionLedger()).rejects.toMatchObject({ name: 'SecurityError' });
      open.mockRestore();
      expect(await loadSessionLedger()).toMatchObject({ sessions: [] });
    });

    it('rejects cleanly when IndexedDB is missing', async () => {
      vi.stubGlobal('indexedDB', undefined);
      await expect(loadSessionLedger()).rejects.toThrow(/not available/);
      await expect(writeSessions([sessionEntry()])).rejects.toThrow(/not available/);
      vi.unstubAllGlobals();
    });
  });
});
