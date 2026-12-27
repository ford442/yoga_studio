'use client';

import React, { useId } from 'react';
import ExportStats from '../../components/ExportStats';

interface StatsHeaderProps {
  todayMinutes: number;
  todayBreaths: number;
  currentStreak: number;
  onOpenTrends: () => void;
  /** False until stored history has been read; the tiles show a dash instead of a misleading 0. */
  loaded?: boolean;
}

const PENDING = '–';

export default function StatsHeader({ todayMinutes, todayBreaths, currentStreak, onOpenTrends, loaded = true }: StatsHeaderProps) {
  const valuesId = useId();
  const actionId = useId();

  return (
    <div className="fixed top-0 inset-x-0 z-30 px-4 pt-[max(1rem,env(safe-area-inset-top))] pb-2 bg-gradient-to-b from-black/55 to-transparent">
      <div className="max-w-md mx-auto flex items-start justify-between gap-3">
        <div className="rounded-2xl bg-black/20 backdrop-blur-md border border-white/10 px-3 py-2">
          <h1 className="text-lg font-light tracking-[3px] text-white [text-shadow:0_1px_8px_rgba(0,0,0,0.8)]">SACRED BREATH</h1>
          <p className="text-white/75 text-[10px] tracking-widest [text-shadow:0_1px_6px_rgba(0,0,0,0.8)]">meditate • align • flow</p>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" onClick={onOpenTrends} // Named by the visible numbers plus the action: a bare label would hide the numbers.
            aria-labelledby={`${valuesId} ${actionId}`} aria-busy={!loaded} data-stats-loaded={loaded} className="flex items-center gap-1 rounded-2xl focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-300">
            <span id={valuesId} className="contents">
              <span className="rounded-2xl bg-black/20 backdrop-blur-md border border-white/10 px-2.5 py-2 leading-none">
                <span className="block text-cyan-300/95 text-sm tabular-nums [text-shadow:0_1px_8px_rgba(0,0,0,0.8)]">{loaded ? todayMinutes : PENDING}</span>
                <span className="block text-white/75 text-[9px] tracking-wider mt-1 [text-shadow:0_1px_6px_rgba(0,0,0,0.8)]">MIN TODAY</span>
              </span>
              <span className="rounded-2xl bg-black/20 backdrop-blur-md border border-white/10 px-2.5 py-2 leading-none">
                <span className="block text-purple-300/95 text-sm tabular-nums [text-shadow:0_1px_8px_rgba(0,0,0,0.8)]">{loaded ? todayBreaths : PENDING}</span>
                <span className="block text-white/75 text-[9px] tracking-wider mt-1 [text-shadow:0_1px_6px_rgba(0,0,0,0.8)]">BREATHS</span>
              </span>
              <span className="rounded-2xl bg-black/20 backdrop-blur-md border border-white/10 px-2.5 py-2 leading-none">
                <span className="block text-orange-300/95 text-sm tabular-nums [text-shadow:0_1px_8px_rgba(0,0,0,0.8)]">{loaded ? currentStreak : PENDING}🔥</span>
                <span className="block text-white/75 text-[9px] tracking-wider mt-1 [text-shadow:0_1px_6px_rgba(0,0,0,0.8)]">STREAK</span>
              </span>
            </span>
          </button>
          <span id={actionId} hidden>Open practice trends</span>
          <ExportStats todayMinutes={todayMinutes} todayBreaths={todayBreaths} currentStreak={currentStreak} />
        </div>
      </div>
    </div>
  );
}
