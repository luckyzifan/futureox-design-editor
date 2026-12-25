// @vitest-environment jsdom
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, test } from 'vitest'
import { Editor } from './engine'
import { emptySystem } from './design-system'
import { blank, effect, node, paint, stroke, validateDocument, type DesignDocument } from './model'
import { FigmaSharedStylePicker } from './FigmaSharedStylePicker'
import { interfacePreference } from './interface-preference'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const editors: Editor[] = []
const mounts: Array<{ host: HTMLDivElement; root: Root }> = []

afterEach(() => {
  while (mounts.length) {
    const entry = mounts.pop()
    if (!entry) break
    act(() => entry.root.unmount())
    entry.host.remove()
  }
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
})

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function mount(element: React.ReactElement) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  act(() => root.render(element))
  mounts.push({ host, root })
  return host
}

function hoverElement(el: HTMLElement) {
  el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
  el.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }))
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

describe('#6842 FigmaSharedStylePicker updateFromSelection, transientPreview, and Sketch layer styles', () => {
  test('clears transient hover preview before reading selection and preserves Sketch layer style strokes, effects, and bindings', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('Shared Style Update Hover')
    doc.schemaVersion = 12
    const system = (doc.designSystem = emptySystem())
    system.collections.theme = { name: 'Theme', modes: ['Light'], defaultMode: 'Light' }
    system.activeModes.theme = 'Light'
    system.variables.borderCol = { name: 'Border', kind: 'color', collection: 'theme', values: { Light: '#1e293b' } }
    system.variables.shadowCol = { name: 'Shadow', kind: 'color', collection: 'theme', values: { Light: '#0f172a' } }
    system.variables.oldFill = { name: 'OldFill', kind: 'color', collection: 'theme', values: { Light: '#ffffff' } }

    const carriedStroke = stroke('#1e293b', 4)
    const carriedShadow = { ...effect('shadow'), radius: 16, y: 6, color: '#0f172a', opacity: 0.25 }
    system.styles['sketch-ls'] = {
      name: 'Card/Elevated',
      kind: 'paint',
      value: [paint('#ffffff')],
      strokes: [carriedStroke],
      effects: [carriedShadow],
      bindings: {
        'fills.0.color': 'oldFill',
        'strokes.0.paint.color': 'borderCol',
        'effects.0.color': 'shadowCol',
      },
    }

    const blueSource = node('rectangle', 0, 0, 120, 80)
    blueSource.name = 'BlueSource'
    blueSource.fills = [paint('#3b82f6')]
    blueSource.strokes = []
    blueSource.effects = []

    const freshCard = node('rectangle', 160, 0, 120, 80)
    freshCard.name = 'FreshCard'
    freshCard.fills = [paint('#e2e8f0')]
    freshCard.strokes = []
    freshCard.effects = []

    doc.nodes[blueSource.id] = blueSource
    doc.nodes[freshCard.id] = freshCard
    doc.pages[0].children = [blueSource.id, freshCard.id]

    const editor = makeEditor(doc)
    editor.select([blueSource.id])

    function Harness() {
      const snap = useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
      return <FigmaSharedStylePicker editor={editor} node={snap.doc.nodes[blueSource.id]} field="fills" />
    }
    mount(<Harness />)

    const trigger = document.querySelector<HTMLButtonElement>('[data-testid="shared-style-trigger-fills"]')
    expect(trigger).toBeTruthy()
    await act(async () => trigger?.click())

    // Hover the Card/Elevated row so transientPreview overwrites editor.state.doc with #ffffff
    const option = document.querySelector<HTMLButtonElement>('.figma-shared-style-option')
    expect(option).toBeTruthy()
    await act(async () => { if (option) hoverElement(option) })
    expect(editor.transientPreviewActive).toBe(true)
    expect(editor.state.doc.nodes[blueSource.id].fills[0].color).toBe('#ffffff')

    // Click "Update from selection" while hover preview is still active
    const updateBtn = document.querySelector<HTMLButtonElement>('[data-testid="shared-style-update-sketch-ls"]')
    expect(updateBtn).toBeTruthy()
    await act(async () => updateBtn?.click())

    expect(editor.transientPreviewActive).toBe(false)
    const updatedStyle = editor.authoredDocument.designSystem?.styles['sketch-ls']
    expect(updatedStyle).toBeTruthy()
    expect((updatedStyle?.value as Array<{ color: string }>)[0].color).toBe('#3b82f6')
    expect(updatedStyle?.strokes).toEqual([carriedStroke])
    expect(updatedStyle?.effects).toEqual([carriedShadow])
    // Old fill binding was replaced (BlueSource has no fill binding), while stroke/effect bindings stayed intact!
    expect(updatedStyle?.bindings).toEqual({
      'strokes.0.paint.color': 'borderCol',
      'effects.0.color': 'shadowCol',
    })

    // Apply the updated style to FreshCard and verify fill, stroke, and shadow all apply
    await act(async () => {
      editor.change('apply updated style', draft => {
        draft.nodes[freshCard.id].styleRefs = { fills: 'sketch-ls' }
      })
    })
    const applied = editor.state.doc.nodes[freshCard.id]
    expect(applied.fills[0].color).toBe('#3b82f6')
    expect(applied.strokes).toHaveLength(1)
    expect(applied.strokes[0].width).toBe(4)
    expect(applied.effects).toHaveLength(1)
    expect(applied.effects[0].radius).toBe(16)
    expect(() => validateDocument(editor.authoredDocument)).not.toThrow()
  })

  test('createAndLink clears transient hover preview before capturing the new style', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('Create Style Hover')
    doc.schemaVersion = 12
    const system = (doc.designSystem = emptySystem())
    system.styles.existing = { name: 'Old White', kind: 'paint', value: [paint('#ffffff')] }

    const source = node('rectangle', 0, 0, 100, 100)
    source.fills = [paint('#10b981')]
    doc.nodes[source.id] = source
    doc.pages[0].children = [source.id]

    const editor = makeEditor(doc)
    editor.select([source.id])

    function Harness() {
      const snap = useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
      return <FigmaSharedStylePicker editor={editor} node={snap.doc.nodes[source.id]} field="fills" />
    }
    mount(<Harness />)

    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="shared-style-trigger-fills"]')?.click()
    })
    const option = document.querySelector<HTMLButtonElement>('.figma-shared-style-option')
    await act(async () => { if (option) hoverElement(option) })
    expect(editor.transientPreviewActive).toBe(true)
    expect(editor.state.doc.nodes[source.id].fills[0].color).toBe('#ffffff')

    const input = document.querySelector<HTMLInputElement>('.figma-shared-style-create input')
    const createBtn = document.querySelector<HTMLButtonElement>('[data-testid="shared-style-create-btn"]')
    await act(async () => { if (input) setInputValue(input, 'Brand Green') })
    await act(async () => { createBtn?.click() })

    expect(editor.transientPreviewActive).toBe(false)
    const createdId = editor.authoredDocument.nodes[source.id].styleRefs?.fills
    expect(createdId).toBeTruthy()
    const created = createdId ? editor.authoredDocument.designSystem?.styles[createdId] : undefined
    expect((created?.value as Array<{ color: string }>)[0].color).toBe('#10b981')
  })

  test('inline color swatch edit on a shared paint style clears fills.0.color variable binding so the new color persists', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('Inline Swatch Unbind')
    doc.schemaVersion = 12
    const system = (doc.designSystem = emptySystem())
    system.collections.theme = { name: 'Theme', modes: ['Light'], defaultMode: 'Light' }
    system.activeModes.theme = 'Light'
    system.variables.fillVar = { name: 'FillVar', kind: 'color', collection: 'theme', values: { Light: '#ff0000' } }
    system.variables.strokeVar = { name: 'StrokeVar', kind: 'color', collection: 'theme', values: { Light: '#111111' } }
    system.styles.boundPaint = {
      name: 'Brand/Primary',
      kind: 'paint',
      value: [paint('#ff0000')],
      strokes: [stroke('#111111', 2)],
      bindings: {
        'fills.0.color': 'fillVar',
        'strokes.0.paint.color': 'strokeVar',
      },
    }

    const rect = node('rectangle', 0, 0, 100, 100)
    rect.fills = [paint('#ff0000')]
    rect.styleRefs = { fills: 'boundPaint' }
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]

    const editor = makeEditor(doc)
    editor.select([rect.id])

    function Harness() {
      const snap = useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
      return <FigmaSharedStylePicker editor={editor} node={snap.doc.nodes[rect.id]} field="fills" />
    }
    mount(<Harness />)

    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="shared-style-trigger-fills"]')?.click()
    })

    const swatchBtn = document.querySelector<HTMLButtonElement>('.figma-shared-style-color-edit')
    expect(swatchBtn).toBeTruthy()
    await act(async () => { swatchBtn?.click() })

    const hexInput = document.querySelector<HTMLInputElement>('.property-color-popover .property-color-hex input')
    expect(hexInput).toBeTruthy()
    await act(async () => {
      if (hexInput) {
        setInputValue(hexInput, '#22c55e')
        hexInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      }
    })

    const styleAfter = editor.authoredDocument.designSystem?.styles.boundPaint
    expect((styleAfter?.value as Array<{ color: string }>)[0].color).toBe('#22c55e')
    expect(styleAfter?.bindings).toEqual({ 'strokes.0.paint.color': 'strokeVar' })
    expect(editor.state.doc.nodes[rect.id].fills[0].color).toBe('#22c55e')
    expect(() => validateDocument(editor.authoredDocument)).not.toThrow()
  })

  test('updating a Sketch layer style from the stroke picker updates carried strokes without overwriting fills or effects', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('Stroke Field Scoped Update')
    doc.schemaVersion = 12
    const system = (doc.designSystem = emptySystem())
    system.collections.theme = { name: 'Theme', modes: ['Light'], defaultMode: 'Light' }
    system.activeModes.theme = 'Light'
    system.variables.fillVar = { name: 'FillVar', kind: 'color', collection: 'theme', values: { Light: '#ffffff' } }
    system.variables.newStrokeVar = { name: 'NewStroke', kind: 'color', collection: 'theme', values: { Light: '#ef4444' } }

    const carriedShadow = { ...effect('shadow'), radius: 12 }
    system.styles.card = {
      name: 'Card/Bordered',
      kind: 'paint',
      value: [paint('#ffffff')],
      strokes: [stroke('#1e293b', 2)],
      effects: [carriedShadow],
      bindings: { 'fills.0.color': 'fillVar' },
    }

    const src = node('rectangle', 0, 0, 100, 100)
    src.fills = [paint('#000000')]
    src.strokes = [stroke('#ef4444', 6)]
    src.bindings = { 'strokes.0.paint.color': 'newStrokeVar' }
    doc.nodes[src.id] = src
    doc.pages[0].children = [src.id]

    const editor = makeEditor(doc)
    editor.select([src.id])

    function Harness() {
      const snap = useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
      return <FigmaSharedStylePicker editor={editor} node={snap.doc.nodes[src.id]} field="strokes" />
    }
    mount(<Harness />)

    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="shared-style-trigger-strokes"]')?.click()
    })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="shared-style-update-card"]')?.click()
    })

    const after = editor.authoredDocument.designSystem?.styles.card
    expect((after?.value as Array<{ color: string }>)[0].color).toBe('#ffffff')
    expect(after?.strokes?.[0].width).toBe(6)
    expect(after?.strokes?.[0].paint.color).toBe('#ef4444')
    expect(after?.effects).toEqual([carriedShadow])
    expect(after?.bindings).toEqual({
      'fills.0.color': 'fillVar',
      'strokes.0.paint.color': 'newStrokeVar',
    })
  })
})
