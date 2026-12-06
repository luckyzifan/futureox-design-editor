import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

export async function bakeWindowsCompositor(client, executable, output) {
  const require = createRequire(path.join(client, 'package.json'))
  const { createServer } = await import(pathToFileURL(require.resolve('vite')).href)
  const server = await createServer({
    configFile: false, root: client, appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true, watch: null, hmr: false },
  })
  try {
    const { compositorSource } = await server.ssrLoadModule('/src/kernel/gpu/compositor-source.ts')
    const { baseCompositorModes, SKETCH_LAYER_GAUSSIAN_MODE } = await server.ssrLoadModule('/src/kernel/gpu/compositor-modes.ts')
    const { canvasSpatialBlurWgsl } = await server.ssrLoadModule('/src/kernel/gpu/canvas-spatial-blur.ts')
    const { zoomFocusMaskWgsl } = await server.ssrLoadModule('/src/kernel/gpu/zoom-focus-mask.ts')
    const { areaShaderWgsl } = await server.ssrLoadModule('/src/kernel/gpu/area-shader.ts')
    const { addressedCode } = compositorSource({
      managed: true,
      displayMath: false,
      exactIdentities: process.env.VITE_DESIGN_EXACT_IDENTITIES === '1',
      gradientPhaseFields: process.env.VITE_DESIGN_GRADIENT_PHASE_FIELDS !== '0',
      backgroundEntry: process.env.VITE_DESIGN_MANAGED_MODE12_ENTRY ?? '1',
    })
    const source = addressedCode + canvasSpatialBlurWgsl + zoomFocusMaskWgsl
    const areaSource = areaShaderWgsl.replaceAll('\r\n', '\n')
    const modes = [...new Set([...baseCompositorModes, 0, 3, 5, 6, 7, 8, 9, 10, 11, 17, 18, 20,
      33, 34, 46, 60, 61, 62, 63, 64, 66, 67, SKETCH_LAYER_GAUSSIAN_MODE])]
    const entries = [
      'exactPresent', 'exactNormal', 'exactNormalCorner', 'exactCopyCorner', 'exactSolidPaintOver',
      'exactResolveStep', 'exactShadowOver', 'exactImageResolveStep', 'exactAlphaResolve', 'exactGradientPaintOver',
      'canvasMotionBlur', 'canvasZoomBlur', 'summarizeZoomMask', 'canvasZoomMaskComposite',
    ]
    const baked = spawnSync(executable, ['--bake-webgpu-compositor'], {
      input: JSON.stringify({ source, areaSource, modes, entries }), encoding: 'utf8', maxBuffer: 8 * 1024 * 1024,
    })
    if (baked.error) throw baked.error
    if (baked.status !== 0) throw Error(`Windows compositor shader build failed: ${baked.stderr.trim()}`)
    const shaders = JSON.parse(baked.stdout)
    const sourceSha256 = createHash('sha256').update(source).digest('hex')
    const areaSourceSha256 = createHash('sha256').update(areaSource).digest('hex')
    await writeFile(path.join(output, 'renderer/kernel/windows-compositor.json'), JSON.stringify({ sourceSha256, areaSourceSha256, shaders }))
    console.log(`Baked ${Object.keys(shaders).length} Windows WebGPU programs`)
  } finally {
    await server.close()
  }
}
