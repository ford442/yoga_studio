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
├── compositor/                  # WebGPU-only media compositor: plate + instructor + scene (composite.wgsl)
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

## Media compositor module (`public/compositor/`, WebGPU only)

Not a technique shader and not FX: `compositor/composite.wgsl` holds no
mandala or scene maths, only the passes that put the environment plate, the
instructor underlay and the technique's scene into one image on the WebGPU
canvas (issue #110; `app/renderer/compositor/mediaCompositor.ts`). It is
fetched lazily the first time the page asks for a plate or underlay on the
WebGPU backend; a build or frame failure disables only the compositor and the
page falls back to the CSS plate / DOM underlay.

Bind groups (contract: `MEDIA_PARAMS_FIELDS`, `MEDIA_BINDINGS`,
`MEDIA_STRUCTS` in `app/lib/shaderContract.ts`; `validate:shaders` checks the
module's `struct MediaParams` offsets, every declared binding and the entry
points, and `shaderContractMedia.test.ts` fails if group 0 drifts):

| Group | Binding | Resource | Pass |
|-------|---------|----------|------|
| 0 | 0 | `Uniforms` (72 B, unchanged, shared with every scene pass) | all |
| 1 | 0 | `MediaParams` (176 B): uv transforms, tints, grade, opacities, blur | all |
| 1 | 1 | filtering sampler (linear, mipmapped, clamp) | all |
| 2 | 0 / 1 | `plateTex` / `prevPlateTex` (`rgba8unorm`, graded, mipmapped) | `backdrop` |
| 2 | 2 | `videoTex: texture_external` (`importExternalTexture`) | `video-down` |
| 2 | 3 | `videoSmallTex` (1/8 res `rgba8unorm`) | `video` |
| 2 | 4 | `sceneTex` (offscreen scene target, `textureLoad`) | `composite` |

Group 2 is per pass (one texture layout each), with distinct binding numbers so
one validator checks them all.

| Entry point | Pass (timestamp label) | Target | Role |
|-------------|------------------------|--------|------|
| `media_vs` | all | — | 3-vertex fullscreen triangle |
| `backdrop_fs` | `backdrop` | canvas, clear `#05010a` | Plate cross-fade, Ken Burns uv, theme/chakra tints, theme grade in the plate's blend, vignette scrim, top/bottom shade |
| `video_down_fs` | `video` | 1/8 res | Instructor frame: 4×4 box, saturation, brightness |
| `video_fs` | `video` | canvas, premultiplied over | 3×3 binomial blur + the dark radial |
| `composite_fs` | `composite` | canvas, screen blend | The scene target over the backdrop |

Frame with the compositor active: scene passes (`[field-sim] → scene →
[particles → bloom → tonemap] → overlay`) into an offscreen target in the
canvas format → `backdrop` → `video` (down + blur) → `composite`. Inactive
(nothing behind the scene) it is exactly `scene → overlay` onto the canvas.

Pass budgets (fill cost at canvas resolution W×H): `backdrop` ≈ 2 plate taps +
a few ALU per pixel; `video-down` 16 external taps per 1/64 pixel; `video` 9
taps of a 1/64-size texture per pixel; `composite` 1 `textureLoad` per pixel —
together less than one extra scene-sized pass, plus one offscreen W×H target.
The plate grade (`lut_u8_map`, gpu-chores) runs once per environment change,
never per frame.

## Layer order and performance caps

Practice-screen order, bottom to top: plate → instructor underlay → scene
pass → geometry overlay pass → optional post (bloom + tone map, breath field
HDR only) → CSS wash → particle bursts → UI. On WebGPU, with a plate or
underlay on, the first four are one image from the media compositor (above),
drawn in that same order on the canvas. The governor sheds field tiers
(particles, bloom, HDR) before resolution, then the compositor's video sample
pass, can turn off the overlay pass, and stops instructor video decode on CPU
pressure; each is independent. Per-layer GPU ms is shown in the diagnostics
*Layers* row. Details, budgets and the breath-driven mix:
`docs/visual-composition.md`.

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
