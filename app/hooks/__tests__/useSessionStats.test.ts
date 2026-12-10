import 'fake-indexeddb/auto';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STORAGE_UNAVAILABLE_MESSAGE, useSessionStats } from '../useSessionStats';
import { loadSessionLedger, writeSessions } from '../../lib/idbSessionStore';
import { LEGACY_LEDGER_STORAGE_KEY, LEGACY_STATS_STORAGE_KEY } from '../../lib/sessionLedger';
import {
  deleteSessionDatabase,
  readRawStore,
  sessionEntry as record,
} from '../../lib/__tests__/sessionDbTestUtils';

/** Mounts the hook and waits for stored history to finish loading. */
const mountLoaded = async () => {
  const mounted = renderHook(() => useSessionStats());
  await waitFor(() => expect(mounted.result.current.hasLoadedStats).toBe(true));
  return mounted;
};

const storedKeys = async () =>
  (await readRawStore<{ endedAt: string }>('sessions')).map((row) => row.endedAt).sort();

describe('useSessionStats', () => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-07-29T12:00:00.000Z'));
    localStorage.clear();
    await deleteSessionDatabase();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('reports hasLoadedStats only once stored history has been read', async () => {
    const { result } = renderHook(() => useSessionStats());
    expect(result.current.hasLoadedStats).toBe(false);
    expect(result.current.stats.todayMinutes).toBe(0);
    await waitFor(() => expect(result.current.hasLoadedStats).toBe(true));
    expect(result.current.lastWriteError).toBeNull();
  });

  it('restores minutes, breaths and streak after a remount', async () => {
    const first = await mountLoaded();
    act(() => {
      first.result.current.recordSession(record('2026-07-28T10:00:00.000Z'));
      first.result.current.recordSession(record('2026-07-29T10:00:00.000Z'));
    });
    expect(first.result.current.stats).toMatchObject({ todayMinutes: 5, todayBreaths: 12, currentStreak: 2 });
    await waitFor(async () => expect(await storedKeys()).toHaveLength(2));
    first.unmount();

    const second = renderHook(() => useSessionStats());
    // Held back until the read finishes, so the UI never flashes a false zero.
    expect(second.result.current.hasLoadedStats).toBe(false);
    await waitFor(() => expect(second.result.current.hasLoadedStats).toBe(true));
    expect(second.result.current.stats).toMatchObject({ todayMinutes: 5, todayBreaths: 12, currentStreak: 2 });
    expect(second.result.current.ledger.sessions[0]).toMatchObject({ modeId: 'ujjayi', programId: 'calm-week' });
    expect(second.result.current.techniqueTotals).toEqual([
      { techniqueId: 'ujjayi', durationSec: 600, minutes: 10, breaths: 24 },
    ]);
  });

  it('keeps history out of localStorage entirely', async () => {
    const { result } = await mountLoaded();
    act(() => result.current.recordSession(record()));
    await waitFor(async () => expect(await storedKeys()).toHaveLength(1));
    expect(localStorage.length).toBe(0);
    expect(localStorage.getItem(LEGACY_LEDGER_STORAGE_KEY)).toBeNull();
    expect(localStorage.getItem(LEGACY_STATS_STORAGE_KEY)).toBeNull();
  });

  it('does not wipe stored history on later mounts', async () => {
    const first = await mountLoaded();
    act(() => first.result.current.recordSession(record()));
    await waitFor(async () => expect(await storedKeys()).toHaveLength(1));
    first.unmount();

    for (let mount = 0; mount < 3; mount += 1) {
      const again = await mountLoaded();
      expect(again.result.current.ledger.sessions).toHaveLength(1);
      again.unmount();
    }
    expect(await storedKeys()).toHaveLength(1);
  });

  it('ignores invalid and duplicate records without touching storage', async () => {
    const { result } = await mountLoaded();
    const put = vi.spyOn(IDBObjectStore.prototype, 'put');

    act(() => {
      result.current.recordSession(record());
      result.current.recordSession(record()); // duplicate endedAt
      result.current.recordSession({ ...record('2026-07-29T11:00:00.000Z'), breaths: 0 }); // invalid
    });
    await waitFor(async () => expect(await storedKeys()).toHaveLength(1));

    expect(put.mock.calls.filter(([row]) => (row as { endedAt?: string }).endedAt)).toHaveLength(1);
    expect(result.current.ledger.sessions).toHaveLength(1);
  });

  it('keeps a session recorded while history is still loading', async () => {
    const earlier = await mountLoaded();
    act(() => earlier.result.current.recordSession(record('2026-07-28T10:00:00.000Z')));
    await waitFor(async () => expect(await storedKeys()).toHaveLength(1));
    earlier.unmount();

    const { result } = renderHook(() => useSessionStats());
    act(() => result.current.recordSession(record('2026-07-29T10:00:00.000Z'))); // before the read lands
    await waitFor(() => expect(result.current.hasLoadedStats).toBe(true));

    expect(result.current.ledger.sessions.map((row) => row.endedAt)).toEqual([
      '2026-07-29T10:00:00.000Z',
      '2026-07-28T10:00:00.000Z',
    ]);
    await waitFor(async () => expect(await storedKeys()).toHaveLength(2));
  });

  describe('legacy localStorage migration', () => {
    it('folds the old daily counters into the stored baseline and frees the key', async () => {
      localStorage.setItem(
        LEGACY_STATS_STORAGE_KEY,
        JSON.stringify({ todayMinutes: 17, todayBreaths: 44, currentStreak: 8, lastPracticeDate: '2026-07-29' }),
      );
      const { result } = await mountLoaded();
      expect(result.current.stats).toMatchObject({ todayMinutes: 17, todayBreaths: 44, currentStreak: 8 });
      expect(localStorage.getItem(LEGACY_STATS_STORAGE_KEY)).toBeNull();
      expect((await loadSessionLedger()).legacyBaseline?.currentStreak).toBe(8);
    });

    it('imports the old localStorage ledger blob and removes it', async () => {
      localStorage.setItem(
        LEGACY_LEDGER_STORAGE_KEY,
        JSON.stringify({ version: 1, sessions: [record('2026-07-29T08:00:00.000Z')] }),
      );
      const { result } = await mountLoaded();
      expect(result.current.stats.todayBreaths).toBe(12);
      expect(localStorage.getItem(LEGACY_LEDGER_STORAGE_KEY)).toBeNull();
      expect(await storedKeys()).toEqual(['2026-07-29T08:00:00.000Z']);
    });

    it('still loads (and keeps the legacy keys) when migration cannot write', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      localStorage.setItem(
        LEGACY_STATS_STORAGE_KEY,
        JSON.stringify({ todayMinutes: 17, todayBreaths: 44, currentStreak: 8, lastPracticeDate: '2026-07-29' }),
      );
      const realPut = IDBObjectStore.prototype.put;
      vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value, key) {
        if (this.name === 'meta') throw new DOMException('boom', 'DataError');
        return realPut.call(this, value, key);
      });

      const { result } = await mountLoaded();

      expect(result.current.hasLoadedStats).toBe(true);
      expect(localStorage.getItem(LEGACY_STATS_STORAGE_KEY)).not.toBeNull();
    });
  });

  describe('storage failures never reach React', () => {
    it('drops the oldest sessions when IndexedDB runs out of quota, tells the user, and keeps the new session', async () => {
      const { result } = await mountLoaded();
      act(() => {
        result.current.recordSession(record('2026-07-27T10:00:00.000Z'));
        result.current.recordSession(record('2026-07-28T10:00:00.000Z'));
      });
      await waitFor(async () => expect(await storedKeys()).toHaveLength(2));

      const realPut = IDBObjectStore.prototype.put;
      let failuresLeft = 1;
      vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value, key) {
        if (this.name === 'sessions' && failuresLeft > 0) {
          failuresLeft -= 1;
          throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
        }
        return realPut.call(this, value, key);
      });

      act(() => result.current.recordSession(record('2026-07-29T10:00:00.000Z')));
      await waitFor(() => expect(result.current.lastWriteError).toMatch(/storage was full.*1 oldest session was removed/i));

      expect(result.current.ledger.sessions.map((row) => row.endedAt)).toEqual([
        '2026-07-29T10:00:00.000Z',
        '2026-07-28T10:00:00.000Z',
      ]);
      expect(await storedKeys()).toEqual(['2026-07-28T10:00:00.000Z', '2026-07-29T10:00:00.000Z']);
      expect(result.current.stats.todayBreaths).toBe(12);
    });

    it('reports a failed write, keeps the session for this visit, and recovers on the next write', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const { result } = await mountLoaded();
      const realPut = IDBObjectStore.prototype.put;
      const failing = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function () {
        throw new DOMException('disk on fire', 'UnknownError');
      });

      expect(() => act(() => result.current.recordSession(record('2026-07-29T10:00:00.000Z')))).not.toThrow();
      await waitFor(() => expect(result.current.lastWriteError).toMatch(/could not be saved.*disk on fire/i));
      expect(result.current.stats.todayBreaths).toBe(12);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('Unable to persist'), expect.anything());
      expect(await storedKeys()).toHaveLength(0);

      failing.mockImplementation(function (this: IDBObjectStore, value, key) {
        return realPut.call(this, value, key);
      });
      act(() => result.current.recordSession(record('2026-07-29T11:00:00.000Z')));
      await waitFor(() => expect(result.current.lastWriteError).toBeNull());
      expect(await storedKeys()).toEqual(['2026-07-29T11:00:00.000Z']);
    });

    it('carries on in memory, with a notice, when IndexedDB is unavailable', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      vi.stubGlobal('indexedDB', undefined);

      const { result } = await mountLoaded();
      expect(result.current.lastWriteError).toBe(STORAGE_UNAVAILABLE_MESSAGE);

      act(() => result.current.recordSession(record()));
      expect(result.current.stats.todayBreaths).toBe(12);
    });

    it('still opens when the stored history cannot be read', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      vi.spyOn(indexedDB, 'open').mockImplementation(() => {
        throw new DOMException('denied', 'SecurityError');
      });
      const { result } = await mountLoaded();
      expect(result.current.ledger.sessions).toHaveLength(0);
    });
  });

  describe('export / import', () => {
    it('exports what IndexedDB holds, including rows this tab never recorded', async () => {
      const { result } = await mountLoaded();
      act(() => result.current.recordSession(record('2026-07-28T10:00:00.000Z')));
      // Another tab appends straight to the shared store.
      await writeSessions([record('2026-07-29T10:00:00.000Z')]);

      let json = '';
      await act(async () => {
        json = await result.current.exportLedgerJson();
      });
      const exported = JSON.parse(json) as { version: number; sessions: { endedAt: string }[] };
      expect(exported.version).toBe(1);
      expect(exported.sessions.map((row) => row.endedAt)).toEqual([
        '2026-07-29T10:00:00.000Z',
        '2026-07-28T10:00:00.000Z',
      ]);
    });

    it('round-trips a backup through IndexedDB after the database has been wiped', async () => {
      const first = await mountLoaded();
      act(() => {
        first.result.current.recordSession(record('2026-07-28T10:00:00.000Z'));
        first.result.current.recordSession(record('2026-07-29T10:00:00.000Z', { breaths: 20 }));
      });
      let backup = '';
      await act(async () => {
        backup = await first.result.current.exportLedgerJson();
      });
      first.unmount();
      await deleteSessionDatabase();

      const second = await mountLoaded();
      expect(second.result.current.ledger.sessions).toHaveLength(0);
      let feedback: unknown;
      await act(async () => {
        feedback = await second.result.current.importLedgerJson(backup);
      });
      expect(feedback).toMatchObject({ imported: 2, duplicates: 0, conflicts: 0, baseline: 'none' });
      expect(second.result.current.stats.todayBreaths).toBe(20);
      second.unmount();

      // Durable: a brand-new mount sees it without any in-memory help.
      const third = await mountLoaded();
      expect(third.result.current.stats).toMatchObject({ todayBreaths: 20, currentStreak: 2 });
      expect(await storedKeys()).toHaveLength(2);
    });

    it('adopts an imported legacy baseline durably', async () => {
      const { result, unmount } = await mountLoaded();
      const backup = JSON.stringify({
        version: 1,
        sessions: [],
        legacyBaseline: { todayMinutes: 9, todayBreaths: 30, currentStreak: 5, lastPracticeDate: '2026-07-29' },
      });
      await act(async () => {
        await result.current.importLedgerJson(backup);
      });
      expect(result.current.stats).toMatchObject({ todayMinutes: 9, currentStreak: 5 });
      unmount();

      const again = await mountLoaded();
      expect(again.result.current.stats).toMatchObject({ todayMinutes: 9, todayBreaths: 30, currentStreak: 5 });
    });

    it('re-importing the same backup reports duplicates and writes nothing new', async () => {
      const { result } = await mountLoaded();
      act(() => result.current.recordSession(record()));
      let backup = '';
      await act(async () => {
        backup = await result.current.exportLedgerJson();
      });
      const put = vi.spyOn(IDBObjectStore.prototype, 'put');

      let feedback: unknown;
      await act(async () => {
        feedback = await result.current.importLedgerJson(backup);
      });

      expect(feedback).toMatchObject({ imported: 0, duplicates: 1 });
      expect(put).not.toHaveBeenCalled();
    });

    it.each([
      ['not JSON', '{nope', /not valid JSON/],
      ['wrong version', JSON.stringify({ version: 2, sessions: [] }), /Unsupported or malformed/],
      ['an invalid record', JSON.stringify({ version: 1, sessions: [{ endedAt: 'x' }] }), /invalid record/],
    ])('rejects a malformed file (%s) without changing history', async (_label, file, message) => {
      const { result } = await mountLoaded();
      act(() => result.current.recordSession(record()));
      await waitFor(async () => expect(await storedKeys()).toHaveLength(1));
      const before = await storedKeys();

      await expect(result.current.importLedgerJson(file)).rejects.toThrow(message);

      expect(result.current.ledger.sessions).toHaveLength(1);
      expect(await storedKeys()).toEqual(before);
    });
  });
});
