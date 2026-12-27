import AxeBuilder from '@axe-core/playwright';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { fastForwardTo, openPractice, pageNow, pauseClock, setPhaseLengths } from './helpers/practice';

test.setTimeout(90_000);

const START = '2026-07-22T12:00:00.000Z';

/** Lets finite entrance animations end, so axe does not measure a half-faded panel. */
const settle = (page: Page) =>
  page.evaluate(async () => {
    await Promise.all(
      document
        .getAnimations()
        .filter((animation) => animation.effect?.getTiming().iterations !== Infinity)
        .map((animation) => animation.finished.catch(() => undefined)),
    );
  });

/** Serious and critical axe violations, formatted so a failure names the elements. */
async function blockingViolations(page: Page): Promise<string[]> {
  await settle(page);
  const { violations } = await new AxeBuilder({ page }).analyze();
  return violations
    .filter((violation) => violation.impact === 'serious' || violation.impact === 'critical')
    .map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(' ')).join(' | ')}`);
}

/** Moves focus to `target` using only the Tab key. */
async function tabTo(page: Page, target: Locator) {
  await expect(target).toBeVisible();
  for (let presses = 0; presses < 100; presses++) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  throw new Error(`Not reachable with Tab: ${target}`);
}

/** Advances past a 5-minute deadline and waits for the completion overlay. */
async function finishTimedSession(page: Page, anchorMs: number) {
  const elapsedMs = (await pageNow(page)) - anchorMs;
  await page.clock.fastForward(Math.round(5 * 60_000 - elapsedMs) + 20);
  const dialog = page.getByRole('dialog', { name: /Session Complete/ });
  for (let i = 0; i < 10 && !(await dialog.isVisible()); i++) {
    await page.clock.fastForward(50);
  }
  await expect(dialog).toBeVisible({ timeout: 10_000 });
  return dialog;
}

const quickStart5 = (page: Page) =>
  page.getByRole('group', { name: 'Quick start' }).getByRole('button', { name: '5 MIN', exact: true });
const primaryControl = (page: Page) => page.locator('[data-primary-control]');
const openSettingsButton = (page: Page) => page.getByRole('button', { name: 'Open settings' });
const settingsDrawer = (page: Page) => page.getByRole('dialog', { name: 'Customize Breath' });

test.describe('accessibility: axe', () => {
  test('welcome panel and main screen have no serious or critical violations', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('region', { name: 'Welcome to Sacred Breath' })).toBeVisible();
    expect(await blockingViolations(page)).toEqual([]);

    await page.getByRole('button', { name: /Skip onboarding/ }).click();
    expect(await blockingViolations(page)).toEqual([]);

    await page.getByRole('button', { name: 'BROWSE TECHNIQUES' }).click();
    await expect(page.getByRole('group', { name: 'Filter by practice goal' })).toBeVisible();
    expect(await blockingViolations(page)).toEqual([]);
  });

  test('open drawer and sheets have no serious or critical violations', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: /Skip onboarding/ }).click();

    await openSettingsButton(page).click();
    await expect(settingsDrawer(page)).toBeVisible();
    expect(await blockingViolations(page)).toEqual([]);
    await page.keyboard.press('Escape');

    await page.getByRole('button', { name: /Open practice trends/ }).click();
    await expect(page.getByRole('dialog', { name: 'Practice trends' })).toBeVisible();
    expect(await blockingViolations(page)).toEqual([]);
    await page.keyboard.press('Escape');

    // Keyboard activation: on a 720px-tall viewport the header overlaps this card.
    await page.getByRole('button', { name: /Choose a multi-day practice journey/ }).press('Enter');
    await expect(page.getByRole('dialog', { name: 'Programs' })).toBeVisible();
    expect(await blockingViolations(page)).toEqual([]);
    await page.keyboard.press('Escape');

    await page.getByRole('button', { name: 'SCIENCE' }).click();
    await expect(page.getByRole('button', { name: 'RETURN TO PRACTICE' })).toBeVisible();
    expect(await blockingViolations(page)).toEqual([]);
  });
});

test.describe('accessibility: keyboard', () => {
  test('a full session works from start to finish without a pointer', async ({ page }) => {
    await page.clock.install({ time: new Date(START) });
    await page.goto('/');

    // Dismissing the welcome panel must not strand focus on <body>.
    await tabTo(page, page.getByRole('button', { name: /Skip onboarding/ }));
    await page.keyboard.press('Enter');
    await expect(primaryControl(page)).toBeFocused();

    // Free practice: begin and pause.
    await page.keyboard.press('Space');
    await expect(primaryControl(page)).toHaveText('PAUSE');
    await page.keyboard.press('Space');
    await expect(primaryControl(page)).toHaveText('BEGIN');

    // Shorten every phase to 1 s from the drawer.
    await tabTo(page, openSettingsButton(page));
    await page.keyboard.press('Enter');
    for (const phase of ['inhale', 'hold1', 'exhale', 'hold2']) {
      const slider = settingsDrawer(page).getByRole('slider', { name: phase });
      await tabTo(page, slider);
      await page.keyboard.press('Home');
      await page.keyboard.press('ArrowRight');
      await expect(slider).toHaveValue('1');
    }
    await page.keyboard.press('Escape');
    await expect(openSettingsButton(page)).toBeFocused();

    // Timed session through to the completion screen and back.
    await tabTo(page, quickStart5(page));
    await pauseClock(page);
    const anchorMs = await pageNow(page);
    await page.keyboard.press('Enter');
    await page.clock.fastForward(16);
    await expect(primaryControl(page)).toHaveText('PAUSE');

    const dialog = await finishTimedSession(page, anchorMs);
    await expect(dialog.locator(':focus')).toHaveCount(1);
    // axe schedules its work with timers, which the paused clock would never fire.
    await page.clock.resume();
    expect(await blockingViolations(page)).toEqual([]);
    await tabTo(page, dialog.getByRole('button', { name: 'RETURN TO PRACTICE' }));
    await page.keyboard.press('Enter');
    await expect(dialog).toBeHidden();
    await expect(quickStart5(page)).toBeFocused();
  });

  test('the intro tour advances and skips from the keyboard', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: /HOW IT WORKS/ }).press('Enter');
    const tour = page.getByRole('dialog');
    await expect(tour.getByRole('button', { name: 'NEXT' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(tour).toContainText('Step 2 of');
    expect(await blockingViolations(page)).toEqual([]);

    // Enter on Skip must skip, not advance.
    await tabTo(page, tour.getByRole('button', { name: 'Skip', exact: true }));
    await page.keyboard.press('Enter');
    await expect(tour).toBeHidden();
    await expect(primaryControl(page)).toBeFocused();
  });

  test('the settings drawer takes, traps and returns focus', async ({ page }) => {
    await openPractice(page, START);
    const drawer = settingsDrawer(page);
    const firstControl = drawer.getByRole('button', { name: 'AUTO (MODE)' });
    const done = drawer.getByRole('button', { name: 'DONE' });

    await openSettingsButton(page).focus();
    await page.keyboard.press('Enter');
    await expect(firstControl).toBeFocused();

    await page.keyboard.press('Shift+Tab');
    await expect(done).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(firstControl).toBeFocused();

    // One whole lap and more: focus never leaves the drawer.
    const focusable = await drawer.locator('button, input:not([tabindex="-1"])').count();
    for (let i = 0; i < focusable + 3; i++) {
      await page.keyboard.press('Tab');
      expect(await drawer.evaluate((node) => node.contains(document.activeElement))).toBe(true);
    }

    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
    await expect(openSettingsButton(page)).toBeFocused();

    await page.keyboard.press('Enter');
    await tabTo(page, done);
    await page.keyboard.press('Enter');
    await expect(drawer).toBeHidden();
    await expect(openSettingsButton(page)).toBeFocused();
  });
});

test.describe('accessibility: phase announcer', () => {
  test('announces phase changes only, and yields to voice guidance', async ({ page }) => {
    await openPractice(page, START);
    const announcer = page.getByTestId('phase-announcer');
    await expect(announcer).toHaveAttribute('aria-live', 'polite');
    await expect(announcer).toHaveText('');

    await setPhaseLengths(page, 4);
    await pauseClock(page);
    const anchorMs = await pageNow(page);
    await primaryControl(page).click({ force: true });
    await page.clock.fastForward(16);
    await expect(announcer).toHaveText('Inhale deeply through the nose, 4 seconds');

    // The countdown moves on; the announcement does not.
    await fastForwardTo(page, anchorMs + 2_500);
    await expect(page.locator('[data-tour="countdown"]')).toHaveText('02');
    await expect(announcer).toHaveText('Inhale deeply through the nose, 4 seconds');

    await fastForwardTo(page, anchorMs + 4_500);
    await expect(announcer).toHaveText('Hold the breath gently, 4 seconds');

    const voice = page.getByRole('button', { name: 'Voice guidance' });
    await voice.click({ force: true });
    await expect(voice).toHaveAttribute('aria-pressed', 'true');
    await expect(announcer).toHaveText('');
    await fastForwardTo(page, anchorMs + 8_500);
    await expect(page.locator('[data-tour="phase"]')).toHaveText('exhale');
    await expect(announcer).toHaveText('');
  });
});

test.describe('accessibility: reduced motion', () => {
  for (const reducedMotion of ['no-preference', 'reduce'] as const) {
    test(`particle bursts and confetti with prefers-reduced-motion: ${reducedMotion}`, async ({ page }) => {
      await page.emulateMedia({ reducedMotion });
      // Both effects are short-lived, so count them as they are inserted.
      await page.addInitScript(() => {
        const seen = { bursts: 0, confetti: 0 };
        (window as unknown as { decorations: typeof seen }).decorations = seen;
        new MutationObserver((records) => {
          for (const record of records) {
            for (const node of record.addedNodes) {
              if (!(node instanceof Element)) continue;
              seen.bursts += node.querySelectorAll('[class^="phase-burst"]').length;
              if (node.matches('[data-confetti]')) seen.confetti += 1;
            }
          }
        }).observe(document, { childList: true, subtree: true });
      });
      await openPractice(page, START);
      await setPhaseLengths(page, 1);
      await pauseClock(page);
      const anchorMs = await pageNow(page);
      await quickStart5(page).click({ force: true });
      await page.clock.fastForward(16);
      // Walk inhale → hold → exhale → rest; bursts fire on two of those edges.
      for (let second = 1; second <= 4; second++) {
        await fastForwardTo(page, anchorMs + second * 1_000 + 100);
      }
      await finishTimedSession(page, anchorMs);
      await page.clock.fastForward(1_000);

      const seen = await page.evaluate(
        () => (window as unknown as { decorations: { bursts: number; confetti: number } }).decorations,
      );
      const transitionSec = await primaryControl(page).evaluate((element) =>
        Number.parseFloat(getComputedStyle(element).transitionDuration),
      );
      if (reducedMotion === 'reduce') {
        expect(seen).toEqual({ bursts: 0, confetti: 0 });
        expect(transitionSec).toBeLessThan(0.001);
      } else {
        expect(seen.bursts).toBeGreaterThan(0);
        expect(seen.confetti).toBeGreaterThan(0);
        expect(transitionSec).toBeGreaterThan(0.1);
      }
    });
  }
});
