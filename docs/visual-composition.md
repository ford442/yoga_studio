# Visual composition: photo + video + WebGPU + UI

How the practice screen's layers sit together, and what changes them. Code:
`app/lib/visualComposition.ts` (pure mixer, unit tested),
`app/hooks/useVisualComposition.ts` (feeds it live state), layer classes in
`app/globals.css`, wiring in `app/features/practice/PracticeScreen.tsx`.
Tracks issue #38. #77 (the GPU layer graph) can later take over the mixer's
output as layer parameters.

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
(`instructorVideoEnabled` relief) independently.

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
  get the underlay.
- **Plate**: decoded once; Ken Burns is a compositor transform.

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
