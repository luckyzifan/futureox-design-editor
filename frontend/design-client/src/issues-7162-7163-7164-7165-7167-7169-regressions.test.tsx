// @vitest-environment jsdom
// Focused regression contracts for Round-14 P1 regressions #7162, #7163, #7164,
// #7165, #7167 (plus #7169 static/production boundaries covered in
// bundle-coldstart-4795.test.ts and renderer-bundle-coldstart.test.mjs).
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { MAX_CANVAS_ZOOM, MIN_CANVAS_ZOOM } from './canvas-camera'
import { canvasLayerFeedback } from './canvas-layer-feedback'
import { canvasMenuItems } from './canvas-menu-model'
import { Canvas } from './Canvas'
import { insertInstance } from './components'
import { emptySystem, installLibrary, uninstallLibrary } from './design-system'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { translate } from './geometry'
import { interfacePreference } from './interface-preference'
import { blank, defaultTextStyle, node, paint, uid } from './model'
import { multiEditVariantsStatus } from './multi-edit-variants'
import { replaceSelectionColor, resetSelectionColorOverrides, selectionColors } from './selection-colors'
import { querySelection } from './selection-queries'
import { previewLibraryResources, replaceLibraryInstances } from './sketch-library-replacement'
import type { Typography } from './sketch-shared-style'
import { updateSketchTextStyle } from './sketch-text-style'
import { ViewControls } from './ViewControls'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      useLayoutEffect(() => {
        props.onPresentation?.({ ...props, epoch: props.presentationEpoch ?? 0, pixelRatio: 1, managed: false })
      }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
      return <div data-testid="surface-boundary" />
    },
  }
})

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const editors: Editor[] = []
let root: Root | undefined
let host: HTMLDivElement | undefined

function makeEditor(doc = blank('R14')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

beforeEach(() => {
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  document.body.replaceChildren()
  if (typeof globalThis.ResizeObserver === 'undefined') {
    Object.defineProperty(globalThis, 'ResizeObserver', {
      configurable: true,
      writable: true,
      value: class { observe() {} disconnect() {} unobserve() {} },
    })
  }
  if (typeof globalThis.CSS === 'undefined') {
    Object.defineProperty(globalThis, 'CSS', {
      configurable: true,
      writable: true,
      value: { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, ch => `\\${ch}`) },
    })
  }
  if (typeof window.matchMedia !== 'function') {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    })
  }
})

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = undefined
  host?.remove()
  host = undefined
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

describe('#7162 Figma locked-layer protection and Sketch #6035 isolation', () => {
  test('Figma mode hides all resize/rotate handles and rejects drag, arrow nudge, flip, rotate, and transformSelection on locked layers and locked-ancestor children', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = blank('Figma Lock')
    const lockedRect = node('rectangle', 100, 120, 80, 60)
    lockedRect.locked = true
    const lockedGroup = node('group', 260, 120, 120, 80)
    lockedGroup.locked = true
    const nestedChild = node('rectangle', 10, 10, 60, 40)
    lockedGroup.children = [nestedChild.id]
    doc.nodes = { [lockedRect.id]: lockedRect, [lockedGroup.id]: lockedGroup, [nestedChild.id]: nestedChild }
    doc.pages[0].children = [lockedRect.id, lockedGroup.id]

    const editor = makeEditor(doc)
    editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
    expect(canvasLayerFeedback(editor.state.doc, editor.state.page, [lockedRect.id], editor.parentMap(), 'figma').readOnly).toBe(true)
    expect(canvasLayerFeedback(editor.state.doc, editor.state.page, [nestedChild.id], editor.parentMap(), 'figma').readOnly).toBe(true)

    Object.defineProperties(HTMLElement.prototype, {
      clientWidth: { configurable: true, get: () => 1000 },
      clientHeight: { configurable: true, get: () => 800 },
    })
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {},
    })
    HTMLElement.prototype.setPointerCapture = () => {}
    HTMLElement.prototype.hasPointerCapture = () => false
    HTMLElement.prototype.releasePointerCapture = () => {}
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)

    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => {
      editor.select([lockedRect.id])
      root?.render(<Canvas editor={editor} />)
      for (let i = 0; i < 6; i++) await Promise.resolve()
    })

    // Zero resize/rotate handles in Figma mode for locked layer
    expect(host.querySelector('[data-testid^="resize-"]')).toBeNull()
    expect(host.querySelector('[data-testid^="rotate-corner-"]')).toBeNull()

    const canvasEl = host.querySelector<HTMLElement>('[data-testid="canvas"]')
    expect(canvasEl).not.toBeNull()
    const beforeDoc = editor.state.doc
    const dispatchPointer = (type: string, x: number, y: number) => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 })
      Object.defineProperties(event, { pointerId: { value: 3 }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
      canvasEl?.dispatchEvent(event)
    }

    // Mouse drag on locked layer is rejected
    await act(async () => {
      dispatchPointer('pointerdown', 140, 150)
      dispatchPointer('pointermove', 260, 230)
      dispatchPointer('pointerup', 260, 230)
    })
    expect(editor.state.doc).toBe(beforeDoc)
    expect(editor.state.doc.nodes[lockedRect.id].transform[4]).toBe(100)

    // Arrow nudge and Shift+Arrow nudge are rejected
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', shiftKey: true, bubbles: true, cancelable: true }))
    })
    expect(editor.state.doc).toBe(beforeDoc)

    // transformSelection, flip-horizontal/vertical, rotate-180/90-* are ALL rejected
    editor.transformSelection(translate(50, 40))
    for (const command of ['flip-horizontal', 'flip-vertical', 'rotate-180', 'rotate-90-left', 'rotate-90-right'] as const) {
      await dispatchEditorCommand(editor, command)
    }
    expect(editor.state.doc).toBe(beforeDoc)
    expect(editor.canUndo).toBe(false)

    // Same strict lock protection for child inside a locked ancestor
    await act(async () => {
      editor.select([nestedChild.id])
      for (let i = 0; i < 4; i++) await Promise.resolve()
    })
    expect(host.querySelector('[data-testid^="resize-"]')).toBeNull()
    editor.transformSelection(translate(25, 25))
    await dispatchEditorCommand(editor, 'flip-horizontal')
    await dispatchEditorCommand(editor, 'rotate-90-right')
    expect(editor.state.doc).toBe(beforeDoc)
  })

  test('Sketch mode preserves #6035 locked-only transform and still blocks mixed locked+unlocked selections', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Sketch Lock Isolation')
    const lockedRect = node('rectangle', 50, 60, 80, 40)
    lockedRect.locked = true
    const unlockedRect = node('rectangle', 200, 60, 80, 40)
    doc.nodes = { [lockedRect.id]: lockedRect, [unlockedRect.id]: unlockedRect }
    doc.pages[0].children = [lockedRect.id, unlockedRect.id]

    const editor = makeEditor(doc)
    expect(canvasLayerFeedback(editor.state.doc, editor.state.page, [lockedRect.id], editor.parentMap(), 'sketch').readOnly).toBe(false)
    expect(canvasLayerFeedback(editor.state.doc, editor.state.page, [lockedRect.id, unlockedRect.id], editor.parentMap(), 'sketch').readOnly).toBe(true)

    editor.select([lockedRect.id])
    editor.transformSelection(translate(30, 20))
    expect(editor.state.doc.nodes[lockedRect.id].transform[4]).toBeCloseTo(80, 4)
    expect(editor.state.doc.nodes[lockedRect.id].transform[5]).toBeCloseTo(80, 4)

    const beforeMixed = editor.state.doc
    editor.select([lockedRect.id, unlockedRect.id])
    editor.transformSelection(translate(40, 0))
    await dispatchEditorCommand(editor, 'flip-horizontal')
    expect(editor.state.doc).toBe(beforeMixed)
  })
})

describe('#7163 Replace Library preserves remapped color variable bindings without regressing #6868', () => {
  function makeLibrary(id: string, name: string, textColor: string, fontSize: number, swatchColor: string) {
    const doc = blank(name)
    doc.id = id
    doc.schemaVersion = 38
    const sys = doc.designSystem = emptySystem()
    sys.collections.c = { name: 'Colors', modes: ['Light'], defaultMode: 'Light' }
    sys.activeModes.c = 'Light'
    const swatchId = uid()
    sys.variables[swatchId] = { name: 'Brand/Accent', kind: 'color', collection: 'c', values: { Light: swatchColor } }
    const textStyleId = uid()
    sys.styles[textStyleId] = {
      name: 'Typography/Body',
      kind: 'text',
      value: { ...defaultTextStyle(), fontSize, color: textColor, includeColor: true } satisfies Typography,
    }
    const card = node('frame', 0, 0, 160, 80)
    card.name = 'Card'
    card.component = { variants: {}, properties: {} }
    const title = node('text', 8, 8, 120, 24)
    title.name = 'Title'
    title.componentKey = 'title-key'
    title.text = 'Hello'
    card.children = [title.id]
    doc.nodes = { [card.id]: card, [title.id]: title }
    doc.pages[0].children = [card.id]
    return { doc, id, cardId: card.id, textStyleId, swatchId }
  }

  test('replaceLibraryInstances retains remapped fills.0.color bindings on both instance overrides and direct text layers', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const libA = makeLibrary(uid(), 'LibA', '#111111', 14, '#ff0000')
    const libB = makeLibrary(uid(), 'LibB', '#222222', 18, '#00ff00')
    const consumer = blank('Consumer')
    consumer.schemaVersion = 38
    installLibrary(consumer, { format: 'forma-library', id: libA.id, name: 'LibA', version: 1, digest: 'a', document: libA.doc })
    installLibrary(consumer, { format: 'forma-library', id: libB.id, name: 'LibB', version: 1, digest: 'b', document: libB.doc })

    const localCardB = consumer.designSystem?.libraries[libB.id].nodeMap[libB.cardId]
    expect(localCardB).toBeDefined()
    const instId = insertInstance(consumer, localCardB as string, consumer.pages[0].id, { x: 0, y: 0 })
    const inst = consumer.nodes[instId].instance
    expect(inst).toBeDefined()
    if (inst) {
      inst.overrides['title-key'] = {
        styleRefs: { textStyle: `${libA.id}/${libA.textStyleId}` },
        bindings: { 'fills.0.color': `${libA.id}/${libA.swatchId}` },
        fills: [paint('#ff0000')],
        fontSize: 14,
      }
    }

    const directText = node('text', 0, 120, 120, 30)
    directText.text = 'Direct'
    directText.fontSize = 14
    directText.fills = [paint('#ff0000')]
    directText.styleRefs = { textStyle: `${libA.id}/${libA.textStyleId}` }
    directText.bindings = { 'fills.0.color': `${libA.id}/${libA.swatchId}` }
    consumer.nodes[directText.id] = directText
    consumer.pages[0].children.push(directText.id)

    const editor = makeEditor(consumer)
    const base = editor.authoredDocument
    const rows = previewLibraryResources(base, libA.id, libB.id, 'all')
    expect(replaceLibraryInstances(editor, base, libA.id, libB.id, rows)).toBe(true)

    const after = editor.authoredDocument
    const ov = after.nodes[instId].instance?.overrides['title-key']
    expect((ov?.styleRefs as Record<string, string>)?.textStyle).toBe(`${libB.id}/${libB.textStyleId}`)
    expect((ov?.bindings as Record<string, string>)?.['fills.0.color']).toBe(`${libB.id}/${libB.swatchId}`)
    expect(ov?.fontSize).toBe(18)

    expect(after.nodes[directText.id].styleRefs?.textStyle).toBe(`${libB.id}/${libB.textStyleId}`)
    expect(after.nodes[directText.id].bindings?.['fills.0.color']).toBe(`${libB.id}/${libB.swatchId}`)
    expect(after.nodes[directText.id].fontSize).toBe(18)

    expect(editor.change('Uninstall LibA', d => { uninstallLibrary(d, libA.id) }).status).toBe('committed')
  })

  test('#6868 non-regression: updateSketchTextStyle still clears conflicting consumer fill bindings', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('UpdateTextStyle')
    doc.schemaVersion = 42
    const sys = doc.designSystem = emptySystem()
    sys.collections.c = { name: 'Tokens', modes: ['m'], defaultMode: 'm' }
    sys.variables.red = { name: 'Red', kind: 'color', collection: 'c', values: { m: '#ef4444' } }
    sys.styles.body = { name: 'Body', kind: 'text', value: { ...defaultTextStyle(), fontSize: 14, color: '#111111', includeColor: true } }
    const source = node('text', 0, 0, 120, 30)
    source.text = 'Source'
    source.fontSize = 20
    source.fills = [paint('#10b981')]
    source.styleRefs = { textStyle: 'body' }
    source.sketchTextStyleOverridden = true
    const consumer = node('text', 0, 50, 120, 30)
    consumer.text = 'Consumer'
    consumer.fontSize = 14
    consumer.fills = [paint('#ef4444')]
    consumer.styleRefs = { textStyle: 'body' }
    consumer.bindings = { 'fills.0.color': 'red' }
    doc.nodes = { [source.id]: source, [consumer.id]: consumer }
    doc.pages[0].children = [source.id, consumer.id]

    const editor = makeEditor(doc)
    editor.select([source.id])
    expect(updateSketchTextStyle(editor)).toBe(true)
    expect(editor.state.doc.nodes[consumer.id].fills[0].color).toBe('#10b981')
    expect(editor.state.doc.nodes[consumer.id].bindings?.['fills.0.color']).toBeUndefined()
  })
})

describe('#7164 Selection Colors textStyle/textRuns link & detach without regressing #6778', () => {
  test('keeps explicit rich text colors local, links actual shared Sketch base fills, and preserves textStyle when detaching a color variable (#6778)', () => {
    const doc = blank('SelectionColors TextStyle')
    doc.schemaVersion = 38
    const sys = doc.designSystem = emptySystem()
    sys.collections.c = { name: 'C', modes: ['m'], defaultMode: 'm' }
    sys.variables.accent = { name: 'Accent', kind: 'color', collection: 'c', values: { m: '#2563eb' } }
    sys.styles.body = { name: 'Body', kind: 'text', value: { ...defaultTextStyle(), fontSize: 20, color: '#ff0000', includeColor: true } }

    // 1. Rich text under shared textStyle without color variable binding (#5151.5)
    const rich = node('text', 0, 0, 120, 30)
    rich.text = 'Hello'
    rich.textRuns = [{ start: 0, end: 5, color: '#ff0000' }]
    rich.styleRefs = { textStyle: 'body' }

    // 2. Rich text with shared textStyle + explicit color variable on textRuns.0.color (#6778)
    const bound = node('text', 0, 50, 120, 30)
    bound.text = 'World'
    bound.textRuns = [{ start: 0, end: 5, color: '#2563eb' }]
    bound.styleRefs = { textStyle: 'body' }
    bound.bindings = { 'textRuns.0.color': 'accent' }

    // 3. Plain text with Sketch textStyle color
    const plain = node('text', 0, 100, 120, 30)
    plain.text = 'Plain'
    plain.fills = [paint('#ff0000')]
    plain.styleRefs = { textStyle: 'body' }

    doc.nodes = { [rich.id]: rich, [bound.id]: bound, [plain.id]: plain }
    doc.pages[0].children = [rich.id, bound.id, plain.id]

    const richGroups = selectionColors(doc, [rich.id], { separateStyles: true })
    const red = richGroups.find(g => g.color === '#ff0000')
    expect(red?.styleId).toBeUndefined()
    expect(red?.uses[0].linked).toBe(false)

    const editRich = structuredClone(doc)
    replaceSelectionColor(editRich.nodes[rich.id], red?.uses ?? [], '#00ff00', false, editRich)
    expect(editRich.nodes[rich.id].styleRefs?.textStyle).toBe('body')
    expect(editRich.nodes[rich.id].textRuns?.[0].color).toBe('#00ff00')

    // #6778: detaching color variable on textRuns.0.color keeps styleRefs.textStyle intact
    const boundGroups = selectionColors(doc, [bound.id], { separateVariables: true, separateStyles: true })
    const blue = boundGroups.find(g => g.color === '#2563eb')
    expect(blue?.variable).toBe('accent')
    expect(blue?.styleId).toBeUndefined()
    const detachBound = structuredClone(doc)
    replaceSelectionColor(detachBound.nodes[bound.id], blue?.uses ?? [], '#2563eb', true, detachBound)
    expect(detachBound.nodes[bound.id].bindings?.['textRuns.0.color']).toBeUndefined()
    expect(detachBound.nodes[bound.id].styleRefs?.textStyle).toBe('body')

    // Plain Sketch text fill resolves to textStyle and resets color from textStyle
    const plainGroups = selectionColors(doc, [plain.id], { separateStyles: true })
    const plainGroup = plainGroups.find(g => g.color === '#ff0000')
    expect(plainGroup?.styleId).toBe('body')
    expect(plainGroup?.uses[0].linked).toBe(true)
    const resetDoc = structuredClone(doc)
    resetDoc.nodes[plain.id].fills[0].color = '#123456'
    resetSelectionColorOverrides(resetDoc, resetDoc.nodes[plain.id], plainGroup?.uses ?? [])
    expect(resetDoc.nodes[plain.id].fills[0].color).toBe('#ff0000')
  })
})

describe('#7165 ViewControls ViewZoomNumberField clamps finite values below 1%', () => {
  test('finite sub-minimum zoom values clamp to MIN_CANVAS_ZOOM on Enter, close menu, and keep non-numeric rejection', async () => {
    const canvas = document.createElement('div')
    canvas.dataset.testid = 'canvas'
    canvas.tabIndex = -1
    document.body.append(canvas)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => { cb(0); return 1 })

    const editor = makeEditor(blank('ZoomClamp'))
    editor.set({ view: { x: 0, y: 0, zoom: 1 } })
    await act(async () => {
      root?.render(<ViewControls editor={editor} size={{ width: 1200, height: 800 }} fit={() => {}} />)
    })
    const details = host.querySelector<HTMLDetailsElement>('details.view-menu')
    const spin = () => host?.querySelector<HTMLInputElement>('.view-menu-body input[role="spinbutton"]')
    expect(details).not.toBeNull()

    const submitValue = async (raw: string) => {
      await act(async () => {
        if (details) {
          details.open = true
          details.dispatchEvent(new Event('toggle'))
        }
      })
      await act(async () => {
        const input = spin()
        if (!input) return
        input.focus()
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, raw)
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
      await act(async () => {
        spin()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      })
    }

    await submitValue('0.1')
    expect(editor.state.view.zoom).toBe(MIN_CANVAS_ZOOM)
    expect(details?.open).toBe(false)
    expect(spin()?.validity.customError).toBe(false)
    expect(document.activeElement).toBe(canvas)

    await submitValue('99999')
    expect(editor.state.view.zoom).toBe(MAX_CANVAS_ZOOM)
    expect(details?.open).toBe(false)

    await submitValue('not-a-number')
    expect(editor.state.view.zoom).toBe(MAX_CANVAS_ZOOM)
    expect(details?.open).toBe(true)
    expect(spin()?.validity.customError).toBe(true)

    rafSpy.mockRestore()
  })
})

describe('#7167 multi-edit-variants and querySelection reuse parentMap without redundant scans', () => {
  test('querySelection accepts external parentMap and multiEditVariantsStatus updates cleanly after edits', () => {
    const doc = blank('Perf')
    const f1 = node('frame', 0, 0, 200, 200)
    const f2 = node('frame', 260, 0, 200, 200)
    const r1 = node('rectangle', 10, 10, 40, 40)
    r1.name = 'CardItem'
    const r2 = node('rectangle', 10, 10, 40, 40)
    r2.name = 'CardItem'
    f1.children = [r1.id]
    f2.children = [r2.id]
    doc.nodes = { [f1.id]: f1, [f2.id]: f2, [r1.id]: r1, [r2.id]: r2 }
    doc.pages[0].children = [f1.id, f2.id]

    const editor = makeEditor(doc)
    editor.select([r1.id])
    const parents = editor.parentMap()
    expect(querySelection(editor.state.doc, editor.state.page, [r1.id], 'matching', 'figma', parents)).toEqual([r1.id, r2.id])

    const status1 = multiEditVariantsStatus(editor)
    expect(status1.available).toBe(true)
    expect(status1.kind).toBe('frames')
    expect(status1.targets).toEqual([r1.id, r2.id])
    expect(canvasMenuItems(editor).some(item => item.command === 'toggle-multi-edit-variants')).toBe(true)

    // Cache invalidates immediately when matching sibling is renamed
    editor.update([r2.id], { name: 'RenamedItem' }, 'Rename')
    const status2 = multiEditVariantsStatus(editor)
    expect(status2.available).toBe(false)
  })
})
