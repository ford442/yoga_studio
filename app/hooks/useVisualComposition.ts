'use client';

import { useMemo, useSyncExternalStore, type CSSProperties } from 'react';
import { ENVIRONMENT_BY_ID } from '../data/environments';
import { TARGET_PLATE_LUMA, composeVisualMix, type CompositionInput, type VisualMix } from '../lib/visualComposition';
import type { EnvironmentId } from '../types/environment';
import type { InstructorVideoSettings } from '../types/instructorVideo';
import type { BreathFieldMode } from '../types/renderer';
import type { SessionMode } from '../types/sessionMode';

export const SMALL_SCREEN_QUERY = '(max-width: 640px)';

const subscribeSmallScreen = (onChange: () => void) => {
  if (typeof window === 'undefined' || !window.matchMedia) return () => {};
  const mq = window.matchMedia(SMALL_SCREEN_QUERY);
  mq.addEventListener('change', onChange);
  return () => mq.removeEventListener('change', onChange);
};
const getSmallScreen = () =>
  typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia(SMALL_SCREEN_QUERY).matches;

/** Phone-sized viewport; `false` during prerender. */
export function useSmallScreen(): boolean {
  return useSyncExternalStore(subscribeSmallScreen, getSmallScreen, () => false);
}

interface UseVisualCompositionArgs {
  mode: Pick<SessionMode, 'strengthLevel' | 'geometryDensity' | 'interference' | 'shaderPath' | 'theme'>;
  environmentId: EnvironmentId;
  breathField: BreathFieldMode;
  lighterVisuals: boolean;
  instructor: Pick<InstructorVideoSettings, 'enabled' | 'layout' | 'pipSize'>;
  /** `renderer.diagnostics?.instructorVideoEnabled`; missing = allowed. */
  governorAllowsVideo?: boolean;
  /** Shared breath intensity from `useSession()`; omitted = resting. */
  breathIntensity?: number;
}

/**
 * Feeds `composeVisualMix` from live page state and returns the mix plus the
 * CSS custom properties the layer classes in globals.css read.
 */
export function useVisualComposition({
  mode,
  environmentId,
  breathField,
  lighterVisuals,
  instructor,
  governorAllowsVideo = true,
  breathIntensity,
}: UseVisualCompositionArgs): { mix: VisualMix; cssVars: CSSProperties } {
  const smallScreen = useSmallScreen();
  const { strengthLevel, geometryDensity, interference, shaderPath, theme } = mode;
  const { enabled, layout, pipSize } = instructor;

  return useMemo(() => {
    const env = ENVIRONMENT_BY_ID[environmentId];
    const plate: CompositionInput['plate'] =
      env && env.id !== 'none' && (env.imageSrc || env.gradientCss)
        ? {
            luminance: env.averageLuminance ?? TARGET_PLATE_LUMA,
            warmth: env.warmth ?? 0,
            maxOpacity: env.opacity,
          }
        : null;
    const mix = composeVisualMix({
      technique: { strengthLevel, geometryDensity, interference, shaderPath, theme },
      breathField,
      plate,
      lighterVisuals,
      smallScreen,
      instructor: { enabled, layout, pipSize },
      governorAllowsVideo,
      breathIntensity,
    });
    const cssVars = {
      '--scene-blend': mix.sceneBlend,
      '--wash-opacity': mix.washOpacity.toFixed(3),
      '--focus-scrim': mix.focusScrim.toFixed(3),
      '--breath-lift': mix.breathLift.toFixed(3),
    } as CSSProperties;
    return { mix, cssVars };
  }, [
    environmentId,
    strengthLevel,
    geometryDensity,
    interference,
    shaderPath,
    theme,
    breathField,
    lighterVisuals,
    smallScreen,
    enabled,
    layout,
    pipSize,
    governorAllowsVideo,
    breathIntensity,
  ]);
}
