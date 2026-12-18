import type { BreathPhase } from '../hooks/useBreathTimer';
import type { InstructorClipKind } from '../lib/instructorSync';
import clipManifest from './instructorClips.generated.json' with { type: 'json' };

export interface InstructorClip {
  src: string;
  label: string;
}

interface GeneratedClipInfo {
  name: string;
  duration: number;
  width: number;
  height: number;
  hasAudio: boolean;
}

const CLIP_MANIFEST = clipManifest as Record<string, GeneratedClipInfo>;

/**
 * A single phase performance. Clips are authored as FULL-PHASE performances:
 * the movement runs from progress 0 (first frame) to 1 (last frame), so the
 * runtime locks them to the breath countdown via playbackRate + proportional
 * seek. `duration` is the intrinsic authored length (seconds).
 */
export interface InstructorPhaseClip {
  /** mp4 (h264) — universal fallback. Also used for the availability probe. */
  src: string;
  /** webm (vp9) — preferred where supported. */
  webm?: string;
  /** First-frame poster, shown while the video buffers. */
  poster?: string;
  /** Intrinsic authored duration in seconds, sourced from instructorClips.generated.json. */
  duration: number;
  label: string;
  /**
   * `motion`: a full-phase performance, timer-locked via playbackRate + seek.
   * `hold`: a still pose that loops at natural speed (1×) for however long the
   * phase lasts — never time-stretched.
   */
  kind: InstructorClipKind;
}

export type InstructorPhaseClips = Record<BreathPhase, InstructorPhaseClip>;

export interface InstructorStyle {
  id: string;
  label: string;
  clips: InstructorPhaseClips;
}

const clip = (
  base: string,
  label: string,
  kind: InstructorClipKind = 'motion',
): InstructorPhaseClip => {
  const info = CLIP_MANIFEST[base];
  if (!info) {
    throw new Error(
      `instructorVideos.ts: clip "${base}" is not in instructorClips.generated.json — ` +
        `run \`npm run media:instructor\` after adding assets/video/${base}.mp4`,
    );
  }
  return {
    src: `instructor/${base}.mp4`,
    webm: `instructor/${base}.webm`,
    poster: `instructor/${base}.webp`,
    duration: info.duration,
    label,
    kind,
  };
};

/**
 * Default "serene" instructor: filmed guide who raises her arms on the inhale,
 * holds overhead, lowers on the exhale, and rests still. Source mp4s live in
 * assets/video/ and are encoded into public/instructor/ (mp4 + vp9/opus webm +
 * webp poster) by `npm run media:instructor`, which also probes each clip's
 * real duration into instructorClips.generated.json. `still_arms_up` (a wider
 * V-shape hold) is shipped as an alternate for hold1 — swap it in here if the
 * overhead hold reads too tall.
 */
const SERENE: InstructorStyle = {
  id: 'serene',
  label: 'Serene guide',
  clips: {
    inhale: clip('raise_arms', 'Inhale · arms rise'),
    hold1: clip('arms_up', 'Hold · arms high', 'hold'),
    exhale: clip('lower_arms', 'Exhale · arms lower'),
    hold2: clip('still_arms_down', 'Hold · stillness', 'hold'),
  },
};

const SEATED: InstructorStyle = {
  id: 'seated',
  label: 'Seated guide',
  clips: {
    inhale: clip('seated_inhale', 'Inhale · arms rise (seated)'),
    hold1: clip('seated_hold_up', 'Hold · arms high (seated)', 'hold'),
    exhale: clip('seated_exhale', 'Exhale · arms lower (seated)'),
    hold2: clip('seated_hold_down', 'Hold · stillness (seated)', 'hold'),
  },
};

const WARRIOR: InstructorStyle = {
  id: 'warrior',
  label: 'Warrior guide',
  clips: {
    inhale: clip('warrior', 'Warrior · inhale'),
    hold1: clip('warrior', 'Warrior · hold', 'hold'),
    exhale: clip('warrior', 'Warrior · exhale'),
    hold2: clip('warrior', 'Warrior · rest', 'hold'),
  },
};

const TREE: InstructorStyle = {
  id: 'tree',
  label: 'Tree guide',
  clips: {
    inhale: clip('tree', 'Tree · inhale'),
    hold1: clip('tree', 'Tree · hold', 'hold'),
    exhale: clip('tree', 'Tree · exhale'),
    hold2: clip('tree', 'Tree · rest', 'hold'),
  },
};

const HEART: InstructorStyle = {
  id: 'heart',
  label: 'Heart-opening guide',
  clips: {
    inhale: clip('heart_opening', 'Heart · open'),
    hold1: clip('heart_opening', 'Heart · hold', 'hold'),
    exhale: clip('heart_opening', 'Heart · close'),
    hold2: clip('heart_opening', 'Heart · rest', 'hold'),
  },
};

const TAICHI: InstructorStyle = {
  id: 'taichi',
  label: 'Tai-chi guide',
  clips: {
    inhale: clip('taichi', 'Tai-chi · flow'),
    hold1: clip('taichi', 'Tai-chi · hold', 'hold'),
    exhale: clip('taichi', 'Tai-chi · flow'),
    hold2: clip('taichi', 'Tai-chi · rest', 'hold'),
  },
};

export const INSTRUCTOR_STYLES: Record<string, InstructorStyle> = {
  serene: SERENE,
  seated: SEATED,
  warrior: WARRIOR,
  tree: TREE,
  heart: HEART,
  taichi: TAICHI,
};

export const DEFAULT_INSTRUCTOR_STYLE = SERENE;

/** Explicit "no instructor video for this pose" (static poster / scene only). */
export const NO_INSTRUCTOR = 'none';

/**
 * Map a shader figurePose to an instructor style id, or `NO_INSTRUCTOR`.
 * Seated poses (0, 4) use the seated style.
 * Standing poses use matching styles where available.
 */
export const STYLE_BY_POSE: Readonly<Record<number, string>> = {
  0: 'seated',   // lotus / seated
  1: 'serene',   // mountain / tadasana
  2: 'taichi',   // tai-chi
  3: 'heart',    // heart-opening / arms-wide
  4: 'seated',   // seated
  5: 'warrior',  // warrior
  6: 'tree',     // tree
};

/** True when a pose has instructor footage (unmapped poses fall back to the default style). */
export function hasInstructorForPose(figurePose: number): boolean {
  return STYLE_BY_POSE[figurePose] !== NO_INSTRUCTOR;
}

export function getInstructorStyleForPose(figurePose: number): InstructorStyle {
  const id = STYLE_BY_POSE[figurePose];
  return (id && INSTRUCTOR_STYLES[id]) || DEFAULT_INSTRUCTOR_STYLE;
}

export function getPhaseClip(
  style: InstructorStyle,
  phase: BreathPhase,
): InstructorPhaseClip {
  return style.clips[phase];
}

// ---- Back-compat: pose-indexed single clip + availability probe ------------
export function getInstructorClipForPose(figurePose: number): InstructorClip {
  const c = getInstructorStyleForPose(figurePose).clips.inhale;
  return { src: c.src, label: c.label };
}

/** Clip used to probe whether instructor assets are available on this deployment. */
export const INSTRUCTOR_PROBE_CLIP = SERENE.clips.inhale.src;
