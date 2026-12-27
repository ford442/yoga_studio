'use client';

import React from 'react';
import InstallPrompt from '../../components/InstallPrompt';
import CompletionScreen from '../../components/CompletionScreen';
import OfflineIndicator from '../../components/OfflineIndicator';
import ParticleBurst from '../../components/ParticleBurst';
import ProgramSelector from '../../components/ProgramSelector';
import RendererDiagnostics, { GpuErrorBanner } from '../../components/RendererDiagnostics';
import EnvironmentBackground from '../../components/EnvironmentBackground';
import InstructorVideoGuide from '../../components/InstructorVideoGuide';
import { hasInstructorForPose } from '../../data/instructorVideos';
import TrendsSheet from '../../components/TrendsSheet';
import BreathCanvas from '../session/BreathCanvas';
import StatsHeader from '../session/StatsHeader';
import PhaseDisplay from '../session/PhaseDisplay';
import PhaseAnnouncer from '../session/PhaseAnnouncer';
import SessionControls from '../session/SessionControls';
import SettingsDrawer from '../settings/SettingsDrawer';
import PracticeShell from './PracticeShell';
import { usePractice } from './PracticeProvider';
import { useSession } from '../session/SessionProvider';
import { useVisualComposition } from '../../hooks/useVisualComposition';
import { useMediaCompositor } from '../../hooks/useMediaCompositor';
import { useFocusRescue } from '../../hooks/useFocusRescue';

const CHAKRA_LABELS = ['inhale', 'hold1', 'exhale', 'hold2'];
const BURST_COLORS: Record<string, string> = {
  inhale: '#fa7e1e',
  hold1: '#f4d35e',
  exhale: '#2ecc71',
  hold2: '#5b3cc4',
};

export default function PracticeScreen() {
  const {
    breathPhase,
    isRunning,
    currentPhase,
    settings,
    totalBreaths,
    phaseProgress,
    remaining,
    getPhaseSnapshot,
    intensity,
    reset,
    updateSettings,
  } = useSession();
  const {
    practice,
    program,
    completion,
    onboarding,
    history,
    voice,
    environment,
    instructor,
    renderer,
    settings: settingsUi,
  } = usePractice();

  useFocusRescue('[data-primary-control]');

  const voiceSpeaking = voice.settings.enabled && typeof window !== 'undefined' && 'speechSynthesis' in window;
  const chakraPhase = CHAKRA_LABELS.indexOf(currentPhase);
  // Settings "lighter visuals", OS prefers-reduced-motion or battery saver.
  const lighterVisuals = renderer.isPerformanceForced;
  const governorAllowsVideo = renderer.diagnostics?.instructorVideoEnabled;
  const { mix, cssVars } = useVisualComposition({
    mode: practice.selectedMode,
    environmentId: environment.activeId,
    breathField: renderer.settings.breathField,
    lighterVisuals,
    instructor: instructor.settings,
    governorAllowsVideo,
    breathIntensity: isRunning ? intensity : undefined,
  });
  // GPU media compositor (#110): on WebGPU the plate and the instructor
  // underlay are drawn on the scene canvas; elsewhere the DOM layers below.
  const media = useMediaCompositor({
    environmentId: environment.activeId,
    mix,
    theme: practice.selectedMode.theme,
    chakraPhase,
    gpuComputeEnabled: renderer.settings.gpuComputeEnabled,
  });
  const layerVars = { ...cssVars, '--scene-blend': media.sceneBlend } as React.CSSProperties;

  // Live breaths: historical today + current running session
  const displayBreaths = history.stats.todayBreaths + (isRunning ? totalBreaths : 0);

  return (
    <main className="min-h-dvh bg-[#05010a] text-white relative overflow-hidden" style={layerVars}>
      <OfflineIndicator />

      <EnvironmentBackground
        environmentId={environment.activeId}
        theme={practice.selectedMode.theme}
        chakraPhase={chakraPhase}
        gpuComputeEnabled={renderer.settings.gpuComputeEnabled}
        plateOpacity={media.ownership.plate === 'gpu' ? 0 : mix.plateOpacity}
        grade={mix.plateGrade}
        kenBurns={mix.kenBurns}
      />

      {instructor.canUse && hasInstructorForPose(practice.selectedMode.figurePose) && (
        <InstructorVideoGuide
          // The governor shedding video turns the mix 'off'; keep the guide mounted
          // (paused, poster only) so the person still sees the figure.
          enabled={mix.video.mode !== 'off' || (instructor.settings.enabled && governorAllowsVideo === false)}
          governorAllowsVideo={governorAllowsVideo !== false}
          layout={mix.video.mode === 'off' ? instructor.settings.layout : mix.video.mode}
          pipSize={mix.video.pipSize}
          underlayOpacity={mix.video.underlayOpacity}
          brightness={mix.video.brightness}
          gpuSampled={mix.video.mode === 'underlay' && media.ownership.video === 'gpu'}
          registerVideo={media.registerVideo}
          pipCorner={instructor.settings.pipCorner}
          pipDragOffset={instructor.settings.pipDragOffset}
          audioEnabled={instructor.settings.audioEnabled}
          voiceGuidanceEnabled={voice.settings.enabled}
          figurePose={practice.selectedMode.figurePose}
          isRunning={isRunning}
          currentPhase={currentPhase}
          getPhaseSnapshot={getPhaseSnapshot}
          intensity={intensity}
          onDragOffset={(pipDragOffset) => instructor.updateSettings({ pipDragOffset })}
        />
      )}

      <BreathCanvas
        breathPhase={breathPhase}
        intensity={intensity}
        chakraPhase={chakraPhase}
        phaseProgress={phaseProgress}
        selectedMode={practice.selectedMode}
        effectivePerformanceMode={renderer.effectivePerformanceMode}
        reducedMotion={renderer.settings.reducedMotion || renderer.isPerformanceForced}
        pauseRendering={completion.showCompletion}
        breathField={renderer.settings.breathField}
        persistedGovernorTier={renderer.settings.governorTier}
        onGovernorTierChange={(governorTier) => renderer.updateSettings({ governorTier })}
        onDiagnostics={renderer.updateDiagnostics}
        media={media}
      />

      <div className="layer-wash pointer-events-none fixed inset-0" />

      {mix.particleBursts && (
        <ParticleBurst phase={currentPhase} isRunning={isRunning} color={practice.selectedMode.accentColor ?? BURST_COLORS[currentPhase]} />
      )}

      <StatsHeader
        todayMinutes={history.stats.todayMinutes}
        todayBreaths={displayBreaths}
        currentStreak={history.stats.currentStreak}
        onOpenTrends={history.openTrends}
        loaded={history.hasLoadedStats}
      />

      <TrendsSheet
        open={history.trendsOpen}
        onClose={history.closeTrends}
        trends={history.trends}
        techniqueTotals={history.techniqueTotals}
        legacyBaseline={history.ledger.legacyBaseline}
      />

      <PhaseAnnouncer
        isRunning={isRunning}
        currentPhase={currentPhase}
        phaseSeconds={settings[currentPhase]}
        useSanskrit={voice.settings.useSanskrit}
        voiceSpeaking={voiceSpeaking}
      />

      <PhaseDisplay
        currentPhase={currentPhase}
        breathPhase={breathPhase}
        remaining={remaining}
        phaseProgress={phaseProgress}
        totalBreaths={totalBreaths}
        figurePose={practice.selectedMode.figurePose}
        muscleCue={practice.activeMuscleCues[currentPhase]}
      />

      <SessionControls
        isRunning={isRunning}
        lastSession={practice.lastSession}
        onResumeLastSession={practice.startMode}
        activeProgramId={program.activeProgramId}
        programProgress={program.progress}
        onOpenProgramSelector={program.openSelector}
        onStartProgramSession={program.startSession}
        sortedModes={practice.sortedModes}
        selectedMode={practice.selectedMode}
        settings={settings}
        favoriteModeIds={practice.favoriteModeIds}
        onModeSelect={practice.selectMode}
        onModeStart={practice.startMode}
        onNudge={practice.nudgePhase}
        onSetPhaseDuration={practice.setPhaseDuration}
        onToggleFavorite={practice.toggleFavoriteMode}
        onQuickStart={practice.quickStart}
        onBeginPause={practice.beginPause}
        onReset={reset}
        voiceEnabled={voice.settings.enabled}
        useSanskrit={voice.settings.useSanskrit}
        onToggleVoice={voice.toggleVoice}
        onToggleSanskrit={voice.toggleSanskrit}
        canUseInstructor={instructor.canUse}
        instructorEnabled={instructor.settings.enabled}
        onToggleInstructor={instructor.toggleEnabled}
        onOpenSettings={settingsUi.openSettings}
      />

      <PracticeShell
        shouldShowWelcome={onboarding.shouldShowWelcome}
        isRunning={isRunning}
        showIntroTour={onboarding.showIntroTour}
        onQuickStart={onboarding.quickStart}
        onTakeTour={onboarding.takeTour}
        onExplore={onboarding.explore}
        onSkipForever={onboarding.skipForever}
        onTourComplete={onboarding.completeTour}
        onTourSkip={onboarding.skipTour}
      />

      {completion.showCompletion && (
        <CompletionScreen
          minutes={completion.completedInfo.minutes}
          breaths={completion.completedInfo.breaths}
          streak={history.stats.currentStreak}
          isFirstSession={completion.completionMeta?.isFirstSession}
          practicedModeLabel={completion.completionMeta?.modeLabel}
          practicedModeEmoji={completion.completionMeta?.modeEmoji}
          nextStepLabel={completion.nextStepSuggestion.label}
          nextStepReason={completion.completionMeta?.isFirstSession ? completion.nextStepSuggestion.reason : undefined}
          onTryNext={completion.completionMeta?.isFirstSession ? completion.handleTryNextMode : undefined}
          onClose={completion.handleCompletionClose}
          reducedMotion={renderer.isPerformanceForced}
          nextProgramSession={completion.nextProgramSession ?? undefined}
        />
      )}

      <ProgramSelector
        programs={program.catalog}
        activeProgramId={program.activeProgramId}
        activeProgress={program.progress}
        open={program.selectorOpen}
        onClose={program.closeSelector}
        onSelect={program.selectProgramAndClose}
        onAbandon={program.abandonProgramAndClose}
        onReset={program.resetProgramAndClose}
      />

      <SettingsDrawer
        open={settingsUi.drawerOpen}
        onClose={settingsUi.closeSettings}
        selectedMode={practice.selectedMode}
        settings={settings}
        updateSettings={updateSettings}
        environmentOverride={environment.override}
        setEnvironmentOverride={environment.setOverride}
        canUseInstructor={instructor.canUse}
        instructorSettings={instructor.settings}
        updateInstructorSettings={instructor.updateSettings}
        rendererSettings={renderer.settings}
        updateRendererSettings={renderer.updateSettings}
        effectivePerformanceMode={renderer.effectivePerformanceMode}
        isPerformanceForced={renderer.isPerformanceForced}
        exportLedgerJson={history.exportLedgerJson}
        importLedgerJson={history.importLedgerJson}
        historyError={history.lastWriteError}
      />

      <GpuErrorBanner state={renderer.diagnostics} />
      {renderer.settings.showDiagnostics && <RendererDiagnostics state={renderer.diagnostics} mix={mix} mediaOwnership={media.ownership} />}

      <InstallPrompt />
    </main>
  );
}
