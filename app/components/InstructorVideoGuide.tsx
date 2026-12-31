'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  getInstructorStyleForPose,
  getPhaseClip,
  type InstructorPhaseClip,
} from '../data/instructorVideos';
import { resolveAssetUrl } from '../lib/resolveAssetUrl';
import {
  SYNC_MIN_PHASE_SEC,
  clamp,
  computePlaybackRate,
  computeStartTime,
  needsFastForward,
} from '../lib/instructorSync';
import type { BreathPhase, PhaseSnapshot } from '../hooks/useBreathTimer';
import type {
  InstructorLayout,
  InstructorPipCorner,
  InstructorPipSize,
} from '../types/instructorVideo';

interface InstructorVideoGuideProps {
  enabled: boolean;
  layout: InstructorLayout;
  pipSize: InstructorPipSize;
  pipCorner: InstructorPipCorner;
  pipDragOffset: { x: number; y: number };
  audioEnabled: boolean;
  /** When voice guidance is on, instructor audio is suppressed to avoid overlap */
  voiceGuidanceEnabled: boolean;
  figurePose: number;
  isRunning: boolean;
  /**
   * Frame governor's verdict (`renderer.diagnostics?.instructorVideoEnabled`).
   * False = both video layers are paused and the poster is shown instead, so
   * the page stops decoding under GPU/CPU pressure. Missing = allowed.
   */
  governorAllowsVideo?: boolean;
  /** Current breath phase from useBreathTimer */
  currentPhase: BreathPhase;
  /**
   * Reads the breath schedule at the calling instant. The sync loop calls this
   * inside its own frame so the clip locks to the monotonic timeline rather
   * than to values React rendered one frame ago.
   */
  getPhaseSnapshot: () => PhaseSnapshot;
  /** 0→1 breath energy; gently brightens the figure */
  intensity: number;
  onDragOffset: (offset: { x: number; y: number }) => void;
  /** Underlay video opacity from the composition mix (backs off on dense scenes). */
  underlayOpacity?: number;
  /** CSS brightness() for the figure, from composeVisualMix; defaults to following `intensity`. */
  brightness?: number;
  /**
   * The GPU media compositor samples this underlay on the scene canvas (#110):
   * the DOM copy stays mounted — it still decodes and syncs — but draws nothing.
   */
  gpuSampled?: boolean;
  /** Hands the front / fading-out `<video>` elements to the compositor. */
  registerVideo?: (slot: 'front' | 'back', element: HTMLVideoElement | null) => void;
}

// The clips are 16:9, so the PiP box is 16:9 too and the whole frame shows —
// a portrait box with object-cover cropped away ~58% of the width, clipping
// arms raised in a wide V. Widths are larger than the old portrait box to keep
// the figure a readable height (small screens are forced to `sm` by the mix).
const PIP_ASPECT = 'aspect-video';
const PIP_WIDTH: Record<InstructorPipSize, string> = {
  sm: 'w-[144px]',
  md: 'w-[192px]',
  lg: 'w-[240px]',
};

const CORNER_POSITION: Record<InstructorPipCorner, string> = {
  'top-left':
    'top-[max(5.5rem,calc(env(safe-area-inset-top)+4.5rem))] left-[max(1rem,env(safe-area-inset-left))]',
  'top-right':
    'top-[max(5.5rem,calc(env(safe-area-inset-top)+4.5rem))] right-[max(1rem,env(safe-area-inset-right))]',
  'bottom-left':
    'bottom-[max(11rem,calc(env(safe-area-inset-bottom)+10rem))] left-[max(1rem,env(safe-area-inset-left))]',
  'bottom-right':
    'bottom-[max(11rem,calc(env(safe-area-inset-bottom)+10rem))] right-[max(1rem,env(safe-area-inset-right))]',
};

const CROSSFADE_MS = 320;
const RATE_APPLY_EPS = 0.02;
const IDLE_RATE_EPS = 0.01;

interface Slot {
  clip: InstructorPhaseClip;
  id: number;
}

interface SyncState {
  isRunning: boolean;
  /** Seconds into the current phase, sampled fresh from the breath schedule. */
  phaseElapsedSec: number;
  phaseDurationSec: number;
}

const InstructorVideoGuide: React.FC<InstructorVideoGuideProps> = ({
  enabled,
  layout,
  pipSize,
  pipCorner,
  pipDragOffset,
  audioEnabled,
  voiceGuidanceEnabled,
  figurePose,
  isRunning,
  governorAllowsVideo = true,
  currentPhase,
  getPhaseSnapshot,
  intensity,
  onDragOffset,
  underlayOpacity = 0.22,
  brightness,
  gpuSampled = false,
  registerVideo,
}) => {
  const style = getInstructorStyleForPose(figurePose);
  const styleId = style.id;
  const effectiveMuted = !audioEnabled || voiceGuidanceEnabled;

  // Two stacked clips: `front` (newest, fading in) over `back` (previous, fading out).
  const [front, setFront] = useState<Slot>(() => ({
    clip: getPhaseClip(style, currentPhase),
    id: 0,
  }));
  const [back, setBack] = useState<Slot | null>(null);
  const [loadError, setLoadError] = useState(false);
  // Collapsed PiP unmounts its <video> elements, so it stops decoding too.
  const [collapsed, setCollapsed] = useState(false);
  // Collapsing remounts the toggle button, so focus has to be handed to the new one.
  const toggleRef = useRef<HTMLButtonElement>(null);
  const refocusToggleRef = useRef(false);

  useEffect(() => {
    if (!refocusToggleRef.current) return;
    refocusToggleRef.current = false;
    toggleRef.current?.focus();
  }, [collapsed]);

  const dragOriginRef = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);

  // Imperative handles for the rAF sync loop (front video remounts each phase).
  const frontElRef = useRef<HTMLVideoElement | null>(null);
  const frontClipRef = useRef<InstructorPhaseClip>(front.clip);
  const snapshotRef = useRef(getPhaseSnapshot);
  const isRunningRef = useRef(isRunning);
  const governorAllowsRef = useRef(governorAllowsVideo);
  const stackRef = useRef<HTMLDivElement | null>(null);
  const mutedRef = useRef(effectiveMuted);
  const lastPhaseKeyRef = useRef(`${styleId}:${currentPhase}`);
  const fadeTimerRef = useRef<number | null>(null);
  const registerVideoRef = useRef(registerVideo);

  useEffect(() => {
    registerVideoRef.current = registerVideo;
  }, [registerVideo]);

  useEffect(() => {
    snapshotRef.current = getPhaseSnapshot;
  }, [getPhaseSnapshot]);

  useEffect(() => {
    isRunningRef.current = isRunning;
  }, [isRunning]);

  useEffect(() => {
    governorAllowsRef.current = governorAllowsVideo;
  }, [governorAllowsVideo]);

  /** Samples the shared breath timeline at this exact instant. */
  const readSyncState = useCallback((): SyncState => {
    const snap = snapshotRef.current();
    return {
      isRunning: isRunningRef.current,
      phaseElapsedSec: snap.phaseElapsedSec,
      phaseDurationSec: snap.phaseDurationSec,
    };
  }, []);

  useEffect(() => {
    mutedRef.current = effectiveMuted;
    const v = frontElRef.current;
    if (v) {
      v.muted = effectiveMuted;
      if (!effectiveMuted) v.volume = 0.55;
    }
  }, [effectiveMuted]);

  // Phase / style change → cross-fade a fresh clip into the front layer.
  useEffect(() => {
    if (!enabled) return;
    const key = `${styleId}:${currentPhase}`;
    if (key === lastPhaseKeyRef.current) return;
    lastPhaseKeyRef.current = key;

    const next = getPhaseClip(style, currentPhase);
    frontClipRef.current = next;

    setFront((prev) => {
      // Only the previous clip needs to linger for the fade; if the same file is
      // reused across phases the rAF loop just re-seeks it (no remount).
      if (prev.clip.src !== next.src) {
        setBack({ clip: prev.clip, id: prev.id });
        if (fadeTimerRef.current) window.clearTimeout(fadeTimerRef.current);
        fadeTimerRef.current = window.setTimeout(() => setBack(null), CROSSFADE_MS);
      }
      return { clip: next, id: prev.id + 1 };
    });
  }, [enabled, styleId, currentPhase, style]);

  const playing = enabled && governorAllowsVideo && !(layout === 'pip' && collapsed);

  // Governor shed the video: stop decoding on both layers (front and the
  // fading-out back clip). The poster overlay below covers the frozen frame.
  useEffect(() => {
    if (governorAllowsVideo) return;
    stackRef.current?.querySelectorAll('video').forEach((v) => v.pause());
  }, [governorAllowsVideo, enabled, front.id, back?.id]);

  // Single rAF loop drives the front clip into lockstep with the countdown.
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const tick = () => {
      const v = frontElRef.current;
      const clip = frontClipRef.current;
      const st = readSyncState();
      if (v && clip && v.readyState >= 1) {
        const synced = st.isRunning && st.phaseDurationSec > SYNC_MIN_PHASE_SEC;
        if (synced) {
          if (v.readyState >= 2) {
            const action = computePlaybackRate({
              phaseElapsedSec: st.phaseElapsedSec,
              phaseDurationSec: st.phaseDurationSec,
              clipDuration: clip.duration,
              currentTime: v.currentTime,
              kind: clip.kind,
            });
            if ('seekTo' in action) {
              v.loop = false;
              try { v.currentTime = action.seekTo; } catch { /* seeking guard */ }
              // A paused clip that only ever seeks falls behind again and never starts.
              if (v.paused && !needsFastForward(st.phaseDurationSec, clip.duration)) {
                v.play().catch(() => {});
              }
            } else {
              v.loop = action.loop === true;
              if (Math.abs(v.playbackRate - action.rate) > RATE_APPLY_EPS) {
                v.playbackRate = action.rate;
              }
              if (action.freeze) {
                // Parked on the end pose: play() on an ended clip would restart it.
                if (!v.paused) v.pause();
              } else if (v.paused) {
                v.play().catch(() => {});
              }
            }
          }
        } else {
          if (st.isRunning) {
            // Running, but the phase is too short to sync (e.g. a 0 s hold): ambient loop.
            v.loop = true;
            if (Math.abs(v.playbackRate - 1) > IDLE_RATE_EPS) v.playbackRate = 1;
            if (v.paused) v.play().catch(() => {});
          } else {
            // Session paused: hold the current frame. Looping here replayed e.g.
            // the arms-rising inhale clip and snapped it back over and over.
            v.loop = false;
            if (!v.paused) v.pause();
          }
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, readSyncState]);

  useEffect(
    () => () => {
      if (fadeTimerRef.current) window.clearTimeout(fadeTimerRef.current);
    },
    [],
  );

  const setFrontEl = useCallback((el: HTMLVideoElement | null) => {
    frontElRef.current = el;
    registerVideoRef.current?.('front', el);
    if (el) {
      el.muted = mutedRef.current;
      if (!mutedRef.current) el.volume = 0.55;
      // Seek straight to the live position so a fresh phase clip never flashes
      // its first frame before the rAF catches up.
      const st = readSyncState();
      if (st.isRunning && st.phaseDurationSec > SYNC_MIN_PHASE_SEC) {
        try {
          el.currentTime = computeStartTime(
            st.phaseElapsedSec,
            st.phaseDurationSec,
            frontClipRef.current.duration,
            frontClipRef.current.kind,
          );
        } catch { /* not ready */ }
      }
      // A fresh clip while paused (or shed) stays on its first frame/poster.
      if (isRunningRef.current && governorAllowsRef.current) el.play().catch(() => {});
      else el.pause();
    }
  }, [readSyncState]);

  const setBackEl = useCallback((el: HTMLVideoElement | null) => {
    registerVideoRef.current?.('back', el);
  }, []);

  const handleError = useCallback(() => setLoadError(true), []);

  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (layout !== 'pip') return;
      e.currentTarget.setPointerCapture(e.pointerId);
      dragOriginRef.current = {
        x: e.clientX,
        y: e.clientY,
        ox: pipDragOffset.x,
        oy: pipDragOffset.y,
      };
    },
    [layout, pipDragOffset.x, pipDragOffset.y],
  );

  const onPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const origin = dragOriginRef.current;
      if (!origin) return;
      onDragOffset({
        x: origin.ox + (e.clientX - origin.x),
        y: origin.oy + (e.clientY - origin.y),
      });
    },
    [onDragOffset],
  );

  const onPointerUp = useCallback(() => {
    dragOriginRef.current = null;
  }, []);

  if (!enabled || loadError) return null;

  const videoClass =
    'absolute inset-0 h-full w-full object-cover select-none pointer-events-none';

  const renderVideo = (slot: Slot, isFront: boolean) => (
    <video
      key={slot.id}
      ref={isFront ? setFrontEl : setBackEl}
      className={`${videoClass} ${isFront ? 'instructor-fade-in' : ''}`}
      playsInline
      muted
      preload="auto"
      poster={slot.clip.poster ? resolveAssetUrl(slot.clip.poster) : undefined}
      disablePictureInPicture
      onError={isFront ? handleError : undefined}
    >
      {slot.clip.webm && <source src={resolveAssetUrl(slot.clip.webm)} type="video/webm" />}
      <source src={resolveAssetUrl(slot.clip.src)} type="video/mp4" />
    </video>
  );

  // On the GPU the compositor applies brightness / saturation / blur itself.
  const domDrawsUnderlay = !(layout === 'underlay' && gpuSampled);
  // Breath energy gently brightens the figure (kept subtle to avoid flicker).
  const stack = (
    <div
      ref={stackRef}
      className="absolute inset-0"
      style={domDrawsUnderlay ? { filter: `brightness(${(brightness ?? 0.9 + 0.18 * clamp(intensity, 0, 1)).toFixed(3)})` } : undefined}
    >
      {back && renderVideo(back, false)}
      {renderVideo(front, true)}
      {!governorAllowsVideo && front.clip.poster && (
        // eslint-disable-next-line @next/next/no-img-element -- static export; plain poster still
        <img
          src={resolveAssetUrl(front.clip.poster)}
          alt=""
          data-testid="instructor-poster"
          className={videoClass}
        />
      )}
    </div>
  );

  if (layout === 'underlay') {
    // With `gpuSampled` the same tree stays mounted (no <video> remount, so the
    // clips keep decoding in sync for the compositor) but draws nothing: the
    // GPU applies the blur, saturation, brightness and the dark radial.
    return (
      <div
        className="pointer-events-none absolute inset-0 z-[1] overflow-hidden"
        style={gpuSampled ? { opacity: 0 } : undefined}
        aria-hidden
        data-testid="instructor-underlay"
        data-gpu-sampled={gpuSampled ? 'true' : 'false'}
      >
        <div
          className={gpuSampled ? 'absolute inset-0' : 'absolute inset-0 scale-105 blur-md saturate-75 transition-opacity duration-1000'}
          style={{ opacity: gpuSampled ? 1 : underlayOpacity }}
        >
          {stack}
        </div>
        {!gpuSampled && (
          <div
            className="absolute inset-0"
            style={{
              background:
                'radial-gradient(ellipse at center, rgba(5,1,10,0.25) 0%, rgba(5,1,10,0.72) 100%)',
            }}
          />
        )}
      </div>
    );
  }

  const toggleButton = (
    <button
      ref={toggleRef}
      type="button"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        refocusToggleRef.current = document.activeElement === e.currentTarget;
        setCollapsed((c) => !c);
      }}
      aria-expanded={!collapsed}
      aria-label={collapsed ? 'Show instructor guide' : 'Hide instructor guide'}
      className="pointer-events-auto rounded-full border border-white/20 bg-black/50 px-2 py-0.5 text-[9px] tracking-widest text-white/70 backdrop-blur-sm hover:bg-black/70"
    >
      {collapsed ? 'GUIDE ▸' : '—'}
    </button>
  );

  if (collapsed) {
    return <div className={`fixed z-[12] ${CORNER_POSITION[pipCorner]}`}>{toggleButton}</div>;
  }

  return (
    <div
      className={`fixed z-[12] touch-none select-none ${CORNER_POSITION[pipCorner]} ${PIP_WIDTH[pipSize]}`}
      style={{ transform: `translate(${pipDragOffset.x}px, ${pipDragOffset.y}px)` }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
    >
      <div className={`relative ${PIP_ASPECT} overflow-hidden rounded-2xl border border-white/25 bg-black/40 shadow-lg shadow-black/50 backdrop-blur-sm`}>
        {/* Decorative, so hidden from assistive tech. The toggle stays outside: it is a real control. */}
        <div aria-hidden="true">{stack}</div>
        <div className="absolute right-1 top-1">{toggleButton}</div>
      </div>
      <p aria-hidden="true" className="mt-1 text-center text-[8px] tracking-widest text-white/50 pointer-events-none">
        GUIDE
      </p>
    </div>
  );
};

export default InstructorVideoGuide;
