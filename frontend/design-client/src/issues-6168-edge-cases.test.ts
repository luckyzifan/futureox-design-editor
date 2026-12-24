import { afterEach, expect, test, vi } from 'vitest'
import { installTestGlobals } from './test-dom'
import { readFileSync } from 'node:fs'
import postcss from 'postcss'
import { Editor } from './engine'
import { dispatchEditorCommand } from './editor-commands'
import { interfacePreference } from './interface-preference'
import { initializePicking } from './kernel/picking'
import { blank, node, paint } from './model'
import { selectionColors } from './selection-colors'

const origFetch = globalThis.fetch
const origClipboard = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
const editors: Editor[] = []

async function ensureKernel() {
  globalThis.fetch = (async (url: RequestInfo | URL) => {
    const s = String(url)
    if (s.startsWith('/kernel/') || s.startsWith('/fonts/')) {
      const target = new URL(`../public${s}`, import.meta.url)
      return new Response(readFileSync(target), { status: 200 })
    }
    return origFetch(url)
  }) as typeof fetch
  await initializePicking()
}

function stubClipboardText(text: string) {
  installTestGlobals({
    navigator: {
      ...(typeof navigator === 'object' ? navigator : {}),
      clipboard: {
        readText: vi.fn(async () => text),
        writeText: vi.fn(async () => {}),
      },
    },
  })
}

afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
  vi.unstubAllGlobals()
  globalThis.fetch = origFetch
  if (origClipboard) Object.defineProperty(globalThis, 'navigator', origClipboard)
})

test('#6168 whitespace-only plain text paste creates no ghost text layer while preserving real text', async () => {
  await ensureKernel()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const editor = new Editor(blank('Whitespace paste 6168'))
  editors.push(editor)
  const before = editor.state.doc

  stubClipboardText('   \n  ')
  await dispatchEditorCommand(editor, 'paste')
  expect(editor.state.doc).toBe(before)
  expect(editor.state.doc.pages[0].children).toEqual([])
  expect(Object.keys(editor.state.doc.nodes)).toEqual([])
  expect(editor.state.selection).toEqual([])
  expect(editor.canUndo).toBe(false)

  stubClipboardText('  keep surrounding spaces  ')
  await dispatchEditorCommand(editor, 'paste')
  const pasted = editor.state.doc.nodes[editor.state.selection[0]]
  expect(pasted.kind).toBe('text')
  expect(pasted.text).toBe('  keep surrounding spaces  ')
  expect(pasted.fontSize).toBe(12)
})

test('#6168 empty or geometry-less SVG paste is rejected with a message and creates no pasted vector', async () => {
  await ensureKernel()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const editor = new Editor(blank('Empty SVG paste 6168'))
  editors.push(editor)
  const before = editor.state.doc

  stubClipboardText('<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"></svg>')
  await dispatchEditorCommand(editor, 'paste')
  expect(editor.state.doc).toBe(before)
  expect(editor.state.doc.pages[0].children).toEqual([])
  expect(editor.state.message).toContain('SVG')

  stubClipboardText('<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><defs></defs><g/></svg>')
  await dispatchEditorCommand(editor, 'paste')
  expect(editor.state.doc).toBe(before)
  expect(editor.state.doc.pages[0].children).toEqual([])

  stubClipboardText('<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><rect width="24" height="24" fill="#E53935"/></svg>')
  await dispatchEditorCommand(editor, 'paste')
  const pasted = editor.state.doc.nodes[editor.state.selection[0]]
  expect(pasted.name).toBe('粘贴的矢量')
  expect(pasted.children).toHaveLength(1)
})

test('#6168 Figma visible-only selection colors skip hidden layers and descendants without changing Sketch behavior', () => {
  const doc = blank('selection colors 6168')
  const frame = node('frame', 0, 0, 300, 200)
  frame.fills = [paint('#FFFFFF')]
  const red = node('rectangle', 10, 10, 40, 40)
  red.fills = [paint('#E53935')]
  const green = node('rectangle', 60, 10, 40, 40)
  green.fills = [paint('#43A047')]
  green.visible = false
  const hiddenGroup = node('group', 110, 10, 80, 80)
  hiddenGroup.visible = false
  const blue = node('rectangle', 0, 0, 40, 40)
  blue.fills = [paint('#1E88E5')]
  hiddenGroup.children = [blue.id]
  frame.children = [red.id, green.id, hiddenGroup.id]
  doc.nodes = Object.fromEntries([frame, red, green, hiddenGroup, blue].map(item => [item.id, item]))
  doc.pages[0].children = [frame.id]

  const figma = selectionColors(doc, [frame.id], { separateVariables: true, separateStyles: true, visibleOnly: true })
  expect(figma.map(group => group.color).sort()).toEqual(['#E53935', '#FFFFFF'])
  const figmaLayerIds = figma.flatMap(group => group.uses.map(use => use.id))
  expect(figmaLayerIds).not.toContain(green.id)
  expect(figmaLayerIds).not.toContain(blue.id)
  expect(figmaLayerIds).toContain(red.id)

  const sketch = selectionColors(doc, [frame.id], { separateVariables: true, separateStyles: true, splitOpacity: true, splitVariableOpacity: true })
  expect(sketch.map(group => group.color)).toContain('#43A047')
  expect(sketch.flatMap(group => group.uses.map(use => use.id))).toContain(blue.id)
})

function cssDeclarations(selector: string) {
  const stylesheet = postcss.parse(readFileSync(new URL('./VariablesPanel.css', import.meta.url), 'utf8'))
  let declarations: Record<string, string> | undefined
  stylesheet.walkRules(rule => {
    if (rule.parent?.type !== 'root' || rule.selector.replace(/\s+/g, ' ').trim() !== selector) return
    declarations = Object.fromEntries(rule.nodes
      .filter((item): item is postcss.Declaration => item.type === 'decl')
      .map(item => [item.prop, item.value]))
  })
  expect(declarations, `missing CSS rule ${selector}`).toBeDefined()
  return declarations!
}

test('#6168 variables dialog reserves its bottom local modes and bindings row outside the scrollable variable layout', () => {
  const layout = cssDeclarations('.variables-panel .variables-layout')
  expect(layout).toMatchObject({ flex: '1', 'min-height': '0', overflow: 'hidden' })
  const main = cssDeclarations('.variables-panel .variables-main')
  expect(main).toMatchObject({ overflow: 'auto', 'min-height': '0' })
  const bindings = cssDeclarations('.variables-panel .variables-bindings')
  expect(bindings.flex).toBe('0 0 auto')
  const scrollPanel = cssDeclarations('.variables-workspace-scroll > .variables-panel')
  expect(scrollPanel).toMatchObject({ flex: '1', 'min-height': '0', display: 'flex', 'flex-direction': 'column' })
})
