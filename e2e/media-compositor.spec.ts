import { test, expect, type Page } from '@playwright/test';

/**
 * GPU media compositor (#110): a technique with an environment plate and the
 * instructor underlay on. The default technique (Box Breathing) has an
 * instructor pose, unlike Sacred Ultra.
 *
 * Every engine must keep a readable countdown over a non-black canvas. Where
 * the browser runs the WebGPU backend, the plate and underlay must move onto
 * the one WebGPU canvas (no WebGL context, no opaque black clear).
 */

const PLATE = 'temple-dawn';

async function withPlateAndUnderlay(page: Page) {
  await page.addInitScript((plate) => {
    localStorage.setItem('sacred-breath-environment', JSON.stringify(plate));
    localStorage.setItem('sacred-breath-instructor', JSON.stringify({ enabled: true, layout: 'underlay' }));
    // Record every context kind any canvas asks for.
    const contexts: string[] = [];
    (window as unknown as { __contextKinds: string[] }).__contextKinds = contexts;
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string, ...rest: unknown[]) {
      contexts.push(kind);
      return (original as (...args: unknown[]) => unknown).call(this, kind, ...rest);
    } as typeof original;
  }, PLATE);
}

async function skipOnboarding(page: Page) {
  const skip = page.getByRole('button', { name: /Skip onboarding/ });
  if (await skip.waitFor({ state: 'attached', timeout: 10_000 }).then(() => true, () => false)) {
    await skip.click({ force: true });
  }
}

/**
 * Pixel stats of a PNG at full resolution: summed RGB, the brightest channel,
 * and the median luma (the backdrop behind thin strokes such as digits).
 */
async function imageStats(page: Page, png: Buffer) {
  return page.evaluate(async (dataUrl) => {
    const source = new Image();
    source.src = dataUrl;
    await source.decode();
    const probe = document.createElement('canvas');
    probe.width = source.naturalWidth;
    probe.height = source.naturalHeight;
    const c2d = probe.getContext('2d');
    if (!c2d) return { energy: 0, peak: 0, medianLuma: 0 };
    c2d.drawImage(source, 0, 0);
    const data = c2d.getImageData(0, 0, probe.width, probe.height).data;
    let energy = 0;
    let peak = 0;
    const lumas: number[] = [];
    for (let i = 0; i < data.length; i += 4) {
      energy += data[i] + data[i + 1] + data[i + 2];
      peak = Math.max(peak, data[i], data[i + 1], data[i + 2]);
      lumas.push(0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]);
    }
    lumas.sort((a, b) => a - b);
    return { energy, peak, medianLuma: lumas[Math.floor(lumas.length / 2)] ?? 0 };
  }, `data:image/png;base64,${png.toString('base64')}`);
}

test.describe('GPU media compositor', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await withPlateAndUnderlay(page);
  });

  test('plate + instructor underlay: canvas not black, countdown readable', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto('/');
    await skipOnboarding(page);
    await page.getByRole('button', { name: 'BEGIN', exact: true }).click();

    const scene = page.locator('[data-renderer]').first();
    await expect(scene).toHaveAttribute('data-renderer', /webgpu|webgl2|static/);
    // One renderer canvas, whichever backend this browser got.
    await expect(page.locator('[data-renderer] canvas')).toHaveCount(1);
    await page.waitForTimeout(1500);

    const canvasShot = await page.locator('[data-renderer] canvas').first().screenshot();
    expect((await imageStats(page, canvasShot)).energy).toBeGreaterThan(0);

    const countdown = page.locator('[data-tour="countdown"]');
    await expect(countdown).toBeVisible();
    await expect(countdown).toHaveText(/^\d{2}$/);
    // Readable: the white digits come through on top of every backdrop layer.
    const digits = await imageStats(page, await countdown.screenshot());
    expect(digits.peak).toBeGreaterThan(220);
    expect(digits.peak - digits.medianLuma).toBeGreaterThan(120);

    // Whatever owns the underlay, the guide never crashes the page.
    expect(errors).toEqual([]);
    const ownership = page.locator('.layer-scene').first();
    const plateOwner = await ownership.getAttribute('data-media-plate');
    const videoOwner = await ownership.getAttribute('data-media-video');
    expect(['gpu', 'css']).toContain(plateOwner);
    expect(['gpu', 'dom']).toContain(videoOwner);
    if ((await scene.getAttribute('data-renderer')) !== 'webgpu') {
      // Other engines keep the CSS plate and the DOM underlay.
      expect(plateOwner).toBe('css');
      expect(videoOwner).toBe('dom');
    }
  });

  test('WebGPU: the plate and underlay join the one WebGPU canvas', async ({ page }) => {
    await page.goto('/?gpu_readback');
    await skipOnboarding(page);
    const scene = page.locator('[data-renderer]').first();
    await expect(scene).toHaveAttribute('data-renderer', /webgpu|webgl2|static/);
    test.skip((await scene.getAttribute('data-renderer')) !== 'webgpu', 'needs a working WebGPU adapter');

    const layers = page.locator('.layer-scene').first();
    await expect(layers).toHaveAttribute('data-media-status', /ready|unavailable/, { timeout: 20_000 });
    test.skip((await layers.getAttribute('data-media-status')) === 'unavailable', 'compositor unavailable on this adapter');
    await expect(layers).toHaveAttribute('data-media-plate', 'gpu', { timeout: 20_000 });

    const kinds = await page.evaluate(() => (window as unknown as { __contextKinds: string[] }).__contextKinds);
    expect(kinds.filter((kind) => /webgl/i.test(kind))).toEqual([]);

    const capture = await page.evaluate(async () => {
      const result = await window.__sacredBreathReadback!({ time: 12, media: true });
      const bytes = Uint8Array.from(atob(result.base64), (c) => c.charCodeAt(0));
      let lit = 0;
      for (let i = 0; i < bytes.length; i += 4) if (bytes[i] + bytes[i + 1] + bytes[i + 2] > 24) lit += 1;
      return { passes: result.passes, litFraction: lit / (bytes.length / 4) };
    });
    expect(capture.passes[0]).toBe('scene');
    expect(capture.passes).toContain('backdrop');
    expect(capture.passes.at(-1)).toBe('composite');
    // The plate shows through: not an opaque black clear.
    expect(capture.litFraction).toBeGreaterThan(0.3);

    const supportsImport = await page.evaluate(() =>
      typeof GPUDevice !== 'undefined' && typeof GPUDevice.prototype.importExternalTexture === 'function');
    if (supportsImport) {
      await expect(layers).toHaveAttribute('data-media-video', 'gpu', { timeout: 20_000 });
      await expect(page.getByTestId('instructor-underlay')).toHaveAttribute('data-gpu-sampled', 'true');
    }
    await expect(page.locator('[data-tour="countdown"]')).toBeVisible();
  });
});
