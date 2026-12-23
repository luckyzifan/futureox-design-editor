import { readFileSync } from 'node:fs'
import { afterEach, expect, test, vi } from 'vitest'
import { blank, defaultTextStyle, node } from '../model'
import type { DesktopBridge, DesktopFont, DesktopFontData } from '../desktop'

const ABEEZEE_REGULAR_B64 = readFileSync(
  new URL('../../public/fonts/abeezee/ABeeZee-Regular.ttf', import.meta.url),
).toString('base64')

function sketchMissingFontDoc(id: string, sourceFontName: string) {
  const doc = blank(id)
  doc.schemaVersion = 18
  const text = node('text', 8, 8, 96, 64)
  text.id = 't'
  text.text = 'WIDEHEADLINE'
  text.fontSize = 24
  text.textStyle = {
    ...defaultTextStyle(),
    fontId: 'default',
    wrap: true,
    weight: 700,
    lineHeight: 1,
    lineBoxBaseline: 'sketch-fixed-advance',
  }
  text.fills = [{
    id: 'f0', kind: 'solid', color: '#111111', opacity: 1, visible: true,
    blend: 'normal', stops: [], angle: 0, fit: 'cover',
  }]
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
            sketchSourceFonts: JSON.stringify({ style: sourceFontName }),
          },
        },
      },
    },
  }
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  return doc
}

function fallbackBridge() {
  const fonts: DesktopFont[] = [
    { id: 'sys-sfns', family: 'System Font', style: 'Regular', postscript: '.SFNS-Regular', index: 0, sourceIndex: 0 },
    { id: 'sys-pf', family: 'PingFang SC', style: 'Regular', postscript: 'PingFangSC-Regular', index: 0, sourceIndex: 3 },
  ]
  const dataById: Record<string, DesktopFontData> = {
    'sys-sfns': { font: fonts[0], data: ABEEZEE_REGULAR_B64, index: 0, sourceIndex: 0, extracted: false },
    'sys-pf': { font: fonts[1], data: ABEEZEE_REGULAR_B64, index: 0, sourceIndex: 3, extracted: true },
  }
  const list = vi.fn(async () => ({ status: 'ok' as const, fonts, truncated: false, skippedCollections: 0 }))
  const read = vi.fn(async ({ id }: { id: string }) => {
    const hit = dataById[id]
    return hit ? { status: 'ok' as const, ...hit } : { status: 'error' as const, code: 'FONT_NOT_FOUND', message: 'missing' }
  })
  const bridge: NonNullable<DesktopBridge['fonts']> = { list, read }
  return { bridge, list, read }
}

const savedGlobals = new Map<string, PropertyDescriptor | undefined>()
function setTestGlobal(name: string, value: unknown) {
  if (!savedGlobals.has(name)) savedGlobals.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })
}
afterEach(() => {
  for (const [name, descriptor] of savedGlobals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor)
    else delete (globalThis as Record<string, unknown>)[name]
  }
  savedGlobals.clear()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.resetModules()
})

test('production host font source stays available to WASM lanes when native preparation is configured (#1263)', async () => {
  const { bridge, list } = fallbackBridge()
  const native = {
    open: vi.fn(async () => 'owned'),
    close: vi.fn(async () => {}),
    request: vi.fn(async (_session: string, request: { args: unknown[] }) => ({ id: 1, value: JSON.stringify(request.args[0]) })),
  }
  setTestGlobal('window', {
    coreDesktop: { version: 1, renderPolicy: { cpuOnly: true }, preparation: native, fonts: bridge },
  })
  const { wasmHostFontSource } = await import('./client')
  const source = wasmHostFontSource()
  expect(source).toBeTypeOf('function')
  const doc = sketchMissingFontDoc('prod-host-font-1263', 'YouSheBiaoTiHei')
  const bindingBefore = doc.nodes.t.bindings
  const payload = await source?.(JSON.stringify(doc))
  expect(typeof payload).toBe('string')
  const faces = JSON.parse(payload as string) as Array<{
    postscript?: string
    sketchSystemFallback?: boolean
  }>
  expect(faces.map(face => face.postscript)).toEqual(['.SFNS-Regular', 'PingFangSC-Regular'])
  expect(faces.every(face => face.sketchSystemFallback === true)).toBe(true)
  expect(list).toHaveBeenCalledTimes(1)
  // Runtime fallback never rewrites the authored source font identity.
  expect(doc.nodes.t.textStyle?.fontId).toBe('default')
  expect(doc.nodes.t.bindings).toBe(bindingBefore)
})

test('a native preparation failure retries on the WASM render worker with desktop host fallback faces (#1263)', async () => {
  const { bridge, list } = fallbackBridge()
  let failNative = true
  const native = {
    open: vi.fn(async () => 'owned'),
    close: vi.fn(async () => {}),
    request: vi.fn(async (_session: string, request: { args: unknown[] }) => {
      if (failNative) throw Error('Native preparation worker exited')
      return { id: 1, value: JSON.stringify(request.args[0]) }
    }),
  }
  class WorkerStub {
    static instances: WorkerStub[] = []
    messages: Array<Record<string, any>> = []
    onmessage?: (event: { data: any }) => void
    onerror?: ((event: { message?: string }) => void) | null
    onmessageerror?: () => void
    constructor() { WorkerStub.instances.push(this) }
    postMessage(message: Record<string, any>) { this.messages.push(message) }
    terminate() {}
  }
  setTestGlobal('window', {
    coreDesktop: { version: 1, renderPolicy: { cpuOnly: true }, preparation: native, fonts: bridge },
  })
  setTestGlobal('Worker', WorkerStub)
  const { KernelClient } = await import('./client')
  const client = new KernelClient()
  const doc = sketchMissingFontDoc('wasm-fallback-after-native-failure-1263', 'YouSheBiaoTiHei')
  const options = {
    pageId: doc.pages[0].id, width: 120, height: 80,
    view: { x: 0, y: 0, zoom: 1 }, grid: false, transparent: false,
  }
  try {
    await expect(client.render(doc, options, false, 'cpu')).rejects.toThrow('worker exited')
    failNative = false
    const retry = client.render(doc, options, false, 'cpu')
    let request: Record<string, any> | undefined
    await vi.waitFor(() => {
      request = WorkerStub.instances
        .flatMap(worker => worker.messages)
        .find(message => typeof message.id === 'number' && typeof message.document === 'string')
      expect(request).toBeTruthy()
    })
    expect(request?.localFonts).toBeTypeOf('string')
    const faces = JSON.parse(request?.localFonts as string) as Array<{
      postscript?: string
      sketchSystemFallback?: boolean
    }>
    expect(faces.map(face => face.postscript)).toEqual(['.SFNS-Regular', 'PingFangSC-Regular'])
    expect(faces.every(face => face.sketchSystemFallback === true)).toBe(true)
    expect(list).toHaveBeenCalled()
    expect(doc.nodes.t.textStyle?.fontId).toBe('default')
    const current = request
    const worker = current ? WorkerStub.instances.find(candidate => candidate.messages.includes(current)) : undefined
    worker?.onmessage?.({ data: { id: current?.id, backend: 'cpu', milliseconds: 0, stats: { nodes: 0 } } })
    await retry
  } finally {
    client.dispose()
  }
})

test('a healthy native preparation lane does not resolve desktop catalog faces in the renderer (#1263)', async () => {
  const { bridge, list } = fallbackBridge()
  const native = {
    open: vi.fn(async () => 'owned'),
    close: vi.fn(async () => {}),
    request: vi.fn(async (_session: string, request: { args: unknown[] }) => ({ id: 1, value: JSON.stringify(request.args[0]) })),
  }
  class WorkerStub {
    static instances: WorkerStub[] = []
    messages: Array<Record<string, any>> = []
    onmessage?: (event: { data: any }) => void
    onerror?: ((event: { message?: string }) => void) | null
    onmessageerror?: () => void
    constructor() { WorkerStub.instances.push(this) }
    postMessage(message: Record<string, any>) { this.messages.push(message) }
    terminate() {}
  }
  setTestGlobal('window', {
    coreDesktop: { version: 1, renderPolicy: { cpuOnly: true }, preparation: native, fonts: bridge },
  })
  setTestGlobal('Worker', WorkerStub)
  const { KernelClient } = await import('./client')
  const client = new KernelClient()
  const doc = sketchMissingFontDoc('native-host-font-stays-native-1263', 'YouSheBiaoTiHei')
  const options = {
    pageId: doc.pages[0].id, width: 120, height: 80,
    view: { x: 0, y: 0, zoom: 1 }, grid: false, transparent: false,
  }
  try {
    const rendering = client.render(doc, options, false, 'cpu')
    let request: Record<string, any> | undefined
    await vi.waitFor(() => {
      request = WorkerStub.instances
        .flatMap(worker => worker.messages)
        .find(message => typeof message.id === 'number' && typeof message.document === 'string')
      expect(request).toBeTruthy()
    })
    expect(request?.localFonts).toBeUndefined()
    expect(list).not.toHaveBeenCalled()
    const current = request
    const worker = current ? WorkerStub.instances.find(candidate => candidate.messages.includes(current)) : undefined
    worker?.onmessage?.({ data: { id: current?.id, backend: 'cpu', milliseconds: 0, stats: { nodes: 0 } } })
    await rendering
  } finally {
    client.dispose()
  }
})


test('production CPU tile pool workers receive desktop host fallback faces when native preparation is configured (#1263)', async () => {
  vi.stubEnv('VITE_DESIGN_CPU_TILE_POOL', '1')
  const { bridge, list } = fallbackBridge()
  const native = {
    open: vi.fn(async () => 'owned'),
    close: vi.fn(async () => {}),
    request: vi.fn(async (_session: string, request: { args: unknown[] }) => ({ id: 1, value: JSON.stringify(request.args[0]) })),
  }
  class PoolWorkerStub {
    static instances: PoolWorkerStub[] = []
    messages: Array<Record<string, any>> = []
    onmessage?: (event: { data: any }) => void
    onerror?: ((event: { message?: string }) => void) | null
    onmessageerror?: () => void
    constructor() { PoolWorkerStub.instances.push(this) }
    postMessage(message: Record<string, any>) {
      this.messages.push(message)
      const tile = message.options?.tileViewport?.[0]
      if (typeof message.id !== 'number' || !tile) return
      setTimeout(() => {
        const bytes = new Uint8Array(tile.width * tile.height * 4).fill(255)
        this.onmessage?.({
          data: {
            id: message.id,
            tile: { ...tile, backend: 'cpu', description: 'cpu tile', cpuDivisor: 1, reason: '', cached: false, milliseconds: 0 },
            buffer: bytes.buffer,
          },
        })
        this.onmessage?.({
          data: {
            id: message.id, backend: 'cpu', buffer: new ArrayBuffer(0), milliseconds: 0,
            renderMs: 0, drawCalls: 0, triangles: 0, compileMs: 0, previewTiles: 1, reason: 'cpu-tiles',
          },
        })
      }, 0)
    }
    terminate() {}
  }
  setTestGlobal('window', {
    coreDesktop: { version: 1, renderPolicy: { cpuOnly: true }, preparation: native, fonts: bridge },
  })
  setTestGlobal('Worker', PoolWorkerStub)
  setTestGlobal('navigator', { hardwareConcurrency: 4 })
  const { KernelClient } = await import('./client')
  const doc = sketchMissingFontDoc('cpu-pool-host-font-1263', 'YouSheBiaoTiHei')
  for (let i = 0; i < 512; i += 1) {
    const shape = node('rectangle', (i % 32) * 4, Math.floor(i / 32) * 4, 4, 4)
    doc.nodes[shape.id] = shape
    doc.pages[0].children.push(shape.id)
  }
  const tiles = [0, 1, 2, 3].map(index => ({
    key: `tile-${index}`, x: index * 20, y: 0, width: 20, height: 20, zoom: 1,
  }))
  const client = new KernelClient()
  try {
    await client.render(doc, {
      pageId: doc.pages[0].id, width: 80, height: 20,
      view: { x: 0, y: 0, zoom: 1 }, grid: false, transparent: false, tileViewport: tiles,
    }, false, 'cpu')
    const poolWorkers = PoolWorkerStub.instances.slice(1)
    expect(poolWorkers.length).toBeGreaterThanOrEqual(2)
    const documentMessages = poolWorkers.flatMap(worker =>
      worker.messages.filter(message => typeof message.document === 'string'))
    expect(documentMessages.length).toBeGreaterThan(0)
    for (const message of documentMessages) {
      expect(message.localFonts).toBeTypeOf('string')
      const faces = JSON.parse(message.localFonts as string) as Array<{
        postscript?: string
        sketchSystemFallback?: boolean
      }>
      expect(faces.map(face => face.postscript)).toEqual(['.SFNS-Regular', 'PingFangSC-Regular'])
      expect(faces.every(face => face.sketchSystemFallback === true)).toBe(true)
    }
    expect(list).toHaveBeenCalled()
    expect(doc.nodes.t.textStyle?.fontId).toBe('default')
  } finally {
    client.dispose()
  }
})
