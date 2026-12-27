'use client';

import React, { useState } from 'react';
import type { BreathPhase } from '../../hooks/useBreathTimer';
import { PHASE_MESSAGES } from '../../hooks/useVoiceGuidance';

interface PhaseAnnouncerProps {
  isRunning: boolean;
  currentPhase: BreathPhase;
  /** Length of the current phase, in seconds. */
  phaseSeconds: number;
  useSanskrit: boolean;
  /** True while voice guidance narrates phases, so they are not spoken twice. */
  voiceSpeaking: boolean;
}

const describePhase = (phase: BreathPhase, seconds: number, useSanskrit: boolean): string => {
  const message = PHASE_MESSAGES[phase][useSanskrit ? 'sanskrit' : 'en'];
  return `${message}, ${seconds} ${seconds === 1 ? 'second' : 'seconds'}`;
};

/**
 * Screen-reader narration of the breath phase. The live region stays mounted and
 * its text changes only on a phase change, never on a countdown tick.
 */
export default function PhaseAnnouncer({
  isRunning,
  currentPhase,
  phaseSeconds,
  useSanskrit,
  voiceSpeaking,
}: PhaseAnnouncerProps) {
  const phase = isRunning && !voiceSpeaking ? currentPhase : null;
  const [announcement, setAnnouncement] = useState<{ phase: BreathPhase | null; text: string }>({
    phase: null,
    text: '',
  });

  // Captured once per phase (adjust-state-on-prop-change), so later renders in
  // the same phase leave the text, and therefore the screen reader, alone.
  if (announcement.phase !== phase) {
    setAnnouncement({ phase, text: phase ? describePhase(phase, phaseSeconds, useSanskrit) : '' });
  }

  return (
    <div className="sr-only" aria-live="polite" aria-atomic="true" data-testid="phase-announcer">
      {announcement.text}
    </div>
  );
}
