// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { blank, node, paint, stroke } from './model'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { PendingEditContext } from './pending-edit-context'
import { Inspector } from './Inspector'
import { MultiStylePanel } from './MultiStylePanel'
import { PaintRowShell } from './PaintRowShell'
import { selectedPaintSwap, swapSelectionPaints, toggleSketchPaintVisibility } from './sketch-paint-commands'
import { SKETCH_INSTANCE_TINT_ID } from './sketch-tint-fills'

let host: HTMLDivElement
let root: Root
const editors: Editor[] = []

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) await act(async () => root.unmount())
  host.remove()
  for (const editor of editors.splice(0)) editor.dispose()
  localStorage.clear()
  interfacePreference.reset()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

function makeEditor(doc = blank('Test 6569')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

async function render(element: React.ReactNode) {
  await act(async () => { root.render(element) })
  await act(async () => { await Promise.resolve() })
}

function pointerEvent(type: string, init: { pointerId?: number; button?: number; isPrimary?: boolean; clientX?: number; clientY?: number } = {}) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    button: init.button ?? 0,
    clientX: init.clientX ?? 50,
    clientY: init.clientY ?? 20,
  })
  Object.defineProperty(event, 'pointerId', { value: init.pointerId ?? 1 })
  Object.defineProperty(event, 'isPrimary', { value: init.isPrimary ?? true })
  return event
}

describe('#6569 PaintRowShell, MultiStylePanel drag, and Sketch paint commands', () => {
  test.each(['figma', 'sketch'] as const)(
    'PaintRowShell with leading sketch-instance-tint reorders real fills and never swaps hidden tint (%s mode)',
    async uiMode => {
      interfacePreference.set({ locale: 'en', uiMode })
      const doc = blank(`Tint reorder ${uiMode}`)
      const frame = node('frame', 0, 0, 120, 80)
      frame.fills = [
        { ...paint('#007aff'), id: SKETCH_INSTANCE_TINT_ID },
        { ...paint('#ff0000'), id: 'fill-a' },
        { ...paint('#00ff00'), id: 'fill-b' },
      ]
      doc.nodes[frame.id] = frame
      doc.pages[0].children = [frame.id]
      const editor = makeEditor(doc)
      editor.select([frame.id])

      await render(
        <PendingEditContext.Provider value={editor}>
          <div className="inspector" data-testid="inspector-box">
            <Inspector editor={editor} />
          </div>
        </PendingEditContext.Provider>,
      )

      const inspectorBox = host.querySelector<HTMLElement>('.inspector')
      expect(inspectorBox).not.toBeNull()
      vi.spyOn(inspectorBox as HTMLElement, 'getBoundingClientRect').mockReturnValue({
        left: 0, top: 0, right: 320, bottom: 500, width: 320, height: 500, x: 0, y: 0, toJSON: () => ({}),
      })
      const rows = [...host.querySelectorAll<HTMLElement>('[data-paint-row][data-paint-field="fills"]')]
      expect(rows.map(row => row.getAttribute('data-paint-id'))).toEqual(['fill-a', 'fill-b'])
      vi.spyOn(rows[0], 'getBoundingClientRect').mockReturnValue({
        left: 0, top: 100, right: 300, bottom: 140, width: 300, height: 40, x: 0, y: 100, toJSON: () => ({}),
      })
      vi.spyOn(rows[1], 'getBoundingClientRect').mockReturnValue({
        left: 0, top: 140, right: 300, bottom: 180, width: 300, height: 40, x: 0, y: 140, toJSON: () => ({}),
      })

      const handleA = rows[0].querySelector<HTMLButtonElement>('.paint-row-drag-handle')
      expect(handleA?.disabled).toBe(false)

      // Dragging fill-a slightly toward its own top (DOM slot 0) must NOT swap with sketch-instance-tint.
      await act(async () => {
        handleA?.dispatchEvent(pointerEvent('pointerdown', { clientX: 20, clientY: 120 }))
        handleA?.dispatchEvent(pointerEvent('pointermove', { clientX: 20, clientY: 105 }))
        handleA?.dispatchEvent(pointerEvent('pointerup', { clientX: 20, clientY: 105 }))
      })
      expect(editor.state.doc.nodes[frame.id].fills.map(f => f.id)).toEqual([
        SKETCH_INSTANCE_TINT_ID,
        'fill-a',
        'fill-b',
      ])

      // Dragging fill-a below fill-b (DOM slot 2) moves fill-a after fill-b while keeping tint at index 0.
      await act(async () => {
        handleA?.dispatchEvent(pointerEvent('pointerdown', { clientX: 20, clientY: 120 }))
        handleA?.dispatchEvent(pointerEvent('pointermove', { clientX: 20, clientY: 175 }))
        handleA?.dispatchEvent(pointerEvent('pointerup', { clientX: 20, clientY: 175 }))
      })
      expect(editor.state.doc.nodes[frame.id].fills.map(f => f.id)).toEqual([
        SKETCH_INSTANCE_TINT_ID,
        'fill-b',
        'fill-a',
      ])

      // Single real fill + leading tint disables drag handle (count = 1 editable fill).
      await act(async () => {
        editor.updateProperties([frame.id], target => {
          target.fills = [
            { ...paint('#007aff'), id: SKETCH_INSTANCE_TINT_ID },
            { ...paint('#ff0000'), id: 'only-real' },
          ]
        }, 'single real fill')
      })
      await render(
        <PendingEditContext.Provider value={editor}>
          <div className="inspector" data-testid="inspector-box">
            <Inspector editor={editor} />
          </div>
        </PendingEditContext.Provider>,
      )
      const singleHandle = host.querySelector<HTMLButtonElement>('[data-paint-id="only-real"] .paint-row-drag-handle')
      expect(singleHandle?.disabled).toBe(true)
    },
  )

  test('PaintRowShell cancels outside drag-delete on Escape and window blur', async () => {
    const onDelete = vi.fn()
    const onReorder = vi.fn()
    await render(
      <div className="inspector">
        <PaintRowShell
          field="fills" index={0} count={2} itemId="f1" selected={false}
          onSelect={() => {}} onReorder={onReorder} onCopy={() => {}} onPaste={() => {}}
          onDuplicate={() => {}} onDelete={onDelete} onUndo={() => {}} onRedo={() => {}}
        >
          <span>Fill 1</span>
        </PaintRowShell>
        <PaintRowShell
          field="fills" index={1} count={2} itemId="f2" selected={false}
          onSelect={() => {}} onReorder={onReorder} onCopy={() => {}} onPaste={() => {}}
          onDuplicate={() => {}} onDelete={onDelete} onUndo={() => {}} onRedo={() => {}}
        >
          <span>Fill 2</span>
        </PaintRowShell>
      </div>,
    )
    const inspector = host.querySelector<HTMLElement>('.inspector') as HTMLElement
    vi.spyOn(inspector, 'getBoundingClientRect').mockReturnValue({
      left: 100, top: 100, right: 360, bottom: 400, width: 260, height: 300, x: 100, y: 100, toJSON: () => ({}),
    })
    const handle = host.querySelector<HTMLButtonElement>('[data-paint-id="f1"] .paint-row-drag-handle') as HTMLButtonElement

    // Drag outside inspector, press Escape, then release pointer -> must NOT delete.
    await act(async () => {
      handle.dispatchEvent(pointerEvent('pointerdown', { clientX: 120, clientY: 120 }))
      handle.dispatchEvent(pointerEvent('pointermove', { clientX: 20, clientY: 120 }))
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      handle.dispatchEvent(pointerEvent('pointerup', { clientX: 20, clientY: 120 }))
    })
    expect(onDelete).not.toHaveBeenCalled()

    // Drag outside inspector, trigger window blur, then release pointer -> must NOT delete.
    await act(async () => {
      handle.dispatchEvent(pointerEvent('pointerdown', { clientX: 120, clientY: 120 }))
      handle.dispatchEvent(pointerEvent('pointermove', { clientX: 20, clientY: 120 }))
      window.dispatchEvent(new Event('blur'))
      handle.dispatchEvent(pointerEvent('pointerup', { clientX: 20, clientY: 120 }))
    })
    expect(onDelete).not.toHaveBeenCalled()

    // Drag outside inspector and release without Escape/blur -> deletes as expected.
    await act(async () => {
      handle.dispatchEvent(pointerEvent('pointerdown', { clientX: 120, clientY: 120 }))
      handle.dispatchEvent(pointerEvent('pointermove', { clientX: 20, clientY: 120 }))
      handle.dispatchEvent(pointerEvent('pointerup', { clientX: 20, clientY: 120 }))
    })
    expect(onDelete).toHaveBeenCalledTimes(1)
  })

  test('MultiStylePanel drag-reorders the dragged slot owner layer instead of the drop target layer', async () => {
    interfacePreference.set({ locale: 'en', uiMode: 'figma' })
    const doc = blank('Multi drag')
    const layerA = node('rectangle', 0, 0, 60, 60)
    layerA.fills = [
      { ...paint('#ff0000'), id: 'a-solid' },
      { ...paint('#0000ff', 'linear'), id: 'a-linear', stops: [{ offset: 0, color: '#0000ff' }, { offset: 1, color: '#00ff00' }] },
    ]
    const layerB = node('rectangle', 80, 0, 60, 60)
    layerB.fills = [
      { ...paint('#111111', 'linear'), id: 'b-linear', stops: [{ offset: 0, color: '#111111' }, { offset: 1, color: '#eeeeee' }] },
      { ...paint('#00aa00'), id: 'b-solid' },
    ]
    doc.nodes[layerA.id] = layerA
    doc.nodes[layerB.id] = layerB
    doc.pages[0].children = [layerA.id, layerB.id]
    const editor = makeEditor(doc)
    editor.select([layerA.id, layerB.id])

    await render(
      <PendingEditContext.Provider value={editor}>
        <MultiStylePanel editor={editor} nodes={[layerA, layerB]} field="fills" />
      </PendingEditContext.Provider>,
    )

    const cards = [...host.querySelectorAll<HTMLElement>('.property-card')]
    const card0Solid = cards.find(card => card.textContent?.includes('Fill 1 · Solid'))
    const card1Solid = cards.find(card => card.textContent?.includes('Fill 2 · Solid'))
    expect(card0Solid).toBeTruthy()
    expect(card1Solid).toBeTruthy()

    const store = new Map<string, string>()
    const dt = {
      effectAllowed: 'none',
      dropEffect: 'none',
      get types() { return [...store.keys()] },
      setData(type: string, val: string) { store.set(type, val) },
      getData(type: string) { return store.get(type) ?? '' },
    }
    const startEvent = new Event('dragstart', { bubbles: true, cancelable: true })
    Object.defineProperty(startEvent, 'dataTransfer', { value: dt })
    const dropEvent = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(dropEvent, 'dataTransfer', { value: dt })

    await act(async () => {
      card0Solid?.dispatchEvent(startEvent)
      card1Solid?.dispatchEvent(dropEvent)
    })

    // layerA owned 0:solid -> its fills are reordered; unrelated layerB is untouched.
    expect(editor.state.doc.nodes[layerA.id].fills.map(f => f.kind)).toEqual(['linear', 'solid'])
    expect(editor.state.doc.nodes[layerB.id].fills.map(f => f.kind)).toEqual(['linear', 'solid'])
  })

  test('Shift+X rejects plain Sketch group tint, preserves boolean group swap, and remaps swatch/color receipts', () => {
    const doc = blank('Shift+X group and receipts')
    doc.schemaVersion = 12
    const system = doc.designSystem = emptySystem()
    system.collections.theme = { name: 'Theme', modes: ['Light'], defaultMode: 'Light' }
    system.activeModes.theme = 'Light'
    system.variables['var-red'] = { name: 'Red', collection: 'theme', kind: 'color', values: { Light: '#ff0000' } }
    system.variables['var-blue'] = { name: 'Blue', collection: 'theme', kind: 'color', values: { Light: '#0000ff' } }
    const plainGroup = node('group', 0, 0, 100, 100)
    plainGroup.fills = [paint('#007aff')]
    plainGroup.strokes = []

    const rect = node('rectangle', 140, 0, 80, 80)
    rect.fills = [{ ...paint('#ff0000'), id: 'f0' }]
    rect.strokes = [{ ...stroke('#0000ff', 2), id: 's0', paint: { ...paint('#0000ff'), id: 'sp0' } }]
    rect.bindings = {
      'fills.0.color': 'var-red',
      'strokes.0.paint.color': 'var-blue',
    }
    system.sketchContainers = {
      nodeMetadata: {
        [rect.id]: {
          bindings: {
            'sketchSwatchID.fill.0': 'meta-swatch-red',
            'sketchSwatchID.fill.0.stop.1': 'meta-swatch-stop',
            'sketchSwatchID.border.0': 'meta-swatch-blue',
            'sketchAdaptableColor.fill.0': '{"meta":"red"}',
            'sketchAdaptableColor.border.0': '{"meta":"blue"}',
            'sketchColorModel.fill.0': '{"color":"#ff0000"}',
            'sketchColorModel.border.0': '{"color":"#0000ff"}',
            sketchUserDescription: 'keep-me',
          },
        },
      },
    }

    doc.nodes[plainGroup.id] = plainGroup
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [plainGroup.id, rect.id]

    const editor = makeEditor(doc)
    // Plain group with tint must be rejected by Shift+X.
    editor.select([plainGroup.id])
    expect(selectedPaintSwap(editor)).toBeNull()
    swapSelectionPaints(editor, 'swap-rejected')
    expect(editor.state.message).toBe('swap-rejected')
    expect(editor.state.doc.nodes[plainGroup.id].fills).toHaveLength(1)
    expect(editor.state.doc.nodes[plainGroup.id].fills[0].color).toBe('#007aff')
    expect(editor.state.doc.nodes[plainGroup.id].strokes).toHaveLength(0)

    // Rectangle swaps colors AND remaps variable bindings + all Sketch swatch/color receipts in nodeMetadata.
    editor.select([rect.id])
    swapSelectionPaints(editor, 'swap-rejected')
    const swapped = editor.state.doc.nodes[rect.id]
    expect(swapped.fills[0].color).toBe('#0000ff')
    expect(swapped.strokes[0].paint.color).toBe('#ff0000')
    expect(swapped.bindings).toEqual({
      'strokes.0.paint.color': 'var-red',
      'fills.0.color': 'var-blue',
    })
    const metaBindings = (editor.state.doc.designSystem?.sketchContainers?.nodeMetadata as
      Record<string, { bindings?: Record<string, string> }> | undefined)?.[rect.id]?.bindings
    expect(metaBindings).toEqual({
      'sketchSwatchID.border.0': 'meta-swatch-red',
      'sketchSwatchID.border.0.stop.1': 'meta-swatch-stop',
      'sketchSwatchID.fill.0': 'meta-swatch-blue',
      'sketchAdaptableColor.border.0': '{"meta":"red"}',
      'sketchAdaptableColor.fill.0': '{"meta":"blue"}',
      'sketchColorModel.border.0': '{"color":"#ff0000"}',
      'sketchColorModel.fill.0': '{"color":"#0000ff"}',
      sketchUserDescription: 'keep-me',
    })
  })

  test('F shortcut excludes sketch-instance-tint so hidden real fills restore without disabling container tint', () => {
    interfacePreference.set({ uiMode: 'sketch' })
    const doc = blank('Toggle fill excludes tint')
    const frame = node('frame', 0, 0, 120, 80)
    frame.fills = [
      { ...paint('#ff0000'), id: 'real-fill', visible: false },
      { ...paint('#007aff'), id: SKETCH_INSTANCE_TINT_ID, visible: true },
    ]
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]
    const editor = makeEditor(doc)
    editor.select([frame.id])

    // First F restores the hidden real fill while leaving container tint visible.
    toggleSketchPaintVisibility(editor, 'fills')
    expect(editor.state.doc.nodes[frame.id].fills.find(f => f.id === 'real-fill')?.visible).toBe(true)
    expect(editor.state.doc.nodes[frame.id].fills.find(f => f.id === SKETCH_INSTANCE_TINT_ID)?.visible).toBe(true)

    // Second F hides ONLY the real fill; container tint stays visible.
    toggleSketchPaintVisibility(editor, 'fills')
    expect(editor.state.doc.nodes[frame.id].fills.find(f => f.id === 'real-fill')?.visible).toBe(false)
    expect(editor.state.doc.nodes[frame.id].fills.find(f => f.id === SKETCH_INSTANCE_TINT_ID)?.visible).toBe(true)
  })
})
