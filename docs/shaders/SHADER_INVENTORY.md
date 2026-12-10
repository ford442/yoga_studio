# Shader Asset Inventory

This document is the single source of truth for WGSL/GLSL assets in the Sacred Breath Timer repo. It lists what is shipped to browsers, what is preserved for reference, and what is experimental.

## Asset ownership layout

```
public/                          # Copied to out/ during static export — runtime only
├── sacred-monk.wgsl             # Active shader
├── sacred-lotus-final.wgsl      # Active shader entry/include manifest
├── sacred-lotus-final/          # Cohesive Sacred Lotus WGSL modules
├── sacred-ultra.wgsl            # Active shader entry/include manifest
├── sacred-ultra/                # Cohesive Sacred Ultra WGSL modules
├── yoga-regular.wgsl            # Active shader
├── breath-field/                # WebGPU-only breath field: sim / particles / post modules
├── manifest.webmanifest         # PWA manifest
├── backgrounds/                 # Runtime background images
└── instructor/                  # Runtime instructor clips

archive/shaders/                 # Not exported; historical preservation
├── legacy/                      # Superseded reference shaders
├── experiments/                 # Multi-pass / modular / swarm experiments
├── generated/                   # Agent outputs and summary docs
└── swarm-outputs/               # Consolidated ultra shaders from earlier swarms

agents/swarm-outputs/            # Swarm task outputs (already non-public)
```

## Active runtime shaders

These files live in `public/` and are fetched at runtime by the WebGPU backend mounted through `ShaderCanvas.tsx`, using `resolveAssetUrl(shaderPath)`. Every active shader must declare the **same** `struct Uniforms` layout defined in `app/lib/shaderContract.ts` and use `@group(0) @binding(0) var<uniform> u: Uniforms;`.

| File | Entry points | Used by technique | Visual role |
|------|--------------|-------------------|-------------|
| `public/sacred-monk.wgsl` | `vs` / `main` | Box Breathing (`classic-mandala`), Grounding (`grounding`) | Mandala + sacred monk silhouette + neon glow |
| `public/sacred-lotus-final.wgsl` + `public/sacred-lotus-final/*.wgsl` | `vs` / `main` | Nadi Shodhana, Ujjayi, Lotus Heart, Prana Flow, Deep Release | Runtime-composed modules for shared helpers, atmosphere, lotus/symbol, ribbons, and post-processing/figure/composition |
| `public/sacred-ultra.wgsl` + `public/sacred-ultra/*.wgsl` | `vs` / `main` | Sacred Integration (`sacred-ultra`) | Runtime-composed modules for shared helpers, background/geometry, figure/energy, lotus/ribbons, and post-processing/composition |
| `public/yoga-regular.wgsl` + `public/yoga-regular/*.wgsl` | `vs_main` / `fs_main` | Coherent Breath (`nervous-system-reg`) | Runtime-composed modules for core/figure/background/HUD/text/render; simpler geometry and figure for clinical-calm pacing |

Validate any contract changes with:

```bash
npm run validate:shaders
```

`sacred-lotus-final.wgsl`, `sacred-ultra.wgsl`, and `yoga-regular.wgsl` are thin
entry files whose `// @include "..."` directives are resolved by the WebGPU
loader. Keep each file in their matching module directories under 700 lines;
`validate:shaders` enforces this limit and validates each composed source.

## Breath field modules (`public/breath-field/`, WebGPU only)

Not technique shaders: these are the optional GPU passes the WebGPU backend
interleaves with the technique's scene when the **Breath field** renderer
setting is `particles` or `hdr` (`app/renderer/breathField/breathField.ts`).
Each module `// @include`s `common.wgsl`, which carries the group-0
`struct Uniforms` plus the group-1 structs (`Particle`, `FieldParams`,
`DrawArgs`) declared in `app/lib/shaderContract.ts` (`GROUP1_STRUCTS`, offsets
derived by `layoutStruct`, not hand-written). `npm run validate:shaders`
checks both groups and each module's entry points.

| File | Entry points | Pass (timestamp label) | Role |
|------|--------------|------------------------|------|
| `breath-field/common.wgsl` | — | — | Shared structs, hash, palette; included by the three below |
| `breath-field/sim.wgsl` | `field_step`, `field_cull` (`@compute`, workgroup 64) | `field-sim` | Ping-pong particle step (curl noise + breath radial force + pointer), GPU respawn, cull into `drawIndirect` args |
| `breath-field/particles.wgsl` | `particle_vs` / `particle_fs` | `particles` | Additive billboards, instance count from the cull pass; `override HDR_GAIN` per target format |
| `breath-field/post.wgsl` | `post_vs`, `bloom_prefilter_fs`, `bloom_down_fs`, `bloom_up_fs`, `tonemap_fs` | `bloom`, `tonemap` | Dual-filter bloom chain (≤5 mips) on `rgba16float`, soft-shoulder tone map to the swap chain |

Frame order with the field on: `field-sim` → `scene` → `particles` → `bloom`
→ `tonemap` → `overlay`. Particles-only (`hdr` off) draws the scene and
particles straight onto the swap chain and skips bloom/tonemap. With the
setting `off` the frame is exactly `scene` → `overlay`, pixel-identical to the
pre-pass renderer (checked with `scripts/capture-readback.mjs`).

Governor tiers: particles 4k / 16k / 64k (`PARTICLE_COUNTS`), bloom 5 → 3 →
0 mips, HDR on/off. Under GPU pressure these are shed **before** resolution;
particles drop to 4k before resolution and only go fully off after the
resolution ladder is exhausted.

### Deliberate capability gap: WebGL2 fallback

The WebGL2 fallback keeps its current look and has **no** breath field: no
compute, no particle sim, no HDR/bloom. Its particles stay the analytic ones
baked into each scene shader. There is no WebGL2 compute emulation, and the
governor's field ceiling is forced to off on any non-WebGPU backend, so it
never "sheds" knobs that do nothing there.

### Not done yet

- `display-p3` + `toneMapping: { mode: 'extended' }` output on HDR displays.
  The tone map writes the sRGB/standard swap chain. Extended output needs an
  `rgba16float` canvas format, which means re-targeting the overlay and tone-map
  pipelines per format. It is a follow-up behind `matchMedia('(dynamic-range: high)')`.
- OffscreenCanvas + Worker render path (issue stretch goal).

## Layer order and performance caps

Practice-screen order, bottom to top: plate → instructor underlay → scene
pass → geometry overlay pass → optional post (bloom + tone map, breath field
HDR only) → CSS wash → particle bursts → UI. The governor sheds field tiers
(particles, bloom, HDR) before resolution, can turn off the overlay pass, and
stops instructor video decode on CPU pressure; each is independent. Per-layer
GPU ms is shown in the diagnostics *Layers* row. Details, budgets and the
breath-driven mix: `docs/visual-composition.md`.

## Legacy reference shaders (`archive/shaders/legacy/`)

These were earlier iterations or direct GLSL-to-WGSL ports. They are kept for historical context but are **not loaded** by the app.

| File | Note |
|------|------|
| `yoga-breath.wgsl` | Early base SDF scene shader; superseded by `sacred-monk.wgsl`. |
| `yoga-visuals.wgsl` | Visual-effects exploration that predates the current single-pass renderer. |
| `yoga-fixed.wgsl` | Fixed variant of `yoga-regular.wgsl`; kept as a reference diff. |
| `yoga.glsl` | Original GLSL reference before the WGSL port. |

## Experimental / modular shaders (`archive/shaders/experiments/`)

These are compute passes, swarm experiments, and composable modules that were never wired into the active single-pass renderer.

| File | Note |
|------|------|
| `aurora-compute.wgsl` | Aurora background compute pass (legacy multi-pass pipeline). |
| `bloom-compute.wgsl` | Bright extract + Gaussian blur compute pass (legacy multi-pass pipeline). |
| `composite.wgsl` | Final blend pass for the legacy multi-pass pipeline. |
| `particle-compute.wgsl` | Particle simulation compute pass (legacy). Superseded by `public/breath-field/sim.wgsl`. |
| `particle-render.wgsl` | Particle instanced-quad render pass (legacy). |
| `breath-swarm-merged.wgsl` | Swarm experiment: merged breath-shader output. |
| `breath-swarm-next.wgsl` | Swarm experiment: follow-up iteration. |
| `energy-ribbons.wgsl` | Modular ribbon effect intended to be composited into an active shader. |
| `lotus-ethereal.wgsl` | Modular lotus effect intended to be composited into an active shader. |
| `yoga-light.wgsl` | Lightweight variant of `yoga-regular.wgsl`. |
| `yoga-strong.wgsl` | Higher-intensity variant of `yoga-regular.wgsl`. |
| `yoga-regular.glsl` | GLSL companion to the WGSL `yoga-regular` family. |
| `yoga-regular.wgsl` | Duplicate/variant of the active `public/yoga-regular.wgsl` preserved here for diffing. |

## Generated artifacts (`archive/shaders/generated/`)

| File | Note |
|------|------|
| `Kimi_Agent_Sacred Breath Shader.zip` | Packaged agent output containing shader iterations. Not deployed. |
| `YOGA_SHADER_REFACTOR_SUMMARY.md` | Human-readable refactor summary from the agent zip. |

## External swarm outputs (already non-public)

| Location | Note |
|----------|------|
| `agents/swarm-outputs/` | Per-task WGSL outputs and merge summary from earlier shader swarms. |
| `archive/shaders/swarm-outputs/` | Consolidated ultra shaders (`ultra-background.wgsl`, `ultra-figure.wgsl`, `ultra-lotus.wgsl`). |

## Adding a new active shader

1. Place the `.wgsl` file in `public/`.
2. Declare the identical `struct Uniforms` from `app/lib/shaderContract.ts` at the top of the file.
3. Use `@group(0) @binding(0) var<uniform> u: Uniforms;`.
4. Add the file path to `ACTIVE_SHADERS` in `scripts/validate-shaders.ts`.
5. Add the file path to the smoke tests in `scripts/smoke-assets.mjs` and `e2e/smoke.spec.ts`.
6. Reference it from a technique in `app/data/techniques.ts` via `shaderPath`.
7. Update this inventory.

Do **not** add a second `struct Uniforms` definition; the shader itself is the only place that struct should be declared.

## Renderer lifecycle and fallback policy

`app/components/ShaderCanvas.tsx` owns the runtime backend chain: WebGPU, then WebGL2, then the static 2D gradient. The same `FrameGovernor` instance is retained while React advances through that chain, so frame samples, adaptive-quality step-downs, the persisted tier, and overlay decisions survive backend recovery and fallback.

WebGPU adapter selection is explicit. Performance mode requests a `low-power` adapter; auto and quality modes request `high-performance`. All requests set `forceFallbackAdapter: false`. Devices are labeled `Sacred Breath WebGPU Device` and request no required features or limits, maximizing compatibility with lower-end adapters.

Shader module and render-pipeline creation run inside `pushErrorScope('validation')`. The scope stays open through `getCompilationInfo()` (module) and `createRenderPipelineAsync()` (pipeline) so Chrome/Edge async validation is a JavaScript error, not a silent GPU miss. Compiler messages are logged as `GPUCompilationInfo` lines. Failures set `gpuFailureStage` to `module`, `pipeline`, or `device`, publish `window.webgpuProbe`, and show an always-on GPU error banner. Device recovery retries WebGPU once; it does not recover into WebGL.

If the browser exposes `navigator.gpu` (Chrome/Edge), a WebGPU init/compile/pipeline failure hard-fails to the static gradient. WebGL2 is **not** started on that path — silent GL would hide the shader bug. WebGL2 remains the initial backend only when WebGPU is unavailable (no `navigator.gpu`), and `probeCapabilities` doesn't even open a throwaway WebGL2 context when `navigator.gpu` exists. The geometry overlay is never a separate canvas: WebGPU draws it as a second pass on the scene's encoder (`app/renderer/overlayWgsl.ts`), and WebGL2 draws it inside its own context (`app/renderer/overlay.ts`).

The WebGPU canvas is never assumed to stay configured across a backing-size or device change. A resize or replacement device performs a best-effort `unconfigure()` followed by `configure()` with the current device and preferred format. Each frame acquires a fresh current texture and view. The first acquisition failure forces one reconfiguration and skips that frame; a consecutive failure is fatal. An unexpected device loss cancels rendering and makes one generation-guarded recovery attempt beginning with a new `requestAdapter()` call. Recovery rebuilds every device-owned resource and reconfigures the existing canvas. A failed recovery or second device loss hard-fails to static (WebGPU-only recovery).

WebGL2 prevents the browser's default context-loss behavior, pauses rendering, and waits up to two seconds for `webglcontextrestored`. One restoration rebuilds its program, vertex array, uniform locations, viewport, and frame loop. A rebuild failure, timeout, or second loss advances to the static gradient. Backend cleanup always removes context listeners and the restoration timer.
