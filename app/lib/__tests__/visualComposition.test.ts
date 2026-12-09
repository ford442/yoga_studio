import { describe, expect, it } from 'vitest';
import {
  TARGET_PLATE_LUMA,
  THEME_GRADE_RGB,
  composeVisualMix,
  sceneComplexity,
  warmthOf,
  type CompositionInput,
} from '../visualComposition';
import { ENVIRONMENTS } from '../../data/environments';
import { TECHNIQUES } from '../../data/techniques';

const base: CompositionInput = {
  technique: { theme: 0, strengthLevel: 1, geometryDensity: 1, interference: 0.5, shaderPath: '/sacred-monk.wgsl' },
  breathField: 'off',
  plate: { luminance: 0.1, warmth: 0, maxOpacity: 0.5 },
  lighterVisuals: false,
  smallScreen: false,
  instructor: { enabled: true, layout: 'underlay', pipSize: 'md' },
  governorAllowsVideo: true,
};

const withTechnique = (t: Partial<CompositionInput['technique']>): CompositionInput => ({
  ...base,
  technique: { ...base.technique, ...t },
});

const plates = ENVIRONMENTS.filter((env) => env.id !== 'none');

describe('composeVisualMix', () => {
  it('keeps the scene canvas unblended when nothing sits behind it', () => {
    const mix = composeVisualMix({ ...base, plate: null, instructor: { ...base.instructor, enabled: false } });
    expect(mix.plateOpacity).toBe(0);
    expect(mix.sceneBlend).toBe('normal');
  });

  it('screen-blends the scene over a visible plate or underlay', () => {
    expect(composeVisualMix(base).sceneBlend).toBe('screen');
    const underlayOnly = composeVisualMix({ ...base, plate: null });
    expect(underlayOnly.video.mode).toBe('underlay');
    expect(underlayOnly.sceneBlend).toBe('screen');
  });

  it('backs the plate and underlay off and deepens the wash on a dense scene', () => {
    const calm = composeVisualMix(withTechnique({ geometryDensity: 0.85, interference: 0.3, strengthLevel: 0.85 }));
    const dense = composeVisualMix({
      ...withTechnique({ geometryDensity: 1.6, interference: 0.7, strengthLevel: 2, shaderPath: '/sacred-ultra.wgsl' }),
      breathField: 'hdr',
    });
    expect(dense.complexity).toBeGreaterThan(calm.complexity);
    expect(dense.pressure).toBe(1);
    expect(calm.pressure).toBe(0);
    expect(dense.plateOpacity).toBeLessThan(calm.plateOpacity * 0.6);
    expect(dense.video.underlayOpacity).toBeLessThan(calm.video.underlayOpacity);
    expect(dense.washOpacity).toBeGreaterThan(calm.washOpacity);
    expect(dense.focusScrim).toBeGreaterThan(calm.focusScrim);
  });

  it('scales a bright plate down so the screen-blended scene keeps contrast', () => {
    const bright = composeVisualMix({ ...base, plate: { luminance: 0.81, warmth: 0, maxOpacity: 0.5 } });
    const dark = composeVisualMix({ ...base, plate: { luminance: 0.08, warmth: 0, maxOpacity: 0.5 } });
    expect(bright.plateOpacity).toBeLessThan(dark.plateOpacity / 4);
  });

  it('grades a plate harder when its temperature clashes with the theme', () => {
    const warmPlate = { luminance: 0.1, warmth: 0.77, maxOpacity: 0.5 };
    const golden = composeVisualMix({ ...withTechnique({ theme: 1 }), plate: warmPlate });
    const ocean = composeVisualMix({ ...withTechnique({ theme: 2 }), plate: warmPlate });
    expect(ocean.plateGrade.alpha).toBeGreaterThan(golden.plateGrade.alpha * 5);
    expect(ocean.plateGrade.color).toBe('rgb(40, 140, 200)');
    expect(ocean.plateOpacity).toBeLessThan(golden.plateOpacity);
  });

  it('lighter visuals drops the plate, sparks, Ken Burns and full-screen video', () => {
    const mix = composeVisualMix({ ...base, lighterVisuals: true });
    expect(mix.plateOpacity).toBe(0);
    expect(mix.plateGrade.alpha).toBe(0);
    expect(mix.particleBursts).toBe(false);
    expect(mix.kenBurns).toBe(false);
    expect(mix.video.mode).toBe('pip');
    expect(mix.video.underlayOpacity).toBe(0);
    expect(mix.sceneBlend).toBe('normal');
  });

  it('phones get the small PiP instead of the underlay', () => {
    const mix = composeVisualMix({ ...base, smallScreen: true });
    expect(mix.video.mode).toBe('pip');
    expect(mix.video.pipSize).toBe('sm');
    expect(mix.plateOpacity).toBeLessThan(composeVisualMix(base).plateOpacity);
  });

  it('turns the video off when disabled or when the frame governor sheds it', () => {
    expect(composeVisualMix({ ...base, instructor: { ...base.instructor, enabled: false } }).video.mode).toBe('off');
    expect(composeVisualMix({ ...base, governorAllowsVideo: false }).video.mode).toBe('off');
  });

  it('keeps every technique × plate × theme within the contrast budget', () => {
    for (const technique of TECHNIQUES) {
      for (const env of plates) {
        for (const theme of Object.keys(THEME_GRADE_RGB).map(Number)) {
          for (const breathField of ['off', 'hdr'] as const) {
            const mix = composeVisualMix({
              ...base,
              breathField,
              technique: { ...technique, theme },
              plate: { luminance: env.averageLuminance!, warmth: env.warmth!, maxOpacity: env.opacity },
            });
            const label = `${technique.id} / ${env.id} / theme ${theme} / ${breathField}`;
            // The plate never lights the backdrop past the target luma…
            expect(env.averageLuminance! * mix.plateOpacity, label).toBeLessThanOrEqual(TARGET_PLATE_LUMA);
            // …the countdown always has its scrim, and the grade stays a grade.
            expect(mix.focusScrim, label).toBeGreaterThanOrEqual(0.3);
            expect(mix.plateGrade.alpha, label).toBeLessThanOrEqual(0.28);
          }
        }
      }
    }
  });
});

describe('sceneComplexity', () => {
  it('orders the shipped techniques by density', () => {
    const byId = Object.fromEntries(TECHNIQUES.map((t) => [t.id, sceneComplexity(t, 'off')]));
    expect(byId['prana-flow']).toBeGreaterThan(byId['nadi-shodhana']);
    expect(sceneComplexity(TECHNIQUES[0], 'hdr')).toBeGreaterThan(sceneComplexity(TECHNIQUES[0], 'off'));
  });
});

describe('plate warmth data', () => {
  it('every photo plate has a measured temperature in range', () => {
    for (const env of plates) {
      expect(env.warmth, env.id).toBeTypeOf('number');
      expect(Math.abs(env.warmth!), env.id).toBeLessThanOrEqual(1);
    }
  });

  it('theme temperatures read the way they look', () => {
    expect(warmthOf(THEME_GRADE_RGB[1])).toBeGreaterThan(0.5); // golden
    expect(warmthOf(THEME_GRADE_RGB[2])).toBeLessThan(-0.5); // ocean
  });
});
