import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { blank, node } from './model'
import { DesktopSession } from './desktop-session'
import type { DesktopBridge, DesktopResult } from './desktop'

afterEach(() => vi.unstubAllGlobals())

function addRect(editor: Editor, x: number, y: number, width: number, height: number): string {
  const rect = node('rectangle', x, y, width, height)
  editor.change('Add rect', draft => {
    draft.nodes[rect.id] = rect
    draft.pages[0].children.push(rect.id)
  }, [rect.id])
  return rect.id
}

describe('Linux CPU issues #1952-#1955 regressions', () => {
  it('#1953: Canvas does not register a duplicate native zoomIn/zoomOut/zoom100 listener', () => {
    const canvasSource = readFileSync(new URL('./Canvas.tsx', import.meta.url), 'utf8')
    expect(canvasSource).not.toContain("if (command === 'zoomIn' || command === 'zoomOut' || command === 'zoom100')")
  })

  it('#1953: zoom-100 brings selected node back into viewport after extreme zoom and pan drift', async () => {
    const doc = blank('Zoom Reset Test')
    const editor = new Editor(doc)
    try {
      const id = addRect(editor, 80, 80, 160, 120)
      editor.select([id])
      vi.stubGlobal('document', {
        activeElement: null,
        querySelector: (selector: string) =>
          selector === '[data-testid=canvas]' || selector === '[data-testid="canvas"]'
            ? { clientWidth: 1000, clientHeight: 700, closest: () => null, getBoundingClientRect: () => ({ top: 0 }) }
            : null,
      })
      // Simulate extreme zoom far away from the selected rectangle
      editor.set({ view: { x: -120000, y: -90000, zoom: 96 } })
      await dispatchEditorCommand(editor, 'zoom-100')
      const { view } = editor.state
      expect(view.zoom).toBe(1)
      const left = 80 * view.zoom + view.x
      const right = (80 + 160) * view.zoom + view.x
      const top = 80 * view.zoom + view.y
      const bottom = (80 + 120) * view.zoom + view.y
      expect(right).toBeGreaterThan(0)
      expect(left).toBeLessThan(1000)
      expect(bottom).toBeGreaterThan(0)
      expect(top).toBeLessThan(700)
    } finally {
      editor.dispose()
    }
  })

  it('#1953: repeated zoom-in with a selected rectangle stays centered on selection and zoom-100 keeps it visible', async () => {
    const doc = blank('Zoom Sequence Test')
    const editor = new Editor(doc)
    try {
      const id = addRect(editor, 80, 80, 160, 120)
      editor.select([id])
      editor.set({ view: { x: 40, y: 40, zoom: 1 } })
      vi.stubGlobal('document', {
        activeElement: null,
        querySelector: (selector: string) =>
          selector === '[data-testid=canvas]' || selector === '[data-testid="canvas"]'
            ? { clientWidth: 1000, clientHeight: 700, closest: () => null, getBoundingClientRect: () => ({ top: 0 }) }
            : null,
      })
      for (let i = 0; i < 12; i++) await dispatchEditorCommand(editor, 'zoom-in')
      expect(editor.state.view.zoom).toBeGreaterThanOrEqual(48)
      await dispatchEditorCommand(editor, 'zoom-100')
      const { view } = editor.state
      expect(view.zoom).toBe(1)
      const left = 80 + view.x
      const right = 240 + view.x
      const top = 80 + view.y
      const bottom = 200 + view.y
      expect(right).toBeGreaterThan(24)
      expect(left).toBeLessThan(976)
      expect(bottom).toBeGreaterThan(24)
      expect(top).toBeLessThan(676)
    } finally {
      editor.dispose()
    }
  })

  it('#1952: DesktopSession.openDialog opens .fd directly and delegates non-.fd imports', async () => {
    const incoming = blank('Branding Icon')
    const ok: DesktopResult = { status: 'ok' }
    const openFileDialog = vi.fn<NonNullable<DesktopBridge['openFileDialog']>>()
    const bridge = {
      version: 1,
      renderPolicy: Object.freeze({ cpuOnly: true }),
      listCatalog: async () => ({ status: 'ok', projects: [], directories: [], files: [] }),
      selectCatalogDirectory: async () => ({ status: 'cancelled' }),
      scanCatalogDirectory: async () => ({ status: 'cancelled' }),
      openCatalogFile: async () => ({ status: 'cancelled' }),
      openDocument: async () => ({ status: 'cancelled' }),
      openFileDialog,
      acceptDocument: async () => ok,
      saveDocument: async () => ({ status: 'cancelled' }),
      readRecovery: async () => ({ status: 'cancelled' }),
      acceptRecovery: async () => ok,
      writeRecovery: async () => ok,
      clearRecovery: async () => ok,
      setDirty: async () => {},
      respondToClose: async () => ({ accepted: true }),
      onCloseRequested: () => () => {},
      onCommand: () => () => {},
    } satisfies DesktopBridge
    const editor = new Editor(blank('Initial'))
    const session = new DesktopSession(bridge, editor, async () => 'discard')
    try {
      await session.start()
      openFileDialog.mockResolvedValueOnce({
        status: 'ok',
        kind: 'fd',
        handle: '10000000-0000-4000-8000-000000000001',
        displayName: 'futureox-desgin.fd',
        documentJson: JSON.stringify(incoming),
      })
      const fdOutcome = await session.openDialog()
      expect(fdOutcome.status).toBe('opened')
      expect(editor.state.doc.name).toBe('Branding Icon')

      openFileDialog.mockResolvedValueOnce({
        status: 'ok',
        kind: 'import',
        displayName: 'sample.svg',
        bytes: new Uint8Array([60, 115, 118, 103, 47, 62]),
      })
      const svgOutcome = await session.openDialog()
      expect(svgOutcome.status).toBe('delegated')
      if (svgOutcome.status === 'delegated') {
        expect(svgOutcome.payload.kind).toBe('import')
        expect(svgOutcome.payload.displayName).toBe('sample.svg')
      }

      openFileDialog.mockResolvedValueOnce({
        status: 'error',
        code: 'UNSUPPORTED_FORMAT',
        message: 'Unsupported file format.',
      })
      const errOutcome = await session.openDialog()
      expect(errOutcome.status).toBe('error')
    } finally {
      session.dispose()
      editor.dispose()
    }
  })

  it('#1954: Figma and Sketch CSS hide .kernel-status only when not in --core-cpu-only mode', () => {
    const figmaCss = readFileSync(new URL('./figma-editor-workspace.css', import.meta.url), 'utf8')
    const sketchCss = readFileSync(new URL('./sketch-workspace.css', import.meta.url), 'utf8')
    expect(figmaCss).toContain('.editor-shell[data-ui-mode="figma"]:not([data-cpu-only="true"]) .canvas-workspace .kernel-status:not(.error)')
    expect(sketchCss).toContain('.editor-shell[data-ui-mode=sketch]:not([data-cpu-only="true"]) .canvas-workspace .kernel-status:not(.error)')
  })
})
