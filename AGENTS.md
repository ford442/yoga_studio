# Yoga Studio — Sacred Breath Timer

An AI coding agent guide for this Next.js React application featuring a WebGPU-powered breathing visualization, session-based pranayama timing, voice guidance, and practice stats.

---

## Project Overview

**Yoga Studio** is a full-screen pranayama practice companion. It displays a large breath-phase countdown, an animated WebGPU visualization of a sacred monk silhouette with mandala and particle effects, and a suite of supporting features: timed sessions, breath presets, theme switching, voice guidance (English / Sanskrit), practice stats with streak tracking, and a PWA install prompt.

`page.tsx` is a thin composition root (~270 lines): it mounts `SessionProvider` (breath-timer state + derived intensity/phase timing) and wires together the feature components and hooks under `app/features/` and `app/hooks/`. It holds no business logic of its own beyond a handful of local UI-visibility flags (settings drawer, program selector) and prop plumbing.

---

## Technology Stack

| Layer | Technology | Version / Notes |
|-------|------------|-----------------|
| Framework | Next.js | 16.4.x (App Router) — exact pin in `package.json` |
| UI Library | React | 19.3.x |
| Language | TypeScript | 6.0.x, `target: ES2022`. Capped below 6.1 because `typescript-eslint` (via `eslint-config-next`) doesn't support TS 7 yet — with TS 7 `npm run lint` crashes at startup. Dependabot is told to skip it (`.github/dependabot.yml`). |
| Unit tests | Vitest | Two projects: `unit-node` + `ui-jsdom` (see Testing Instructions) |
| Browser tests | Playwright | `e2e/`, serialized (`workers: 1`) |
| Native kernels | C++20 → wasm32 | clang 18 + lld; CMake presets (see gpu-chores) |
| Styling | Tailwind CSS | v4 (`@import "tailwindcss"` in `globals.css`) |
| Build Output | Static Export | `output: 'export'` in `next.config.ts` |
| Graphics API | WebGPU / WGSL | `@webgpu/types` (see `package.json`) |
| Linting | ESLint | Flat config (`eslint.config.mjs`) with `eslint-config-next`; `npm run lint` is `--max-warnings 0` |

Runtime: Node 22 / npm 10+ (CI uses Node 22). Treat `package.json` as the source of truth for versions — if this table disagrees with it, fix the table.

---

## Build and Development Commands

```bash
# Install dependencies
npm install

# Start development server
npm run dev
# → http://localhost:3000

# Build static site for production
npm run build
# → Output goes to `out/` directory

# Start production server (for local verification)
npm start

# Run ESLint (zero warnings allowed)
npm run lint

# Everything CI's first gate runs: lint + typecheck + validate:shaders + validate:content
npm run check
```

`package-lock.json` is tracked (CI runs `npm ci`). After editing a dependency in
`package.json`, run `npm install` and commit both files — `npm ci` fails when they
disagree, and that failure takes down every CI job.

---

## Project Structure

### Active Files (imported by `page.tsx` at runtime)

```
app/
├── layout.tsx                    # Root layout with metadata
├── manifest.ts                   # PWA manifest (force-static)
├── page.tsx                      # Composition root: SessionProvider + feature wiring only
├── globals.css                   # Tailwind v4 import + CSS variables
├── features/                     # Page-level feature slices (own context/state + UI)
│   ├── session/
│   │   ├── SessionProvider.tsx   # Context: useBreathTimer + derived intensity (useSession())
│   │   ├── deriveSessionPhase.ts # Pure functions: computeIntensity (unit tested)
│   │   ├── BreathCanvas.tsx      # Pointer-driven ripple/mouse uniforms + ShaderCanvas
│   │   ├── StatsHeader.tsx       # Top bar: title + today's minutes/breaths/streak + export
│   │   ├── PhaseDisplay.tsx      # Phase label + countdown + progress ring + avatar
│   │   ├── PhaseAnnouncer.tsx    # Screen-reader live region for phase changes (silent while voice guidance is on)
│   │   └── SessionControls.tsx   # Bottom bar: resume/program/mode-switcher/quick-start/begin-pause
│   ├── settings/
│   │   └── SettingsDrawer.tsx    # ⚙️ drawer: environment, instructor guide, renderer, phase sliders
│   └── practice/
│       ├── PracticeProvider.tsx  # Context: wires up stats/voice/programs/onboarding/renderer/instructor hooks (usePractice())
│       ├── PracticeScreen.tsx    # Actual page UI: composes every feature component
│       └── PracticeShell.tsx     # Welcome panel + guided intro tour composition
├── components/                   # ~20 presentational/leaf components, incl.:
│   ├── ShaderCanvas.tsx          # Renderer shell: delegates to app/renderer/ backends + governor
│   ├── SessionModeSwitcher.tsx   # Technique preset picker
│   ├── InstallPrompt.tsx         # PWA beforeinstallprompt install button
│   ├── ExportStats.tsx           # Generates 1080×1080 PNG of today's practice stats
│   └── CompletionScreen.tsx      # Session-end overlay with confetti animation
├── renderer/                     # Rendering backends + shared infra, used by ShaderCanvas.tsx
│   ├── selectBackend.ts          # probeCapabilities / pickInitialMode / mountRenderer
│   ├── webgpuBackend.ts / webgl2Backend.ts / staticBackend.ts
│   ├── frameGovernor.ts          # Adaptive quality/resolution stepping under frame-time pressure
│   ├── overlayWgsl.ts            # Geometry overlay (WGSL): second pass on the WebGPU encoder
│   ├── overlay.ts                # Same overlay in GLSL, drawn inside the WebGL2 fallback's own context
│   ├── pipelineLayout.ts         # Explicit group-0 uniforms layout shared by every fullscreen pass
│   ├── passes/                   # FramePass interface + scene/overlay passes (ordered list per frame)
│   ├── breathField/              # WebGPU-only particle sim, HDR target, bloom, tone map (opt-in setting)
│   ├── gpuReadback.ts            # `?gpu_readback` debug hook: pixel-exact frame capture (scripts/capture-readback.mjs)
│   ├── compositor/               # GPU media compositor (WebGPU): plate + instructor underlay + scene on one canvas
│   └── gpuChores/                # Shared GPU/WASM/Canvas2D/JS UI/media helpers (see "gpu-chores" below)
└── hooks/                        # ~20 hooks; notable ones:
    ├── useBreathTimer.ts         # Core breathing logic, schedule, session auto-end
    ├── useBreathAudio.ts         # Phase-transition chimes + ambient drone
    ├── useVoiceGuidance.ts       # SpeechSynthesis voice guidance (EN / Sanskrit)
    ├── useSessionStats.ts        # IndexedDB-backed practice history (async hydrate; minutes, breaths, streak, import/export)
    ├── useRippleAudio.ts         # Interactive ripple sound on canvas pointer move
    ├── useLastSession.ts         # Persists/restores the last-practiced mode+duration
    ├── useModalFocus.ts          # Every modal dialog: initial focus, Tab trap, Escape, focus return
    ├── useFocusRescue.ts         # Sends focus to BEGIN/PAUSE when the focused control removes itself
    ├── usePracticeSession.ts     # Technique selection, favorites, start/pause/program handlers
    ├── useSessionCompletion.ts   # Completion detection, completion-overlay state, next-step logic
    ├── useVisualComposition.ts   # Feeds composeVisualMix (app/lib/visualComposition.ts): layer opacities/blend/video mode
    ├── useMediaCompositor.ts     # Which backdrop layers the GPU media compositor owns + its per-frame request
    └── useIntroTourFlow.ts       # First-run guided tour show/skip/complete state
```

> **Agent caution:** Session-state (breath phase, timer, derived intensity) lives in `SessionProvider`/`useSession()` — read it via context rather than re-deriving it or threading new props through `page.tsx`. Mode selection, program session tracking, and completion-overlay state live in `usePracticeSession` / `useSessionCompletion` respectively; extend those hooks instead of adding new `useState` calls directly in `page.tsx`.

> **Agent caution:** When modifying behavior, edit `useBreathTimer.ts` and `ShaderCanvas.tsx` (plus its `app/renderer/` backends) — the app's only timer hook and renderer entry point.

### Static Assets

```
public/                           # Runtime assets only (copied to out/)
├── sacred-monk.wgsl              # Active scene shader (mandala + monk SDF + particles)
├── sacred-lotus-final.wgsl       # Active lotus + ribbons entry/include manifest
├── sacred-lotus-final/           # Sacred Lotus source modules (<700 lines each)
├── sacred-ultra.wgsl             # Active cinematic ultra entry/include manifest
├── sacred-ultra/                 # Sacred Ultra source modules (<700 lines each)
├── yoga-regular.wgsl             # Active simplified clinical-calm shader
├── compositor/composite.wgsl     # WebGPU media compositor passes (not a technique shader)
├── manifest.webmanifest          # PWA manifest
├── backgrounds/                  # Runtime background images
└── instructor/                   # Runtime instructor clips

archive/shaders/                  # Non-public historical preservation
├── legacy/                       # Superseded reference shaders
│   ├── yoga-breath.wgsl
│   ├── yoga-visuals.wgsl
│   ├── yoga-fixed.wgsl
│   └── yoga.glsl
├── experiments/                  # Multi-pass / modular / swarm experiments
│   ├── bloom-compute.wgsl
│   ├── particle-compute.wgsl
│   ├── particle-render.wgsl
│   ├── aurora-compute.wgsl
│   ├── composite.wgsl
│   ├── breath-swarm-merged.wgsl
│   ├── breath-swarm-next.wgsl
│   ├── energy-ribbons.wgsl
│   ├── lotus-ethereal.wgsl
│   └── yoga-{light,strong,regular}.wgsl / .glsl
└── generated/                    # Agent outputs and summary docs
    ├── Kimi_Agent_Sacred Breath Shader.zip
    └── YOGA_SHADER_REFACTOR_SUMMARY.md
```

See `docs/shaders/SHADER_INVENTORY.md` for the full asset manifest.

#### Instructor video reshoot workflow

Filmed instructor clips are derived assets, not hand-authored ones. To add or replace a clip:

1. Drop the mp4 in `assets/video/<name>.mp4`.
2. Run `npm run media:instructor` (requires `ffmpeg`/`ffprobe` on `PATH`). This copies the mp4 into `public/instructor/`, encodes a VP9/Opus `.webm` fallback and a first-frame `.webp` poster, probes the real duration/dimensions/audio via `ffprobe`, and regenerates `app/data/instructorClips.generated.json`.
3. Reference `<name>` from `app/data/instructorVideos.ts` via `clip('<name>', label)` — durations come from the generated manifest, never hardcode them. `clip()` throws at import time if `<name>` isn't in the manifest.
4. Commit the mp4/webm/webp under `public/instructor/`, the source mp4 under `assets/video/`, and the updated `instructorClips.generated.json`.

`npm run validate:content` cross-checks that every manifest entry has its mp4/webm/webp on disk and that every clip referenced from `instructorVideos.ts` exists in the manifest — run it before pushing. Encoding is a dev-machine step; CI only validates the committed outputs.

### Configuration Files

| File | Purpose |
|------|---------|
| `next.config.ts` | Static export, no `basePath`, `assetPrefix: './'`, optional `NEXT_PUBLIC_BASE_PATH` for sub-path hosts |
| `tsconfig.json` | `target: ES2022` (the app ships to modern Chromium/WebGPU browsers only, so no down-levelling is wanted; the bundler handles the rest), strict, bundler resolution, `@/*` → `./*` |
| `tsconfig.scripts.json` | Typechecks `scripts/` + `app/` with Node types (run by `npm run typecheck`) |
| `vitest.config.ts` | Two projects (`unit-node`, `ui-jsdom`), timeouts, bounded workers, coverage thresholds |
| `native/gpu-chores-wasm/CMakePresets.json` | `host` / `host-asan` / `host-tidy` / `wasm` presets; flags live in `cmake/` |
| `postcss.config.mjs` | Tailwind v4 PostCSS plugin |
| `eslint.config.mjs` | Flat ESLint config with Next.js web-vitals + typescript presets; ignores CMake `build*/` trees |
| `webgpu.d.ts` | `/// <reference types="@webgpu/types" />` |
| `deploy.py` | SFTP deployment script (see Deployment) |

---

## WebGPU Shader Architecture

`ShaderCanvas.tsx` is a thin React shell that owns refs, prop plumbing, and diagnostics reporting. It delegates the actual rendering to `app/renderer/`: `selectBackend.ts` (`probeCapabilities` / `pickInitialMode` / `mountRenderer`) picks between `webgpuBackend.ts`, `webgl2Backend.ts`, and `staticBackend.ts`. The WebGPU backend fetches the active `.wgsl` entry (e.g. `public/sacred-monk.wgsl`) at runtime, composes any `// @include "..."` modules, builds the scene and geometry-overlay pipelines against one explicit layout (`pipelineLayout.ts`), and each frame encodes an ordered list of `FramePass`es (`app/renderer/passes/`) on one command encoder: by default the scene pass, then the overlay pass (`overlayWgsl.ts`, `loadOp: 'load'` + a screen blend), each drawing a 3-vertex fullscreen triangle (`draw(3)`). With the opt-in **breath field** renderer setting, `app/renderer/breathField/` adds a compute particle sim (`drawIndirect`), an `rgba16float` HDR scene target, a dual-filter bloom chain and a tone map; see `docs/shaders/SHADER_INVENTORY.md`. The field is built lazily and any failure there disables only the field, never the session. The loop keeps at most `MAX_FRAMES_IN_FLIGHT` frames queued on the GPU. `frameGovernor.ts` adaptively steps quality/resolution down under frame-time pressure and can switch the overlay off. A WebGPU session opens no WebGL context at all; the WebGL2 fallback draws the GLSL overlay (`overlay.ts`) inside its own context. Every active shader's vertex entry must emit the 3-vertex triangle (`npm run validate:shaders` rejects a 6-vertex quad).

### Uniform Buffer Layout

The React side writes a 72-byte uniform buffer every frame. The single source of truth for field order, types, defaults, and byte offsets is **`app/lib/shaderContract.ts`**. All active shaders must declare an identical `struct Uniforms`.

Active shaders:
- `public/sacred-monk.wgsl`
- `public/sacred-lotus-final.wgsl` + `public/sacred-lotus-final/*.wgsl`
- `public/sacred-ultra.wgsl` + `public/sacred-ultra/*.wgsl`
- `public/yoga-regular.wgsl`

Run the dev-time validator after any layout change:

```bash
npm run validate:shaders
```

**Critical:** When adding or reordering uniforms, update `app/lib/shaderContract.ts` first, then update every active `.wgsl` file, and run `npm run validate:shaders` to catch drift. `ShaderCanvas.tsx` / `app/renderer/webgpuBackend.ts` read the buffer size and field order from the contract, so they should not need manual index updates. WebGPU will hard crash (blank canvas) on size or layout mismatch.

Group 1 belongs to whichever pass is bound. The breath-field structs (`Particle`, `FieldParams`, `DrawArgs`) are declared by name/type in `GROUP1_STRUCTS` in the same file, with offsets/stride **derived** by `layoutStruct()` (WGSL alignment rules). `validate:shaders` checks `public/breath-field/*.wgsl` against both groups.

Each composed shader source defines one `struct Uniforms`. Standalone shaders keep it at the top of their `.wgsl` file; Sacred Lotus and Sacred Ultra keep it in their respective `core.wgsl` modules. Do **not** duplicate this struct elsewhere.

### Shader Features

- **Cosmic background** — starfield generated with a hash
- **Volumetric light shafts** — 5 rotating beams tinted by breath phase
- **Mandala** — radial pattern with 3 selectable styles (`u.mandalaStyle`)
- **Particles** — 9 drifting light points
- **Sacred monk silhouette** — SDF stick figure with breath-pulse scaling
- **Neon glow halos** — 4 nested glow rings around the monk
- **Interactive ripple** — mouse/touch distortion on the canvas
- **Theme color shifts** — `u.theme` modifies the neon hue multipliers

### Layer composition

The practice screen stacks plate → instructor underlay → scene canvas → wash → particle bursts → UI. Every active shader writes `alpha = 1`, so the canvas is screen-blended (`.layer-scene`, `--scene-blend`) whenever a plate or underlay is visible. Opacities, blend, colour grade and video mode come from `composeVisualMix()` in `app/lib/visualComposition.ts`; don't hardcode z-indices or opacities for these layers in components — use the `--layer-*` vars in `globals.css`. Each photo plate in `app/data/environments.ts` must carry a measured `warmth` (`validate:content` checks it). See `docs/visual-composition.md`.

On WebGPU the **GPU media compositor** (`app/renderer/compositor/`, `public/compositor/composite.wgsl`) takes the plate and the instructor underlay onto the one WebGPU canvas: the scene renders into an offscreen target, then `backdrop` → `video` → `composite` passes draw plate, underlay and scene (screen blend) onto the canvas. Which layer draws what is decided by `resolveMediaOwnership()` in `app/lib/mediaComposition.ts` (all-or-nothing: the GPU takes the backdrop only when it can draw every part, e.g. the underlay needs `importExternalTexture`); the CSS/DOM copy hides only after the backend reports the GPU copy on screen. React still owns the `<video>`; the GPU only samples it. Plates are graded once at ingest with a histogram-derived LUT (`app/lib/plateGrade.ts`, gpu-chores `lut_u8_map`). Its bind groups (group 1 `MediaParams` + sampler, group 2 per-pass textures) are in `shaderContract.ts` and checked by `validate:shaders`; group 0 is unchanged. Any compositor failure falls back to the CSS/DOM layers, never the session.

### Texture Resizing

The canvas dimensions are driven by `clientWidth/clientHeight × devicePixelRatio`. On window resize the canvas is resized; the shader reads the new resolution from the uniform buffer.

---

## gpu-chores (UI & media helpers)

`app/lib/gpuChores/` + `app/renderer/gpuChores/` + `native/gpu-chores-wasm/`
hold the shared histogram / downsample / LUT helpers. They borrow the renderer's
`GPUDevice` through `lendChoreDevice()` and never request an adapter of their
own. Backend order is **WebGPU → WASM SIMD → Canvas2D (downsample only) → JS**:
below the 512x512 break-even, or with `?no_gpu_compute` set, jobs run on the
C++/wasm32 kernels in `native/gpu-chores-wasm/`, and on Canvas2D / JS wherever
those cannot load.

TypeScript stays the app language — C++ is only the numeric mid-tier, and
pointers never escape `app/lib/gpuChores/wasmJobs.ts`. Rebuild the committed
module with `npm run build:chores-wasm` (needs clang 16+ and `wasm-ld`; CI pins
clang 18). The script builds into a temp dir and only replaces the committed
`chores.wasm` / `choresWasmBinary.ts` after every step succeeded, and fails early
with an install hint when the toolchain is incomplete.

Native gates (all run in the CI `native-kernels` job):

```bash
npm run test:native        # host build vs. references + seeded differential fuzz
npm run test:native:asan   # same, under AddressSanitizer + UBSan
npm run test:native:tidy   # same, with clang-tidy (bugprone/performance/pro-bounds) as errors
```

CI also rebuilds `chores.wasm` from `native/` and fails if it differs from the
committed one, so **any change under `native/` must be followed by
`npm run build:chores-wasm` and committing `app/lib/gpuChores/wasm/`**. The fuzz
corpus is shared with TS (`testhost/corpus.h` ↔ `app/lib/gpuChores/__tests__/corpus.ts`,
tied together by a digest both sides assert) and also runs against the shipped
wasm in `wasmFuzz.test.ts`. Studio FX shaders stay app-owned in `public/`. See
`docs/gpu-chores.md` and `native/gpu-chores-wasm/README.md`.

## Breath Timing System

### Active Hook: `useBreathTimer.ts`

This is the single source of truth for breath state.

#### Returned API

```typescript
{
  breathPhase: number,          // 0–1 cycle progress
  isRunning: boolean,
  currentPhase: 'inhale' | 'hold1' | 'exhale' | 'hold2',
  phaseProgress: number,        // 0–1 progress within the current phase
  phaseElapsedSec: number,
  phaseDuration: number,        // duration of the current phase, seconds
  remaining: number,            // seconds left in the current phase, from the schedule
  phaseOrdinal: number,
  nextPhaseAtMs: number,        // monotonic timestamp of the next phase boundary
  nextPhase: 'inhale' | 'hold1' | 'exhale' | 'hold2',
  totalCycle: number,           // full cycle duration, seconds
  schedule: BreathSchedule,
  getPhaseSnapshot: () => PhaseSnapshot, // sample-accurate read, bypasses React latency
  settings: BreathSettings,     // { inhale, hold1, exhale, hold2 }
  sessionDuration: 5 | 10 | 15 | null,
  totalBreaths: number,
  completedSegment: CompletedTimerSegment | null,
  activeSegmentId: number,
  startSession: (minutes) => void,
  toggleFree: () => void,       // start/pause free-form session
  reset: () => void,
  updateSettings: (Partial<BreathSettings>) => void,
  endSession: () => void,
}
```

#### Default Durations

- `inhale`: 4s
- `hold1`: 4s
- `exhale`: 6s
- `hold2`: 2s

#### Technique Breath Ratios

There is no standalone preset picker anymore — each technique in `app/data/techniques.ts` carries its own `breath` ratio, applied via `updateSettings()` when the technique is selected:

| Technique (`id`) | inhale | hold1 | exhale | hold2 |
|-------------------|--------|-------|--------|-------|
| `classic-mandala` (Box Breathing) | 4 | 4 | 4 | 4 |
| `nadi-shodhana` | 4 | 4 | 4 | 2 |
| `ujjayi` | 4 | 2 | 6 | 2 |
| `lotus-heart` | 5 | 5 | 5 | 0 |
| `grounding` | 4 | 0 | 6 | 8 |
| `prana-flow` | 4 | 3 | 7 | 2 |
| `deep-release` | 4 | 7 | 8 | 0 |
| `nervous-system-reg` (Coherent Breath) | 4 | 4 | 6 | 0 |
| `sacred-ultra` (default) | 4 | 4 | 6 | 2 |

#### Session Behavior

- `startSession(minutes)` starts a timed session and resets `totalBreaths`.
- A `requestAnimationFrame` loop advances `breathPhase` continuously.
- When `sessionDuration` elapses, the hook auto-calls `endSession()`.
- `toggleFree()` toggles running state for untimed practice.

#### Countdown Logic

`remaining` comes straight off the hook's `BreathTick` (`resolvePhaseAt(schedule, elapsedMs)` in `app/lib/breathSchedule.ts`), not computed downstream. `app/features/session/PhaseDisplay.tsx` renders it directly: `Math.max(0, remaining).toFixed(0).padStart(2, '0')`.

---

## Audio & Feedback Systems

### `useBreathAudio.ts`

- Phase-transition chimes using `AudioContext` oscillators:
  - inhale → 432 Hz sine
  - hold1  → 528 Hz triangle
  - exhale → 396 Hz sine
  - hold2  → 639 Hz triangle
- Ambient low drone (110 Hz sine, very quiet) while running
- `toggleMute()` mutes/unmutes all generated audio

### `useVoiceGuidance.ts`

- Uses `window.speechSynthesis` to announce each phase change
- Messages in English and Sanskrit:
  - Puraka / Kumbhaka / Rechaka / Shunyaka
- 180 ms delay after phase change to avoid overlapping chimes
- Settings persisted to `localStorage` under `sacred-breath-voice`

### `useRippleAudio.ts`

- Short sine burst (80–300 Hz) triggered by canvas pointer movement
- Rate-limited to once per 100 ms

---

## Accessibility

- **Dialogs** use `useModalFocus(open, onClose)` on the `role="dialog"` element; don't hand-roll Escape or focus listeners. A full-screen backdrop button takes `tabIndex={-1}`.
- **Controls:** icon-only buttons need an `aria-label`; toggles need `aria-pressed` and a label that does not change with state. Visible text must appear in the accessible name (axe `label-content-name-mismatch`).
- **Decorative** canvas, SVG, particles and instructor video are `aria-hidden`; never put `aria-hidden` around something focusable.
- **Phase narration** comes from `PhaseAnnouncer`, sharing `PHASE_MESSAGES` with `useVoiceGuidance`. The visible countdown is not a live region.
- **Motion:** `globals.css` flattens CSS animations/transitions under `prefers-reduced-motion`; JS-driven effects must check it themselves.
- `e2e/accessibility.spec.ts` (its own CI job) fails on serious or critical axe violations. Screen readers are not automated: check announcements by ear after changing them.

---

## Session Stats & Persistence

### `useSessionStats.ts` (practice history)

History is an append-only log, so it lives in **IndexedDB**, not localStorage (a 500-row JSON blob in localStorage blew Edge's origin quota in #91/#92 and made *unrelated* `setItem` calls throw). Layers:

```
app/lib/sessionLedger.ts          pure TS: validate, append, merge, aggregate (streak/trends/totals) — no I/O
app/lib/idbSessionStore.ts        IndexedDB: db `sacred-breath-history`; `sessions` store (keyPath `endedAt`, one record per
                                  SessionLogEntry) + singleton `meta` record (`legacyBaseline`)
app/lib/legacyHistoryMigration.ts one-time move of the old localStorage keys into IndexedDB
app/hooks/useSessionStats.ts      React state mirroring the store; hydrates async; persists after each record/import
localStorage                      small prefs only (renderer, voice, instructor, last session, onboarding)
```

- `hasLoadedStats` is false until the stored history has been read. `StatsHeader` shows `–` until then rather than a false `0`. Hydration is the first item on a serial queue, so nothing is written before the stored history has loaded, and a session recorded mid-load is merged in, not lost.
- `recordSession` updates memory immediately (`appendSession`), then `put`s that one row. Writes are idempotent per `endedAt`, so two tabs appending can't lose each other's rows (the old read-modify-write blob could).
- **Failures never reach React.** Storage errors are `console.warn`ed and surface as `lastWriteError` (shown in Settings → Practice History). The session still counts in memory for the visit.
- **Quota:** on `QuotaExceededError` the store deletes the oldest sessions (1, 2, 4, … per attempt) and retries until the write fits; memory is pruned to match and `lastWriteError` says how many were dropped. Rows beyond `SESSION_LEDGER_LIMIT` (500) are pruned inside the same transaction. "Oldest" is by instant (`compareSessionsNewestFirst`), not string order.
- **Import/export** are async and keep the versioned JSON file format. Import validates first (a malformed file rejects and changes nothing), then merges and writes to IndexedDB; export reads from IndexedDB (plus anything not yet written).
- **Legacy keys** `sacred-breath-stats` / `sacred-breath-session-ledger` are read once on first hydrate, folded into IndexedDB, then removed — only after the IndexedDB write succeeded. Nothing writes them any more; never reintroduce a history write to localStorage.
- Streak/trend math is `aggregateSessionStats` / `getRollingDailyTrends` in `sessionLedger.ts`; the hook doesn't compute any of it.
- Tests use `fake-indexeddb` (`import 'fake-indexeddb/auto'`); helpers are in `app/lib/__tests__/sessionDbTestUtils.ts`. The browser round-trip is `e2e/history-persistence.spec.ts`.

### `ExportStats.tsx`

- Draws a 1080×1080 canvas with radial-gradient background, mandala rings, and large stats typography.
- Downloads as `sacred-breath-{YYYY-MM-DD}.png`.

---

## PWA & Install Support

- `app/manifest.ts` exports a Next.js `MetadataRoute.Manifest` with `display: 'standalone'`.
- `InstallPrompt.tsx` listens for `beforeinstallprompt`, shows a floating "INSTALL APP" button, and calls `.prompt()` on click.
- Hides automatically when `display-mode: standalone` matches.

---

## Code Style Guidelines

### TypeScript
- Target: ES2022 (modern Chromium only; see Configuration Files)
- Strict mode enabled
- Module resolution: `bundler`
- Path alias: `@/*` maps to `./*`

### React
- Functional components only
- Client components must start with `'use client'`
- Props interfaces defined inline
- Complex logic extracted to custom hooks

### Tailwind CSS v4
- Import via `@import "tailwindcss"` in `globals.css`
- Utility-first; glassmorphism via `backdrop-blur`, `bg-white/10`, etc.
- No `tailwind.config.js` is present; theming is done via `@theme inline` in `globals.css`

### WebGPU / WGSL
- Shaders in `public/` are loaded at runtime via `fetch()`
- The active shader (`sacred-monk.wgsl`) defines its own `struct Uniforms`; do not inject a second definition
- Entry points in the active shader are `vs` (vertex) and `main` (fragment)

---

## Testing Instructions

### Automated Tests

**Vitest** runs as two projects (`vitest.config.ts`): `unit-node` (pure logic in
`app/lib`, `app/renderer`, `app/data`, `app/utils`, plus `app/features/session`
tests — plain node, fast) and `ui-jsdom` (`app/components`, `app/features`,
`app/hooks` — jsdom + React Testing Library). A node-project test that genuinely
needs a DOM opts in with a `// @vitest-environment jsdom` first line; don't move
it to the jsdom project wholesale, jsdom setup dominates run time. Timeouts are
20 s and workers are bounded (4 locally, 2 in CI) so load can't flake a test.
**Playwright** covers browser/export smoke tests.

```bash
# Full unit suite, both projects (~25 s)
npm test

# One project only
npm run test:unit      # unit-node
npm run test:ui        # ui-jsdom

# Watch mode / single file
npm run test:watch
npx vitest run app/hooks/__tests__/useBreathTimer.test.ts

# Coverage with the CI thresholds (lib 90%, renderer 70%, useBreathTimer 95%)
npm run test:coverage

# Native C++ gates (see gpu-chores)
npm run test:native && npm run test:native:asan && npm run test:native:tidy

# Static export smoke checks (files present + HTTP 200s) — needs `npm run build` first
npm run smoke

# Playwright browser smoke tests (requires `npx playwright install chromium`)
npm run test:e2e
```

Verification order before pushing: `npm run check`, `npm test`, `npm run build`,
`npm run smoke` (see `CONTRIBUTING.md`). Don't "fix" a failing timing test by
raising its timeout; find out what it is waiting on.

### Playwright setup

Browser binaries are not installed by `npm install`. One-time setup:

```bash
npx playwright install chromium
```

In CI, prefer `npx playwright install --with-deps chromium`.

### Manual Testing Checklist

When making changes, verify the following in a WebGPU-compatible browser (Chrome/Edge 113+):

- [ ] `npm run dev` starts without TypeScript or ESLint errors
- [ ] Page loads and shows "SACRED BREATH" title with 5 MIN / 10 MIN / 15 MIN buttons
- [ ] Pressing a duration button starts a timed session
- [ ] Pressing BEGIN starts free-form practice
- [ ] Phases cycle through: inhale → hold1 → exhale → hold2
- [ ] Countdown decrements each second
- [ ] Breath ring SVG stroke animates with `breathPhase`
- [ ] Cycle count increments after each full round
- [ ] Pause stops the timer; resume continues
- [ ] Reset returns to cycle 0, phase inhale
- [ ] Selecting a technique (Techniques Library / mode switcher) applies its breath ratio from `app/data/techniques.ts` and switches shader/theme
- [ ] Custom settings drawer sliders change phase durations
- [ ] WebGPU canvas renders (not black) — check for shader compilation errors in DevTools
- [ ] Mouse/touch on canvas triggers ripple distortion and sound
- [ ] Technique theme / mandala style visibly change the scene
- [ ] Voice guidance toggle speaks phase names
- [ ] Sanskrit toggle switches to Sanskrit terms
- [ ] Mute toggle silences chimes and drone
- [ ] Completion screen appears when timed session ends
- [ ] Export Stats button downloads a PNG
- [ ] Stats (MIN TODAY, BREATHS, STREAK) update after each cycle
- [ ] Responsive layout does not break on window resize
- [ ] `npm run build` completes and outputs to `out/`

---

## Deployment Process

### Build
```bash
npm run build
```

### Deploy
```bash
export DEPLOY_TOKEN="your_long_token_from_vps_env"
python deploy.py
```

- `deploy.py` zips the `out/` directory and uploads it as a single bundle to `storage.noahcohn.com`.
- `DEPLOY_TOKEN` **must** be set in the environment; the script exits immediately with an error if it is missing. Never hardcode the token in the file.
- If the `out/` directory is missing, the script prints an error reminding you to run `npm run build` first.

### Static Hosting
Because `next.config.ts` sets `output: 'export'`, the `out/` folder is a complete static site and can be served by any static host (Netlify, Vercel, GitHub Pages, S3, etc.).

- No `basePath` is set, and `assetPrefix: './'` produces relative asset URLs, so the export works at the root of any domain or behind a reverse proxy that strips a sub-path prefix.
- If the host serves `out/` directly under a sub-path **without** stripping the prefix (e.g. GitHub Pages project sites), build with:
  ```bash
  NEXT_PUBLIC_BASE_PATH=/yoga npm run build
  ```
  This prefix is applied by `app/lib/resolveAssetUrl.ts` to runtime-fetched public assets.

---

## Security Considerations

- `deploy.py` requires `DEPLOY_TOKEN` to be set in the environment (`export DEPLOY_TOKEN=...`) and refuses to run without it. **Never** hardcode a token value in this file or commit one — the repo's CI runs gitleaks and GitHub push protection to catch this.
- The app runs entirely client-side after build; there is no server-side API or database.
- Practice history lives in IndexedDB on the device and never leaves it; `localStorage` holds only small preferences (voice, renderer, instructor, last session). No sensitive data is stored.

---

## Common Pitfalls for Agents

1. **`useBreathTimer.ts` is the only timer hook** — there is no legacy alternative to confuse it with. Read its state via `useSession()`, not a re-derived copy.
2. **`ShaderCanvas.tsx` is the only visualizer entry point** — there is no legacy alternative to confuse it with. It's a thin shell over `app/renderer/` (WebGPU/WebGL2/static backends); don't add rendering logic directly to the component.
3. **Old multi-pass shaders are unused** — Legacy shader files now live in `archive/shaders/` (legacy reference shaders, multi-pass compute passes, and swarm experiments). They are not loaded by the active component. See `docs/shaders/SHADER_INVENTORY.md` for the full manifest.
4. **Duplicating `Uniforms` struct in WGSL** — The active shader already declares `struct Uniforms`. Adding another definition will cause a compilation error.
5. **Editing uniform indices by hand** — The buffer layout lives in `app/lib/shaderContract.ts` and is consumed by `ShaderCanvas.tsx` / `app/renderer/webgpuBackend.ts` and the WebGL2 fallback. Update the contract and run `npm run validate:shaders` rather than chasing magic indices.
6. **Editing `app/data/sessionModes.ts` directly** — it's a `@deprecated` re-export of `techniques.ts`. Add or modify techniques in `techniques.ts` instead.
7. **Skipping the gates** — Vitest (two projects), Playwright, native C++ gates and a `npm run check` lint/typecheck/validate pass all exist (see Testing Instructions); coverage is partial, so still run `npm run build` and verify visuals in a browser. Lint allows zero warnings.
8. **Forgetting static export** — Do not add server-dependent Next.js features (API routes, `getServerSideProps`, etc.) because the build is configured for static export only.
9. **Editing `native/` without regenerating `chores.wasm`** — CI rebuilds it and fails on any diff. Run `npm run build:chores-wasm` and commit `app/lib/gpuChores/wasm/`. Don't add `// eslint-disable` for `react-hooks/set-state-in-effect`: derive state during render (adjust-state-on-prop-change) or from an event instead.
10. **Changing `package.json` dependencies without the lockfile** — `npm ci` in CI fails when they disagree. Run `npm install`, commit both.

---

## File Reference

| File | Purpose | Status |
|------|---------|--------|
| `app/hooks/useBreathTimer.ts` | Active breath timing, schedule, session auto-end | **Active** |
| `app/hooks/useBreathAudio.ts` | Phase chimes + ambient drone | **Active** |
| `app/hooks/useVoiceGuidance.ts` | Speech synthesis guidance | **Active** |
| `app/hooks/useSessionStats.ts` | IndexedDB-backed practice history, stats & streak, import/export | **Active** |
| `app/lib/idbSessionStore.ts` | IndexedDB store for the session ledger (quota-aware, capped) | **Active** |
| `app/lib/legacyHistoryMigration.ts` | One-time localStorage → IndexedDB history migration | **Active** |
| `app/lib/sessionLedger.ts` | Pure ledger model: validate, append, merge, aggregate | **Active** |
| `app/hooks/useRippleAudio.ts` | Interactive ripple sound | **Active** |
| `app/hooks/usePracticeSession.ts` | Technique selection, favorites, start/pause/program handlers | **Active** |
| `app/features/session/SessionProvider.tsx` | Context: `useBreathTimer` + derived intensity (`useSession()`) | **Active** |
| `app/features/practice/PracticeProvider.tsx` | Context: wires up stats/voice/programs/onboarding/renderer hooks (`usePractice()`) | **Active** |
| `app/features/practice/PracticeScreen.tsx` | Actual page UI composition | **Active** |
| `app/components/ShaderCanvas.tsx` | Renderer shell (WebGPU/WebGL2/static backends) | **Active** |
| `app/renderer/selectBackend.ts` + `webgpuBackend.ts` / `webgl2Backend.ts` / `staticBackend.ts` | Rendering backends | **Active** |
| `app/renderer/frameGovernor.ts` | Two-signal (CPU delta + GPU pass) adaptive quality governor; field tiers (particles / bloom / HDR) shed before resolution | **Active** |
| `app/renderer/passes/` | `FramePass` interface, scene + overlay passes | **Active** |
| `app/renderer/breathField/breathField.ts` | Breath field: particle sim, HDR target, bloom, tone map (WebGPU only, opt-in) | **Active** |
| `public/breath-field/*.wgsl` | Breath field WGSL modules (sim / particles / post + shared `common.wgsl`) | **Active** |
| `app/renderer/gpuTimestamps.ts` | Optional `timestamp-query` GPU timer, per labelled pass, feeding the governor | **Active** |
| `app/lib/shaderContract.ts` | Single source of truth for the 72-byte uniform layout | **Active** |
| `app/lib/visualComposition.ts` | Pure layer mixer: plate/underlay opacity, colour grade, scene blend, wash, focus scrim, video mode | **Active** |
| `app/lib/mediaComposition.ts` | GPU media compositor ownership + request (pure): which backdrop layers the GPU draws | **Active** |
| `app/lib/plateGrade.ts` | Histogram → plate tone curve → 256-entry LUT for `lut_u8_map` | **Active** |
| `app/renderer/compositor/` | GPU media compositor: pipelines, plate ingest (fetch → grade → mipmapped texture), layout maths | **Active** |
| `app/hooks/useMediaCompositor.ts` | React glue: backend report → layer ownership, instructor `<video>` registration | **Active** |
| `public/compositor/composite.wgsl` | Media compositor passes: backdrop / video-down / video / composite | **Active** |
| `docs/visual-composition.md` | Layer stack, blend strategy, lighter-visuals/mobile rules, performance protocol | **Active** |
| `app/components/InstallPrompt.tsx` | PWA install prompt | **Active** |
| `app/components/ExportStats.tsx` | Stats PNG export | **Active** |
| `app/components/CompletionScreen.tsx` | Session completion overlay | **Active** |
| `app/components/TechniquesLibrary.tsx` | Techniques Library UI (goals, science sheet) | **Active** |
| `app/components/TechniqueScienceSheet.tsx` | Per-technique science detail sheet | **Active** |
| `app/data/techniques.ts` | Named technique profiles (source of truth), 9 as of this writing | **Active** |
| `app/data/sessionModes.ts` | `@deprecated` re-export of `TECHNIQUES` for compatibility — don't add entries here | **Active** |
| `TECHNIQUES.md` | Technique catalog & shader mappings | **Active** |
| `app/page.tsx` | Composition root: `SessionProvider` → `PracticeProvider` → `PracticeScreen` | **Active** |
| `app/layout.tsx` | Root layout | **Active** |
| `app/globals.css` | Tailwind v4 styles | **Active** |
| `public/manifest.webmanifest` | PWA manifest | **Active** |
| `public/sacred-monk.wgsl` | Active scene shader | **Active** |
| `public/sacred-lotus-final.wgsl` + `public/sacred-lotus-final/*` | Active modular lotus + ribbons shader | **Active** |
| `public/sacred-ultra.wgsl` + `public/sacred-ultra/*` | Active modular cinematic ultra shader | **Active** |
| `public/yoga-regular.wgsl` | Active simplified clinical-calm shader | **Active** |
| `docs/shaders/SHADER_INVENTORY.md` | Shader asset manifest | **Active** |
| `archive/shaders/legacy/*` | Superseded reference shaders | Archived |
| `archive/shaders/experiments/*` | Multi-pass / modular / swarm experiments | Archived |
| `archive/shaders/generated/*` | Agent outputs and summary docs | Archived |
| `archive/shaders/swarm-outputs/*` | Consolidated ultra shaders from earlier swarms | Archived |
| `deploy.py` | SFTP deployment script | **Active** |

---

## Cursor Cloud specific instructions

- Dependency install is `npm install` (Node 22+, npm 10). This runs automatically on VM startup as the update script.
- Standard commands are in `package.json`: `npm run dev` (dev server on `http://localhost:3000`), `npm run check` (lint + typecheck + validators), `npm test`, `npm run build` (static export to `out/`).
- `npm start`/`npm run preview` serve the pre-built `out/` via `npx serve`; run `npm run build` first.
- Run the dev server as a long-lived process (e.g. tmux), not a blocking foreground call.
- WebGPU **does** render in this environment's Chrome — the cosmic/mandala visualization shows correctly, so verify canvas visuals via the browser, not just a black-canvas assumption.
- `npm run lint` is expected to be completely clean (0 errors, 0 warnings; it runs with `--max-warnings 0`). Anything it reports is yours.
- Validate changes with `npm run check`, `npm test` and `npm run build`, plus manual browser checks for visual changes (see Manual Testing Checklist above).
- The native C++ gates need `clang`, `cmake` and `lld` (`apt install clang lld cmake clang-tidy`); they are not part of `npm install`.
- `next.config.ts` uses `output: 'export'` with `assetPrefix: './'` and `trailingSlash: true`; do not add server-only Next.js features.

---

## Common Tasks

**Adding or modifying a technique** — edit `app/data/techniques.ts` (`shaderPath` / `theme` / `strengthLevel` / `breath`). A new shader file must declare the exact `Uniforms` struct; verify in the browser with the DevTools console open. `strengthLevel` is the visualization-intensity uniform (`0 = light`, `1 = regular`, `2 = strong`).

**Changing the uniform layout** — update in lockstep: `app/lib/shaderContract.ts` (fields, offsets, size), every active `.wgsl` `struct Uniforms`, per-technique data if relevant, then `npm run validate:shaders`.

**Adding an active shader** — place it in `public/`, reference it from a `TECHNIQUES` entry, copy the `Uniforms` struct from `sacred-monk.wgsl`, and add it to the active list above and in `docs/shaders/SHADER_INVENTORY.md`.

**Adjusting breath timing** — edit a technique's `breath` ratio, or let users tweak live via the settings drawer (`updateSettings` via `useSession()`).

## Quick Troubleshooting

- **Black canvas / rendering aborts** — read the DevTools console. Most common cause: the WGSL `struct Uniforms` doesn't match the 72-byte layout in `app/lib/shaderContract.ts`; update *all* active `.wgsl` files and run `npm run validate:shaders`. `ShaderCanvas` falls back to WebGL2 or a static image when WebGPU init fails — `RendererDiagnostics` / `GpuErrorBanner` report the stage.
- **Timer stuck** — make sure you read `useSession()` rather than a stale local copy.
- **CI red at "Install dependencies"** — `package.json` and `package-lock.json` disagree (see pitfall 10).
- **Browser support** — Chrome / Edge 113+ have WebGPU; browsers without it get the WebGL2 / static backends.

---

## Commit / PR Hygiene

- Write commit messages and PR titles that describe the actual change (e.g. `fix: correct phase timing rounding`), not placeholders like `add` or `codepit`.
- Don't commit session debris — logs, one-off debug scripts, editor scratch files — even temporarily; add it to `.gitignore` or delete it before committing.
- Generated files (e.g. `public/sw.js`, built by `prebuild`) should never be tracked; if a build step produces a file, gitignore it and let CI/consumers regenerate it.
