// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import { createEditorDesignAutomation } from '../../automation'
import { emptySystem } from '../../design-system'
import { Editor } from '../../engine'
import { interfacePreference } from '../../interface-preference'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node, paint, validateDocument, type DesignDocument } from '../../model'
import { RASTER_REF } from '../../raster-assets'
import { PluginPanel } from '../PluginPanel'
import { samplePlugin } from '../sample-plugin'
import { openPlugin, parsePluginManifest, type PluginBundle } from './index'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ONE_PIXEL_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0sQAAAAASUVORK5CYII='
const ONE_PIXEL_PNG_BYTES = Array.from(Buffer.from(ONE_PIXEL_PNG.slice('data:image/png;base64,'.length), 'base64'))

const editors: Editor[] = []
let root: Root | undefined

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.reset()
  document.body.replaceChildren()
})

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function makeBundle(id: string, main: string, ui: string | null = '<!doctype html><script></script>'): PluginBundle {
  return {
    manifest: parsePluginManifest({
      name: `Regression ${id}`,
      id: `local.test.figma.${id}`,
      api: '1.0.0',
      main: 'code.js',
      editorType: ['figma'],
      networkAccess: { allowedDomains: ['none'] },
    }),
    main,
    ui,
  }
}

describe('Figma plugin undo grouping (#4540) and imported image / panel error isolation (#4590)', () => {
  it('#4540 undoes a hidden-UI flatten-to-bitmap handshake in one step without restoring the temporary group', async () => {
    for (const count of [1, 2] as const) {
      const doc = blank(`Flatten #4540 count=${count}`)
      const page = doc.pages[0]
      const keep = node('rectangle', 0, 0, 20, 20)
      keep.name = 'Control'
      const first = node('rectangle', 40, 20, 30, 30)
      first.name = 'First'
      first.fills = [paint('#2563eb')]
      doc.nodes[keep.id] = keep
      doc.nodes[first.id] = first
      const selectedIds = [first.id]
      page.children = [keep.id, first.id]
      if (count === 2) {
        const second = node('rectangle', 80, 20, 30, 30)
        second.name = 'Second'
        second.fills = [paint('#ef4444')]
        doc.nodes[second.id] = second
        selectedIds.push(second.id)
        page.children.push(second.id)
      }

      const editor = makeEditor(doc)
      editor.set({ selection: selectedIds })
      const beforeBytes = encodeDocumentBinary(editor.authoredDocument)

      const posted: unknown[] = []
      const run = await openPlugin(editor, makeBundle(`flatten-${count}`, `
        ;(async () => {
          const selection = figma.currentPage.selection
          const parent = selection[0].parent
          const group = figma.group(selection, parent)
          group.name = '__temp_flatten_group__'
          const svg = await group.exportAsync({ format: 'SVG_STRING' })
          figma.showUI(__html__, { visible: false })
          figma.ui.onmessage = (msg) => {
            if (msg.type === 'SPLIT_IMAGE_RESULT') {
              const image = figma.createImage(new Uint8Array(msg.bytes))
              const bitmap = figma.createRectangle()
              bitmap.name = 'Flattened Bitmap'
              bitmap.x = group.x
              bitmap.y = group.y
              bitmap.resize(group.width, group.height)
              bitmap.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash: image.hash }]
              parent.appendChild(bitmap)
              group.remove()
              figma.currentPage.selection = [bitmap]
              figma.closePlugin('flattened')
            }
          }
          figma.ui.postMessage({ type: 'SPLIT_IMAGE', svgLen: svg.length })
        })()
      `), { onPostMessage: msg => posted.push(msg) })

      try {
        expect(posted).toEqual([{ type: 'SPLIT_IMAGE', svgLen: expect.any(Number) }])
        await run.deliver({ type: 'SPLIT_IMAGE_RESULT', bytes: ONE_PIXEL_PNG_BYTES })
        expect(run.closeMessage).toBe('flattened')
      } finally {
        run.close()
      }

      const afterNames = editor.authoredDocument.pages[0].children.map(id => editor.authoredDocument.nodes[id].name)
      expect(afterNames).toEqual(['Control', 'Flattened Bitmap'])
      const afterBytes = encodeDocumentBinary(editor.authoredDocument)

      // Single undo restores the original layers & order byte-for-byte (never the temp group).
      editor.undo()
      expect(Object.values(editor.authoredDocument.nodes).some(n => n.name === '__temp_flatten_group__')).toBe(false)
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBytes)
      expect(editor.canUndo).toBe(false)

      // Single redo restores the flattened bitmap.
      editor.redo()
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(afterBytes)
      validateDocument(decodeDocumentBinary(afterBytes))
    }
  })

  it('#4540 still respects explicit figma.commitUndo() and intervening user edits in hidden-UI plugins', async () => {
    // 1. Explicit figma.commitUndo() splits undo even with visible: false.
    const splitEditor = makeEditor(blank('Hidden explicit commitUndo'))
    const splitRun = await openPlugin(splitEditor, makeBundle('hidden-split', `
      const a = figma.createRectangle()
      a.name = 'Step 1'
      figma.commitUndo()
      figma.showUI(__html__, { visible: false })
      figma.ui.onmessage = () => {
        const b = figma.createRectangle()
        b.name = 'Step 2'
        figma.closePlugin('done')
      }
    `))
    try {
      await splitRun.deliver({ ok: true })
    } finally { splitRun.close() }
    expect(splitEditor.authoredDocument.pages[0].children.map(id => splitEditor.authoredDocument.nodes[id].name)).toEqual(['Step 1', 'Step 2'])
    splitEditor.undo()
    expect(splitEditor.authoredDocument.pages[0].children.map(id => splitEditor.authoredDocument.nodes[id].name)).toEqual(['Step 1'])
    splitEditor.undo()
    expect(splitEditor.authoredDocument.pages[0].children).toEqual([])

    // 2. Intervening editor edit between hidden-UI turns is never merged or overwritten.
    const interEditor = makeEditor(blank('Hidden intervening edit'))
    const interRun = await openPlugin(interEditor, makeBundle('hidden-intervening', `
      const a = figma.createRectangle()
      a.name = 'Plugin A'
      figma.showUI(__html__, { visible: false })
      figma.ui.onmessage = () => {
        const b = figma.createRectangle()
        b.name = 'Plugin B'
        figma.closePlugin('done')
      }
    `))
    try {
      interEditor.change('User edit', draft => {
        const u = node('rectangle', 5, 5, 10, 10)
        u.name = 'User Layer'
        draft.nodes[u.id] = u
        draft.pages[0].children.push(u.id)
      })
      await interRun.deliver({ ok: true })
    } finally { interRun.close() }
    const names = () => interEditor.authoredDocument.pages[0].children.map(id => interEditor.authoredDocument.nodes[id].name)
    expect(names()).toEqual(['Plugin A', 'User Layer', 'Plugin B'])
    interEditor.undo()
    expect(names()).toEqual(['Plugin A', 'User Layer'])
    interEditor.undo()
    expect(names()).toEqual(['Plugin A'])
    interEditor.undo()
    expect(names()).toEqual([])
  })

  it('#4590 allows plugins and automation on documents containing imported fd-raster and desktop source-image paints while rejecting newly forged unsafe URLs', async () => {
    const doc = blank('Imported Fig #4590')
    doc.schemaVersion = 34
    const rasterKey = `${RASTER_REF}11111111-2222-4333-8444-555555555555`
    const sourceImageUri = `design-app://app/source-image/session-1/${'a'.repeat(64)}-64x64.png`
    doc.designSystem = {
      ...emptySystem(),
      rasterAssets: { [rasterKey]: ONE_PIXEL_PNG },
    }
    const cardA = node('rectangle', 0, 0, 120, 80)
    cardA.name = 'Shared Raster Card'
    cardA.fills = [{ ...paint('#ffffff'), kind: 'image', image: rasterKey }]
    const cardB = node('rectangle', 140, 0, 120, 80)
    cardB.name = 'Source Bitmap Card'
    cardB.fills = [{ ...paint('#ffffff'), kind: 'image', image: sourceImageUri }]
    doc.nodes[cardA.id] = cardA
    doc.nodes[cardB.id] = cardB
    doc.pages[0].children = [cardA.id, cardB.id]

    const editor = makeEditor(doc)
    // Running the bundled labeled-rectangles plugin succeeds cleanly on the imported doc.
    const manifest = parsePluginManifest(JSON.parse(samplePlugin.manifestText))
    const run = await openPlugin(editor, {
      manifest,
      main: samplePlugin.mainSource,
      ui: samplePlugin.uiHtml,
    }, { command: manifest.commands[0]?.command })
    try {
      expect(run.notifications).toContain('Created 3 labels')
      expect(Object.values(editor.authoredDocument.nodes).filter(n => n.kind === 'rectangle' && n.name === 'Label')).toHaveLength(3)
      expect(Object.values(editor.authoredDocument.nodes).filter(n => n.kind === 'text' && n.text === 'Label')).toHaveLength(3)
    } finally {
      run.close()
    }

    // Cloning an existing source-image card through automation also succeeds.
    const automation = createEditorDesignAutomation(editor)
    const fence = () => ({
      documentId: editor.state.doc.id,
      session: editor.sessionGeneration,
      expectedRevision: editor.state.version,
    })
    const cloned = automation.execute({ method: 'node.duplicate', params: { ids: [cardB.id] }, ...fence() })
    expect(cloned.ok, JSON.stringify(cloned)).toBe(true)

    // Fail-closed: forging a new external URL, unknown source-image URI, or dangling fd-raster ref is still blocked.
    const forgedCases = [
      'https://evil.example/a.png',
      'file:///etc/passwd',
      `design-app://app/source-image/session-9/${'b'.repeat(64)}-64x64.png`,
      `${RASTER_REF}99999999-2222-4333-8444-555555555555`,
    ]
    for (const uri of forgedCases) {
      const rejected = automation.execute({
        method: 'node.create',
        params: {
          kind: 'rectangle',
          patch: { fills: [{ ...paint('#ffffff'), kind: 'image', image: uri }] },
        },
        ...fence(),
      })
      expect(rejected.ok).toBe(false)
      if (!rejected.ok) expect(['unsafe_asset', 'invalid_operation']).toContain(rejected.error.code)
    }
  })

  it('#4590 clears stale PluginPanel error banner when switching to another document', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const docA = blank('Doc A #4590')
    const docB = blank('Doc B #4590')
    const editor = makeEditor(docA)
    const failingDesktop = {
      plugins: {
        list: async () => ({ status: 'error' as const, message: 'Simulated plugin host failure on Doc A' }),
      },
    } as never

    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(<PluginPanel editor={editor} desktop={failingDesktop} open={true} onClose={() => {}} />)
    })
    await act(async () => {})
    expect(host.textContent).toContain('Simulated plugin host failure on Doc A')

    // Switching the active document clears the stale error banner immediately.
    await act(async () => {
      editor.load(docB)
    })
    expect(host.textContent).not.toContain('Simulated plugin host failure on Doc A')
  })
})
