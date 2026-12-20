import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'
import { VectorEngine } from '../generated/design-kernel/design_kernel'
import { blank, defaultTextStyle, node } from '../model'
import type { DesktopBridge, DesktopFont, DesktopFontData } from '../desktop'
import { PreparationChannel } from './preparation-channel'
import { RenderKernel } from './render-kernel'
import { createDesktopHostFontSource, extractSketchSourceFontNames } from './host-font-resolver'

const NOTO_BYTES = new Uint8Array(
  readFileSync(new URL('../../public/fonts/NotoSansSC.ttf', import.meta.url)),
)
const ABEEZEE_REGULAR_B64 = readFileSync(
  new URL('../../public/fonts/abeezee/ABeeZee-Regular.ttf', import.meta.url),
).toString('base64')
const ABEEZEE_ITALIC_B64 = readFileSync(
  new URL('../../public/fonts/abeezee/ABeeZee-Italic.ttf', import.meta.url),
).toString('base64')

function sketchHostFontDoc(id: string, sourceFontName: string) {
  const doc = blank()
  doc.id = id
  doc.schemaVersion = 18
  const text = node('text', 8, 8, 220, 64)
  text.id = 't'
  text.text = '87,859 Abg'
  text.fontSize = 36
  text.textStyle = { ...defaultTextStyle(), fontId: 'default' }
  text.fills = [{ id: 'f0', kind: 'solid', color: '#111111', opacity: 1, visible: true, blend: 'normal', stops: [], angle: 0, fit: 'cover' }]
  doc.designSystem = {
    collections: {},
    variables: {},
    activeModes: {},
    styles: {},
    libraries: {},
    sketchContainers: {
      nodeMetadata: {
        [text.id]: {
          bindings: {
            sketchSourceFonts: JSON.stringify({
              style: sourceFontName,
              runs: { '0': sourceFontName },
            }),
          },
        },
      },
    },
  }
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  return doc
}

const RENDER_OPTS = (pageId: string) =>
  JSON.stringify({
    pageId,
    width: 240,
    height: 80,
    view: { x: 0, y: 0, zoom: 1 },
    transparent: false,
    rasterProfile: 'analytic',
  })

test('preparation-free WASM RenderKernel installs host fonts for render_png/compile_gpu_packet and clears them on document switch', async () => {
  const docWithHost = sketchHostFontDoc('doc-abeezee', 'ABeeZee-Regular')
  const docPortable = sketchHostFontDoc('doc-portable', 'ABeeZee-Regular')
  const options = RENDER_OPTS(docWithHost.pages[0].id)

  const baselineEngine = new VectorEngine()
  const hostReferenceEngine = new VectorEngine()
  const wasmEngine = new VectorEngine()
  const hostCalls: string[] = []

  const abeezeePayload = JSON.stringify([
    {
      family: 'ABeeZee',
      postscript: 'ABeeZee-Regular',
      data: ABEEZEE_REGULAR_B64,
      index: 0,
    },
  ])

  const kernel = new RenderKernel(wasmEngine, 'canvas', undefined, async docJson => {
    const parsed = JSON.parse(docJson) as { id: string }
    hostCalls.push(parsed.id)
    return parsed.id === 'doc-abeezee' ? abeezeePayload : undefined
  })

  try {
    baselineEngine.load_font(NOTO_BYTES)
    baselineEngine.load_document(JSON.stringify(docWithHost))
    const notoPng = baselineEngine.render_png(options)

    hostReferenceEngine.load_font(NOTO_BYTES)
    hostReferenceEngine.load_document(JSON.stringify(docWithHost))
    expect(hostReferenceEngine.load_local_fonts(abeezeePayload)).toBe(1)
    const expectedHostPng = hostReferenceEngine.render_png(options)
    expect(expectedHostPng).not.toEqual(notoPng)

    await kernel.initialize(false, NOTO_BYTES)
    await kernel.load_document(JSON.stringify(docWithHost))
    const actualHostPng = await kernel.render_png(options)
    const hostPacket = await kernel.compile_gpu_packet(options)
    expect(actualHostPng).toEqual(expectedHostPng)
    expect(hostPacket.byteLength).toBeGreaterThan(0)

    // Loading a subsequent document owner without resolved host fonts must clear
    // the WASM local font table instead of leaking doc-abeezee's face.
    await kernel.load_document(JSON.stringify(docPortable))
    const afterSwitchPng = await kernel.render_png(RENDER_OPTS(docPortable.pages[0].id))
    expect(afterSwitchPng).toEqual(notoPng)
    expect(hostCalls).toEqual(['doc-abeezee', 'doc-portable'])
  } finally {
    baselineEngine.free()
    hostReferenceEngine.free()
    wasmEngine.free()
  }
})

test('stale async host font reply from an earlier document owner never overwrites a newer document', async () => {
  const installed: string[] = []
  let releaseFirst!: () => void
  const firstGate = new Promise<void>(resolve => {
    releaseFirst = resolve
  })
  const assets = {
    bind_frame_scene_scope() {},
    load_document() {},
    color_settings: () => 'null',
    load_local_fonts(value: string) {
      installed.push(value)
      return value === '[]' ? 0 : 1
    },
    free() {},
  }
  const kernel = new RenderKernel(assets as unknown as VectorEngine, 'canvas', undefined, async docJson => {
    const { id } = JSON.parse(docJson) as { id: string }
    if (id === 'slow-owner') {
      await firstGate
      return '[{"family":"StaleFace"}]'
    }
    return '[{"family":"CurrentFace"}]'
  })

  const firstLoad = kernel.load_document('{"id":"slow-owner"}')
  const secondLoad = kernel.load_document('{"id":"current-owner"}')
  await secondLoad
  releaseFirst()
  await firstLoad

  expect(installed).toEqual(['[{"family":"CurrentFace"}]'])
})

test('native host_fonts_v1 detaches a shared image decoder and resets local faces when a later request fails', async () => {
  const ports = new MessageChannel()
  const channel = new PreparationChannel(ports.port1, undefined, true)
  const canvasAssets = new VectorEngine()
  const interactionAssets = new VectorEngine()
  const canvas = new RenderKernel(canvasAssets, 'canvas', channel)
  const interaction = new RenderKernel(interactionAssets, 'interaction', channel)
  expect(interaction.shareImageDecoder(canvas)).toBe(true)

  const spyCalls: string[] = []
  const origLoadLocal = VectorEngine.prototype.load_local_fonts
  VectorEngine.prototype.load_local_fonts = function (value: string) {
    spyCalls.push(value)
    return origLoadLocal.call(this, value)
  }

  let callCount = 0
  ports.port2.onmessage = event => {
    const { id, method } = event.data as { id: number; method: string }
    if (method === 'host_fonts_v1') {
      callCount += 1
      if (callCount === 1) {
        const bytes = new TextEncoder().encode(
          JSON.stringify([{ family: 'ABeeZee', postscript: 'ABeeZee-Regular', data: ABEEZEE_REGULAR_B64, index: 0 }]),
        )
        ports.port2.postMessage({ id, value: bytes, settings: 'null' })
      } else {
        ports.port2.postMessage({ id, error: 'HOST_FONT_READ_FAILED' })
      }
      return
    }
    ports.port2.postMessage({ id, value: null, settings: 'null', stateReceipt: { protocol: 1, nonce: `n-${callCount}` } })
  }

  try {
    await canvas.load_document('{"id":"doc-1"}')
    await canvas.load_document('{"id":"doc-2"}')
    expect(spyCalls).toHaveLength(2)
    expect(JSON.parse(spyCalls[0])[0].postscript).toBe('ABeeZee-Regular')
    expect(spyCalls[1]).toBe('[]')
  } finally {
    VectorEngine.prototype.load_local_fonts = origLoadLocal
    channel.close()
    ports.port2.close()
    ;(canvas as unknown as { assets: VectorEngine }).assets.free()
    ;(interaction as unknown as { assets: VectorEngine }).assets.free()
  }
})

test('createDesktopHostFontSource matches Sketch source fonts from metadata, fontSources, and bindings', async () => {
  const doc = sketchHostFontDoc('desktop-bridge-doc', 'ABeeZee-Italic')
  const docWithBinding = JSON.parse(JSON.stringify(doc)) as typeof doc
  docWithBinding.nodes.t.bindings = {
    sketchSourceFonts: JSON.stringify({ style: 'Barlow-Medium' }),
  }
  docWithBinding.designSystem = {
    collections: {},
    variables: {},
    activeModes: {},
    styles: {},
    libraries: {},
    sketchContainers: {
      nodeMetadata: {
        m1: { bindings: { sketchSourceFonts: JSON.stringify({ style: 'ABeeZee Regular', fallbacks: ['MissingFont'] }) } },
      },
    },
    fontSources: {
      f1: { style: 'Helvetica', runs: { '0': 'ABeeZee-Italic' } },
    },
  }
  expect(extractSketchSourceFontNames(docWithBinding)).toEqual([
    'ABeeZee Regular',
    'ABeeZee-Italic',
    'Barlow-Medium',
    'Helvetica',
    'MissingFont',
  ])
  doc.designSystem = docWithBinding.designSystem

  const fonts: DesktopFont[] = [
    { id: 'f-reg', family: 'ABeeZee', style: 'Regular', postscript: 'ABeeZee-Regular', index: 2, sourceIndex: 2 },
    { id: 'f-ita', family: 'ABeeZee', style: 'Italic', postscript: 'ABeeZee-Italic', index: 0, sourceIndex: 0 },
  ]
  const dataById: Record<string, DesktopFontData> = {
    'f-reg': { font: fonts[0], data: ABEEZEE_REGULAR_B64, index: 0, sourceIndex: 2, extracted: true },
    'f-ita': { font: fonts[1], data: ABEEZEE_ITALIC_B64, index: 0, sourceIndex: 0, extracted: false },
  }
  const bridge: NonNullable<DesktopBridge['fonts']> = {
    async list() {
      return { status: 'ok', fonts, truncated: false, skippedCollections: 0 }
    },
    async read({ id }) {
      const hit = dataById[id]
      return hit ? { status: 'ok', ...hit } : { status: 'error', code: 'NOT_FOUND', message: 'missing' }
    },
  }

  const source = createDesktopHostFontSource(bridge)
  const payload = await source(JSON.stringify(doc))
  expect(typeof payload).toBe('string')
  const parsed = JSON.parse(payload as string) as Array<{ postscript: string; index: number }>
  expect(parsed.map(item => item.postscript)).toEqual(['ABeeZee-Regular', 'ABeeZee-Italic'])
  expect(parsed.every(item => item.index === 0)).toBe(true)

  const engine = new VectorEngine()
  try {
    engine.load_font(NOTO_BYTES)
    engine.load_document(JSON.stringify(doc))
    expect(engine.load_local_fonts(payload as string)).toBe(2)
  } finally {
    engine.free()
  }
})

test('WASM preparation channel forwards resolved localFonts on load_document and clears them on owner switch', async () => {
  const ports = new MessageChannel()
  const remote = new VectorEngine()
  remote.load_font(NOTO_BYTES)
  const docWithHost = sketchHostFontDoc('prep-abeezee', 'ABeeZee-Regular')
  const docPortable = sketchHostFontDoc('prep-portable', 'ABeeZee-Regular')
  const options = RENDER_OPTS(docWithHost.pages[0].id)
  const abeezeePayload = JSON.stringify([
    { family: 'ABeeZee', postscript: 'ABeeZee-Regular', data: ABEEZEE_REGULAR_B64, index: 0 },
  ])

  const seenArgs: number[] = []
  ports.port2.onmessage = event => {
    const { id, method, args } = event.data as { id: number; method: string; args: unknown[] }
    if (method === 'load_document') {
      seenArgs.push(args.length)
      remote.load_document(args[0] as string)
      remote.load_local_fonts(typeof args[1] === 'string' ? args[1] : '[]')
      ports.port2.postMessage({ id, settings: remote.color_settings(), stateReceipt: { protocol: 1, nonce: `r-${id}` } })
      return
    }
    if (method === 'render_png') {
      const png = remote.render_png(args[0] as string)
      ports.port2.postMessage({ id, value: png }, [png.buffer])
    }
  }

  const channel = new PreparationChannel(ports.port1, undefined, false)
  const decoder = new VectorEngine()
  const kernel = new RenderKernel(decoder, 'canvas', channel, async docJson => {
    const { id } = JSON.parse(docJson) as { id: string }
    return id === 'prep-abeezee' ? abeezeePayload : undefined
  })

  const notoRef = new VectorEngine()
  notoRef.load_font(NOTO_BYTES)
  notoRef.load_document(JSON.stringify(docPortable))
  const expectedNotoPng = notoRef.render_png(RENDER_OPTS(docPortable.pages[0].id))

  try {
    await kernel.load_document(JSON.stringify(docWithHost))
    const hostPng = await kernel.render_png(options)
    expect(hostPng).not.toEqual(expectedNotoPng)

    await kernel.load_document(JSON.stringify(docPortable))
    const portablePng = await kernel.render_png(RENDER_OPTS(docPortable.pages[0].id))
    expect(portablePng).toEqual(expectedNotoPng)
    expect(seenArgs).toEqual([2, 2])
  } finally {
    channel.close()
    ports.port2.close()
    decoder.free()
    remote.free()
    notoRef.free()
  }
})

test('createDesktopHostFontSource appends sketchSystemFallback faces for unresolved Sketch source fonts without replacing authored fontId', async () => {
  const doc = sketchHostFontDoc('unresolved-youshe', 'YouSheBiaoTiHei')
  doc.nodes.t.textStyle = { ...doc.nodes.t.textStyle!, weight: 700 }

  const fonts: DesktopFont[] = [
    {
      id: 'sys-sfns',
      family: 'System Font',
      style: 'Regular',
      postscript: '.SFNS-Regular',
      index: 0,
      sourceIndex: 0,
    },
    {
      id: 'sys-pf',
      family: 'PingFang SC',
      style: 'Regular',
      postscript: 'PingFangSC-Regular',
      index: 0,
      sourceIndex: 3,
    },
  ]
  const dataById: Record<string, DesktopFontData> = {
    'sys-sfns': {
      font: fonts[0],
      data: ABEEZEE_REGULAR_B64,
      index: 0,
      sourceIndex: 0,
      extracted: false,
    },
    'sys-pf': {
      font: fonts[1],
      data: ABEEZEE_ITALIC_B64,
      index: 0,
      sourceIndex: 3,
      extracted: true,
    },
  }
  const bridge: NonNullable<DesktopBridge['fonts']> = {
    async list() {
      return { status: 'ok', fonts, truncated: false, skippedCollections: 0 }
    },
    async read({ id }) {
      const hit = dataById[id]
      return hit
        ? { status: 'ok', ...hit }
        : { status: 'error', code: 'FONT_NOT_FOUND', message: 'missing' }
    },
  }

  const source = createDesktopHostFontSource(bridge)
  const payload = await source(JSON.stringify(doc))
  expect(typeof payload).toBe('string')
  const parsed = JSON.parse(payload as string) as Array<{
    family: string
    postscript?: string
    sketchSystemFallback?: boolean
  }>
  expect(parsed).toHaveLength(2)
  expect(parsed.map(p => p.postscript)).toEqual(['.SFNS-Regular', 'PingFangSC-Regular'])
  expect(parsed.every(p => p.sketchSystemFallback === true)).toBe(true)

  const portable = new VectorEngine()
  const wasmEngine = new VectorEngine()
  const kernel = new RenderKernel(wasmEngine, 'canvas', undefined, source)
  try {
    portable.load_font(NOTO_BYTES)
    portable.load_document(JSON.stringify(doc))
    const notoPng = portable.render_png(RENDER_OPTS(doc.pages[0].id))

    await kernel.initialize(false, NOTO_BYTES)
    await kernel.load_document(JSON.stringify(doc))
    const fallbackPng = await kernel.render_png(RENDER_OPTS(doc.pages[0].id))
    expect(fallbackPng).not.toEqual(notoPng)
    expect(doc.nodes.t.textStyle?.fontId).toBe('default')
  } finally {
    portable.free()
    wasmEngine.free()
  }
})

const MACOS_BACKEND_EXE = ['release', 'desktop-dev', 'debug']
  .map(profile =>
    fileURLToPath(
      new URL(`../../../../design-studio/target/${profile}/futureox-design-desktop-backend`, import.meta.url),
    ),
  )
  .find(candidate => existsSync(candidate))

test.skipIf(process.platform !== 'darwin' || !MACOS_BACKEND_EXE)(
  'real macOS design-desktop Sidecar fonts IPC resolves .SFNS-Regular + PingFangSC-Regular into WASM RenderKernel',
  async () => {
    const sidecarHref = new URL('../../../design-desktop/src/sidecar.mjs', import.meta.url).href
    const { Sidecar } = (await import(/* @vite-ignore */ sidecarHref)) as {
      Sidecar: new (
        exe: string,
        recoveryDir: string,
        opts?: { timeoutMs?: number },
      ) => {
        request(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>>
        stop(): Promise<boolean>
      }
    }
    const recoveryDir = mkdtempSync(join(tmpdir(), 'futureox-fonts-ipc-1263-'))
    const sidecar = new Sidecar(MACOS_BACKEND_EXE!, recoveryDir, { timeoutMs: 90_000 })
    const bridge: NonNullable<DesktopBridge['fonts']> = {
      async list() {
        let res = await sidecar.request('fonts.list')
        // A cold scan is chunked; keep requesting pages until complete.
        for (let pages = 0; res.complete === false && pages < 64; pages++) {
          res = await sidecar.request('fonts.list')
        }
        return {
          status: 'ok',
          fonts: res.fonts as DesktopFont[],
          truncated: Boolean(res.truncated),
          skippedCollections: Number(res.skippedCollections ?? 0),
        }
      },
      async read({ id }) {
        const res = await sidecar.request('fonts.read', { id })
        return {
          status: 'ok',
          font: res.font as DesktopFont,
          data: res.data as string,
          index: Number(res.index),
          sourceIndex: Number(res.sourceIndex),
          extracted: Boolean(res.extracted),
        }
      },
    }

    const doc = sketchHostFontDoc('real-macos-1263', 'YouSheBiaoTiHei')
    doc.nodes.t.text = '87,859 系统名称'
    doc.nodes.t.width = 300
    doc.nodes.t.fontSize = 40
    doc.nodes.t.textStyle = { ...doc.nodes.t.textStyle!, weight: 700, lineHeight: 1.288 }

    const portable = new VectorEngine()
    const wasmEngine = new VectorEngine()
    const source = createDesktopHostFontSource(bridge)
    const kernel = new RenderKernel(wasmEngine, 'canvas', undefined, source)

    try {
      const payload = await source(JSON.stringify(doc))
      expect(typeof payload).toBe('string')
      const faces = JSON.parse(payload as string) as Array<{
        family: string
        postscript?: string
        sketchSystemFallback?: boolean
        index?: number
      }>
      expect(faces.map(f => f.postscript)).toEqual(['.SFNS-Regular', 'PingFangSC-Regular'])
      expect(faces.every(f => f.sketchSystemFallback === true && f.index === 0)).toBe(true)

      const renderOpts = JSON.stringify({
        pageId: doc.pages[0].id,
        width: 320,
        height: 80,
        view: { x: 0, y: 0, zoom: 1 },
        transparent: false,
        rasterProfile: 'analytic',
      })

      portable.load_font(NOTO_BYTES)
      portable.load_document(JSON.stringify(doc))
      const notoPng = portable.render_png(renderOpts)

      await kernel.initialize(false, NOTO_BYTES)
      await kernel.load_document(JSON.stringify(doc))
      const hostPng = await kernel.render_png(renderOpts)
      const gpuPacket = await kernel.compile_gpu_packet(renderOpts)

      expect(hostPng).not.toEqual(notoPng)
      expect(gpuPacket.byteLength).toBeGreaterThan(0)
      expect(doc.nodes.t.textStyle?.fontId).toBe('default')
    } finally {
      portable.free()
      wasmEngine.free()
      await sidecar.stop()
      rmSync(recoveryDir, { recursive: true, force: true })
    }
  },
  120_000,
)

test('createDesktopHostFontSource resolves Windows and Linux sketchSystemFallback tiers and keeps macOS precedence (#1263)', async () => {
  const doc = sketchHostFontDoc('cross-platform-fallback-1263', 'YouSheBiaoTiHei')

  const makeBridge = (fonts: DesktopFont[]): NonNullable<DesktopBridge['fonts']> => ({
    async list() {
      return { status: 'ok', fonts, truncated: false, skippedCollections: 0 }
    },
    async read({ id }) {
      const font = fonts.find((entry) => entry.id === id)
      return font
        ? {
            status: 'ok',
            font,
            data: ABEEZEE_REGULAR_B64,
            index: font.index,
            sourceIndex: font.sourceIndex ?? 0,
            extracted: false,
          }
        : { status: 'error', code: 'FONT_NOT_FOUND', message: 'missing' }
    },
  })

  // Windows catalog: Segoe UI + Microsoft YaHei UI
  const winFonts: DesktopFont[] = [
    { id: 'win-yahei-bold', family: 'Microsoft YaHei UI', style: 'Bold', postscript: 'MicrosoftYaHeiUI-Bold', index: 0, sourceIndex: 0 },
    { id: 'win-yahei', family: 'Microsoft YaHei UI', style: 'Regular', postscript: 'MicrosoftYaHeiUI', index: 0, sourceIndex: 0 },
    { id: 'win-arial', family: 'Arial', style: 'Regular', postscript: 'ArialMT', index: 0, sourceIndex: 0 },
    { id: 'win-segoe', family: 'Segoe UI', style: 'Regular', postscript: 'SegoeUI', index: 0, sourceIndex: 0 },
  ]
  const winPayload = JSON.parse((await createDesktopHostFontSource(makeBridge(winFonts))(JSON.stringify(doc))) as string) as Array<{
    postscript?: string
    sketchSystemFallback?: boolean
  }>
  expect(winPayload.map((item) => item.postscript)).toEqual(['SegoeUI', 'MicrosoftYaHeiUI'])
  expect(winPayload.every((item) => item.sketchSystemFallback === true)).toBe(true)

  // Linux catalog: DejaVu Sans + Noto Sans CJK SC
  const linuxFonts: DesktopFont[] = [
    { id: 'lin-wqy', family: 'WenQuanYi Micro Hei', style: 'Regular', postscript: 'WenQuanYiMicroHei', index: 0, sourceIndex: 0 },
    { id: 'lin-dejavu', family: 'DejaVu Sans', style: 'Regular', postscript: 'DejaVuSans', index: 0, sourceIndex: 0 },
    { id: 'lin-notocjk', family: 'Noto Sans CJK SC', style: 'Regular', postscript: 'NotoSansCJKsc-Regular', index: 0, sourceIndex: 0 },
  ]
  const linuxPayload = JSON.parse((await createDesktopHostFontSource(makeBridge(linuxFonts))(JSON.stringify(doc))) as string) as Array<{
    postscript?: string
    sketchSystemFallback?: boolean
  }>
  expect(linuxPayload.map((item) => item.postscript)).toEqual(['DejaVuSans', 'NotoSansCJKsc-Regular'])
  expect(linuxPayload.every((item) => item.sketchSystemFallback === true)).toBe(true)

  // Mixed catalog: macOS .SFNS-Regular + PingFangSC-Regular keep highest precedence
  const macMixedFonts: DesktopFont[] = [
    ...winFonts,
    ...linuxFonts,
    { id: 'mac-pf', family: 'PingFang SC', style: 'Regular', postscript: 'PingFangSC-Regular', index: 0, sourceIndex: 0 },
    { id: 'mac-sfns', family: 'System Font', style: 'Regular', postscript: '.SFNS-Regular', index: 0, sourceIndex: 0 },
  ]
  const macPayload = JSON.parse((await createDesktopHostFontSource(makeBridge(macMixedFonts))(JSON.stringify(doc))) as string) as Array<{
    postscript?: string
    sketchSystemFallback?: boolean
  }>
  expect(macPayload.map((item) => item.postscript)).toEqual(['.SFNS-Regular', 'PingFangSC-Regular'])
})

test('createDesktopHostFontSource matches versioned and multi-weight Sketch families without cross-matching italic onto upright (#1263)', async () => {
  const doc = sketchHostFontDoc('multiweight-1263', 'AlibabaPuHuiTi-2-65-Medium')
  delete doc.designSystem
  doc.nodes.t.bindings = {
    sketchSourceFonts: JSON.stringify({
      style: 'AlibabaPuHuiTi-2-65-Medium',
      runs: { '0': 'Barlow-Bold', '1': 'DINPro-Italic' },
    }),
  }

  const fonts: DesktopFont[] = [
    { id: 'ali-reg', family: 'Alibaba PuHuiTi', style: 'Regular', postscript: 'AlibabaPuHuiTi-Regular', index: 0, sourceIndex: 0 },
    { id: 'ali-med', family: 'Alibaba PuHuiTi', style: '65 Medium', postscript: 'AlibabaPuHuiTi-Medium', index: 0, sourceIndex: 0 },
    { id: 'barlow-reg', family: 'Barlow', style: 'Regular', postscript: 'BarlowRegular', index: 0, sourceIndex: 0 },
    { id: 'barlow-bold', family: 'Barlow', style: 'Bold', postscript: 'BarlowBoldAlt', index: 0, sourceIndex: 0 },
    { id: 'din-reg', family: 'DIN Pro', style: 'Regular', postscript: 'DINPro-Regular', index: 0, sourceIndex: 0 },
    { id: 'sys-segoe', family: 'Segoe UI', style: 'Regular', postscript: 'SegoeUI', index: 0, sourceIndex: 0 },
  ]
  const bridge: NonNullable<DesktopBridge['fonts']> = {
    async list() {
      return { status: 'ok', fonts, truncated: false, skippedCollections: 0 }
    },
    async read({ id }) {
      const font = fonts.find((entry) => entry.id === id)
      return font
        ? {
            status: 'ok',
            font,
            data: ABEEZEE_REGULAR_B64,
            index: 0,
            sourceIndex: 0,
            extracted: false,
          }
        : { status: 'error', code: 'FONT_NOT_FOUND', message: 'missing' }
    },
  }

  const payload = JSON.parse((await createDesktopHostFontSource(bridge)(JSON.stringify(doc))) as string) as Array<{
    postscript?: string
    sketchSystemFallback?: boolean
  }>
  // AlibabaPuHuiTi-2-65-Medium -> AlibabaPuHuiTi-Medium; Barlow-Bold -> BarlowBoldAlt;
  // DINPro-Italic stays unresolved (never binds upright DINPro-Regular), so SegoeUI fallback appends.
  expect(payload.map((item) => [item.postscript, Boolean(item.sketchSystemFallback)])).toEqual([
    ['AlibabaPuHuiTi-Medium', false],
    ['BarlowBoldAlt', false],
    ['SegoeUI', true],
  ])
})




