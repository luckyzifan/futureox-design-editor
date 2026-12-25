// Comprehensive regression suite for Issue #1529:
// Figma & Sketch 2025.1.3 keyboard shortcuts, macOS Option outputs, rich-text formatting,
// Figma (+10,+10) Cmd+D, instance drill-down, frame-title inline rename, outline-stroke on text/containers,
// 90/180 rotation, Sketch two-digit opacity, single-layer shape masks, Ignore Underlying Mask,
// unblocked Scissors/Offset/Text-on-Path, Open Path, and relaxed .sketch Join.
import { readFileSync } from 'node:fs'
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { parseDocumentJson } from './document-compact-json'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import App from './App'
import { Canvas } from './Canvas'
import { CanvasTextEditor } from './TextEditor'
import { canvasContextItems, canvasMenuItems } from './canvas-menu-model'
import { componentFixture, originNode } from './component-fixtures'
import { dispatchEditorCommand } from './editor-commands'
import { dispatchEditorShortcut } from './editor-shortcuts'
import { Editor } from './engine'
import { VectorEngine, forma_decode_json, forma_encode_json, geometry_json } from './generated/design-kernel/design_kernel'
import { apply, worldMatrix } from './geometry'
import { applyInterfaceLayout, sketchToolMenu, sketchToolbarSupportsTool } from './interface-layout'
import { interfacePreference } from './interface-preference'
import type { KernelOptions } from './kernel/client'
import * as localStore from './local-store'
import { blank, node, paint, stroke, type DesignDocument, type DesignNode } from './model'
import { pathNetwork } from './path-network'
import { PendingEditContext } from './pending-edit-context'
import { shortcutPreference } from './shortcut-preference'
import { resolveShortcut, type ShortcutContext } from './shortcut-profiles'
import * as startupPreview from './startup-preview'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      useLayoutEffect(() => {
        props.onPresentation?.({
          ...props,
          epoch: props.presentationEpoch!,
          pixelRatio: 1,
          managed: false,
        })
      }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
      return <div data-testid="surface-boundary" />
    },
  }
})

const chromeCss = readFileSync(new URL('./styles.css', import.meta.url), 'utf8')
const figmaMac: ShortcutContext = { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma' }
const sketchMac: ShortcutContext = { profile: 'sketch-like', platform: 'mac', desktop: true, uiMode: 'sketch' }

let dom: JSDOM
let root: Root
let mount: HTMLDivElement
const editors: Editor[] = []

function roundtripFd(doc: DesignDocument): DesignDocument {
  return parseDocumentJson(forma_decode_json(forma_encode_json(JSON.stringify(doc)))) as DesignDocument
}

function makeEditor(doc: DesignDocument): Editor {
  const instance = new Editor(doc)
  Object.assign(instance, {
    runGeometry: async (payload: unknown) => JSON.parse(geometry_json(JSON.stringify(payload))),
  })
  editors.push(instance)
  return instance
}

class RealWasmExportWorker {
  onmessage?: (event: { data: Record<string, unknown> }) => void
  private engine = new VectorEngine()
  private terminated = false
  postMessage(request: { id: number; document?: string; options: KernelOptions }) {
    queueMicrotask(() => {
      if (this.terminated) return
      try {
        if (request.document) this.engine.load_document(request.document)
        const region = request.options.exportRegion
        if (!region) throw new Error('Expected exportRegion')
        const bytes = this.engine.render_region_png(JSON.stringify({
          pageId: request.options.pageId,
          ...region,
          rasterProfile: request.options.rasterProfile,
          colorOutput: request.options.colorOutput,
        })).slice()
        this.onmessage?.({ data: { id: request.id, buffer: bytes.buffer, stats: JSON.parse(this.engine.stats()), backend: 'cpu' } })
      } catch (error) {
        this.onmessage?.({ data: { id: request.id, error: String(error) } })
      }
    })
  }
  terminate() {
    if (!this.terminated) {
      this.terminated = true
      this.engine.free()
    }
  }
}

function keyEvent(
  key: string,
  init: KeyboardEventInit & { code?: string; keyCode?: number } = {},
) {
  const code = init.code ?? (key.length === 1 && /[a-z]/i.test(key)
    ? `Key${key.toUpperCase()}`
    : /^\d$/.test(key) ? `Digit${key}` : key)
  const event = new dom.window.KeyboardEvent('keydown', {
    key,
    code,
    bubbles: true,
    cancelable: true,
    ...init,
  })
  if (init.keyCode !== undefined) Object.defineProperty(event, 'keyCode', { value: init.keyCode })
  return event
}

async function pressKey(
  target: EventTarget,
  key: string,
  init: KeyboardEventInit & { code?: string; keyCode?: number } = {},
) {
  const event = keyEvent(key, init)
  await act(async () => { target.dispatchEvent(event) })
  return event
}

function pointerEvent(
  target: Element,
  type: string,
  x: number,
  y: number,
  init: MouseEventInit & { pointerId?: number } = {},
) {
  const event = new dom.window.MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    button: 0,
    buttons: type === 'pointerup' ? 0 : 1,
    clientX: x,
    clientY: y,
    ...init,
  })
  Object.defineProperty(event, 'pointerId', { configurable: true, value: init.pointerId ?? 1 })
  Object.defineProperty(event, 'isPrimary', { configurable: true, value: true })
  target.dispatchEvent(event)
  return event
}

beforeEach(async () => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of [
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement',
    'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'HTMLCanvasElement',
    'SVGElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'FocusEvent',
    'localStorage', 'getComputedStyle',
  ]) {
    vi.stubGlobal(name, name === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[name])
  }
  vi.stubGlobal('Worker', RealWasmExportWorker)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('CSS', { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, c => `\\${c}`) })
  ;(dom.window as unknown as { matchMedia: unknown }).matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 0) as unknown as number)
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id))
  dom.window.HTMLElement.prototype.scrollTo = function () {}
  dom.window.Element.prototype.setPointerCapture = function () {}
  dom.window.Element.prototype.hasPointerCapture = function () { return false }
  dom.window.Element.prototype.releasePointerCapture = function () {}
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 },
    clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {},
  })
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.spyOn(localStore, 'localOpen').mockResolvedValue(null)
  vi.spyOn(localStore, 'localList').mockResolvedValue([])
  vi.spyOn(localStore.SaveCoordinator.prototype, 'save').mockResolvedValue()
  vi.spyOn(localStore, 'localSelect').mockResolvedValue()
  vi.spyOn(startupPreview, 'readStartupPreview').mockResolvedValue(undefined)
  Object.defineProperty(dom.window.navigator, 'platform', { configurable: true, value: 'MacIntel' })

  const style = document.createElement('style')
  style.textContent = chromeCss
  document.head.append(style)

  localStorage.clear()
  interfacePreference.reset()
  shortcutPreference.set('figma-like')
  mount = document.createElement('div')
  document.body.append(mount)
  root = (await import('react-dom/client')).createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
  shortcutPreference.set('figma-like')
  dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('Issue #1529 — Figma & Sketch 2025.1.3 Shortcuts and Canvas Operations', () => {
  test('Figma alignment, distribution, and tidy shortcuts resolve macOS Option symbols and respect text inputs', async () => {
    const doc = blank('Figma Align & Tidy 1529')
    const a = node('rectangle', 10, 15, 40, 30)
    const b = node('rectangle', 90, 65, 40, 30)
    const c = node('rectangle', 230, 140, 40, 30)
    doc.nodes = { [a.id]: a, [b.id]: b, [c.id]: c }
    doc.pages[0].children = [a.id, b.id, c.id]
    const editor = makeEditor(doc)
    editor.select([a.id, b.id, c.id])

    const expectedOptionMap: readonly [string, string, boolean, string][] = [
      ['å', 'KeyA', false, 'align-left'],
      ['∂', 'KeyD', false, 'align-right'],
      ['∑', 'KeyW', false, 'align-top'],
      ['ß', 'KeyS', false, 'align-bottom'],
      ['˙', 'KeyH', false, 'align-horizontal-center'],
      ['√', 'KeyV', false, 'align-vertical-center'],
      ['˙', 'KeyH', true, 'distribute-horizontal'],
      ['√', 'KeyV', true, 'distribute-vertical'],
      ['†', 'KeyT', true, 'tidy-selection'],
    ]
    for (const [glyph, code, ctrlKey, command] of expectedOptionMap) {
      expect(resolveShortcut(keyEvent(glyph, { code, altKey: true, ctrlKey }), figmaMac)?.command).toBe(command)
    }

    // Input focus must never swallow Option characters.
    const textInput = document.createElement('input')
    document.body.append(textInput)
    const inputEvt = keyEvent('å', { code: 'KeyA', altKey: true })
    Object.defineProperty(inputEvt, 'target', { value: textInput })
    expect(await dispatchEditorShortcut(editor, inputEvt, figmaMac)).toBe(false)
    expect(inputEvt.defaultPrevented).toBe(false)
    textInput.remove()

    // Execute real alignment, distribution, and tidy-up on selected layers.
    await dispatchEditorShortcut(editor, keyEvent('∑', { code: 'KeyW', altKey: true }), figmaMac)
    expect([a.id, b.id, c.id].map(id => editor.state.doc.nodes[id].transform[5])).toEqual([15, 15, 15])

    await dispatchEditorShortcut(editor, keyEvent('˙', { code: 'KeyH', altKey: true, ctrlKey: true }), figmaMac)
    expect(editor.state.doc.nodes[b.id].transform[4]).toBeCloseTo(120, 5)

    // Perturb positions, then run Ctrl+Alt+T (tidy-selection) and verify equalized gaps + undo.
    editor.update([b.id], { transform: [1, 0, 0, 1, 70, 18] }, 'perturb b')
    const beforeTidy = editor.state.doc
    await dispatchEditorShortcut(editor, keyEvent('†', { code: 'KeyT', altKey: true, ctrlKey: true }), figmaMac)
    const xs = [a.id, b.id, c.id].map(id => editor.state.doc.nodes[id].transform[4])
    expect(xs[1] - xs[0]).toBeCloseTo(xs[2] - xs[1], 5)
    editor.undo()
    expect(editor.state.doc).toEqual(beforeTidy)
  })

  test('Figma view outlines (Shift+O / Mod+Y), detach instance (⌥⌘B), swap fills/strokes (Shift+X), and booleans (⌥⇧U/S/I/E)', async () => {
    const { doc, ids } = componentFixture()
    const s1 = node('rectangle', 200, 20, 60, 60)
    s1.fills = [paint('#ff3366')]
    s1.strokes = [stroke('#112233', 2)]
    const s2 = node('rectangle', 230, 40, 60, 60)
    s2.fills = [paint('#3366ff')]
    doc.nodes[s1.id] = s1
    doc.nodes[s2.id] = s2
    doc.pages[0].children.push(s1.id, s2.id)
    const editor = makeEditor(doc)

    // Shift+O and Mod+Y toggle outlines in Figma mode, while Mod+Y in Sketch macOS stays create-component.
    expect(Boolean(editor.state.outlines)).toBe(false)
    await dispatchEditorShortcut(editor, keyEvent('O', { code: 'KeyO', shiftKey: true }), figmaMac)
    expect(editor.state.outlines).toBe(true)
    await dispatchEditorShortcut(editor, keyEvent('y', { code: 'KeyY', metaKey: true }), figmaMac)
    expect(editor.state.outlines).toBe(false)
    expect(resolveShortcut(keyEvent('y', { code: 'KeyY', metaKey: true }), sketchMac)?.command).toBe('create-component')

    // ⌥⌘B (Mod+Alt+B / '∫') detaches a Component Instance in Figma mode.
    editor.select([ids.a])
    expect(editor.state.doc.nodes[ids.a].instance).toBeDefined()
    await dispatchEditorShortcut(editor, keyEvent('∫', { code: 'KeyB', metaKey: true, altKey: true }), figmaMac)
    expect(editor.state.doc.nodes[ids.a].instance).toBeUndefined()
    editor.undo()
    expect(editor.state.doc.nodes[ids.a].instance).toBeDefined()

    // Shift+X swaps fills and strokes in BOTH Figma and Sketch modes.
    editor.select([s1.id])
    await dispatchEditorShortcut(editor, keyEvent('X', { code: 'KeyX', shiftKey: true }), figmaMac)
    expect(editor.state.doc.nodes[s1.id].fills[0].color).toBe('#112233')
    expect(editor.state.doc.nodes[s1.id].strokes[0].paint.color).toBe('#ff3366')
    interfacePreference.set({ uiMode: 'sketch' })
    await dispatchEditorShortcut(editor, keyEvent('X', { code: 'KeyX', shiftKey: true }), sketchMac)
    expect(editor.state.doc.nodes[s1.id].fills[0].color).toBe('#ff3366')
    expect(editor.state.doc.nodes[s1.id].strokes[0].paint.color).toBe('#112233')
    interfacePreference.set({ uiMode: 'figma' })

    // Figma Boolean shortcuts ⌥⇧U / ⌥⇧S / ⌥⇧I / ⌥⇧E (and ⌥⇧A remains remove-auto-layout).
    expect(resolveShortcut(keyEvent('Å', { code: 'KeyA', altKey: true, shiftKey: true }), figmaMac)?.command).toBe('remove-auto-layout')
    const boolCases: readonly [string, string, 'union' | 'subtract' | 'intersect' | 'exclude'][] = [
      ['¨', 'KeyU', 'union'],
      ['Í', 'KeyS', 'subtract'],
      ['ˆ', 'KeyI', 'intersect'],
      ['´', 'KeyE', 'exclude'],
    ]
    for (const [glyph, code, op] of boolCases) {
      editor.select([s1.id, s2.id])
      await dispatchEditorShortcut(editor, keyEvent(glyph, { code, altKey: true, shiftKey: true }), figmaMac)
      const [boolId] = editor.state.selection
      expect(editor.state.doc.nodes[boolId].booleanOperation).toBe(op)
      expect(roundtripFd(editor.state.doc).nodes[boolId].booleanOperation).toBe(op)
      editor.undo()
    }
  })

  test('Rich-text shortcuts (⌘B, ⌘I, ⌘U, ⇧⌘X) work in TextEditor and on Canvas text selection in both Figma & Sketch', async () => {
    const doc = blank('Rich Text 1529')
    const txt = node('text', 20, 20, 160, 40)
    txt.text = 'Hello World'
    const rect = node('rectangle', 20, 80, 80, 40)
    doc.nodes = { [txt.id]: txt, [rect.id]: rect }
    doc.pages[0].children = [txt.id, rect.id]
    const editor = makeEditor(doc)

    // 1. Non-text selection ignores Mod+B/I/U and Mod+Shift+X without preventDefault or history writes.
    editor.select([rect.id])
    const beforeRect = editor.state.doc
    for (const [k, code, shiftKey] of [['b', 'KeyB', false], ['i', 'KeyI', false], ['u', 'KeyU', false], ['X', 'KeyX', true]] as const) {
      const evt = keyEvent(k, { code, metaKey: true, shiftKey })
      expect(await dispatchEditorShortcut(editor, evt, figmaMac)).toBe(false)
      expect(evt.defaultPrevented).toBe(false)
    }
    expect(editor.state.doc).toBe(beforeRect)

    // 2. Selected text layer on Canvas toggles Bold, Italic, Underline, Strikethrough in both Figma & Sketch.
    for (const [mode, ctx] of [['figma', figmaMac], ['sketch', sketchMac]] as const) {
      interfacePreference.set({ uiMode: mode })
      editor.select([txt.id])
      await dispatchEditorShortcut(editor, keyEvent('b', { code: 'KeyB', metaKey: true }), ctx)
      expect(editor.state.doc.nodes[txt.id].textStyle?.weight).toBe(700)
      await dispatchEditorShortcut(editor, keyEvent('i', { code: 'KeyI', metaKey: true }), ctx)
      expect(editor.state.doc.nodes[txt.id].textRuns?.some(r => r.italic)).toBe(true)
      await dispatchEditorShortcut(editor, keyEvent('u', { code: 'KeyU', metaKey: true }), ctx)
      expect(editor.state.doc.nodes[txt.id].textRuns?.some(r => r.underline)).toBe(true)
      await dispatchEditorShortcut(editor, keyEvent('X', { code: 'KeyX', metaKey: true, shiftKey: true }), ctx)
      expect(editor.state.doc.nodes[txt.id].textRuns?.some(r => r.strikethrough)).toBe(true)
      // Toggle back off cleanly.
      await dispatchEditorShortcut(editor, keyEvent('X', { code: 'KeyX', metaKey: true, shiftKey: true }), ctx)
      await dispatchEditorShortcut(editor, keyEvent('u', { code: 'KeyU', metaKey: true }), ctx)
      await dispatchEditorShortcut(editor, keyEvent('i', { code: 'KeyI', metaKey: true }), ctx)
      await dispatchEditorShortcut(editor, keyEvent('b', { code: 'KeyB', metaKey: true }), ctx)
      expect(editor.state.doc.nodes[txt.id].textStyle?.weight).toBe(400)
    }

    // 3. Inline CanvasTextEditor handles ⌘B, ⌘I, ⌘U, ⇧⌘X on a selected range in Figma mode too!
    interfacePreference.set({ uiMode: 'figma' })
    let closed = false
    await act(async () => {
      root.render(
        <CanvasTextEditor
          document={editor.state.doc}
          node={editor.state.doc.nodes[txt.id]}
          editor={editor}
          matrix={[1, 0, 0, 1, 20, 20]}
          viewport={{ width: 1000, height: 800 }}
          onPreview={() => {}}
          onClose={() => { closed = true }}
        />,
      )
    })
    const textarea = mount.querySelector<HTMLTextAreaElement>('textarea')!
    expect(textarea).not.toBeNull()
    await act(async () => {
      textarea.focus()
      textarea.setSelectionRange(0, 5)
      textarea.dispatchEvent(new dom.window.Event('select', { bubbles: true }))
    })
    await pressKey(textarea, 'b', { code: 'KeyB', metaKey: true })
    await pressKey(textarea, 'i', { code: 'KeyI', metaKey: true })
    await pressKey(textarea, 'u', { code: 'KeyU', metaKey: true })
    await pressKey(textarea, 'X', { code: 'KeyX', metaKey: true, shiftKey: true })
    await pressKey(textarea, 'Escape', { code: 'Escape' })
    expect(closed).toBe(true)
    const committed = editor.state.doc.nodes[txt.id]
    expect(committed.textRuns?.some(r => r.start === 0 && r.end === 5 && r.weight === 700 && r.italic && r.underline && r.strikethrough)).toBe(true)
    expect(roundtripFd(editor.state.doc).nodes[txt.id].textRuns?.[0]).toMatchObject({ weight: 700, italic: true, underline: true, strikethrough: true })
  })

  test('Figma Cmd+D offsets ordinary layers (+10,+10), Outline Stroke outlines text & stroked frames, and Rotate 90/180 works', async () => {
    interfacePreference.set({ uiMode: 'figma' })
    const doc = blank('Figma Ops 1529')
    const shape = node('rectangle', 30, 40, 80, 50)
    const headline = node('text', 30, 120, 140, 36)
    headline.text = 'Vectorize'
    const strokedFrame = node('frame', 220, 40, 120, 90)
    strokedFrame.strokes = [stroke('#224488', 4)]
    doc.nodes = { [shape.id]: shape, [headline.id]: headline, [strokedFrame.id]: strokedFrame }
    doc.pages[0].children = [shape.id, headline.id, strokedFrame.id]
    const editor = makeEditor(doc)

    // 1. Figma 126 Cmd+D duplicates top-level ordinary layers in place, repeats an Alt-drag offset, and offsets nested layers (+10, +10).
    editor.select([shape.id])
    await dispatchEditorShortcut(editor, keyEvent('d', { code: 'KeyD', metaKey: true }), figmaMac)
    const copy1 = editor.state.selection[0]
    expect(copy1).not.toBe(shape.id)
    expect(worldMatrix(editor.state.doc, copy1).slice(4)).toEqual([30, 40])
    editor.undo()
    editor.select([shape.id])
    editor.begin('drag copy')
    const [dragCopy] = editor.moveDuplication(true, [shape.id])
    const reference = worldMatrix(editor.state.doc, dragCopy)
    editor.preview({ [dragCopy]: { transform: [1, 0, 0, 1, 50, 55] } })
    const dragCommit = editor.commit()
    expect(editor.rememberDuplication(dragCommit, [dragCopy], new Map([[dragCopy, reference]]))).toBe(true)
    await dispatchEditorShortcut(editor, keyEvent('d', { code: 'KeyD', metaKey: true }), figmaMac)
    const copy2 = editor.state.selection[0]
    expect(worldMatrix(editor.state.doc, copy2).slice(4)).toEqual([70, 70])
    editor.undo()
    editor.undo()
    const nestedChild = node('rectangle', 10, 15, 40, 30)
    editor.change('Add nested child', draft => {
      draft.nodes[nestedChild.id] = nestedChild
      draft.nodes[strokedFrame.id].children = [nestedChild.id]
    })
    editor.select([nestedChild.id])
    await dispatchEditorShortcut(editor, keyEvent('d', { code: 'KeyD', metaKey: true }), figmaMac)
    const nestedCopy = editor.state.selection[0]
    expect(editor.state.doc.nodes[nestedCopy].transform.slice(4)).toEqual([20, 25])
    editor.undo()
    editor.undo()

    // 2. Rotate commands still transform the shape. Figma UI3's object menu does not list them.
    editor.select([shape.id])
    const menuCmds = canvasContextItems(editor, figmaMac, 'figma').map(item => item.command)
    for (const command of ['rotate-180', 'rotate-90-left', 'rotate-90-right'] as const) expect(menuCmds).not.toContain(command)
    const beforeRot = editor.state.doc
    await dispatchEditorCommand(editor, 'rotate-90-right')
    expect(editor.state.doc.nodes[shape.id].transform.slice(0, 4).map(v => Math.round(v))).toEqual([0, 1, -1, 0])
    await dispatchEditorCommand(editor, 'rotate-90-left')
    expect(editor.state.doc.nodes[shape.id].transform.slice(0, 4).map(v => Math.round(v))).toEqual([1, 0, 0, 1])
    await dispatchEditorCommand(editor, 'rotate-180')
    expect(editor.state.doc.nodes[shape.id].transform.slice(0, 4).map(v => Math.round(v))).toEqual([-1, 0, 0, -1])
    editor.undo(); editor.undo(); editor.undo()
    expect(editor.state.doc).toEqual(beforeRot)

    // 3. Figma shows outlines with ⌘Y / ⇧O and converts strokes with ⇧⌘O; Sketch 2026 Convert to Outlines uses ⌥⌘O.
    editor.select([headline.id])
    expect(canvasMenuItems(editor, figmaMac).find(i => i.command === 'outline-stroke')?.disabled).toBe(false)
    const beforeOutlineView = editor.state.doc
    await dispatchEditorShortcut(editor, keyEvent('y', { code: 'KeyY', metaKey: true }), figmaMac)
    expect(editor.state.outlines).toBe(true)
    await dispatchEditorShortcut(editor, keyEvent('y', { code: 'KeyY', metaKey: true }), figmaMac)
    expect(editor.state.outlines).toBe(false)
    expect(editor.state.doc).toBe(beforeOutlineView)
    await dispatchEditorShortcut(editor, keyEvent('O', { code: 'KeyO', metaKey: true, shiftKey: true }), figmaMac)
    expect(editor.state.doc.nodes[headline.id].kind).toBe('vector')
    expect(editor.state.doc.nodes[headline.id].network!.edges.length).toBeGreaterThan(0)
    editor.undo()
    expect(editor.state.doc.nodes[headline.id].kind).toBe('text')

    // Sketch 2026.4: Alt+Cmd+O converts to outlines; ⇧⌘O has no Sketch binding.
    await dispatchEditorShortcut(editor, keyEvent('ø', { code: 'KeyO', metaKey: true, altKey: true }), sketchMac)
    expect(editor.state.doc.nodes[headline.id].kind).toBe('vector')
    editor.undo()
    expect(editor.state.doc.nodes[headline.id].kind).toBe('text')

    editor.select([strokedFrame.id])
    expect(canvasMenuItems(editor, figmaMac).find(i => i.command === 'outline-stroke')?.disabled).toBe(false)
    await dispatchEditorCommand(editor, 'outline-stroke')
    const [outlinedStrokeId] = editor.state.selection
    expect(editor.state.doc.nodes[outlinedStrokeId].kind).toBe('vector')
    expect(editor.state.doc.nodes[strokedFrame.id].strokes).toEqual([])
    editor.undo()
    expect(editor.state.doc.nodes[strokedFrame.id].strokes).toHaveLength(1)
  })

  test('Mounted Canvas: Component Instance double-click drills into children/text override, and Frame title double-click renames inline', async () => {
    interfacePreference.set({ uiMode: 'figma' })
    const { doc, ids } = componentFixture()
    const hostFrame = node('frame', 400, 100, 240, 160)
    hostFrame.name = 'Landing Frame'
    const hostSection = node('section', 400, 320, 240, 140)
    hostSection.name = 'Flow Section'
    const childShape = node('rectangle', 20, 20, 60, 40)
    hostFrame.children = [childShape.id]
    doc.nodes[hostFrame.id] = hostFrame
    doc.nodes[hostSection.id] = hostSection
    doc.nodes[childShape.id] = childShape
    doc.pages[0].children.push(hostFrame.id, hostSection.id)

    const editor = makeEditor(doc)
    editor.set({ view: { x: 0, y: 0, zoom: 1 } })
    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={editor}>
          <Canvas editor={editor} />
        </PendingEditContext.Provider>,
      )
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    const canvasHost = mount.querySelector<HTMLElement>('[data-testid="canvas"]')!

    // 1. Double-clicking empty padding inside Component Instance `ids.a` drills into its children without detaching!
    await act(async () => { editor.select([ids.a]) })
    const instWorld = worldMatrix(editor.state.doc, ids.a)
    const instPoint = apply(instWorld, { x: editor.state.doc.nodes[ids.a].width - 8, y: 8 })
    await act(async () => {
      canvasHost.dispatchEvent(new dom.window.MouseEvent('dblclick', {
        bubbles: true, cancelable: true, button: 0, clientX: instPoint.x, clientY: instPoint.y,
      }))
    })
    expect(editor.state.doc.nodes[ids.a].instance).toBeDefined()
    expect(editor.state.selection.length).toBeGreaterThan(0)
    expect(editor.state.selection).not.toEqual([ids.a])

    // Double-clicking nested text child inside the instance opens CanvasTextEditor for override editing!
    const labelInInst = originNode(editor.state.doc, ids.a, editor.state.doc.nodes[ids.label].componentKey!)
    const labelPt = apply(worldMatrix(editor.state.doc, labelInInst.id), { x: 4, y: 4 })
    await act(async () => { editor.select([ids.a]) })
    await act(async () => {
      canvasHost.dispatchEvent(new dom.window.MouseEvent('dblclick', {
        bubbles: true, cancelable: true, button: 0, clientX: labelPt.x, clientY: labelPt.y,
      }))
    })
    expect(editor.state.selection).toEqual([labelInInst.id])
    expect(mount.querySelector('.rich-text-editor textarea')).not.toBeNull()
    await pressKey(mount.querySelector('.rich-text-editor textarea')!, 'Escape', { code: 'Escape' })

    // 2. Double-clicking `<text data-frame-title>` opens inline rename input; Escape cancels; Enter commits 1 undo step.
    const titleSvg = () => mount.querySelector<SVGTextElement>(`[data-frame-title="${hostFrame.id}"]`)!
    expect(titleSvg()).not.toBeNull()
    const beforeRename = editor.state.doc

    // Simulated captured pointer pair + dblclick on frame title:
    await act(async () => {
      pointerEvent(titleSvg(), 'pointerdown', 410, 88)
      pointerEvent(canvasHost, 'pointerup', 410, 88)
      pointerEvent(titleSvg(), 'pointerdown', 410, 88)
      pointerEvent(canvasHost, 'pointerup', 410, 88)
      canvasHost.dispatchEvent(new dom.window.MouseEvent('dblclick', {
        bubbles: true, cancelable: true, button: 0, clientX: 410, clientY: 88,
      }))
    })
    const renameInput = () => mount.querySelector<HTMLInputElement>('[data-testid="canvas-frame-title-input"]')
    expect(renameInput()).not.toBeNull()
    expect(renameInput()!.value).toBe('Landing Frame')

    // Escape cancels without modifying document or undo stack.
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(renameInput()!, 'Discarded')
      renameInput()!.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    })
    await pressKey(renameInput()!, 'Escape', { code: 'Escape' })
    expect(renameInput()).toBeNull()
    expect(editor.state.doc).toBe(beforeRename)
    expect(editor.canUndo).toBe(false)

    // Direct dblclick on `[data-frame-title]` + Enter commits single undoable rename.
    await act(async () => {
      titleSvg().dispatchEvent(new dom.window.MouseEvent('dblclick', {
        bubbles: true, cancelable: true, button: 0, clientX: 410, clientY: 88,
      }))
    })
    expect(renameInput()).not.toBeNull()
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(renameInput()!, 'Hero Section')
      renameInput()!.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    })
    await pressKey(renameInput()!, 'Enter', { code: 'Enter' })
    expect(renameInput()).toBeNull()
    expect(editor.state.doc.nodes[hostFrame.id].name).toBe('Hero Section')
    expect(roundtripFd(editor.state.doc).nodes[hostFrame.id].name).toBe('Hero Section')
    await act(async () => { editor.undo() })
    expect(editor.state.doc.nodes[hostFrame.id].name).toBe('Landing Frame')

    // Section title double-click + blur also commits a single undoable rename.
    const sectionTitleSvg = mount.querySelector<SVGTextElement>(`[data-frame-title="${hostSection.id}"]`)!
    expect(sectionTitleSvg).not.toBeNull()
    await act(async () => {
      sectionTitleSvg.dispatchEvent(new dom.window.MouseEvent('dblclick', {
        bubbles: true, cancelable: true, button: 0, clientX: 410, clientY: 308,
      }))
    })
    expect(renameInput()!.value).toBe('Flow Section')
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(renameInput()!, 'Checkout Section')
      renameInput()!.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
      renameInput()!.blur()
    })
    expect(renameInput()).toBeNull()
    expect(editor.state.doc.nodes[hostSection.id].name).toBe('Checkout Section')
    await act(async () => { editor.undo() })
    expect(editor.state.doc.nodes[hostSection.id].name).toBe('Flow Section')
  })

  test('Sketch 2025.1.3 shortcuts: ⌃G grid, A/U (rounded rect)/W, ⌘L/⌥⌘L stack, ⇧⌘Y detach, ⇧⎋ containing symbol, and two-digit opacity', async () => {
    interfacePreference.set({ uiMode: 'sketch' })
    shortcutPreference.set('sketch-like')
    const { doc, ids } = componentFixture()
    const a = node('rectangle', 20, 200, 60, 40)
    const b = node('rectangle', 100, 200, 60, 40)
    doc.nodes[a.id] = a
    doc.nodes[b.id] = b
    doc.pages[0].children.push(a.id, b.id)
    const editor = makeEditor(doc)
    editor.set({ view: { x: 0, y: 0, zoom: 1 } })

    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={editor}>
          <Canvas editor={editor} />
        </PendingEditContext.Provider>,
      )
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    const canvasHost = mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
    canvasHost.focus()

    // 1. ⌃G toggles canvas grid in Sketch mode.
    expect(editor.state.grid).toBe(false)
    await pressKey(canvasHost, 'g', { code: 'KeyG', ctrlKey: true })
    expect(editor.state.grid).toBe(true)
    await pressKey(canvasHost, 'g', { code: 'KeyG', ctrlKey: true })
    expect(editor.state.grid).toBe(false)

    // 2. A -> frame, W -> hotspot, U -> rounded rectangle (draws rectangle with radii = [8,8,8,8]), R -> sharp rectangle.
    await pressKey(canvasHost, 'a', { code: 'KeyA' })
    expect(editor.state.tool).toBe('frame')
    await pressKey(canvasHost, 'w', { code: 'KeyW' })
    expect(editor.state.tool).toBe('hotspot')
    await pressKey(canvasHost, 'u', { code: 'KeyU' })
    expect(editor.state.tool).toBe('rectangle')
    await act(async () => {
      pointerEvent(canvasHost, 'pointerdown', 300, 300)
      pointerEvent(canvasHost, 'pointermove', 380, 360)
      pointerEvent(canvasHost, 'pointerup', 380, 360)
    })
    const [roundedId] = editor.state.selection
    expect(editor.state.doc.nodes[roundedId].kind).toBe('rectangle')
    expect(editor.state.doc.nodes[roundedId].radii).toEqual([8, 8, 8, 8])
    expect(roundtripFd(editor.state.doc).nodes[roundedId].radii).toEqual([8, 8, 8, 8])

    await pressKey(canvasHost, 'r', { code: 'KeyR' })
    await act(async () => {
      pointerEvent(canvasHost, 'pointerdown', 420, 300)
      pointerEvent(canvasHost, 'pointermove', 480, 360)
      pointerEvent(canvasHost, 'pointerup', 480, 360)
    })
    const [sharpId] = editor.state.selection
    expect(editor.state.doc.nodes[sharpId].radii).toEqual([0, 0, 0, 0])
    await pressKey(canvasHost, 'Escape', { code: 'Escape' })
    expect(editor.state.tool).toBe('select')

    // 3. ⌘L adds Stack Layout (auto-layout) and ⌥⌘L removes Stack Layout.
    await act(async () => { editor.select([a.id, b.id]) })
    await pressKey(canvasHost, 'l', { code: 'KeyL', metaKey: true })
    const [stackId] = editor.state.selection
    expect(editor.state.doc.nodes[stackId].layout?.mode).not.toBe('none')
    await pressKey(canvasHost, '¬', { code: 'KeyL', metaKey: true, altKey: true })
    expect(editor.state.doc.nodes[stackId].layout).toBeUndefined()

    // 4. ⇧⎋ (Shift+Escape) selects containing instance without leaving the page instead of clearing selection; ⌥⌘Y detaches instance.
    const nestedInInst = editor.state.doc.nodes[ids.a].children[1]
    await act(async () => { editor.select([nestedInInst]) })
    await pressKey(canvasHost, 'Escape', { code: 'Escape', shiftKey: true })
    expect(editor.state.selection).toEqual([ids.a])

    await act(async () => { editor.select([ids.a]) })
    await pressKey(canvasHost, '¥', { code: 'KeyY', metaKey: true, altKey: true })
    expect(editor.state.doc.nodes[ids.a].instance).toBeUndefined()
    await act(async () => { editor.undo() })
    expect(editor.state.doc.nodes[ids.a].instance).toBeDefined()

    // 5. Sketch two-digit opacity on Canvas: 2 then 5 -> 25%, wait >500ms or new selection: 0 -> 100%, 00 -> 0%.
    await act(async () => { editor.select([a.id]) })
    await pressKey(canvasHost, '2', { code: 'Digit2' })
    expect(editor.state.doc.nodes[a.id].opacity).toBe(0.2)
    await pressKey(canvasHost, '5', { code: 'Digit5' })
    expect(editor.state.doc.nodes[a.id].opacity).toBe(0.25)
    await pressKey(canvasHost, '0', { code: 'Digit0' })
    expect(editor.state.doc.nodes[a.id].opacity).toBe(1)
    await pressKey(canvasHost, '0', { code: 'Digit0' })
    expect(editor.state.doc.nodes[a.id].opacity).toBe(0)
  })

  test('Mounted App in Sketch mode: C toggles Components view, ⌥⌘1/2 toggle sidebars, and ⇧⌘1/2 switch Design/Prototype tabs', async () => {
    let appEditor: Editor | undefined
    const origSet = Editor.prototype.set
    vi.spyOn(Editor.prototype, 'set').mockImplementation(function (this: Editor, patch) {
      appEditor ??= this
      return origSet.call(this, patch)
    })

    await act(async () => {
      root.render(<App />)
      for (let i = 0; i < 40; i++) await Promise.resolve()
    })
    const resume = [...document.querySelectorAll<HTMLButtonElement>('button')].find(btn => btn.textContent?.includes('继续编辑'))!
    await act(async () => resume.click())
    await act(async () => applyInterfaceLayout('sketch'))

    const doc = blank('Sketch App Chrome 1529')
    const box = node('rectangle', 40, 40, 80, 60)
    doc.nodes[box.id] = box
    doc.pages[0].children = [box.id]
    await act(async () => {
      appEditor!.load(doc)
      appEditor!.select([box.id])
    })

    const canvasEl = () => document.querySelector<HTMLElement>('[data-testid="canvas"]')!
    const shell = () => document.querySelector<HTMLElement>('.editor-shell')!
    await act(async () => canvasEl().focus())

    // ⌥⌘1 toggles left sidebar; ⌥⌘2 toggles right inspector.
    expect(shell().classList.contains('chrome-hide-layers')).toBe(false)
    await pressKey(canvasEl(), '¡', { code: 'Digit1', metaKey: true, altKey: true })
    expect(shell().classList.contains('chrome-hide-layers')).toBe(true)
    await pressKey(canvasEl(), '¡', { code: 'Digit1', metaKey: true, altKey: true })
    expect(shell().classList.contains('chrome-hide-layers')).toBe(false)

    expect(shell().classList.contains('chrome-hide-inspector')).toBe(false)
    await pressKey(canvasEl(), '™', { code: 'Digit2', metaKey: true, altKey: true })
    expect(shell().classList.contains('chrome-hide-inspector')).toBe(true)
    await pressKey(canvasEl(), '™', { code: 'Digit2', metaKey: true, altKey: true })
    expect(shell().classList.contains('chrome-hide-inspector')).toBe(false)

    // ⇧⌘2 opens the Sketch prototype popup; ⇧⌘1 returns to design editing.
    await pressKey(canvasEl(), '@', { code: 'Digit2', metaKey: true, shiftKey: true })
    expect(document.querySelector('.sketch-prototype-popup')).not.toBeNull()
    await pressKey(canvasEl(), '!', { code: 'Digit1', metaKey: true, shiftKey: true })
    expect(document.querySelector('.sketch-prototype-popup')).toBeNull()
    expect(document.querySelector('[data-workspace-host="sketch-inspector"] [data-property-section="fill"]')).not.toBeNull()

    // C opens Sketch Components view; pressing C on non-input (or Ctrl+1) returns to canvas.
    await pressKey(canvasEl(), 'c', { code: 'KeyC' })
    expect(document.querySelector('[role="dialog"][aria-label="置入组件"]')).not.toBeNull()
    await pressKey(document.activeElement as HTMLElement, 'Escape', { code: 'Escape' })
    const keptCanvas = canvasEl()
    await pressKey(keptCanvas, '2', { code: 'Digit2', ctrlKey: true })
    expect(canvasEl()).toBe(keptCanvas)
    expect(shell().hasAttribute('data-sketch-assets')).toBe(true)
    expect(document.querySelector('.sketch-components-view')).not.toBeNull()
    await pressKey(document.body, '1', { code: 'Digit1', ctrlKey: true })
    expect(canvasEl()).toBe(keptCanvas)
    expect(shell().hasAttribute('data-sketch-assets')).toBe(false)
    appEditor?.dispose()
  })

  test('Sketch single-layer & multi-layer masks, Ignore Underlying Mask, Scissors/Offset/Text-on-Path, Open Path, and .sketch Join', async () => {
    interfacePreference.set({ uiMode: 'sketch' })
    shortcutPreference.set('sketch-like')

    // 1. Scissors ('cut'), 'offset-path', and 'text-path' are unblocked in Sketch mode, and X activates cut in vector mode.
    for (const tool of ['cut', 'offset-path', 'text-path'] as const) {
      expect(sketchToolMenu).toContain(tool)
      expect(sketchToolbarSupportsTool(tool)).toBe(true)
    }

    const doc = blank('Sketch Masks & Paths 1529')
    const base = node('rectangle', 10, 10, 100, 100)
    const clipped = node('rectangle', 30, 30, 100, 100)
    const free = node('ellipse', 50, 50, 60, 60)
    doc.nodes = { [base.id]: base, [clipped.id]: clipped, [free.id]: free }
    doc.pages[0].children = [base.id, clipped.id, free.id]
    const editor = makeEditor(doc)

    // X activates Scissors only when in vector edit mode in Sketch.
    editor.select([base.id])
    editor.set({ tool: 'vector' })
    await dispatchEditorShortcut(editor, keyEvent('x', { code: 'KeyX' }), sketchMac)
    expect(editor.state.tool).toBe('cut')
    editor.set({ tool: 'select' })

    // 2. Single-layer ⌃⌘M toggles `mask` in-place with `maskType = 'shape'` in one undo step!
    editor.select([base.id])
    expect(canvasContextItems(editor, sketchMac, 'sketch').find(i => i.command === 'mask-selection')?.disabled).toBe(false)
    await dispatchEditorShortcut(editor, keyEvent('m', { code: 'KeyM', metaKey: true, ctrlKey: true }), sketchMac)
    expect(editor.state.doc.nodes[base.id].mask).toBe(true)
    expect(editor.state.doc.nodes[base.id].maskType).toBe('shape')
    expect(roundtripFd(editor.state.doc).nodes[base.id]).toMatchObject({ mask: true, maskType: 'shape' })

    // Toggle off on single layer:
    await dispatchEditorCommand(editor, 'mask-selection')
    expect(editor.state.doc.nodes[base.id].mask).toBe(false)
    editor.undo()
    expect(editor.state.doc.nodes[base.id].mask).toBe(true)

    // 3. Ignore Underlying Mask toggles `maskChain = 'break'`.
    editor.select([free.id])
    expect(canvasContextItems(editor, sketchMac, 'sketch').find(i => i.command === 'ignore-underlying-mask')?.disabled).toBe(false)
    await dispatchEditorCommand(editor, 'ignore-underlying-mask')
    expect(editor.state.doc.nodes[free.id].maskChain).toBe('break')
    expect(roundtripFd(editor.state.doc).nodes[free.id].maskChain).toBe('break')
    await dispatchEditorCommand(editor, 'ignore-underlying-mask')
    expect(editor.state.doc.nodes[free.id].maskChain).toBeUndefined()
    editor.undo()
    expect(editor.state.doc.nodes[free.id].maskChain).toBe('break')
    editor.undo(); editor.undo()

    // 4. Multi-layer ⌃⌘M in Sketch sets mask group's bottom mask child `maskType = 'shape'`.
    editor.select([base.id, clipped.id])
    await dispatchEditorCommand(editor, 'mask-selection')
    const [maskGroupId] = editor.state.selection
    const maskGroup = editor.state.doc.nodes[maskGroupId]
    const maskChildId = maskGroup.children[0]
    expect(editor.state.doc.nodes[maskChildId]).toMatchObject({ mask: true, maskType: 'shape' })

    // 5. Close Path <-> Open Path toggle and .sketch Join with normalized coords, nodeMetadata, intervening sibling & gap.
    const pathDoc = blank('Sketch Join & Open 1529')
    pathDoc.schemaVersion = 27
    const p1 = node('vector', 10, 20, 80, 40)
    p1.fills = []
    p1.strokes = [stroke('#223344', 2)]
    p1.network = pathNetwork('M 0 0 L 40 0')
    ;(p1 as DesignNode & { sketchNormalizedCoordinates?: boolean }).sketchNormalizedCoordinates = true
    p1.constraints = { horizontal: 'start', vertical: 'start', referenceWidth: 200, referenceHeight: 200 }
    const middle = node('rectangle', 50, 80, 20, 20)
    const p2 = node('vector', 10, 20, 80, 40)
    p2.fills = []
    p2.strokes = [stroke('#223344', 2)]
    // Gap of (10, 5) from p1's endpoint (40, 0) -> (50, 5) -> (80, 25)!
    p2.network = pathNetwork('M 50 5 L 80 25')
    ;(p2 as DesignNode & { sketchNormalizedCoordinates?: boolean }).sketchNormalizedCoordinates = true
    pathDoc.designSystem = {
      styles: {},
      variables: {},
      collections: {},
      activeModes: {},
      libraries: {},
      sketchContainers: {
        nodeMetadata: {
          [p1.id]: { do_objectID: 'sketch-path-1' },
          [p2.id]: { do_objectID: 'sketch-path-2' },
        },
      },
    }
    pathDoc.nodes = { [p1.id]: p1, [middle.id]: middle, [p2.id]: p2 }
    pathDoc.pages[0].children = [p1.id, middle.id, p2.id]
    const pathEditor = makeEditor(pathDoc)
    const beforePaths = pathEditor.state.doc

    pathEditor.select([p1.id, p2.id])
    expect(canvasMenuItems(pathEditor, sketchMac).find(i => i.command === 'join-paths')?.disabled).toBe(false)
    await dispatchEditorCommand(pathEditor, 'join-paths')
    // p1 absorbs p2 across a bridge segment (3 edges total: p1 + bridge + p2), middle sibling survives!
    expect(pathEditor.state.doc.pages[0].children).toEqual([p1.id, middle.id])
    expect(pathEditor.state.doc.nodes[p1.id].network?.edges).toHaveLength(3)
    const afterMeta = pathEditor.state.doc.designSystem?.sketchContainers?.nodeMetadata as Record<string, unknown> | undefined
    expect(afterMeta?.[p2.id]).toBeUndefined()

    // Close the joined path (4 edges), verify context menu switches to Open Path, then Open Path reopens it (3 edges).
    await dispatchEditorCommand(pathEditor, 'close-path')
    expect(pathEditor.state.doc.nodes[p1.id].network?.edges).toHaveLength(4)
    expect(canvasContextItems(pathEditor, sketchMac, 'sketch').find(i => i.command === 'close-path')?.label).toBe('开放路径')

    await dispatchEditorCommand(pathEditor, 'open-path')
    expect(pathEditor.state.doc.nodes[p1.id].network?.edges).toHaveLength(3)
    expect(roundtripFd(pathEditor.state.doc).nodes[p1.id].network?.edges).toHaveLength(3)

    pathEditor.undo()
    pathEditor.undo()
    pathEditor.undo()
    expect(pathEditor.state.doc).toEqual(beforePaths)
  })
})
