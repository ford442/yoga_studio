import { describe, expect, it } from 'vitest';
import { TECHNIQUES } from '../techniques';
import {
  INSTRUCTOR_STYLES,
  NO_INSTRUCTOR,
  STYLE_BY_POSE,
  getInstructorStyleForPose,
  hasInstructorForPose,
} from '../instructorVideos';
import manifest from '../instructorClips.generated.json' with { type: 'json' };

const PHASES = ['inhale', 'hold1', 'exhale', 'hold2'] as const;

describe('instructor style per technique', () => {
  it.each(TECHNIQUES.map((t) => [t.id, t.figurePose] as const))(
    '%s (pose %i) resolves to a valid style or explicit none',
    (_id, pose) => {
      const mapped = STYLE_BY_POSE[pose];
      expect(mapped, `pose ${pose} must be mapped explicitly`).toBeDefined();
      if (mapped === NO_INSTRUCTOR) {
        expect(hasInstructorForPose(pose)).toBe(false);
        return;
      }
      expect(hasInstructorForPose(pose)).toBe(true);
      const style = INSTRUCTOR_STYLES[mapped];
      expect(style).toBeDefined();
      expect(getInstructorStyleForPose(pose)).toBe(style);
      for (const phase of PHASES) {
        const clip = style.clips[phase];
        const name = clip.src.replace(/^instructor\//, '').replace(/\.mp4$/, '');
        expect(manifest).toHaveProperty(name);
      }
    },
  );

  it('maps each pose to its matching footage', () => {
    expect(STYLE_BY_POSE).toEqual({
      0: 'seated',
      1: 'serene',
      2: 'taichi',
      3: 'heart',
      4: 'seated',
      5: 'warrior',
      6: 'tree',
    });
  });
});
