import { describe, expect, it } from 'vitest';
import {
  buildMediaParams,
  MEDIA_BINDINGS,
  MEDIA_PARAMS_FIELDS,
  MEDIA_PARAMS_LAYOUT,
  mediaBindingIndex,
  UNIFORM_BUFFER_SIZE,
  UNIFORM_FIELDS,
  type MediaParamsValues,
} from '../shaderContract';

/**
 * Group 0 is the contract every sacred-* scene, the overlay, the breath field
 * and the media compositor bind. The compositor (#110) adds groups 1–2 and
 * must never move it: these tests fail on any drift, not just a size change.
 */
describe('group 0 stays the 72-byte breath uniforms', () => {
  it('pins every field name, type and offset', () => {
    expect(UNIFORM_FIELDS.map((field) => `${field.name}:${field.type}@${field.offset}`)).toEqual([
      'time:f32@0',
      'breathPhase:f32@4',
      'intensity:f32@8',
      'chakraPhase:f32@12',
      'theme:f32@16',
      'mandalaStyle:f32@20',
      'phaseProgress:f32@24',
      'strengthLevel:f32@28',
      'mouse:vec2<f32>@32',
      'mouseStrength:f32@40',
      'chakraFocus:f32@44',
      'resolution:vec2<f32>@48',
      'geometryDensity:f32@56',
      'interference:f32@60',
      'figurePose:f32@64',
      'qualityPreset:f32@68',
    ]);
    expect(UNIFORM_BUFFER_SIZE).toBe(72);
  });

  it('keeps every media binding out of group 0', () => {
    for (const binding of MEDIA_BINDINGS) expect(binding.group).toBeGreaterThan(0);
  });
});

describe('media compositor contract (groups 1–2)', () => {
  it('derives a 16-byte aligned MediaParams layout (vec4s first, scalars packed after)', () => {
    expect(MEDIA_PARAMS_LAYOUT.align).toBe(16);
    expect(MEDIA_PARAMS_LAYOUT.size % 16).toBe(0);
    const offsets = Object.fromEntries(MEDIA_PARAMS_LAYOUT.fields.map((field) => [field.name, field.offset]));
    expect(offsets.plateUv).toBe(0);
    expect(offsets.videoUv).toBe(112);
    expect(offsets.plateOpacity).toBe(128);
    expect(offsets.videoShade).toBe(164);
    expect(MEDIA_PARAMS_LAYOUT.size).toBe(176);
  });

  it('packs vec4 and scalar fields at the derived offsets', () => {
    const values = Object.fromEntries(
      MEDIA_PARAMS_FIELDS.map((field) => [field.name, field.type === 'vec4<f32>' ? [0, 0, 0, 0] : 0]),
    ) as unknown as MediaParamsValues;
    const view = new DataView(
      buildMediaParams({ ...values, plateUv: [0.5, 0.75, 0.125, 0.25], scrimOpacity: 0.6, videoShade: 1 }),
    );
    expect(view.byteLength).toBe(MEDIA_PARAMS_LAYOUT.size);
    expect([0, 4, 8, 12].map((offset) => view.getFloat32(offset, true))).toEqual([0.5, 0.75, 0.125, 0.25]);
    expect(view.getFloat32(136, true)).toBeCloseTo(0.6);
    expect(view.getFloat32(164, true)).toBe(1);
  });

  it('gives every binding point exactly one declaration', () => {
    const keys = MEDIA_BINDINGS.map((binding) => `${binding.group}:${binding.binding}`);
    expect(new Set(keys).size).toBe(keys.length);
    // Group 2 is per pass, but the numbers stay distinct so the one module never aliases a binding.
    expect(MEDIA_BINDINGS.filter((binding) => binding.group === 2).every((binding) => 'pass' in binding)).toBe(true);
  });

  it('looks up group-2 texture bindings by WGSL name', () => {
    expect(mediaBindingIndex('plateTex')).toBe(0);
    expect(mediaBindingIndex('videoTex')).toBe(2);
    expect(mediaBindingIndex('sceneTex')).toBe(4);
  });
});
