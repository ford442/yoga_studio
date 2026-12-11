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

  it('seated poses have no standing instructor; standing poses use serene', () => {
    for (const pose of [0, 4]) expect(STYLE_BY_POSE[pose]).toBe(NO_INSTRUCTOR);
    for (const pose of [1, 2, 3, 5, 6]) expect(STYLE_BY_POSE[pose]).toBe('serene');
  });
});
