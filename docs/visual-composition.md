# Visual composition: photo + video + WebGPU + UI

How the practice screen's layers sit together, and what changes them. Code:
`app/lib/visualComposition.ts` (pure mixer, unit tested),
`app/hooks/useVisualComposition.ts` (feeds it live state), layer classes in
`app/globals.css`, wiring in `app/features/practice/PracticeScreen.tsx`.
Tracks issue #38. On WebGPU the plate and the instructor underlay are drawn by
the GPU media compositor (#110, see [GPU media compositor](#gpu-media-compositor-webgpu))
from the same mixer output; everywhere else they stay the CSS/DOM layers below.

## Layer stack

| z (CSS var)          | Layer                                   | Blend                                    | Driven by mix |
|----------------------|-----------------------------------------|------------------------------------------|---------------|
| 0 `--layer-plate`    | Photo plate (`EnvironmentBackground`)   | `normal` over `#05010a`; tint + grade use the plate's `blendMode` | `plateOpacity`, `plateGrade`, `kenBurns` |
| 1 `--layer-video`    | Instructor underlay (blurred, desaturated) | `normal` + dark radial                 | `video.underlayOpacity` |
| 2 `--layer-scene`    | Scene canvas (WebGPU / WebGL2 / static) | `screen` when a plate or underlay is visible, else `normal` | `sceneBlend` |
| 5 `--layer-wash`     | Vignette wash                           | `normal`                                 | `washOpacity` |
| 10 `--layer-ui`      | Phase label + countdown (+ focus scrim), ring, bars | —                            | `focusScrim` |
| 12 `--layer-pip`     | Instructor PiP (collapsible)            | —                                        | `video.mode`, `video.pipSize` |
| 20 `--layer-fx`      | Phase-transition particle bursts (DOM)  | —                                        | `particleBursts` |

Why `screen` on the scene: every active shader writes `alpha = 1.0`, so an
unblended canvas hides everything behind it — before this change the plates
and underlay were invisible on the WebGPU/WebGL2 paths. Screen keeps the
shader's near-black void transparent-looking and adds its neon on top, with no
shader change. The blend is only switched on when there is a backdrop, so the
default Cosmic Void path is composited exactly as before (opaque canvas, no
extra full-screen blend).

Why the plate is drawn `normal`: any other blend against the near-black base is
black (`multiply`) or nearly black (`soft-light`, `overlay`). The plate's
`blendMode` now applies to its theme/chakra tint and colour grade, where it has
something to blend against.

## Breath drives the mix

`composeVisualMix()` also takes `breathIntensity` (from `useSession()`'s
`computeIntensity`, only while a session runs; idle = 0.3). It becomes
`mix.breathLift`, which the layers follow from one place:

| Layer | Follows breath by |
|---|---|
| Photo plate | opacity × (0.85 + 0.15·lift) |
| Instructor underlay | opacity × (1 − 0.2·lift): recedes on the inhale peak |
| Instructor figure | `brightness(0.9 + 0.18·lift)` |
| CSS | `--breath-lift` on `<main>` for any future layer |
| Scene shader | already reads `intensity` through the uniform buffer |

Lighter visuals forces `breathLift = 0`, so nothing pulses.

## Layer graph and diagnostics

`describeLayers(mix, governor)` returns the stack as `VisualLayer` descriptors
(`app/renderer/types.ts`): id, kind (`css`/`video`/`gpu`), `--layer-*` z-index
var, opacity, blend, enabled, and measured GPU ms for GPU layers (summed from
the `FramePass` labels: scene = `scene`+`field-sim`+`particles`, post =
`bloom`+`tonemap`). The diagnostics panel prints it as the *Layers* row. The
governor switches the post pass (bloom levels → 0) and the instructor layer
(`instructorVideoEnabled` relief) independently. With the media compositor
on, the plate and underlay are listed as GPU layers on `--layer-scene`
(timed by `backdrop` and `video`; the scene's time includes `composite`), and
the underlay shows as off while the governor has shed its sample pass.

## GPU media compositor (WebGPU)

On the WebGPU backend the plate, the instructor underlay and the scene become
one image on the one WebGPU canvas, instead of DOM layers under a
screen-blended canvas. Code: `app/renderer/compositor/` (pipelines, plate
ingest, layout maths), `public/compositor/composite.wgsl`,
`app/lib/mediaComposition.ts` (ownership + request, pure),
`app/hooks/useMediaCompositor.ts` (React glue), `app/lib/plateGrade.ts`
(LUT curve).

Frame, when anything is behind the scene:

```
scene passes (scene [, field, particles, bloom, tonemap], overlay) → offscreen scene target (canvas format)
backdrop    → canvas  clear #05010a; plates (cross-fade) + tints + theme grade + vignette scrim + top/bottom shade
video-down  → 1/8 res importExternalTexture(<video>) → 4×4 box, saturation 0.75, brightness
video       → canvas  3×3 binomial blur (≈ blur-md at 1/8 res), premultiplied over, with the dark radial
composite   → canvas  textureLoad(scene target), screen blend
```

With nothing behind the scene the compositor is inactive and the frame is the
classic `scene → overlay` straight onto the canvas: no extra target or pass.

**Blends.** Every pass reproduces what the CSS stack did, so a hand-over is
invisible: the plate is `normal` over `#05010a`, the tints and theme grade use
the plate's `blendMode` (soft-light / multiply / overlay formulas in WGSL), the
underlay is premultiplied `over` (`src + dst·(1 − a)`), and the scene target is
screen-blended (`dst + src·(1 − dst)`, the same maths as `mix-blend-mode:
screen`). Verified against a CPU model of the CSS stack to 1/255.

**Plate.** Fetched once per environment change (crop for the canvas aspect,
avif → webp → jpg), measured with the same gpu-chores levels the CSS path uses
(thumb + BT.709 histogram), graded with a 256-entry LUT through `lut_u8_map`
(WebGPU → WASM → JS; `?no_gpu_compute` grades on WASM / JS), then uploaded as an
`rgba8unorm` texture with a mip chain. The curve (`derivePlateGrade`) lifts the
shadows of bright plates (Linen Veil: `lut[0] = 26`) and puts a highlight
shoulder on near-black ones so the scene's neon stays the brightest thing
(Void: `lut[255] = 153`); mid plates get the identity curve. Ken Burns is
evaluated per frame from the same keyframes as `@keyframes env-ken-burns`.

**Instructor.** React keeps owning the `<video>` (decode, `aria-hidden`, phase
sync via `instructorSync`); the GPU only samples it. Each frame the backend
imports the front clip (or the outgoing one during a clip cross-fade until the
new one has a frame) when it has `readyState ≥ 2`. A paused clip is not
re-imported. Engines without `importExternalTexture` keep the DOM underlay —
and, because the canvas is opaque while the GPU composites, the CSS plate with
it.

**Ownership and hand-over.** `resolveMediaOwnership()` is all-or-nothing per
frame: the GPU is asked for the backdrop only when it can draw every part of it
(an image plate or none; the underlay only with external textures). Each layer
stays in the DOM until the backend *reports* its GPU copy on screen
(`plateId`, `video: 'sampling'`), then the DOM copy hides and the canvas stops
screen-blending (`--scene-blend: normal`). The first plate appears at once (it
replaces an identical CSS plate); later plates cross-fade over 1400 ms on the
GPU. If the compositor fails to build or a media frame fails validation, only
the compositor is disabled for that device and the CSS/DOM layers come back.

**Governor.** `videoSampleEnabled` is a GPU-ladder knob: shed after the breath
field layers and before any resolution step, restored after resolution and
before the field. Shedding it stops the import and both video passes; the
plate and composite keep running and the DOM underlay stays hidden. The CPU
ladder's `instructorVideoEnabled` relief stops sampling too.

## Response to complexity

`sceneComplexity()` scores a technique 0..1 from `geometryDensity`,
`strengthLevel`, `interference`, the shader (lotus ribbons / ultra are denser)
and the breath-field mode. `pressure = smoothstep(0.3, 0.8, complexity)`:

- plate opacity × (1 − 0.45·pressure)
- underlay opacity 0.22 × (1 − 0.5·pressure)
- vignette edge 0.42 → 0.60
- focus scrim behind the countdown 0.30 → 0.60 (+ more over brighter plates)

Values cross-fade over ~1 s (CSS transitions, `@property`-registered vars). With
the shipped data only Prana Flow (and anything with the HDR breath field on)
gets real pressure; the calm techniques are unchanged.

## Colour harmony

Each plate carries `warmth` = (r − b) / max(r, g, b) of its mean colour,
measured from the 16:9 master (re-measure if a plate is regenerated). Themes use
the same measure on their base hue. The bigger the gap, the stronger a
theme-coloured grade over the plate (≤ 0.28) and the more the plate recedes
(≤ −25 %). Plate opacity is also scaled so `luminance × opacity ≤ 0.12`, so a
bright plate (Linen Veil, 0.81) can't wash out the screen-blended neon. A unit
test sweeps every technique × plate × theme × field mode against these bounds.

## Lighter visuals, reduced motion, mobile

"Lighter visuals / reduced motion" (Settings → Renderer) is also forced on by OS
`prefers-reduced-motion` and by battery saver (≤ 20 %, unplugged). It:

- unmounts the photo plate (no decode, no blend) and stops Ken Burns
- turns off the DOM particle bursts
- downgrades a video underlay to the PiP
- forces the shader's performance tier (quality 0, DPR 1, no overlay) and turns
  the GPU breath field off (existing `reducedMotion` behaviour in `ShaderCanvas`)

The instructor video can always be turned off completely (controls bar or
Settings → Instructor guide). The frame governor's CPU-relief verdict
(`instructorVideoEnabled`) now also unmounts the video when it fires.

On phones (`max-width: 640px`): the PiP is forced to the small size, an underlay
becomes a PiP, the plate is 20 % dimmer, and `<picture>` serves the 9:16 crop
(portrait) or 1:1 crop (near-square) instead of the 16:9 master. Any PiP can be
collapsed to a small "GUIDE ▸" pill, which also stops decoding.

## Performance budget

Target: 60 fps (16.7 ms) for a full 15-min session on a dense mode (Prana Flow,
breath field HDR) with plate + video.

Per-layer cost, from the composition rather than measured:

- **Scene canvas**: the dominant cost; the frame governor already steps
  resolution / quality / overlay / field tiers under GPU pressure.
- **Screen blend**: one extra full-screen compositor blend per frame, only when a
  plate or underlay is visible.
- **Video**: decode is mostly hardware; the underlay's `blur-md` over a playing
  video is re-filtered every frame. This is why phones and lighter visuals never
  get the underlay. On WebGPU the blur runs at 1/8 resolution in the compositor
  (`video-down` + `video` passes), and the governor can shed it.
- **Plate**: decoded once; Ken Burns is a compositor transform (on WebGPU, a uv
  transform in the `backdrop` pass).
- **Media compositor** (WebGPU, plate or underlay on): one offscreen scene
  target in the canvas format, plus three full-screen passes (`backdrop`,
  `video`, `composite`) and a 1/8-res `video-down`. Replaces the browser's
  screen blend and CSS filters over the canvas.

### Measured

Nothing on real devices yet. The only GPU here is SwiftShader, whose frame times
say nothing about a phone. Fill the table in with the protocol below.

| Device | Browser | Mode / layers | p75 CPU frame | p75 GPU pass | Governor step-downs (15 min) |
|--------|---------|---------------|---------------|--------------|------------------------------|
| _2023+ mid-range Android_ | Chrome | Prana Flow, HDR, plate + PiP | — | — | — |
| _recent laptop_ | Chrome | Prana Flow, HDR, plate + underlay | — | — | — |

### Protocol

1. `npm run build && npm start`, open on the device (Android: `chrome://inspect`
   for remote DevTools).
2. Settings → Renderer → "Show diagnostics". Pick Prana Flow, breath field
   "Particles + HDR bloom", a photo plate (Temple Dawn), instructor on.
3. Start a 15-min session. Record p75 CPU frame, p75 GPU pass (needs
   `timestamp-query`), and step-downs / "video off" from the diagnostics panel at
   1, 5 and 15 min.
4. Repeat with video off and with lighter visuals on to get each layer's delta.
   Clear the persisted governor tier between runs (`sacred-breath-renderer` in
   localStorage) so every run starts from the same tier.
