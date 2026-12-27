'use client';

import React, { useRef, useState } from 'react';
import type { BreathSettings } from '../../hooks/useBreathTimer';
import type { EnvironmentOverride } from '../../types/environment';
import type { InstructorVideoSettings } from '../../types/instructorVideo';
import type { RendererSettings, PerformanceMode } from '../../types/renderer';
import { ENVIRONMENTS } from '../../data/environments';
import type { SessionMode } from '../../types/sessionMode';
import type { MergeResult } from '../../lib/sessionLedger';
import { useModalFocus } from '../../hooks/useModalFocus';

interface SettingsDrawerProps {
  open: boolean;
  onClose: () => void;
  selectedMode: SessionMode;
  settings: BreathSettings;
  updateSettings: (next: Partial<BreathSettings>) => void;
  environmentOverride: EnvironmentOverride;
  setEnvironmentOverride: (next: EnvironmentOverride) => void;
  canUseInstructor: boolean;
  instructorSettings: InstructorVideoSettings;
  updateInstructorSettings: (patch: Partial<InstructorVideoSettings>) => void;
  rendererSettings: RendererSettings;
  updateRendererSettings: (patch: Partial<RendererSettings>) => void;
  effectivePerformanceMode: PerformanceMode;
  isPerformanceForced: boolean;
  /** Reads the saved history back as a JSON backup (rejects if it cannot). */
  exportLedgerJson: () => Promise<string>;
  /** Validates + merges a backup into saved history (rejects on a malformed file). */
  importLedgerJson: (json: string) => Promise<MergeResult>;
  /** Outcome of the last attempt to save history; null when it is working. */
  historyError: string | null;
}

const describeImport = (result: MergeResult): string => {
  const baseline = result.baseline === 'adopted'
    ? ' Imported baseline adopted.'
    : result.baseline === 'conflict'
      ? ' Baseline conflict kept local history.'
      : result.baseline === 'identical'
        ? ' Identical baseline skipped.'
        : '';
  return `${result.imported} imported, ${result.duplicates} duplicates, ${result.conflicts} timestamp conflicts, ${result.capDiscarded} discarded by the 500-session cap.${baseline}`;
};

export default function SettingsDrawer({
  open,
  onClose,
  selectedMode,
  settings,
  updateSettings,
  environmentOverride,
  setEnvironmentOverride,
  canUseInstructor,
  instructorSettings,
  updateInstructorSettings,
  rendererSettings,
  updateRendererSettings,
  effectivePerformanceMode,
  isPerformanceForced,
  exportLedgerJson,
  importLedgerJson,
  historyError,
}: SettingsDrawerProps) {
  const importInputRef = useRef<HTMLInputElement>(null);
  const [historyFeedback, setHistoryFeedback] = useState<string | null>(null);
  const dialogRef = useModalFocus<HTMLDivElement>(open, onClose);

  if (!open) return null;

  const handleExport = async () => {
    try {
      const url = URL.createObjectURL(new Blob([await exportLedgerJson()], { type: 'application/json' }));
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `sacred-breath-history-${new Date().toISOString().slice(0, 10)}.json`;
      anchor.click();
      // Revoke on a later task: some browsers start the download asynchronously.
      setTimeout(() => URL.revokeObjectURL(url), 0);
      setHistoryFeedback('History exported.');
    } catch (error) {
      setHistoryFeedback(error instanceof Error ? `Export failed: ${error.message}` : 'Export failed.');
    }
  };

  const handleImport = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      setHistoryFeedback(describeImport(await importLedgerJson(await file.text())));
    } catch (error) {
      setHistoryFeedback(error instanceof Error ? `Import rejected: ${error.message}` : 'Import rejected.');
    }
  };

  return (
    <div className="fixed inset-0 bg-black/70 z-50 flex items-end">
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="settings-title" className="bg-[#0f081f] w-full max-w-md max-h-[90dvh] overflow-y-auto mx-auto rounded-t-3xl p-6 text-white">
        <h2 id="settings-title" className="text-2xl font-light mb-6">Customize Breath</h2>

        <div className="mb-8">
          <p className="text-sm text-white/60 mb-3 tracking-wider">ENVIRONMENT</p>
          <div className="flex flex-wrap gap-2 mb-3" role="group" aria-label="Environment">
            <button
              aria-pressed={environmentOverride === 'auto'}
              onClick={() => setEnvironmentOverride('auto')}
              className={`px-3 py-2 rounded-xl text-xs tracking-wider border transition-all ${
                environmentOverride === 'auto'
                  ? 'bg-purple-500/30 border-purple-300 text-purple-100'
                  : 'bg-white/5 border-white/15 text-white/70 hover:bg-white/10'
              }`}
            >
              AUTO (MODE)
            </button>
            {ENVIRONMENTS.map((env) => (
              <button
                key={env.id}
                aria-pressed={environmentOverride === env.id}
                onClick={() => setEnvironmentOverride(env.id)}
                className={`px-3 py-2 rounded-xl text-xs tracking-wider border transition-all ${
                  environmentOverride === env.id
                    ? 'bg-purple-500/30 border-purple-300 text-purple-100'
                    : 'bg-white/5 border-white/15 text-white/70 hover:bg-white/10'
                }`}
              >
                <span aria-hidden="true">{env.emoji}</span> {env.label.toUpperCase()}
              </button>
            ))}
          </div>
          <p className="text-[11px] text-white/55 leading-relaxed">
            {environmentOverride === 'auto'
              ? `Following ${selectedMode.label} — ${ENVIRONMENTS.find((e) => e.id === (selectedMode.backgroundId ?? 'none'))?.label ?? 'Cosmic Void'}`
              : 'Manual environment — persists across sessions'}
          </p>
        </div>

        {canUseInstructor && (
          <div className="mb-8">
            <p className="text-sm text-white/60 mb-3 tracking-wider">INSTRUCTOR GUIDE</p>
            <div className="flex flex-wrap gap-2 mb-3" role="group" aria-label="Instructor guide">
              <button
                aria-pressed={instructorSettings.enabled}
                onClick={() => updateInstructorSettings({ enabled: !instructorSettings.enabled })}
                className={`px-3 py-2 rounded-xl text-xs tracking-wider border transition-all ${
                  instructorSettings.enabled
                    ? 'bg-cyan-500/30 border-cyan-300 text-cyan-100'
                    : 'bg-white/5 border-white/15 text-white/70 hover:bg-white/10'
                }`}
              >
                SHOW GUIDE
              </button>
              {(['pip', 'underlay'] as const).map((layout) => (
                <button
                  key={layout}
                  aria-pressed={instructorSettings.layout === layout}
                  onClick={() => updateInstructorSettings({ layout })}
                  className={`px-3 py-2 rounded-xl text-xs tracking-wider border transition-all ${
                    instructorSettings.layout === layout
                      ? 'bg-purple-500/30 border-purple-300 text-purple-100'
                      : 'bg-white/5 border-white/15 text-white/70 hover:bg-white/10'
                  }`}
                >
                  {layout === 'pip' ? 'PICTURE IN PICTURE' : 'SOFT UNDERLAY'}
                </button>
              ))}
            </div>
            {instructorSettings.layout === 'pip' && (
              <div className="flex flex-wrap gap-2 mb-3" role="group" aria-label="Guide window size and corner">
                {(['sm', 'md', 'lg'] as const).map((pipSize) => (
                  <button
                    key={pipSize}
                    aria-pressed={instructorSettings.pipSize === pipSize}
                    onClick={() => updateInstructorSettings({ pipSize })}
                    className={`px-3 py-2 rounded-xl text-xs tracking-wider border transition-all ${
                      instructorSettings.pipSize === pipSize
                        ? 'bg-purple-500/30 border-purple-300 text-purple-100'
                        : 'bg-white/5 border-white/15 text-white/70 hover:bg-white/10'
                    }`}
                  >
                    {pipSize.toUpperCase()}
                  </button>
                ))}
                {(['top-left', 'top-right', 'bottom-left', 'bottom-right'] as const).map((pipCorner) => (
                  <button
                    key={pipCorner}
                    aria-pressed={instructorSettings.pipCorner === pipCorner}
                    onClick={() => updateInstructorSettings({ pipCorner, pipDragOffset: { x: 0, y: 0 } })}
                    className={`px-3 py-2 rounded-xl text-xs tracking-wider border transition-all ${
                      instructorSettings.pipCorner === pipCorner
                        ? 'bg-purple-500/30 border-purple-300 text-purple-100'
                        : 'bg-white/5 border-white/15 text-white/70 hover:bg-white/10'
                    }`}
                  >
                    {pipCorner.replace('-', ' ').toUpperCase()}
                  </button>
                ))}
              </div>
            )}
            <label className="flex items-center gap-3 text-sm text-white/70 mb-2">
              <input
                type="checkbox"
                checked={instructorSettings.audioEnabled}
                onChange={(e) => updateInstructorSettings({ audioEnabled: e.target.checked })}
                className="accent-cyan-400"
              />
              Instructor audio (muted when voice guidance is on)
            </label>
            <p className="text-[11px] text-white/55 leading-relaxed">
              Drag the PiP window to reposition. Video pauses when practice is paused.
            </p>
          </div>
        )}

        <div className="mb-8">
          <p className="text-sm text-white/60 mb-3 tracking-wider">RENDERER</p>
          <div className="flex flex-wrap gap-2 mb-3" role="group" aria-label="Performance mode">
            {(['auto', 'performance', 'quality'] as const).map((mode) => (
              <button
                key={mode}
                aria-pressed={effectivePerformanceMode === mode}
                onClick={() => updateRendererSettings({ performanceMode: mode })}
                className={`px-3 py-2 rounded-xl text-xs tracking-wider border transition-all ${
                  effectivePerformanceMode === mode
                    ? 'bg-emerald-500/30 border-emerald-300 text-emerald-100'
                    : 'bg-white/5 border-white/15 text-white/70 hover:bg-white/10'
                }`}
              >
                {mode === 'auto' && 'AUTO'}
                {mode === 'performance' && 'PERFORMANCE'}
                {mode === 'quality' && 'QUALITY'}
                {isPerformanceForced && mode === 'performance' && ' (forced)'}
              </button>
            ))}
          </div>
          <label className="flex items-center gap-3 text-sm text-white/70 mb-2">
            <input
              type="checkbox"
              checked={rendererSettings.reducedMotion}
              onChange={(e) => updateRendererSettings({ reducedMotion: e.target.checked })}
              className="accent-emerald-400"
            />
            Lighter visuals / reduced motion
          </label>
          <p className="text-[11px] text-white/55 leading-relaxed mb-3">
            Drops the background photo, phase sparks and the full-screen video underlay, and lowers shader
            detail. Turns on automatically with your system&apos;s reduce-motion setting or on low battery.
          </p>
          <p className="text-sm text-white/60 mb-2 tracking-wider">BREATH FIELD (WEBGPU)</p>
          <div className="flex flex-wrap gap-2 mb-2" role="group" aria-label="Breath field">
            {(['off', 'particles', 'hdr'] as const).map((field) => (
              <button
                key={field}
                aria-pressed={rendererSettings.breathField === field}
                onClick={() => updateRendererSettings({ breathField: field })}
                className={`px-3 py-2 rounded-xl text-xs tracking-wider border transition-all ${
                  rendererSettings.breathField === field
                    ? 'bg-emerald-500/30 border-emerald-300 text-emerald-100'
                    : 'bg-white/5 border-white/15 text-white/70 hover:bg-white/10'
                }`}
              >
                {field === 'off' && 'OFF'}
                {field === 'particles' && 'PARTICLES'}
                {field === 'hdr' && 'PARTICLES + HDR BLOOM'}
              </button>
            ))}
          </div>
          <p className="text-[11px] text-white/55 leading-relaxed mb-3">
            GPU particles that gather on inhale and settle on exhale. WebGPU only; reduced motion turns it off.
          </p>
          <label className="flex items-center gap-3 text-sm text-white/70 mb-2">
            <input
              type="checkbox"
              checked={rendererSettings.showDiagnostics}
              onChange={(e) => updateRendererSettings({ showDiagnostics: e.target.checked })}
              className="accent-emerald-400"
            />
            Show renderer diagnostics
          </label>
          <label className="flex items-center gap-3 text-sm text-white/70 mb-2">
            <input
              type="checkbox"
              checked={rendererSettings.gpuComputeEnabled}
              onChange={(e) => updateRendererSettings({ gpuComputeEnabled: e.target.checked })}
              className="accent-emerald-400"
            />
            GPU compute helpers (levels & thumbnails)
          </label>
          <p className="text-[11px] text-white/55 leading-relaxed mb-2">
            Helpers borrow the renderer&apos;s device. Off — or <code>?no_gpu_compute</code> — pins them to Canvas2D.
          </p>
          <p className="text-[11px] text-white/55 leading-relaxed mb-2">
            WebGPU is required in Chrome and Edge. A failed boot probe hard-fails; WebGL fallback is deferred.
          </p>
          <p className="text-[11px] text-white/55 leading-relaxed">
            {effectivePerformanceMode === 'auto'
              ? 'Following technique defaults.'
              : effectivePerformanceMode === 'performance'
                ? 'Capped resolution, lower detail, no overlay.'
                : 'Maximum detail, overlay enabled.'}
          </p>
        </div>

        {(['inhale', 'hold1', 'exhale', 'hold2'] as const).map((key) => (
          <div key={key} className="flex items-center gap-4 mb-6">
            <label htmlFor={`setting-${key}`} className="w-20 capitalize text-white/70">{key}</label>
            <input
              id={`setting-${key}`}
              aria-valuetext={`${settings[key]} seconds`}
              type="range"
              min="0"
              max={key === 'hold2' ? 10 : 15}
              value={settings[key]}
              onChange={(e) => updateSettings({ [key]: parseInt(e.target.value) })}
              className="flex-1 accent-purple-500"
            />
            <span className="font-mono w-8 text-right">{settings[key]}s</span>
          </div>
        ))}

        <div className="mt-8 border-t border-white/10 pt-6">
          <p className="text-sm text-white/60 mb-3 tracking-wider">PRACTICE HISTORY</p>
          <p className="mb-4 text-xs leading-relaxed text-white/55">
            Completed sessions are saved on this device only. Export a JSON backup, or import one to merge it in;
            files are validated before any history changes.
          </p>
          <div className="flex gap-2">
            <button type="button" onClick={handleExport} className="flex-1 rounded-xl border border-cyan-300/30 bg-cyan-500/10 px-3 py-3 text-xs tracking-wider text-cyan-100 hover:bg-cyan-500/20">EXPORT JSON</button>
            <button type="button" onClick={() => importInputRef.current?.click()} className="flex-1 rounded-xl border border-purple-300/30 bg-purple-500/10 px-3 py-3 text-xs tracking-wider text-purple-100 hover:bg-purple-500/20">IMPORT JSON</button>
            <input ref={importInputRef} type="file" accept="application/json,.json" onChange={handleImport} className="sr-only" tabIndex={-1} aria-label="Import practice history JSON" />
          </div>
          {historyError && (
            <p role="alert" data-history-error className="mt-3 rounded-xl border border-amber-300/30 bg-amber-500/10 p-3 text-xs leading-relaxed text-amber-100">{historyError}</p>
          )}
          {historyFeedback && <p role="status" className="mt-3 rounded-xl bg-white/5 p-3 text-xs leading-relaxed text-white/65">{historyFeedback}</p>}
        </div>
        <button
          onClick={onClose}
          className="w-full py-4 mt-4 bg-white/10 hover:bg-white/20 rounded-3xl text-lg font-light"
        >
          DONE
        </button>
      </div>
    </div>
  );
}
