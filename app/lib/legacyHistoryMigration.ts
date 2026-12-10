/**
 * One-time move of pre-IndexedDB history out of localStorage.
 *
 * Earlier builds kept history in two localStorage keys: `sacred-breath-stats`
 * (the original daily counters) and `sacred-breath-session-ledger` (the 500-row
 * JSON blob that filled Edge's quota). #91/#92 stopped writing them and wiped
 * them on every mount; browsers that never loaded a build since may still hold
 * either. Rather than throw that practice away, fold it into IndexedDB and
 * then delete the keys, which also hands the quota back to the small prefs.
 *
 * The keys are removed only after the IndexedDB write succeeded. If IndexedDB
 * is unavailable or the write fails they are left alone and the next visit
 * tries again (`safeStorage` keeps unrelated localStorage writes from
 * throwing in the meantime). Unreadable payloads have nothing worth keeping
 * and are deleted straight away.
 */
import {
  LEGACY_LEDGER_STORAGE_KEY,
  LEGACY_STATS_STORAGE_KEY,
  createEmptyLedger,
  mergeLedgers,
  migrateLegacyStats,
  validateLedger,
  type SessionLedgerEnvelope,
} from './sessionLedger';
import { safeGetItem, safeRemoveItem } from './safeStorage';
import { loadSessionLedger, writeSessions } from './idbSessionStore';

export type LegacyMigrationOutcome = 'none' | 'migrated' | 'discarded';

const readLegacyLedger = (): SessionLedgerEnvelope => {
  let legacy = createEmptyLedger();

  const ledgerRaw = safeGetItem(LEGACY_LEDGER_STORAGE_KEY);
  if (ledgerRaw !== null) {
    try {
      legacy = validateLedger(JSON.parse(ledgerRaw) as unknown);
    } catch {
      console.warn('Ignoring unreadable legacy session ledger in localStorage.');
    }
  }

  const statsRaw = safeGetItem(LEGACY_STATS_STORAGE_KEY);
  if (statsRaw !== null) {
    try {
      const fromStats = migrateLegacyStats(JSON.parse(statsRaw) as unknown);
      // The ledger's own baseline (if it has one) wins over the raw counters.
      if (fromStats) legacy = mergeLedgers(legacy, fromStats).envelope;
    } catch {
      console.warn('Ignoring unreadable legacy session stats in localStorage.');
    }
  }
  return legacy;
};

const removeLegacyKeys = (): void => {
  safeRemoveItem(LEGACY_LEDGER_STORAGE_KEY);
  safeRemoveItem(LEGACY_STATS_STORAGE_KEY);
};

export const migrateLegacyHistory = async (): Promise<LegacyMigrationOutcome> => {
  if (safeGetItem(LEGACY_LEDGER_STORAGE_KEY) === null && safeGetItem(LEGACY_STATS_STORAGE_KEY) === null) {
    return 'none';
  }

  const legacy = readLegacyLedger();
  if (legacy.sessions.length === 0 && !legacy.legacyBaseline) {
    removeLegacyKeys();
    return 'discarded';
  }

  // Never clobber what IndexedDB already holds: only rows it lacks are added,
  // and the legacy baseline is adopted only when there is none.
  const stored = await loadSessionLedger();
  const known = new Set(stored.sessions.map((entry) => entry.endedAt));
  const adoptBaseline = mergeLedgers(stored, legacy).baseline === 'adopted';
  await writeSessions(
    legacy.sessions.filter((entry) => !known.has(entry.endedAt)),
    adoptBaseline && legacy.legacyBaseline ? { legacyBaseline: legacy.legacyBaseline } : {},
  );

  removeLegacyKeys();
  return 'migrated';
};
