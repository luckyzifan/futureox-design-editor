// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test } from 'vitest'
import { Editor } from '../engine'
import { blank, node, paint } from '../model'
import type { DesktopBridge } from '../desktop'
import { DesignMcpBridge, DesignToolGate } from './mcp-tool-bridge'
import { runDesignImageAi, runDesignImageAiMenu } from './image-ai-actions'
import { getAgentDock, resetAgentDockForTests, takePendingAgentSettings } from './design-agent-dock'

const editors: Editor[] = []

beforeEach(() => {
  Element.prototype.scrollTo = () => {}
})

afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  document.body.innerHTML = ''
})

/** Minimal PNG header: jsdom cannot decode images, but IHDR is all the importer reads. */
function pngHeaderUri(width: number, height: number) {
  const bytes = new Uint8Array(33)
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10], 0)
  bytes.set([0, 0, 0, 13], 8)
  bytes.set([73, 72, 68, 82], 12)
  new DataView(bytes.buffer).setUint32(16, width)
  new DataView(bytes.buffer).setUint32(20, height)
  bytes[24] = 8
  bytes[25] = 6
  return `data:image/png;base64,${Buffer.from(bytes).toString('base64')}`
}

function imageEditor() {
  const doc = blank('AI Image')
  const image = node('rectangle', 10, 10, 120, 90)
  image.name = 'Hero image'
  const uri = pngHeaderUri(32, 24)
  image.fills = [{ ...paint('#ffffff'), kind: 'image', image: uri, fit: 'stretch' }]
  doc.nodes[image.id] = image
  doc.pages[0].children = [image.id]
  const editor = new Editor(doc)
  editors.push(editor)
  return { editor, imageId: image.id, uri }
}

function mountCanvas() {
  const canvas = document.createElement('div')
  canvas.dataset.testid = 'canvas'
  canvas.getBoundingClientRect = () => ({
    width: 800, height: 600, top: 0, left: 0, right: 800, bottom: 600, x: 0, y: 0, toJSON: () => ({}),
  }) as DOMRect
  document.body.append(canvas)
}

function seedreamResult(uri = pngHeaderUri(32, 24)) {
  return {
    status: 'ok' as const,
    result: {
      width: 64, height: 64,
      layers: [{ name: '底图', zIndex: 0, x: 0, y: 0, width: 64, height: 64, imageWidth: 32, imageHeight: 24, uri }],
    },
  }
}

function desktopWith(run: (request: Record<string, unknown>) => Promise<unknown>): { desktop: DesktopBridge; calls: Record<string, unknown>[] } {
  const calls: Record<string, unknown>[] = []
  const desktop = {
    version: 1,
    designAi: {
      async status() { return { status: 'ok' as const, configured: true, busy: false } },
      async configure() { return { status: 'ok' as const, configured: true, busy: false } },
      async run(request: Record<string, unknown>) { calls.push(request); return run(request) },
      async cancel() { return { status: 'ok' as const } },
    },
  } as unknown as DesktopBridge
  return { desktop, calls }
}

test('design_image_generate fills every host field, normalises defaults, and imports layers without leaking Base64', async () => {
  mountCanvas()
  const { editor } = imageEditor()
  const { desktop, calls } = desktopWith(async () => seedreamResult())
  const bridge = new DesignMcpBridge(editor, desktop)
  const gate = new DesignToolGate()
  gate.unlockGroup('image')

  const result = await bridge.executeTool('design_image_generate', { prompt: '秋日咖啡海报', size: '1.5K', model: 'flash' }, gate)
  expect(result.ok).toBe(true)
  expect(result.mutated).toBe(true)
  expect(calls).toHaveLength(1)
  const request = calls[0]
  expect(String(request.requestId)).toMatch(/^[a-zA-Z0-9-]{1,80}$/)
  expect(request.mode).toBe('generate')
  expect(request.model).toBe('flash')
  expect(request.size).toBe('1.5K')
  expect(request.prompt).toBe('秋日咖啡海报')
  expect(request.image).toBeUndefined()

  const data = result.data as { frameId: string; count: number; layers: Array<{ name: string }> }
  expect(data.count).toBe(1)
  const frame = editor.state.doc.nodes[data.frameId]
  expect(frame?.kind).toBe('frame')
  expect(frame?.children).toHaveLength(1)
  const imported = editor.state.doc.nodes[frame!.children[0]]
  expect((imported.fills[0] as { kind: string; image?: string }).kind).toBe('image')
  expect((imported.fills[0] as { image?: string }).image).toMatch(/^data:image\/png;base64,/)
  expect(result.affectedNodeIds).toEqual([data.frameId])
  expect(result.output).not.toContain('base64')
  expect(result.output).toContain(data.frameId)

  // Defaults stay schema-aligned for a second call: pro model, 2K size.
  const second = await bridge.executeTool('design_image_generate', { prompt: '第二个画面' }, gate)
  expect(second.ok).toBe(true)
  expect(calls[1].size).toBe('2K')
  expect(calls[1].model).toBe('pro')

  // The whole import is one undoable canvas transaction.
  editor.undo()
  editor.undo()
  expect(editor.state.doc.nodes[data.frameId]).toBeUndefined()
})

test('design_image_decompose requires a selected image layer and reuses the embedded source', async () => {
  mountCanvas()
  const { editor, imageId, uri } = imageEditor()
  const { desktop, calls } = desktopWith(async () => seedreamResult())
  const bridge = new DesignMcpBridge(editor, desktop)
  const gate = new DesignToolGate()
  gate.unlockGroup('image')

  // Fail closed with an explicit structured error before touching the host.
  const missing = await bridge.executeTool('design_image_decompose', { prompt: '' }, gate)
  expect(missing.ok).toBe(false)
  expect(missing.error).toContain('选中')
  expect(JSON.parse(missing.output).code).toBe('DESIGN_AI_INVALID')
  expect(calls).toHaveLength(0)

  editor.select([imageId])
  const result = await bridge.executeTool('design_image_decompose', {}, gate)
  expect(result.ok).toBe(true)
  expect(calls).toHaveLength(1)
  expect(calls[0].mode).toBe('decompose')
  expect(calls[0].image).toBe(uri)
  expect(calls[0].size).toBe('2K')
  expect(calls[0].model).toBe('pro')
})

test('invalid size, model, or empty prompt returns a structured error before any host call', async () => {
  mountCanvas()
  const { editor } = imageEditor()
  const { desktop, calls } = desktopWith(async () => seedreamResult())
  const bridge = new DesignMcpBridge(editor, desktop)
  const gate = new DesignToolGate()
  gate.unlockGroup('image')

  const pixelSize = await bridge.executeTool('design_image_generate', { prompt: '海报', size: '1024x1024' }, gate)
  expect(pixelSize.ok).toBe(false)
  expect(pixelSize.error).toContain('1K')
  expect(JSON.parse(pixelSize.output).code).toBe('DESIGN_AI_INVALID')

  const badModel = await bridge.executeTool('design_image_generate', { prompt: '海报', model: 'turbo' }, gate)
  expect(badModel.ok).toBe(false)
  expect(JSON.parse(badModel.output).code).toBe('DESIGN_AI_INVALID')

  const emptyPrompt = await bridge.executeTool('design_image_generate', { prompt: '  ' }, gate)
  expect(emptyPrompt.ok).toBe(false)
  expect(calls).toHaveLength(0)
})

test('image tool schemas advertise the host enum instead of pixel dimensions', () => {
  const { editor } = imageEditor()
  const { desktop } = desktopWith(async () => seedreamResult())
  const bridge = new DesignMcpBridge(editor, desktop)
  const tools = bridge.allTools()
  const generate = tools.find(tool => tool.name === 'design_image_generate')!
  const schema = generate.inputSchema as { properties: Record<string, { enum?: string[]; description?: string }>; required?: string[] }
  expect(schema.properties.size.enum).toEqual(['1K', '1.5K', '2K'])
  expect(schema.properties.size.description).toContain('1K')
  expect(schema.properties.model.enum).toEqual(['pro', 'flash'])
  expect(schema.required).toEqual(['prompt'])
  expect(tools.find(tool => tool.name === 'design_image_decompose')).toBeTruthy()
})

test('host failures surface explicitly and leave the canvas untouched', async () => {
  mountCanvas()
  const { editor } = imageEditor()
  const { desktop, calls } = desktopWith(async () => ({
    status: 'error' as const, code: 'DESIGN_AI_PROVIDER', message: 'API Key 无效或尚未开通该模型。',
  }))
  const bridge = new DesignMcpBridge(editor, desktop)
  const before = Object.keys(editor.state.doc.nodes).length
  const gate = new DesignToolGate()
  gate.unlockGroup('image')
  const result = await bridge.executeTool('design_image_generate', { prompt: '海报' }, gate)
  expect(result.ok).toBe(false)
  expect(result.error).toBe('API Key 无效或尚未开通该模型。')
  expect(JSON.parse(result.output).code).toBe('DESIGN_AI_PROVIDER')
  expect(result.mutated).toBeUndefined()
  expect(Object.keys(editor.state.doc.nodes)).toHaveLength(before)
  expect(calls).toHaveLength(1)
})
test('selection image actions fail closed before any request when unconfigured or empty', async () => {
  mountCanvas()
  const { editor, imageId } = imageEditor()
  let runCalls = 0
  const channel = {
    async status() { return { status: 'ok' as const, configured: false, busy: false } },
    async configure() { return { status: 'ok' as const, configured: false, busy: false } },
    async run() { runCalls += 1; return { status: 'cancelled' as const } },
    async cancel() { return { status: 'ok' as const } },
  }
  const noSelection = await runDesignImageAi(editor, 'remove-background', channel).catch(error => error)
  expect(String(noSelection)).toContain('选中')
  editor.select([imageId])
  const unconfigured = await runDesignImageAi(editor, 'boost-resolution', channel).catch(error => error)
  expect(String(unconfigured)).toContain('尚未连接')
  expect(runCalls).toBe(0)
})

test('the make-image menu action opens the generator panel instead of calling the host', async () => {
  const { editor } = imageEditor()
  const { desktop, calls } = desktopWith(async () => seedreamResult())
  try {
    expect(await runDesignImageAiMenu(editor, 'make-image', desktop.designAi)).toEqual({ opened: true })
    expect(calls).toHaveLength(0)
    expect(getAgentDock().open).toBe(true)
    expect(takePendingAgentSettings()).toBe('image')
    // The panel consumes the request exactly once.
    expect(takePendingAgentSettings()).toBeNull()
  } finally {
    resetAgentDockForTests()
  }
})
