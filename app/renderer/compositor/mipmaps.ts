/**
 * Mip chain generation for plate textures. WebGPU has no `generateMipmap`, so
 * each level is a fullscreen-triangle draw that bilinearly samples the level
 * above (a 2×2 box for even sizes). Runs once per plate, never per frame.
 */

const MIP_WGSL = /* wgsl */ `
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var srcSampler: sampler;

struct MipVarying {
    @builtin(position) position: vec4<f32>,
    @location(0) uv: vec2<f32>,
}

@vertex
fn mip_vs(@builtin(vertex_index) vertexIndex: u32) -> MipVarying {
    let corners = array<vec2<f32>, 3>(
        vec2<f32>(-1.0, -1.0), vec2<f32>(3.0, -1.0), vec2<f32>(-1.0, 3.0)
    );
    let clip = corners[vertexIndex];
    var out: MipVarying;
    out.position = vec4<f32>(clip, 0.0, 1.0);
    out.uv = vec2<f32>(clip.x * 0.5 + 0.5, 0.5 - clip.y * 0.5);
    return out;
}

@fragment
fn mip_fs(in: MipVarying) -> @location(0) vec4<f32> {
    return textureSample(src, srcSampler, in.uv);
}
`;

/** Levels down to 1×1. */
export function mipLevelCount(width: number, height: number): number {
  return Math.floor(Math.log2(Math.max(1, width, height))) + 1;
}

interface MipPipeline {
  pipeline: GPURenderPipeline;
  sampler: GPUSampler;
}

const cache = new WeakMap<GPUDevice, Map<GPUTextureFormat, MipPipeline>>();

function mipPipeline(device: GPUDevice, format: GPUTextureFormat): MipPipeline {
  let byFormat = cache.get(device);
  if (!byFormat) {
    byFormat = new Map();
    cache.set(device, byFormat);
  }
  const cached = byFormat.get(format);
  if (cached) return cached;
  const shaderModule = device.createShaderModule({ label: 'Media mip generator', code: MIP_WGSL });
  const pipeline = device.createRenderPipeline({
    label: `Media mip generator (${format})`,
    layout: 'auto',
    vertex: { module: shaderModule, entryPoint: 'mip_vs' },
    fragment: { module: shaderModule, entryPoint: 'mip_fs', targets: [{ format }] },
    primitive: { topology: 'triangle-list' },
  });
  const sampler = device.createSampler({ label: 'Media mip sampler', minFilter: 'linear', magFilter: 'linear' });
  const entry = { pipeline, sampler };
  byFormat.set(format, entry);
  return entry;
}

/**
 * Fill levels 1.. of `texture` from level 0. The texture needs
 * `TEXTURE_BINDING | RENDER_ATTACHMENT` usage and a renderable, filterable format.
 */
export function generateMipmaps(device: GPUDevice, texture: GPUTexture): void {
  if (texture.mipLevelCount <= 1) return;
  const { pipeline, sampler } = mipPipeline(device, texture.format);
  const encoder = device.createCommandEncoder({ label: 'Media mip generation' });
  for (let level = 1; level < texture.mipLevelCount; level += 1) {
    const bindGroup = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: texture.createView({ baseMipLevel: level - 1, mipLevelCount: 1 }) },
        { binding: 1, resource: sampler },
      ],
    });
    const pass = encoder.beginRenderPass({
      label: `Media mip level ${level}`,
      colorAttachments: [{
        view: texture.createView({ baseMipLevel: level, mipLevelCount: 1 }),
        loadOp: 'clear',
        storeOp: 'store',
        clearValue: [0, 0, 0, 0],
      }],
    });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.draw(3);
    pass.end();
  }
  device.queue.submit([encoder.finish()]);
}
