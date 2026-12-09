'use client';

import React, { useEffect, useRef, useState } from 'react';
import { ENVIRONMENT_BY_ID } from '../data/environments';
import { useEnvironmentLevels } from '../hooks/useEnvironmentLevels';
import { resolveAssetUrl } from '../lib/resolveAssetUrl';
import type { EnvironmentId } from '../types/environment';

interface EnvironmentBackgroundProps {
  environmentId: EnvironmentId;
  theme: number;
  chakraPhase: number;
  /** Settings kill switch for the gpu-chores levels pass. */
  gpuComputeEnabled?: boolean;
  /**
   * Final opacity of the active plate from `composeVisualMix`; 0 removes the
   * layer entirely (lighter visuals). Defaults to the plate's own ceiling.
   */
  plateOpacity?: number;
  /** Colour grade pulling the plate toward the theme's temperature. */
  grade?: { color: string; alpha: number };
  kenBurns?: boolean;
}

/** Art-directed crops: portrait phones get 9:16, near-square viewports 1:1. */
const CROP_MEDIA: Array<[crop: string, media: string | undefined]> = [
  ['9x16', '(max-aspect-ratio: 3/4)'],
  ['1x1', '(max-aspect-ratio: 5/4)'],
  ['16x9', undefined],
];

const cropSrc = (imageSrc: string, crop: string, ext: string) =>
  resolveAssetUrl(imageSrc.replace(/-16x9\.jpg$/, `-${crop}.${ext}`));

const THEME_TINTS: Record<number, string> = {
  0: 'rgba(120, 90, 220, 0.22)',
  1: 'rgba(220, 160, 60, 0.20)',
  2: 'rgba(40, 140, 200, 0.22)',
  3: 'rgba(72, 202, 228, 0.20)',
};

const CHAKRA_TINTS: Record<number, string> = {
  0: 'rgba(34, 211, 238, 0.18)',
  1: 'rgba(168, 85, 247, 0.18)',
  2: 'rgba(251, 146, 60, 0.18)',
  3: 'rgba(139, 92, 246, 0.18)',
};

interface LayerState {
  id: EnvironmentId;
  visible: boolean;
}

const EnvironmentBackground: React.FC<EnvironmentBackgroundProps> = ({
  environmentId,
  theme,
  chakraPhase,
  gpuComputeEnabled = true,
  plateOpacity,
  grade,
  kenBurns = true,
}) => {
  const [layers, setLayers] = useState<LayerState[]>([{ id: environmentId, visible: true }]);
  const [trackedId, setTrackedId] = useState(environmentId);
  const prevIdRef = useRef(environmentId);

  // Cross-fade state machine, step 1: when the environment changes, fade out the
  // existing layers and stage the new one (hidden). Adjusting state while
  // rendering — rather than in an effect — avoids a cascading extra commit.
  if (environmentId !== trackedId) {
    setTrackedId(environmentId);
    setLayers((prev) => [
      ...prev.map((layer) => ({ ...layer, visible: false })),
      { id: environmentId, visible: false },
    ]);
  }

  // Step 2 (timers only): fade the staged layer in, then collapse to one layer.
  useEffect(() => {
    if (environmentId === prevIdRef.current) return;
    prevIdRef.current = environmentId;

    const raf = requestAnimationFrame(() => {
      setLayers((prev) => {
        if (!prev.length) return prev;
        const next = [...prev];
        next[next.length - 1] = { ...next[next.length - 1], visible: true };
        return next;
      });
    });

    const cleanup = window.setTimeout(() => {
      setLayers([{ id: environmentId, visible: true }]);
    }, 1400);

    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(cleanup);
    };
  }, [environmentId]);

  const env = ENVIRONMENT_BY_ID[environmentId];
  // Measured through gpu-chores (thumb + BT.709 histogram); falls back to the
  // plate's baked `averageLuminance` until — or unless — that lands.
  const levels = useEnvironmentLevels(env?.imageSrc, env?.averageLuminance, gpuComputeEnabled);
  const themeTint = THEME_TINTS[theme] ?? THEME_TINTS[0];
  const chakraTint = CHAKRA_TINTS[chakraPhase] ?? CHAKRA_TINTS[0];

  const hasContent = layers.some((layer) => layer.id !== 'none');
  if (!hasContent || plateOpacity === 0) return null;
  // Every layer (including one still fading out) scales by the active plate's mix.
  const opacityScale = env && plateOpacity !== undefined && env.opacity > 0 ? plateOpacity / env.opacity : 1;

  return (
    <div className="absolute inset-0 z-0 overflow-hidden bg-[#05010a]" aria-hidden>
      {layers.map((layer, index) => {
        const layerEnv = ENVIRONMENT_BY_ID[layer.id];
        if (layer.id === 'none') return null;

        const tintStyle: React.CSSProperties = {};
        if (layerEnv.tintByTheme && layerEnv.tintByChakra) {
          tintStyle.background = `linear-gradient(160deg, ${themeTint}, transparent 55%, ${chakraTint})`;
        } else if (layerEnv.tintByTheme) {
          tintStyle.background = `radial-gradient(ellipse at 50% 30%, ${themeTint}, transparent 70%)`;
        } else if (layerEnv.tintByChakra) {
          tintStyle.background = `radial-gradient(ellipse at 50% 60%, ${chakraTint}, transparent 65%)`;
        }

        return (
          <div
            key={`${layer.id}-${index}`}
            className="absolute inset-0 transition-opacity duration-[1400ms] ease-in-out"
            style={{ opacity: layer.visible ? 1 : 0 }}
          >
            {layerEnv.imageSrc ? (
              <picture>
                {CROP_MEDIA.flatMap(([crop, media]) =>
                  (['avif', 'webp'] as const).map((ext) => (
                    <source
                      key={`${crop}-${ext}`}
                      type={`image/${ext}`}
                      media={media}
                      srcSet={cropSrc(layerEnv.imageSrc!, crop, ext)}
                    />
                  )),
                )}
                <img
                  src={resolveAssetUrl(layerEnv.imageSrc)}
                  alt=""
                  draggable={false}
                  loading="lazy"
                  decoding="async"
                  className={`absolute inset-0 h-full w-full object-cover select-none pointer-events-none transition-opacity duration-1000 ${
                    layerEnv.kenBurns && kenBurns ? 'env-ken-burns' : ''
                  }`}
                  // Drawn `normal`: any other blend against the near-black base is black.
                  style={{ opacity: layerEnv.opacity * opacityScale }}
                />
              </picture>
            ) : layerEnv.gradientCss ? (
              <div
                className={`absolute inset-0 ${layerEnv.kenBurns && kenBurns ? 'env-ken-burns' : ''}`}
                style={{
                  background: layerEnv.gradientCss,
                  opacity: layerEnv.opacity * opacityScale,
                }}
              />
            ) : null}

            {(layerEnv.tintByTheme || layerEnv.tintByChakra) && (
              <div
                className="absolute inset-0 pointer-events-none transition-colors duration-700"
                style={{ ...tintStyle, mixBlendMode: layerEnv.blendMode }}
              />
            )}

            {grade && grade.alpha > 0.005 && (
              <div
                className="absolute inset-0 pointer-events-none transition-opacity duration-700"
                style={{ background: grade.color, opacity: grade.alpha, mixBlendMode: layerEnv.blendMode }}
              />
            )}

            <div
              className="absolute inset-0 pointer-events-none"
              style={{
                background: `radial-gradient(ellipse at center, transparent 30%, rgba(5,1,10,${levels.scrimOpacity.toFixed(3)}) 100%)`,
              }}
            />
          </div>
        );
      })}

      {env && (
        <div
          className="absolute inset-0 pointer-events-none"
          style={{
            background: 'linear-gradient(to bottom, rgba(0,0,0,0.35) 0%, transparent 25%, transparent 70%, rgba(0,0,0,0.45) 100%)',
          }}
        />
      )}
    </div>
  );
};

export default EnvironmentBackground;
