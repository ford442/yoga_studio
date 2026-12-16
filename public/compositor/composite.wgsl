// Media compositor (issue #110): the environment plate, the instructor
// underlay and the technique's scene as one GPU image. No mandala math lives
// here; the sacred-* scenes stay the hero and render, unchanged, into an
// offscreen scene target that the `composite` pass screen-blends at the end.
//
// Pass order on the frame's one encoder (app/renderer/compositor):
//   backdrop   → canvas   (clear) base colour, plates, tints, grade, vignette
//   video-down → 1/8 res  instructor frame (texture_external), saturate + brightness
//   video      → canvas   blurred underlay, premultiplied "over"
//   composite  → canvas   scene target, screen blend (one-minus-dst, one)
//
// Group 0 is the shared 72-byte `Uniforms` (app/lib/shaderContract.ts).
// Group 1 (`MediaParams` + sampler) is shared by all four passes; group 2 is
// per pass. `npm run validate:shaders` checks every struct and binding below
// against the contract (`MEDIA_PARAMS_FIELDS`, `MEDIA_BINDINGS`).

struct Uniforms {
    time: f32,
    breathPhase: f32,
    intensity: f32,
    chakraPhase: f32,
    theme: f32,
    mandalaStyle: f32,
    phaseProgress: f32,
    strengthLevel: f32,
    mouse: vec2<f32>,
    mouseStrength: f32,
    chakraFocus: f32,
    resolution: vec2<f32>,
    geometryDensity: f32,
    interference: f32,
    figurePose: f32,
    qualityPreset: f32,
}

@group(0) @binding(0) var<uniform> u: Uniforms;

struct MediaParams {
    plateUv: vec4<f32>,
    prevPlateUv: vec4<f32>,
    tintA: vec4<f32>,
    tintAShape: vec4<f32>,
    tintB: vec4<f32>,
    tintBShape: vec4<f32>,
    grade: vec4<f32>,
    videoUv: vec4<f32>,
    plateOpacity: f32,
    prevPlateOpacity: f32,
    scrimOpacity: f32,
    blendMode: f32,
    frameShade: f32,
    videoOpacity: f32,
    videoBrightness: f32,
    videoSaturation: f32,
    videoBlurPx: f32,
    videoShade: f32,
}

@group(1) @binding(0) var<uniform> media: MediaParams;
@group(1) @binding(1) var mediaSampler: sampler;

@group(2) @binding(0) var plateTex: texture_2d<f32>;
@group(2) @binding(1) var prevPlateTex: texture_2d<f32>;
@group(2) @binding(2) var videoTex: texture_external;
@group(2) @binding(3) var videoSmallTex: texture_2d<f32>;
@group(2) @binding(4) var sceneTex: texture_2d<f32>;

// The page's near-black base (#05010a), the colour every CSS layer sat on.
const BASE: vec3<f32> = vec3<f32>(0.0196, 0.0039, 0.0392);
const LUMA: vec3<f32> = vec3<f32>(0.2126, 0.7152, 0.0722);
const SQRT2: f32 = 1.41421356;

struct MediaVarying {
    @builtin(position) position: vec4<f32>,
    // 0..1 across the render target, y down (texture orientation).
    @location(0) uv: vec2<f32>,
}

@vertex
fn media_vs(@builtin(vertex_index) vertexIndex: u32) -> MediaVarying {
    let corners = array<vec2<f32>, 3>(
        vec2<f32>(-1.0, -1.0), vec2<f32>(3.0, -1.0), vec2<f32>(-1.0, 3.0)
    );
    let clip = corners[vertexIndex];
    var out: MediaVarying;
    out.position = vec4<f32>(clip, 0.0, 1.0);
    out.uv = vec2<f32>(clip.x * 0.5 + 0.5, 0.5 - clip.y * 0.5);
    return out;
}

// --- CSS blend modes (W3C Compositing Level 1), per channel ---------------

fn blendMultiply(cb: vec3<f32>, cs: vec3<f32>) -> vec3<f32> {
    return cb * cs;
}

fn blendScreen(cb: vec3<f32>, cs: vec3<f32>) -> vec3<f32> {
    return cb + cs - cb * cs;
}

fn blendOverlay(cb: vec3<f32>, cs: vec3<f32>) -> vec3<f32> {
    let low = 2.0 * cs * cb;
    let high = blendScreen(cs, 2.0 * cb - vec3<f32>(1.0));
    return select(high, low, cb <= vec3<f32>(0.5));
}

fn softLightD(cb: vec3<f32>) -> vec3<f32> {
    let poly = ((16.0 * cb - vec3<f32>(12.0)) * cb + vec3<f32>(4.0)) * cb;
    return select(sqrt(cb), poly, cb <= vec3<f32>(0.25));
}

fn blendSoftLight(cb: vec3<f32>, cs: vec3<f32>) -> vec3<f32> {
    let darken = cb - (vec3<f32>(1.0) - 2.0 * cs) * cb * (vec3<f32>(1.0) - cb);
    let lighten = cb + (2.0 * cs - vec3<f32>(1.0)) * (softLightD(cb) - cb);
    return select(lighten, darken, cs <= vec3<f32>(0.5));
}

// A layer of colour `cs` at `alpha` over an opaque backdrop, `mix-blend-mode: mode`.
fn blendLayer(cb: vec3<f32>, cs: vec3<f32>, alpha: f32, mode: f32) -> vec3<f32> {
    var blended = cs;
    if (mode > 2.5) {
        blended = blendOverlay(cb, cs);
    } else if (mode > 1.5) {
        blended = blendSoftLight(cb, cs);
    } else if (mode > 0.5) {
        blended = blendMultiply(cb, cs);
    }
    return mix(cb, blended, clamp(alpha, 0.0, 1.0));
}

// CSS `radial-gradient(ellipse at center …)` distance: 0 at the centre, 1 at
// the corners (the default `farthest-corner` ending shape).
fn cornerDistance(uv: vec2<f32>) -> f32 {
    return length((uv - vec2<f32>(0.5)) * 2.0) / SQRT2;
}

// How much of a tint wash reaches `uv`. Two encodings (see shaderContract):
//   radial (w > 0): full at centre xy, 0 at the ellipse with radii zw —
//                   a CSS `radial-gradient(color, transparent N%)`;
//   linear (w < 0): clamp(dot(uv, xy) + z) — one stop pair of a CSS
//                   `linear-gradient`, already resolved for the canvas aspect.
fn tintReach(uv: vec2<f32>, shape: vec4<f32>) -> f32 {
    if (shape.w < 0.0) {
        return clamp(dot(uv, shape.xy) + shape.z, 0.0, 1.0);
    }
    let d = length((uv - shape.xy) / max(shape.zw, vec2<f32>(1e-4)));
    return clamp(1.0 - d, 0.0, 1.0);
}

// --- backdrop: plates + tints + grade + vignette ------------------------

@fragment
fn backdrop_fs(in: MediaVarying) -> @location(0) vec4<f32> {
    let uv = in.uv;
    // Both plates are always bound (a 1×1 stand-in when absent), so both
    // samples run in uniform control flow; their opacity does the selecting.
    let prev = textureSample(prevPlateTex, mediaSampler, uv * media.prevPlateUv.xy + media.prevPlateUv.zw).rgb;
    let plate = textureSample(plateTex, mediaSampler, uv * media.plateUv.xy + media.plateUv.zw).rgb;

    var color = BASE;
    color = mix(color, prev, clamp(media.prevPlateOpacity, 0.0, 1.0));
    color = mix(color, plate, clamp(media.plateOpacity, 0.0, 1.0));

    color = blendLayer(color, media.tintA.rgb, media.tintA.a * tintReach(uv, media.tintAShape), media.blendMode);
    color = blendLayer(color, media.tintB.rgb, media.tintB.a * tintReach(uv, media.tintBShape), media.blendMode);
    color = blendLayer(color, media.grade.rgb, media.grade.a, media.blendMode);

    // Histogram-driven vignette: transparent to 30 %, scrim at the corners.
    let vignette = media.scrimOpacity * clamp((cornerDistance(uv) - 0.3) / 0.7, 0.0, 1.0);
    color = mix(color, BASE, vignette);

    // Top/bottom shade that keeps the header and controls readable.
    let top = 0.35 * clamp(1.0 - uv.y / 0.25, 0.0, 1.0);
    let bottom = 0.45 * clamp((uv.y - 0.7) / 0.3, 0.0, 1.0);
    color = color * (1.0 - media.frameShade * max(top, bottom));

    return vec4<f32>(color, 1.0);
}

// --- video-down: instructor frame → 1/8-resolution target ----------------

@fragment
fn video_down_fs(in: MediaVarying) -> @location(0) vec4<f32> {
    let videoUv = in.uv * media.videoUv.xy + media.videoUv.zw;
    // Each target texel covers an 8×8 block of canvas pixels: a 4×4 grid of
    // bilinear taps box-filters that block before the blur.
    let footprint = vec2<f32>(abs(dpdx(videoUv.x)), abs(dpdy(videoUv.y)));
    var sum = vec3<f32>(0.0);
    for (var y: i32 = 0; y < 4; y = y + 1) {
        for (var x: i32 = 0; x < 4; x = x + 1) {
            let offset = (vec2<f32>(f32(x), f32(y)) - vec2<f32>(1.5)) * 0.25 * footprint;
            sum = sum + textureSampleBaseClampToEdge(videoTex, mediaSampler, videoUv + offset).rgb;
        }
    }
    let rgb = sum / 16.0;
    let gray = vec3<f32>(dot(rgb, LUMA));
    let graded = mix(gray, rgb, media.videoSaturation) * media.videoBrightness;
    return vec4<f32>(clamp(graded, vec3<f32>(0.0), vec3<f32>(1.0)), 1.0);
}

// --- video: blurred underlay over the backdrop --------------------------

@fragment
fn video_fs(in: MediaVarying) -> @location(0) vec4<f32> {
    let uv = in.uv;
    let dims = vec2<f32>(textureDimensions(videoSmallTex));
    // 3×3 binomial over the downsampled frame; spacing in small texels.
    let spacing = clamp(media.videoBlurPx / 8.0, 0.5, 2.0) / dims;
    var sum = vec3<f32>(0.0);
    for (var y: i32 = -1; y <= 1; y = y + 1) {
        for (var x: i32 = -1; x <= 1; x = x + 1) {
            let weight = f32((2 - abs(x)) * (2 - abs(y)));
            sum = sum + weight * textureSample(videoSmallTex, mediaSampler, uv + vec2<f32>(f32(x), f32(y)) * spacing).rgb;
        }
    }
    let video = sum / 16.0;

    // The DOM underlay was the video at `videoOpacity`, then a dark radial
    // (0.25 centre → 0.72 corners) over everything below it.
    let a1 = clamp(media.videoOpacity, 0.0, 1.0);
    let a2 = media.videoShade * mix(0.25, 0.72, clamp(cornerDistance(uv), 0.0, 1.0));
    let premultiplied = video * a1 * (1.0 - a2) + BASE * a2;
    let alpha = 1.0 - (1.0 - a1) * (1.0 - a2);
    return vec4<f32>(premultiplied, alpha);
}

// --- composite: scene target screen-blended over the backdrop -----------

@fragment
fn composite_fs(in: MediaVarying) -> @location(0) vec4<f32> {
    // Same size as the canvas, so a texel fetch: no filtering, no offset.
    let scene = textureLoad(sceneTex, vec2<i32>(floor(in.position.xy)), 0);
    return vec4<f32>(scene.rgb, 1.0);
}
