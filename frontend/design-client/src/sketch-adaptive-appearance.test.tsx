// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node, paint } from './model'
import { SketchStyleSections } from './SketchStyleSections'
import {
  currentSketchAppearancePreview,
  duplicateSwatches,
  hasAdaptiveSketchColors,
  localSwatches,
  removeSwatches,
  setSketchAppearancePreview,
} from './SketchSwatchActions'

const SWATCH_ID = '11111111-1111-4111-8111-111111111111'
let root: Root | undefined
const editors: Editor[] = []

function makeAdaptiveDoc() {
  const doc = blank('Adaptive Swatches')
  doc.schemaVersion = 4
  const system = emptySystem()
  system.collections.SketchColors = {
    name: 'Colors',
    modes: ['Light', 'Dark'],
    defaultMode: 'Light',
  }
  system.variables[SWATCH_ID] = {
    name: 'Surface/Primary',
    collection: 'SketchColors',
    kind: 'color',
    values: { Light: '#ffffff', Dark: '#111827' },
  }
  system.sketchContainers = {
    sketchSwatchVariables: { [SWATCH_ID]: SWATCH_ID },
  }
  doc.designSystem = system

  const card = node('rectangle', 0, 0, 160, 100)
  card.name = 'Card'
  card.fills = [paint('#ffffff')]
  card.bindings = { 'fills.0.color': SWATCH_ID }
  doc.nodes[card.id] = card
  doc.pages[0].children = [card.id]
  return { doc, cardId: card.id }
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  document.body.innerHTML = ''
  editors.splice(0).forEach(editor => editor.dispose())
  vi.unstubAllGlobals()
})

test('adaptive Sketch color variables preserve primary Light default when unset and switch live between Light, Dark, and Auto', () => {
  const { doc, cardId } = makeAdaptiveDoc()
  const editor = new Editor(doc)
  editors.push(editor)

  expect(hasAdaptiveSketchColors(editor.state.doc)).toBe(true)
  expect(currentSketchAppearancePreview(editor.state.doc)).toBe('auto')
  expect(editor.state.doc.nodes[cardId].fills[0].color).toBe('#ffffff')

  expect(setSketchAppearancePreview(editor, 'dark')).toBe(true)
  expect(currentSketchAppearancePreview(editor.state.doc)).toBe('dark')
  expect(editor.state.doc.nodes[cardId].fills[0].color).toBe('#111827')

  expect(setSketchAppearancePreview(editor, 'light')).toBe(true)
  expect(currentSketchAppearancePreview(editor.state.doc)).toBe('light')
  expect(editor.state.doc.nodes[cardId].fills[0].color).toBe('#ffffff')

  expect(setSketchAppearancePreview(editor, 'auto')).toBe(true)
  expect(currentSketchAppearancePreview(editor.state.doc)).toBe('auto')
  expect(editor.authoredDocument.designSystem?.activeModes.SketchColors).toBeUndefined()
  expect(editor.state.doc.nodes[cardId].fills[0].color).toBe('#ffffff')

  // Undo restores previous Light mode cleanly.
  editor.undo()
  expect(currentSketchAppearancePreview(editor.state.doc)).toBe('light')
})

test('SketchStyleSections renders Light / Dark / Auto Appearance Preview toggle and updates canvas fill live', async () => {
  const { doc, cardId } = makeAdaptiveDoc()
  const editor = new Editor(doc)
  editors.push(editor)

  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)

  const renderPanel = async () => {
    const currentDoc = editor.state.doc
    const currentNode = currentDoc.nodes[cardId]
    await act(async () => {
      root!.render(
        <SketchStyleSections
          editor={editor}
          node={currentNode}
          doc={currentDoc}
          update={(fn, label) => {
            editor.change(label ?? '编辑', draft => {
              const target = draft.nodes[cardId]
              if (target) fn(target, draft)
            })
          }}
          removeStacks={false}
          units={{ parentX: 1, parentY: 1, width: 1, height: 1, x: 1, y: 1, style: 1 }}
          backdropFillNotice={() => null}
          glassToOpen={null}
          setGlassToOpen={() => {}}
          blurToOpen={null}
          setBlurToOpen={() => {}}
        />,
      )
    })
  }

  await renderPanel()

  const toggle = host.querySelector<HTMLElement>('[data-testid="sketch-appearance-preview"]')!
  expect(toggle).not.toBeNull()
  const darkBtn = toggle.querySelector<HTMLButtonElement>('[data-appearance-option="dark"]')!
  const lightBtn = toggle.querySelector<HTMLButtonElement>('[data-appearance-option="light"]')!
  const autoBtn = toggle.querySelector<HTMLButtonElement>('[data-appearance-option="auto"]')!

  expect(autoBtn.getAttribute('aria-checked')).toBe('true')
  expect(editor.state.doc.nodes[cardId].fills[0].color).toBe('#ffffff')

  await act(async () => { darkBtn.click() })
  await renderPanel()
  expect(darkBtn.getAttribute('aria-checked')).toBe('true')
  expect(editor.state.doc.nodes[cardId].fills[0].color).toBe('#111827')

  await act(async () => { lightBtn.click() })
  await renderPanel()
  expect(lightBtn.getAttribute('aria-checked')).toBe('true')
  expect(editor.state.doc.nodes[cardId].fills[0].color).toBe('#ffffff')

  await act(async () => { autoBtn.click() })
  await renderPanel()
  expect(autoBtn.getAttribute('aria-checked')).toBe('true')
  expect(editor.authoredDocument.designSystem?.activeModes.SketchColors).toBeUndefined()
})

test('adaptive local swatches support duplicate and safe detach-on-remove', () => {
  const { doc, cardId } = makeAdaptiveDoc()
  const editor = new Editor(doc)
  editors.push(editor)

  const row = { id: SWATCH_ID, name: 'Surface/Primary', color: '#ffffff' }
  expect(localSwatches(editor.authoredDocument, [row])).toBe(true)

  expect(duplicateSwatches(editor, editor.authoredDocument, [row])).toBe(true)
  const vars = Object.values(editor.authoredDocument.designSystem!.variables)
  expect(vars).toHaveLength(2)
  const dup = vars.find(v => v.name === 'Surface/Primary 2')!
  expect(dup.values).toEqual({ Light: '#ffffff', Dark: '#111827' })

  // Switch to Dark preview then delete the original swatch; the detached fill keeps the active resolved Dark color.
  expect(setSketchAppearancePreview(editor, 'dark')).toBe(true)
  expect(removeSwatches(editor, editor.authoredDocument, [row])).toBe(true)
  expect(editor.authoredDocument.nodes[cardId].bindings?.['fills.0.color']).toBeUndefined()
  expect(editor.authoredDocument.nodes[cardId].fills[0].color).toBe('#111827')
})
