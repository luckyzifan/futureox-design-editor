import { expect, it } from 'vitest'
import { Editor } from '../engine'
import { blank } from '../model'
import { runUseFigmaCode } from '../plugins/use-figma'
import { attachDesktopAutomation, type DesktopAutomationRequest, type DesktopAutomationTransport } from './bridge'
import { createEditorDesignAutomation } from './index'
// @ts-expect-error The dependency-free stdio adapter is native JavaScript.
import { FigmaFacade, fileKeyForDocument, spokenNodeId } from '../../../design-mcp/src/figma-facade.mjs'
import type { AutomationRequest, AutomationResponse } from './types'

it('runs use_figma plugin code through the real editor and returns React context for that node', async () => {
  const editor = new Editor(blank('Local MCP'))
  const api = createEditorDesignAutomation(editor)
  const fileKey = fileKeyForDocument(editor.state.doc.id)
  const execute = (request: AutomationRequest): AutomationResponse | Promise<AutomationResponse> =>
    request.method === 'plugin.run' ? runUseFigmaCode(editor, request) : api.execute(request)
  const facade = new FigmaFacade({
    methods: api.methods(), pluginRun: true, assetBaseUrl: 'http://127.0.0.1:9', execute,
  })
  try {
    const placed = await facade.callTool('use_figma', {
      fileKey, description: 'Place a card',
      code: `
        const rect = figma.createRectangle()
        rect.name = 'MCP card'
        rect.resize(120, 40)
        rect.x = 100
        rect.y = 200
        figma.closePlugin('placed')
      `,
    })
    expect(placed.ok).toBe(true)
    const card = Object.values(editor.state.doc.nodes).find(node => node.name === 'MCP card')
    expect(card?.transform.slice(4)).toEqual([100, 200])
    const nodeId = spokenNodeId(card!.id, editor.state.doc.pages)
    const context = await facade.callTool('get_design_context', { fileKey, nodeId, excludeScreenshot: true, forceCode: true })
    expect(context.ok).toBe(true)
    expect(context.result.format).toBe('react-tailwind')
    expect(context.result.code).toContain('MCP card')
    expect(context.result.html).toBeUndefined()
    const revision = editor.state.version
    const blocked = await facade.callTool('use_figma', { fileKey, description: 'Unsupported', code: 'figma.loadAllPagesAsync()' })
    expect(blocked.ok).toBe(false)
    expect(blocked.error.code).toBe('unsupported_api')
    expect(editor.state.version).toBe(revision)
    const undone = api.execute({ method: 'history.undo', params: {}, documentId: editor.state.doc.id, session: editor.sessionGeneration, expectedRevision: revision })
    expect(undone.ok).toBe(true)
    expect(Object.values(editor.state.doc.nodes).some(node => node.name === 'MCP card')).toBe(false)
  } finally { api.dispose(); editor.dispose() }
})

it('sends use_figma through the renderer bridge, which runs the code on the open document', async () => {
  const editor = new Editor(blank('Local MCP'))
  const api = createEditorDesignAutomation(editor)
  let receive: ((value: DesktopAutomationRequest) => void) | undefined
  const waiters = new Map<string, (value: unknown) => void>()
  let serial = 0
  const transport = {
    register: async () => undefined,
    respond: async (value: { requestId: string; result?: unknown; error?: { code: string; message: string } }) => {
      waiters.get(value.requestId)?.(value.error ? { ok: false, error: value.error } : value.result)
    },
    recordEdit: async () => ({ accepted: true }),
    onRequest: (callback: typeof receive) => { receive = callback; return () => { receive = undefined } },
    onCancel: () => () => {},
  } as unknown as DesktopAutomationTransport
  const detach = attachDesktopAutomation(editor, transport, { api })
  const execute = (request: AutomationRequest): Promise<AutomationResponse> => {
    const requestId = `facade-${++serial}`
    const payload: DesktopAutomationRequest = {
      requestId, kind: 'execute', sessionId: 'local-session', scope: 'write',
      documentId: editor.state.doc.id, session: editor.sessionGeneration, deadline: Date.now() + 15_000, request,
    }
    const promise = new Promise<AutomationResponse>(resolve => waiters.set(requestId, resolve as (value: unknown) => void))
    receive!(payload)
    return promise
  }
  const facade = new FigmaFacade({
    methods: api.methods(), pluginRun: true, assetBaseUrl: 'http://127.0.0.1:9', execute,
    target: { documentId: editor.state.doc.id, session: editor.sessionGeneration },
  })
  try {
    const fileKey = fileKeyForDocument(editor.state.doc.id)
    const placed = await facade.callTool('use_figma', {
      fileKey, description: 'Place a card',
      code: "const rect = figma.createRectangle()\nrect.name = 'Facade card'\nrect.resize(80, 24)\nfigma.closePlugin('placed')",
    })
    expect(placed).toMatchObject({ ok: true })
    if (!placed.ok) return
    expect(placed.method).toBe('use_figma')
    expect(placed.result).toMatchObject({ closeMessage: 'placed' })
    expect(Object.values(editor.state.doc.nodes).some(node => node.name === 'Facade card')).toBe(true)
    const revision = editor.state.version
    const blocked = await facade.callTool('use_figma', { fileKey, description: 'Blocked', code: 'figma.createImageAsync("https://example.com/a.png")' })
    expect(blocked.ok).toBe(false)
    if (blocked.ok) return
    expect(blocked.error.code).toBe('unsupported_api')
    expect(editor.state.version).toBe(revision)
  } finally { detach(); api.dispose(); editor.dispose() }
})
