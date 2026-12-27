import type { ImageAdjust } from '../../model'

const SRGB_GAMMA = 2.2
const ANCHOR = 0.75
const M_BASE = 1 / (1 - ANCHOR) - 1

export const IMAGE_ADJUST_UNIFORM_BYTES = 64

/** Pack ImageAdjust parameters into four vec4<f32> uniforms matching
 * `createAdjustPlan` in `image-adjust.ts` verbatim. */
export function packImageAdjustUniforms(adjust: ImageAdjust, linear: boolean): Float32Array<ArrayBuffer> {
  const rawThreshold = adjust.highlightShadowThreshold ?? 0.5
  const threshold = Number.isFinite(rawThreshold) ? Math.max(0, Math.min(1, rawThreshold)) : 0.5
  const midpoint = threshold * 100
  const edge0 = midpoint - 30
  const edgeSpan = midpoint + 30 - edge0
  const contrast = adjust.contrast
  const out = new Float32Array(16)
  out[0] = Math.pow(threshold, SRGB_GAMMA)
  out[1] = midpoint
  out[2] = edge0
  out[3] = edgeSpan
  out[4] = contrast < 0 ? 1 : 0
  out[5] = contrast < 0 ? contrast + 1 : contrast
  out[6] = 30 * adjust.tint
  out[7] = 30 * adjust.temperature
  out[8] = adjust.exposure
  out[9] = adjust.highlights
  out[10] = adjust.shadows
  out[11] = Math.max(-1, Math.min(1, adjust.color))
  out[12] = M_BASE
  out[13] = linear ? 1 : 0
  return out
}

/** Interactive GPU image-adjustment compute shader matching `image-adjust.ts`.
 * Strict host opt-in (`VITE_DESIGN_GPU_IMAGE_ADJUST=1`) for interactive canvas
 * display; exact export/PNG/readback/HDR paths stay on the CPU f64 reference. */
export function imageAdjustWgsl(format: 'rgba8unorm' | 'rgba32float'): string {
  const srgb = format === 'rgba8unorm'
  return /* wgsl */ `
struct ImageAdjustParams {
  tone: vec4<f32>,    // thresholdPow, midpoint, edge0, edgeSpan
  lab: vec4<f32>,     // contrastNegative, amount, tintOffset, temperatureOffset
  color: vec4<f32>,   // exposure, highlights, shadows, saturation
  options: vec4<f32>, // mBase, linear (0 = gamma-encoded P3 float, 1 = linear), 0, 0
}
@group(0) @binding(0) var<uniform> params: ImageAdjustParams;
@group(0) @binding(1) var sourceTex: texture_2d<f32>;
@group(0) @binding(2) var outputTex: texture_storage_2d<${format}, write>;

const LUMA: vec3<f32> = vec3<f32>(0.2126, 0.7152, 0.0722);
const SRGB_GAMMA: f32 = 2.2;
const SRGB_INV_GAMMA: f32 = 0.45454545454545453;
const CUBE_ROOT_EXP: f32 = 0.3333333333333333;
const ANCHOR: f32 = 0.75;

fn signedPow(v: vec3<f32>, exponent: f32) -> vec3<f32> {
  return sign(v) * pow(abs(v), vec3<f32>(exponent));
}

fn applyAdjustCore(c: vec3<f32>, extended: bool) -> vec3<f32> {
  // highlightShadowDelta: soft highlight/shadow exposure delta.
  let luma = dot(c, LUMA);
  let h = luma - params.tone.x;
  let deltaScale = select(-params.color.z * 0.999, params.color.y, h > 0.0);
  let delta = ((0.75 * h) / sqrt(1.0 + 4.0 * h * h)) * deltaScale;

  // labAdjust: temperature/tint/contrast in CIE Lab (D65).
  let x0 = (0.4124564 * c.x + 0.3575761 * c.y + 0.1804375 * c.z) / 0.95047;
  let x1 = 0.2126729 * c.x + 0.7151522 * c.y + 0.072175 * c.z;
  let x2 = (0.0193339 * c.x + 0.119192 * c.y + 0.9503041 * c.z) / 1.08883;
  let f = signedPow(vec3<f32>(x0, x1, x2), CUBE_ROOT_EXP);
  let f0 = f.x;
  let f1 = f.y;
  let f2 = f.z;
  var lab0 = 116.0 * f1 - 16.0;
  let lab1 = 500.0 * (f0 - f1) + params.lab.z;
  let lab2 = 200.0 * (f1 - f2) + params.lab.w;
  let darkTarget = (lab0 - params.tone.y) * 0.2 + 50.0;
  let t = clamp((lab0 - params.tone.z) / params.tone.w, 0.0, 1.0);
  let smoothTarget = t * t * t * (t * (t * 6.0 - 15.0) + 10.0) * 100.0;
  let brightTarget = select(smoothTarget, lab0, lab0 > 100.0);
  let amount = params.lab.y;
  lab0 = select(
    lab0 + (brightTarget - lab0) * amount,
    darkTarget + (lab0 - darkTarget) * amount,
    params.lab.x > 0.5,
  );
  let rf1 = (lab0 + 16.0) / 116.0;
  let rf0 = lab1 / 500.0 + rf1;
  let rf2 = rf1 - lab2 / 200.0;
  let rx0 = rf0 * rf0 * rf0 * 0.95047;
  let rx1 = rf1 * rf1 * rf1;
  let rx2 = rf2 * rf2 * rf2 * 1.08883;
  var rgb = vec3<f32>(
    3.2404542 * rx0 - 1.5371385 * rx1 - 0.4985314 * rx2,
    -0.969266 * rx0 + 1.8760108 * rx1 + 0.041556 * rx2,
    0.0556434 * rx0 - 0.2040259 * rx1 + 1.0572252 * rx2,
  );
  if (!extended) {
    rgb = clamp(rgb, vec3<f32>(0.0), vec3<f32>(1.0));
  }

  // exposureAdjust: Reinhard-like around 10^(2j)-1.
  let j = params.color.x + delta;
  let k = pow(10.0, 2.0 * j) - 1.0;
  let kp1 = k + 1.0;
  if (extended) {
    rgb = rgb * kp1;
  } else {
    var n = dot(rgb, LUMA);
    let negative = min(0.0, j);
    let m = params.options.x * (1.0 + (n * n * negative) / (0.2 - negative));
    rgb = rgb + (vec3<f32>(n) - rgb) * ANCHOR;
    if (j < 0.0) {
      let scale = 1.0 + j / 16.0;
      rgb = rgb * scale;
      n = n * scale;
    }
    rgb = (rgb * kp1) / (rgb * k + vec3<f32>(1.0));
    n = (n * kp1) / (n * k + 1.0);
    rgb = clamp(rgb + (rgb - vec3<f32>(n)) * m, vec3<f32>(0.0), vec3<f32>(1.0));
  }

  // saturationAdjust: globalColor.
  let p = params.color.w;
  let n2 = dot(rgb, LUMA);
  if (p <= 0.0) {
    rgb = rgb - (vec3<f32>(n2) - rgb) * p;
  } else {
    var k2 = min(1.0 + p, 2.0);
    if (!extended) {
      let q = n2 / (n2 - min(min(rgb.x, rgb.y), rgb.z) + 1e-6);
      let rr = (1.0 - n2) / (max(max(rgb.x, rgb.y), rgb.z) - n2 + 1e-6);
      k2 = min(1.0 + (min(q, rr) - 1.0) * p, 2.0);
    }
    let f = 1.0 - k2;
    rgb = rgb + (vec3<f32>(n2) - rgb) * f;
  }
  if (!extended) {
    rgb = clamp(rgb, vec3<f32>(0.0), vec3<f32>(1.0));
  }
  return rgb;
}

@compute @workgroup_size(16, 16)
fn imageAdjust(@builtin(global_invocation_id) id: vec3<u32>) {
  let size = textureDimensions(sourceTex);
  if (id.x >= size.x || id.y >= size.y) { return; }
  let coord = vec2<i32>(id.xy);
  let src = textureLoad(sourceTex, coord, 0);
  let alpha = src.a;
  if (!(alpha > 0.0)) {
    textureStore(outputTex, coord, vec4<f32>(0.0));
    return;
  }
  let straight = src.rgb / alpha;
  let linearIn = ${srgb ? 'signedPow(straight, SRGB_GAMMA)' : 'select(signedPow(straight, SRGB_GAMMA), straight, params.options.y > 0.5)'};
  let extended = any(straight < vec3<f32>(0.0)) || any(straight > vec3<f32>(1.0));
  let linearOut = applyAdjustCore(linearIn, extended);
  ${srgb
    ? 'let encoded = signedPow(linearOut, SRGB_INV_GAMMA);\n  let premul = round(clamp(encoded * alpha, vec3<f32>(0.0), vec3<f32>(1.0)) * 255.0) / 255.0;\n  textureStore(outputTex, coord, vec4<f32>(premul, alpha));'
    : 'let storageOut = select(signedPow(linearOut, SRGB_INV_GAMMA), linearOut, params.options.y > 0.5);\n  textureStore(outputTex, coord, vec4<f32>(storageOut * alpha, alpha));'}
}
`
}

export type ImageAdjustGpuPipeline = {
  readonly format: 'rgba8unorm' | 'rgba32float'
  readonly layout: GPUBindGroupLayout
  readonly pipeline: GPUComputePipeline
}

export async function createImageAdjustPipeline(
  device: GPUDevice,
  format: 'rgba8unorm' | 'rgba32float',
): Promise<ImageAdjustGpuPipeline> {
  device.pushErrorScope('validation')
  let layout: GPUBindGroupLayout
  let pending: Promise<GPUComputePipeline>
  let validation: Promise<GPUError | null>
  try {
    layout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform', minBindingSize: IMAGE_ADJUST_UNIFORM_BYTES } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'unfilterable-float' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, storageTexture: { access: 'write-only', format } },
      ],
    })
    const module = device.createShaderModule({
      code: imageAdjustWgsl(format),
      label: `Interactive GPU image adjust (${format})`,
    })
    pending = device.createComputePipelineAsync({
      layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      compute: { module, entryPoint: 'imageAdjust' },
    })
  } finally {
    validation = device.popErrorScope()
  }
  const [pipeline, error] = await Promise.all([pending, validation])
  if (error) throw Error(`GPU image adjust pipeline unavailable (${format})`)
  return { format, layout, pipeline }
}
