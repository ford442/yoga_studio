import { readFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { dismissOnboarding, openPractice, pageNow, setPhaseLengths } from './helpers/practice';

test.setTimeout(90_000);

const LEGACY_LEDGER_KEY = 'sacred-breath-session-ledger';
const DB_NAME = 'sacred-breath-history';

/** The three header tiles, read as one string: "<min>MIN TODAY<breaths>BREATHS<streak>🔥STREAK". */
const statsText = (page: Page) => page.getByRole('button', { name: 'Open practice trends' });

/** Rows in the history database, read through the page's own IndexedDB. */
const storedSessions = (page: Page) =>
  page.evaluate(
    (dbName) =>
      new Promise<{ endedAt: string; durationSec: number; breaths: number }[]>((resolve, reject) => {
        const open = indexedDB.open(dbName);
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          if (!db.objectStoreNames.contains('sessions')) {
            db.close();
            resolve([]);
            return;
          }
          const request = db.transaction('sessions', 'readonly').objectStore('sessions').getAll();
          request.onsuccess = () => {
            db.close();
            resolve(request.result);
          };
          request.onerror = () => reject(request.error);
        };
      }),
    DB_NAME,
  );

/** Quick-starts a 5-minute session on 1-second phases and jumps the page clock past its end. */
async function completeTimedSession(page: Page) {
  await setPhaseLengths(page, 1);
  const quickStart = page.getByRole('button', { name: '5 MIN', exact: true }).last();
  await expect(quickStart).toBeVisible();
  await quickStart.click();
  const sessionAnchorMs = await pageNow(page);
  await page.clock.fastForward(16);
  await expect(page.getByRole('button', { name: 'PAUSE', exact: true })).toBeVisible();

  const elapsedMs = (await pageNow(page)) - sessionAnchorMs;
  await page.clock.fastForward(Math.round(5 * 60_000 - elapsedMs) + 20);
  for (let i = 0; i < 10 && !(await page.getByRole('dialog').isVisible().catch(() => false)); i++) {
    await page.clock.fastForward(50);
  }
  await expect(page.getByText(/Session Complete/)).toBeVisible({ timeout: 10_000 });
}

test.describe('practice history persistence (IndexedDB)', () => {
  test('a completed timed session survives a reload', async ({ page }) => {
    await openPractice(page, '2026-07-22T12:00:00.000Z');
    // Fresh profile: nothing recorded yet.
    await expect(statsText(page)).toHaveAttribute('aria-busy', 'false');
    await expect(statsText(page)).toContainText('0');

    await completeTimedSession(page);
    // 300 s of 1 s phases = 75 four-second cycles.
    await expect(statsText(page)).toContainText('75');
    const beforeReload = (await statsText(page).textContent()) ?? '';
    expect(beforeReload).toContain('5MIN TODAY');

    // Durable in IndexedDB, and nothing history-sized in localStorage.
    await expect.poll(async () => (await storedSessions(page)).length).toBe(1);
    const [row] = await storedSessions(page);
    expect(row).toMatchObject({ durationSec: 300, breaths: 75 });
    expect(await page.evaluate((key) => localStorage.getItem(key), LEGACY_LEDGER_KEY)).toBeNull();

    await page.reload();
    await dismissOnboarding(page);

    // Restored from IndexedDB: the three tiles (minutes, breaths, streak) read exactly as before.
    await expect(statsText(page)).toHaveAttribute('aria-busy', 'false');
    await expect(statsText(page)).toHaveText(beforeReload);
    expect(await storedSessions(page)).toHaveLength(1);
  });

  test('a free session persists when it is paused', async ({ page }) => {
    await openPractice(page, '2026-07-22T12:00:00.000Z');
    await setPhaseLengths(page, 1);

    await page.getByRole('button', { name: 'BEGIN', exact: true }).click();
    await page.clock.fastForward(16);
    await expect(page.getByRole('button', { name: 'PAUSE', exact: true })).toBeVisible();
    // 30 s of 1 s phases: seven whole 4 s cycles.
    for (let i = 0; i < 30; i++) await page.clock.fastForward(1000);
    await page.getByRole('button', { name: 'PAUSE', exact: true }).click();

    await expect.poll(async () => (await storedSessions(page)).length).toBe(1);
    await page.reload();
    await dismissOnboarding(page);

    await expect(statsText(page)).toHaveAttribute('aria-busy', 'false');
    const [row] = await storedSessions(page);
    expect(row.breaths).toBeGreaterThanOrEqual(1);
    await expect(statsText(page)).toContainText(`${row.breaths}`);
  });

  test('exports to JSON, restores from it after the database is wiped, and rejects a malformed file', async ({ page }, testInfo) => {
    await openPractice(page, '2026-07-22T12:00:00.000Z');
    await completeTimedSession(page);
    await expect.poll(async () => (await storedSessions(page)).length).toBe(1);

    // The completion overlay covers the settings button; a reload clears it, and
    // everything below is then served purely from IndexedDB.
    await page.reload();
    await dismissOnboarding(page);
    await page.getByRole('button', { name: 'Open settings' }).click({ force: true });
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'EXPORT JSON' }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/^sacred-breath-history-\d{4}-\d{2}-\d{2}\.json$/);
    const backupPath = testInfo.outputPath('backup.json');
    await download.saveAs(backupPath);
    const backup = JSON.parse(readFileSync(backupPath, 'utf8')) as { version: number; sessions: { breaths: number }[] };
    expect(backup.version).toBe(1);
    expect(backup.sessions).toHaveLength(1);
    expect(backup.sessions[0].breaths).toBe(75);

    // Wipe the database (what "clear site data" does) and reload: history is gone.
    await page.evaluate(
      (dbName) =>
        new Promise<void>((resolve, reject) => {
          const request = indexedDB.deleteDatabase(dbName);
          request.onsuccess = () => resolve();
          request.onerror = () => reject(request.error);
        }),
      DB_NAME,
    );
    await page.reload();
    await dismissOnboarding(page);
    await expect(statsText(page)).toHaveAttribute('aria-busy', 'false');
    await expect(statsText(page)).not.toContainText('75');

    // A malformed file is rejected with the validation message and changes nothing.
    await page.getByRole('button', { name: 'Open settings' }).click({ force: true });
    const importInput = page.getByLabel('Import practice history JSON');
    await importInput.setInputFiles({ name: 'broken.json', mimeType: 'application/json', buffer: Buffer.from('{nope') });
    await expect(page.getByRole('status')).toContainText('Import rejected: The selected file is not valid JSON.');
    expect(await storedSessions(page)).toHaveLength(0);

    // The real backup restores through IndexedDB...
    await importInput.setInputFiles(backupPath);
    await expect(page.getByRole('status')).toContainText('1 imported, 0 duplicates');
    await expect.poll(async () => (await storedSessions(page)).length).toBe(1);

    // ...and is still there after another reload.
    await page.reload();
    await dismissOnboarding(page);
    await expect(statsText(page)).toContainText('75');
  });

  test('moves legacy localStorage history into IndexedDB exactly once', async ({ page }) => {
    const day = '2026-07-22';
    await page.addInitScript(
      ([key, date]) => {
        // Init scripts re-run on every navigation; seed only the first load.
        if (sessionStorage.getItem('legacy-seeded')) return;
        sessionStorage.setItem('legacy-seeded', '1');
        localStorage.setItem(
          key,
          JSON.stringify({
            version: 1,
            legacyBaseline: { todayMinutes: 2, todayBreaths: 3, currentStreak: 4, lastPracticeDate: date },
            sessions: [
              {
                endedAt: `${date}T08:00:00.000Z`,
                durationSec: 300,
                breaths: 12,
                modeId: 'ujjayi',
                techniqueId: 'ujjayi',
                settings: { inhale: 4, hold1: 2, exhale: 6, hold2: 2 },
              },
            ],
          }),
        );
      },
      [LEGACY_LEDGER_KEY, day],
    );
    await openPractice(page, `${day}T12:00:00.000Z`);

    // Baseline (2 min / 3 breaths) + the migrated session (5 min / 12 breaths).
    await expect(statsText(page)).toHaveAttribute('aria-busy', 'false');
    await expect(statsText(page)).toHaveText('7MIN TODAY15BREATHS4🔥STREAK');
    await expect.poll(() => page.evaluate((key) => localStorage.getItem(key), LEGACY_LEDGER_KEY)).toBeNull();
    expect(await storedSessions(page)).toHaveLength(1);

    // Second visit: nothing left to migrate, same numbers, still one row.
    await page.reload();
    await dismissOnboarding(page);
    await expect(statsText(page)).toHaveAttribute('aria-busy', 'false');
    await expect(statsText(page)).toHaveText('7MIN TODAY15BREATHS4🔥STREAK');
    expect(await storedSessions(page)).toHaveLength(1);
  });
});
