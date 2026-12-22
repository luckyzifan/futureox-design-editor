// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
const bootstrap = await vi.hoisted(async () => {
  // @ts-expect-error jsdom is a test-only runtime dependency.
  const { JSDOM } = await import('jsdom')
  const dom = new JSDOM('<!doctype html><html><body></body></html>')
  for (const name of ['window', 'document', 'navigator']) vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  return dom
})
bootstrap.window.close()
import { BoardPanel } from './BoardPanel'
import {
  boardObjects,
  codeBlockHeightForText,
  figjamStickyPalette,
  findTableCellContext,
  resizeBoardObjects,
  resizeTable,
  stepTableCellTextId,
} from './board-tools'
import { commandSearchEntries, filterCommandSearch } from './command-search'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { Inspector } from './Inspector'
import { interfacePreference } from './interface-preference'
import { canAutoPinChild, figmaEnclosingConstraintFrame } from './layout-constraints'
import { blank, defaultTextStyle, node, paint, stroke } from './model'
import { translateProperty } from './property-interface-messages'
import {
  endPrototypeMaintainedTrigger,
  initialPrototype,
  prototypeEvent,
} from './prototype'
import { orderedSteppablePreviewFrames } from './prototype-preview-layout'
import { SettingsDialog, subscribeSettingsSection } from './SettingsDialog'
import { ViewControls } from './ViewControls'
import { CanvasTextEditor } from './TextEditor'
import { TextStylePanel } from './TextStylePanel'
import { accessibilitySelectionSummary } from './accessibility-summary'

describe('Batch 6A: Editor core, FigJam, Text-on-Path, Constraints, Prototyping & A11y (#3117–#3200)', () => {
  let dom: any
  let mount: HTMLDivElement
  let root: Root

  beforeEach(() => {
    dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
    for (const name of [
      'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
      'HTMLSelectElement', 'HTMLTextAreaElement', 'HTMLDetailsElement', 'Node', 'Event',
      'KeyboardEvent', 'MouseEvent', 'StorageEvent', 'localStorage', 'DOMRect',
    ]) {
      vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
    }
    dom.window.matchMedia = () => ({ matches: false, media: '', addEventListener: () => {}, removeEventListener: () => {} })
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 0) as unknown as number)
    vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id))
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    localStorage.clear()
    interfacePreference.reset()
    mount = document.createElement('div')
    document.body.append(mount)
    root = createRoot(mount)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    interfacePreference.reset()
    vi.restoreAllMocks()
    dom.window.close()
    vi.unstubAllGlobals()
  })

  test('#3200 Sketch polygon/star slider aria-labels translate cleanly into English', () => {
    expect(translateProperty('顶点数量滑块', 'en', 'sketch')).toBe('Point count slider')
    expect(translateProperty('内半径滑块', 'en', 'sketch')).toBe('Inner radius slider')
    expect(/[\u4e00-\u9fff]/.test(translateProperty('顶点数量滑块', 'en', 'sketch'))).toBe(false)
    expect(/[\u4e00-\u9fff]/.test(translateProperty('内半径滑块', 'en', 'sketch'))).toBe(false)
  })

  test('#3117 Figma View > Mask outlines defaults off and toggles via ViewControls and command', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    expect(interfacePreference.getSnapshot().figmaMaskOutlines).toBe(false)
    const editor = new Editor(blank('MaskOutlines'))
    try {
      await act(async () => {
        root.render(<ViewControls editor={editor} size={{ width: 1200, height: 800 }} fit={() => {}} />)
      })
      const toggle = mount.querySelector<HTMLInputElement>('[data-testid="view-toggle-mask-outlines"]')!
      expect(toggle).not.toBeNull()
      expect(toggle.checked).toBe(false)
      await dispatchEditorCommand(editor, 'toggle-mask-outlines')
      expect(interfacePreference.getSnapshot().figmaMaskOutlines).toBe(true)
      await dispatchEditorCommand(editor, 'toggle-mask-outlines')
      expect(interfacePreference.getSnapshot().figmaMaskOutlines).toBe(false)
    } finally {
      editor.dispose()
    }
  })

  test('#3136 FigJam table drag computes rows/cols and resizeTable expands frame without 1px text boxes', () => {
    const initial = boardObjects('table', { x: 0, y: 0, width: 480, height: 192 }, 'en')
    const dragged = resizeBoardObjects(initial, { x: 0, y: 0, width: 700, height: 400 }, 'en')
    const draggedRoot = dragged.nodes.find(n => n.id === dragged.root)!
    expect(draggedRoot.board).toEqual({ kind: 'table', rows: 6, columns: 4 })

    const doc = blank('TableResize')
    doc.schemaVersion = 20
    for (const item of initial.nodes) doc.nodes[item.id] = item
    doc.pages[0].children.push(initial.root)
    const editor = new Editor(doc)
    try {
      resizeTable(editor, initial.root, 6, 3, 'en')
      const afterRows = editor.state.doc.nodes[initial.root]
      expect(afterRows.height).toBe(384)
      expect(afterRows.children).toHaveLength(18)
      for (const cellId of afterRows.children) {
        const cellNode = editor.state.doc.nodes[cellId]
        const textNode = editor.state.doc.nodes[cellNode.children[0]]
        expect(cellNode.width).toBe(160)
        expect(cellNode.height).toBe(64)
        expect(textNode.width).toBeGreaterThanOrEqual(120)
        expect(textNode.height).toBeGreaterThanOrEqual(30)
      }

      resizeTable(editor, initial.root, 6, 6, 'en')
      const afterCols = editor.state.doc.nodes[initial.root]
      expect(afterCols.width).toBe(960)
      expect(afterCols.children).toHaveLength(36)
      for (const cellId of afterCols.children) {
        const cellNode = editor.state.doc.nodes[cellId]
        const textNode = editor.state.doc.nodes[cellNode.children[0]]
        expect(textNode.width).toBeLessThan(cellNode.width)
        expect(textNode.width).toBeGreaterThanOrEqual(120)
      }
    } finally {
      editor.dispose()
    }
  })

  test('#3137 FigJam code block auto-grows height for 30 lines without clipping and height is read-only', async () => {
    const doc = blank('CodeBlock')
    doc.schemaVersion = 20
    const block = node('frame', 0, 0, 560, 240)
    block.board = { kind: 'code-block', language: 'javascript' }
    block.clip = false
    const codeText = node('text', 16, 16, 528, 208)
    codeText.text = '// initial'
    codeText.fontSize = 16
    codeText.textStyle = { ...defaultTextStyle(), wrap: true }
    codeText.constraints = { horizontal: 'stretch', vertical: 'stretch', referenceWidth: 560, referenceHeight: 240 }
    block.children = [codeText.id]
    doc.nodes[block.id] = block
    doc.nodes[codeText.id] = codeText
    doc.pages[0].children.push(block.id)
    const editor = new Editor(doc)
    try {
      const rootNode = editor.state.doc.nodes[block.id]
      const textChildId = rootNode.children[0]
      expect(rootNode.clip).toBe(false)

      const thirtyLines = Array.from({ length: 30 }, (_, i) => `const line${i} = ${i};`).join('\n')
      editor.update([textChildId], { text: thirtyLines }, 'paste 30 lines')
      const updatedRoot = editor.state.doc.nodes[block.id]
      const updatedText = editor.state.doc.nodes[textChildId]
      expect(updatedRoot.height).toBeGreaterThan(600)
      expect(updatedRoot.height).toBe(codeBlockHeightForText(thirtyLines, updatedRoot.width, updatedText.fontSize || 16, updatedText.textStyle?.lineHeight ?? 1.4))
      expect(updatedText.height).toBeGreaterThan(560)
      expect(updatedRoot.clip).toBe(false)

      // Inspector renders height as read-only CalculatedDimension for code blocks.
      interfacePreference.set({ uiMode: 'figma', locale: 'en' })
      editor.select([block.id])
      await act(async () => { root.render(<Inspector editor={editor} />) })
      expect(mount.querySelector<HTMLInputElement>('input[aria-label="H"]')?.disabled).toBe(true)
      expect(mount.querySelector<HTMLInputElement>('input[aria-label="W"]')?.disabled).toBe(false)
    } finally {
      editor.dispose()
    }
  })

  test('#3138 Connector inspector binds Label to node.text separately from Layer name and supports position/background', async () => {
    interfacePreference.set({ locale: 'en', uiMode: 'figma' })
    const doc = blank('ConnectorLabel')
    doc.schemaVersion = 20
    const conn = node('vector', 0, 0, 200, 20)
    conn.name = 'Straight connector'
    conn.strokes = [stroke('#333333', 2)]
    conn.connector = {
      from: { point: { x: 0, y: 10 } },
      to: { point: { x: 200, y: 10 } },
      style: 'straight',
    }
    doc.nodes[conn.id] = conn
    doc.pages[0].children.push(conn.id)
    const editor = new Editor(doc)
    try {
      await act(async () => { root.render(<BoardPanel editor={editor} node={editor.state.doc.nodes[conn.id]} />) })
      const labelInput = mount.querySelector<HTMLInputElement>('[data-testid="connector-label-input"]')!
      expect(labelInput).not.toBeNull()
      expect(labelInput.value).toBe('')
      await act(async () => {
        labelInput.focus()
        const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!
        setter.call(labelInput, 'Yes')
        labelInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
      })
      await act(async () => {
        labelInput.blur()
      })
      expect(editor.state.doc.nodes[conn.id].text).toBe('Yes')
      expect(editor.state.doc.nodes[conn.id].name).toBe('Straight connector')

      const bgToggle = mount.querySelector<HTMLInputElement>('[data-testid="connector-label-background"]')!
      expect(bgToggle.checked).toBe(true)
      await act(async () => { bgToggle.click() })
      expect(editor.state.doc.nodes[conn.id].connector?.labelBackground).toBe(false)
    } finally {
      editor.dispose()
    }
  })

  test('#3141 Sketch Text > Text on Path attaches existing text to shape below and toggles detach', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('TextOnPath')
    const oval = node('ellipse', 40, 60, 200, 120)
    const txt = node('text', 20, 20, 140, 30)
    txt.text = 'Hello Sketch Path'
    doc.nodes[oval.id] = oval
    doc.nodes[txt.id] = txt
    doc.pages[0].children.push(oval.id, txt.id)
    const editor = new Editor(doc)
    try {
      editor.select([txt.id])
      await dispatchEditorCommand(editor, 'sketch-text-on-path')
      const attached = editor.state.doc.nodes[txt.id]
      expect(attached.text).toBe('Hello Sketch Path')
      expect(attached.textPath).toBeDefined()
      expect(attached.textPath!.network.vertices.length).toBeGreaterThan(0)

      // Inspector exposes explicit Remove from path button
      await act(async () => { root.render(<Inspector editor={editor} />) })
      expect(mount.querySelector('[data-testid="detach-text-path"]')).not.toBeNull()

      // Executing Text on Path again detaches while preserving text
      await dispatchEditorCommand(editor, 'sketch-text-on-path')
      expect(editor.state.doc.nodes[txt.id].textPath).toBeUndefined()
      expect(editor.state.doc.nodes[txt.id].text).toBe('Hello Sketch Path')
    } finally {
      editor.dispose()
    }
  })

  test('#3144 Figma new text-on-path inherits source vector fills and effects instead of hardcoded #242424', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('TextPathInherit')
    doc.schemaVersion = 20
    const oval = node('ellipse', 40, 40, 200, 120)
    oval.fills = [paint('#0d99ff')]
    oval.effects = [{ id: 'eff-1', kind: 'shadow', visible: true, radius: 8, x: 0, y: 4, spread: 0, color: '#000000', opacity: 0.25, amount: 0 }]
    doc.nodes[oval.id] = oval
    doc.pages[0].children.push(oval.id)
    const editor = new Editor(doc)
    editor.select([oval.id])
    const { useUtilityTools } = await import('./utility-tools')
    let startHandler: ((e: any, p: { x: number; y: number }, zoom: number) => boolean) | undefined
    function Harness() {
      const u = useUtilityTools(editor, 'text-path', () => oval.id, 1)
      startHandler = u.start
      return null
    }
    try {
      await act(async () => { root.render(<Harness />) })
      editor.set({ tool: 'text-path' })
      await act(async () => {
        startHandler!({
          button: 0, isPrimary: true, pointerId: 1, clientX: 140, clientY: 100,
          shiftKey: false, altKey: false, metaKey: false, ctrlKey: false,
          preventDefault() {}, stopPropagation() {},
          currentTarget: { setPointerCapture() {} },
        }, { x: 140, y: 100 }, 1)
      })
      const createdId = editor.state.selection[0]
      const created = editor.state.doc.nodes[createdId]
      expect(created.kind).toBe('text')
      expect(created.textPath).toBeDefined()
      expect(created.fills[0]?.color).toBe('#0d99ff')
      expect(created.effects).toHaveLength(1)
      expect(created.effects[0]?.kind).toBe('shadow')
    } finally {
      editor.dispose()
    }
  })

  test('#3142 Figma text style omits alignment and changing alignment keeps style link intact', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('TextStyleAlign')
    doc.schemaVersion = 20
    const a = node('text', 0, 0, 160, 40)
    a.text = 'Heading A'
    a.fontSize = 24
    a.textStyle = { ...defaultTextStyle(), align: 'center', verticalAlign: 'center' }
    const b = node('text', 0, 80, 160, 40)
    b.text = 'Heading B'
    b.fontSize = 14
    b.textStyle = { ...defaultTextStyle(), align: 'start', verticalAlign: 'top' }
    doc.designSystem = {
      collections: {},
      variables: {},
      activeModes: {},
      libraries: {},
      styles: {
        'ts-1': {
          name: 'H1',
          kind: 'text',
          value: { fontSize: 24, fontWeight: 700, includeAlignment: false, wrap: false },
        },
      },
    }
    b.styleRefs = { textStyle: 'ts-1' }
    doc.nodes[a.id] = a
    doc.nodes[b.id] = b
    doc.pages[0].children.push(a.id, b.id)
    const editor = new Editor(doc)
    try {
      // Target B keeps its own start/top alignment while linked to ts-1.
      expect(editor.state.doc.nodes[b.id].textStyle?.align).toBe('start')
      expect(editor.state.doc.nodes[b.id].textStyle?.verticalAlign ?? 'top').toBe('top')
      expect(editor.state.doc.nodes[b.id].styleRefs?.textStyle).toBe('ts-1')

      // Changing alignment via TextStylePanel keeps styleRefs.textStyle linked!
      editor.select([b.id])
      await act(async () => {
        root.render(<TextStylePanel editor={editor} node={editor.state.doc.nodes[b.id]} ids={[b.id]} />)
      })
      const alignCenterBtn = [...mount.querySelectorAll<HTMLButtonElement>('button')]
        .find(btn => /center|居中/i.test(btn.getAttribute('aria-label') ?? ''))
      expect(alignCenterBtn).toBeTruthy()
      await act(async () => { alignCenterBtn!.click() })
      expect(editor.state.doc.nodes[b.id].textStyle?.align).toBe('center')
      expect(editor.state.doc.nodes[b.id].styleRefs?.textStyle).toBe('ts-1')
    } finally {
      editor.dispose()
    }
  })

  test('#3151 orderedSteppablePreviewFrames excludes unconnected frames and pure overlay targets', () => {
    const doc = blank('ProtoFlows')
    const a = node('frame', 0, 0, 320, 480); a.name = 'A'
    const b = node('frame', 400, 0, 320, 480); b.name = 'B'
    const c = node('frame', 800, 0, 320, 480); c.name = 'Unrelated C'
    const o = node('frame', 1200, 0, 200, 200); o.name = 'Overlay O'
    doc.nodes = { [a.id]: a, [b.id]: b, [c.id]: c, [o.id]: o }
    doc.pages[0].children = [a.id, b.id, c.id, o.id]
    doc.prototype = {
      startNode: a.id,
      flows: [{ id: 'flow-1', name: 'Main', startNode: a.id }],
      interactions: {
        [a.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: b.id }] }],
        [b.id]: [{ trigger: 'click', actions: [{ kind: 'overlay', target: o.id }] }],
      },
    }
    const steppable = orderedSteppablePreviewFrames(doc, doc.pages[0].id, a.id, false)
    expect(steppable.map(f => f.name)).toEqual(['A', 'B'])

    // Unconnected page still steps across non-overlay frames in reading order.
    const plain = blank('NoFlows')
    plain.nodes = { [a.id]: a, [b.id]: b, [c.id]: c }
    plain.pages[0].children = [a.id, b.id, c.id]
    expect(orderedSteppablePreviewFrames(plain, plain.pages[0].id, a.id, false).map(f => f.name))
      .toEqual(['A', 'B', 'Unrelated C'])
  })

  test('#3152 swap-overlay with Smart Animate generates a transition plan for matching layers', () => {
    const doc = blank('SwapOverlaySmart')
    const home = node('frame', 0, 0, 400, 400)
    const o1 = node('frame', 500, 0, 200, 200)
    const o2 = node('frame', 800, 0, 200, 200)
    const card1 = node('rectangle', 10, 10, 60, 40); card1.name = 'Card'
    const card2 = node('rectangle', 120, 100, 60, 40); card2.name = 'Card'
    o1.children = [card1.id]
    o2.children = [card2.id]
    doc.nodes = { [home.id]: home, [o1.id]: o1, [o2.id]: o2, [card1.id]: card1, [card2.id]: card2 }
    doc.pages[0].children = [home.id, o1.id, o2.id]
    doc.prototype = {
      startNode: home.id,
      interactions: {
        [home.id]: [{ trigger: 'click', actions: [{ kind: 'overlay', target: o1.id }] }],
        [o1.id]: [{ trigger: 'click', actions: [{ kind: 'swap-overlay', target: o2.id, durationMs: 300 }] }],
      },
    }
    let state = initialPrototype(doc, home.id)
    state = prototypeEvent(doc, state, home.id, 'click')
    expect(state.overlays).toEqual([o1.id])
    state = prototypeEvent(doc, state, o1.id, 'click')
    expect(state.overlays).toEqual([o2.id])
    expect(state.transitionTarget).toBe('overlay')
    expect(state.transition?.from).toBe(o1.id)
    expect(state.transition?.to).toBe(o2.id)
    expect(state.transition?.magicMove.length).toBeGreaterThan(0)
    expect(state.overlayPositions?.[0]?.motion).toBeUndefined()
  })

  test('#3153 while-hovering and while-pressing revert Navigate and Overlay on leave/release', () => {
    const doc = blank('WhileHoverPress')
    const a = node('frame', 0, 0, 300, 300)
    const b = node('frame', 400, 0, 300, 300)
    const ov = node('frame', 800, 0, 150, 150)
    const hNav = node('rectangle', 10, 10, 50, 50)
    const hOv = node('rectangle', 70, 10, 50, 50)
    const pNav = node('rectangle', 130, 10, 50, 50)
    a.children = [hNav.id, hOv.id, pNav.id]
    doc.nodes = { [a.id]: a, [b.id]: b, [ov.id]: ov, [hNav.id]: hNav, [hOv.id]: hOv, [pNav.id]: pNav }
    doc.pages[0].children = [a.id, b.id, ov.id]
    doc.prototype = {
      startNode: a.id,
      interactions: {
        [hNav.id]: [{ trigger: 'while-hovering', actions: [{ kind: 'navigate', target: b.id, transitionStyle: 'none' }] }],
        [hOv.id]: [{ trigger: 'while-hovering', actions: [{ kind: 'overlay', target: ov.id }] }],
        [pNav.id]: [{ trigger: 'while-pressing', actions: [{ kind: 'navigate', target: b.id, transitionStyle: 'none' }] }],
      },
    }

    // While hovering -> Navigate -> leave returns to A
    let s1 = initialPrototype(doc, a.id)
    s1 = prototypeEvent(doc, s1, hNav.id, 'while-hovering')
    expect(s1.current).toBe(b.id)
    s1 = endPrototypeMaintainedTrigger(doc, s1, hNav.id, 'while-hovering')
    expect(s1.current).toBe(a.id)

    // While hovering -> Overlay -> leave closes overlay
    let s2 = initialPrototype(doc, a.id)
    s2 = prototypeEvent(doc, s2, hOv.id, 'while-hovering')
    expect(s2.overlays).toEqual([ov.id])
    s2 = endPrototypeMaintainedTrigger(doc, s2, hOv.id, 'while-hovering')
    expect(s2.overlays).toEqual([])

    // While pressing -> Navigate -> release returns to A
    let s3 = initialPrototype(doc, a.id)
    s3 = prototypeEvent(doc, s3, pNav.id, 'while-pressing')
    expect(s3.current).toBe(b.id)
    s3 = endPrototypeMaintainedTrigger(doc, s3, pNav.id, 'while-pressing')
    expect(s3.current).toBe(a.id)
  })

  test('#3167 Section direct children hide Constraints and pinning controls in both Figma and Sketch', async () => {
    const doc = blank('SectionConstraints')
    const section = node('section', 0, 0, 400, 300)
    const rect = node('rectangle', 20, 20, 80, 60)
    section.children = [rect.id]
    doc.nodes[section.id] = section
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [section.id]
    const editor = new Editor(doc)
    try {
      expect(canAutoPinChild(section, rect)).toBe(false)
      expect(figmaEnclosingConstraintFrame(doc, rect.id, editor.parentMap(doc))).toBeUndefined()

      interfacePreference.set({ uiMode: 'figma', locale: 'en' })
      editor.select([rect.id])
      await act(async () => { root.render(<Inspector editor={editor} />) })
      expect(mount.querySelector('.figma-constraints-disclosure')).toBeNull()

      interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
      await act(async () => { root.render(<Inspector editor={editor} />) })
      expect(mount.querySelector('.sketch-pin-box')).toBeNull()
    } finally {
      editor.dispose()
    }
  })

  test('#3168/#4619 Sketch Pin to None writes proportional unpinned scale/scale + sketchFixedUnpinnedAxes instead of start/start', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('PinNone')
    const frame = node('frame', 0, 0, 200, 200)
    const rect = node('rectangle', 20, 30, 40, 50)
    frame.children = [rect.id]
    doc.nodes[frame.id] = frame
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [frame.id]
    const editor = new Editor(doc)
    try {
      editor.select([rect.id])
      await dispatchEditorCommand(editor, 'pin-none')
      expect(editor.state.doc.nodes[rect.id].constraints?.horizontal).toBe('scale')
      expect(editor.state.doc.nodes[rect.id].constraints?.vertical).toBe('scale')
      expect(editor.state.doc.nodes[rect.id].bindings?.sketchFixedUnpinnedAxes).toBe('[true,true]')
      editor.update([frame.id], target => { target.width = 300; target.height = 400 }, 'Resize frame')
      const resized = editor.state.doc.nodes[rect.id]
      expect(resized.transform[4]).toBeCloseTo(40, 6)
      expect(resized.transform[5]).toBeCloseTo(85, 6)
      expect(resized.width).toBeCloseTo(40, 6)
      expect(resized.height).toBeCloseTo(50, 6)
    } finally {
      editor.dispose()
    }
  })

  test('#3169 Figma group constraints propagate to member layers and move/scale them when frame resizes', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('GroupConstraints')
    const frame = node('frame', 0, 0, 300, 200)
    const grp = node('group', 0, 0, 300, 40)
    const leftRect = node('rectangle', 0, 0, 100, 40)
    const rightRect = node('rectangle', 200, 0, 100, 40)
    grp.children = [leftRect.id, rightRect.id]
    frame.children = [grp.id]
    doc.nodes = { [frame.id]: frame, [grp.id]: grp, [leftRect.id]: leftRect, [rightRect.id]: rightRect }
    doc.pages[0].children = [frame.id]
    const editor = new Editor(doc)
    try {
      editor.select([grp.id])
      await act(async () => { root.render(<Inspector editor={editor} />) })
      const hSelect = mount.querySelector<HTMLButtonElement>('button[aria-label="Horizontal constraints"]')!
      expect(hSelect).not.toBeNull()
      expect(hSelect.getAttribute('aria-haspopup')).toBe('listbox')
      await act(async () => { hSelect.click() })
      const scaleOption = document.querySelector<HTMLButtonElement>(
        '[role="listbox"][aria-label="Horizontal constraints"] [role="option"][data-value="scale"]')!
      expect(scaleOption).not.toBeNull()
      await act(async () => { scaleOption.click() })
      // Constraints are written onto individual members with enclosing frame reference size
      expect(editor.state.doc.nodes[leftRect.id].constraints).toMatchObject({ horizontal: 'scale', referenceWidth: 300 })
      expect(editor.state.doc.nodes[rightRect.id].constraints).toMatchObject({ horizontal: 'scale', referenceWidth: 300 })
      expect(editor.state.doc.nodes[leftRect.id].constraints?.frameScoped).toBe(true)
      expect(editor.state.doc.nodes[rightRect.id].constraints?.frameScoped).toBe(true)

      // Resize parent frame from 300 -> 600: both group members scale 2x cleanly!
      editor.update([frame.id], { width: 600 }, 'resize frame')
      expect(editor.state.doc.nodes[leftRect.id].width).toBeCloseTo(200, 1)
      expect(editor.state.doc.nodes[rightRect.id].transform[4]).toBeCloseTo(400, 1)
      expect(editor.state.doc.nodes[rightRect.id].width).toBeCloseTo(200, 1)
    } finally {
      editor.dispose()
    }
  })

  test('#3170 FigJam table cell Tab/Shift+Tab jumps between cells without dropping edit focus', async () => {
    const created = boardObjects('table', { x: 0, y: 0, width: 480, height: 192 }, 'en')
    const doc = blank('TableTabNav')
    doc.schemaVersion = 20
    for (const item of created.nodes) doc.nodes[item.id] = item
    doc.pages[0].children.push(created.root)
    const editor = new Editor(doc)
    try {
      const table = editor.state.doc.nodes[created.root]
      const cell0Text = editor.state.doc.nodes[table.children[0]].children[0]
      const cell1Text = editor.state.doc.nodes[table.children[1]].children[0]
      expect(findTableCellContext(editor.state.doc, cell0Text)?.index).toBe(0)
      expect(stepTableCellTextId(editor, cell0Text, 1, 'en')).toBe(cell1Text)
      expect(stepTableCellTextId(editor, cell1Text, -1, 'en')).toBe(cell0Text)

      const onNavigateCell = vi.fn()
      await act(async () => {
        root.render(
          <CanvasTextEditor
            document={editor.state.doc}
            node={editor.state.doc.nodes[cell0Text]}
            editor={editor}
            matrix={[1, 0, 0, 1, 0, 0]}
            onPreview={() => {}}
            onClose={() => {}}
            onNavigateCell={onNavigateCell}
          />,
        )
      })
      const textarea = mount.querySelector<HTMLTextAreaElement>('textarea')!
      await act(async () => {
        textarea.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
      })
      expect(onNavigateCell).toHaveBeenCalledWith(cell1Text)
    } finally {
      editor.dispose()
    }
  })

  test('#3169 legacy group-local member constraints are not reinterpreted against the enclosing frame', () => {
    const doc = blank('LegacyGroupConstraints')
    doc.schemaVersion = 20
    const frame = node('frame', 0, 0, 400, 200)
    const group = node('group', 20, 20, 100, 100)
    const child = node('rectangle', 60, 20, 40, 30)
    child.constraints = { horizontal: 'end', vertical: 'start', referenceWidth: 100, referenceHeight: 100 }
    group.children = [child.id]
    frame.children = [group.id]
    doc.nodes = { [frame.id]: frame, [group.id]: group, [child.id]: child }
    doc.pages[0].children = [frame.id]
    const editor = new Editor(doc)
    try {
      // Documents authored before frame-scoped group constraints keep the
      // group-relative geometry they were saved with.
      expect(editor.state.doc.nodes[child.id].transform[4]).toBe(60)
      expect(editor.state.doc.nodes[child.id].width).toBe(40)
    } finally {
      editor.dispose()
    }
  })

  test('#5125 BoardPanel renders clickable sticky palette swatches that update the note color', async () => {
    interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
    const sticky = boardObjects('sticky', { x: 0, y: 0, width: 240, height: 240 }, 'zh-CN')
    const doc = blank('StickyPalette')
    doc.schemaVersion = 10
    for (const n of sticky.nodes) doc.nodes[n.id] = n
    doc.pages[0].children = [sticky.root]
    const editor = new Editor(doc)
    try {
      await act(async () => { root.render(<BoardPanel editor={editor} node={editor.state.doc.nodes[sticky.root]} />) })
      const swatches = [...mount.querySelectorAll<HTMLButtonElement>('[data-testid="sticky-palette"] button')]
      expect(swatches).toHaveLength(figjamStickyPalette.length)
      const pink = swatches.find(button => button.dataset.color === '#FFA8DB')
      expect(pink).toBeDefined()
      await act(async () => { pink!.click() })
      expect(editor.state.doc.nodes[sticky.root].fills[0].color).toBe('#FFA8DB')
    } finally {
      editor.dispose()
    }
  })

  test('#3176 Accessibility settings exist in SettingsDialog, persist preferences, and are reachable from Command-K', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const editor = new Editor(blank('A11ySettings'))
    try {
      const entries = commandSearchEntries(editor, {
        profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma',
      }, 'en')
      const matched = filterCommandSearch(entries, 'Accessibility settings')
      expect(matched.some(item => item.action.kind === 'command' && item.action.command === 'accessibility-settings')).toBe(true)

      const requested: string[] = []
      const unsub = subscribeSettingsSection(sec => requested.push(sec))
      await dispatchEditorCommand(editor, 'accessibility-settings')
      unsub()
      expect(requested).toEqual(['accessibility'])

      await act(async () => {
        root.render(<SettingsDialog editor={editor} initialSection="accessibility" onClose={() => {}} />)
      })
      const panel = document.querySelector<HTMLElement>('[data-testid="accessibility-settings-panel"]')!
      expect(panel).not.toBeNull()
      expect(panel.hidden).toBe(false)

      for (const [testId, prefKey] of [
        ['a11y-screen-reader', 'figmaScreenReader'],
        ['a11y-simplify-actions-focus', 'figmaSimplifyActionsFocus'],
        ['a11y-enhanced-contrast', 'figmaEnhancedContrast'],
        ['a11y-ignore-text-shortcuts', 'figmaIgnoreTextShortcuts'],
      ] as const) {
        const input = document.querySelector<HTMLInputElement>(`[data-testid="${testId}"]`)!
        expect(input.checked).toBe(false)
        await act(async () => { input.click() })
        expect(interfacePreference.getSnapshot()[prefKey]).toBe(true)
      }

      const summaryDoc = blank('ScreenReaderSummary')
      const hero = node('rectangle', 0, 0, 40, 40)
      hero.name = 'Hero'
      summaryDoc.nodes[hero.id] = hero
      expect(accessibilitySelectionSummary(summaryDoc, [hero.id], summaryDoc.pages[0].id, 'en'))
        .toContain('1 selected layer: Hero')
    } finally {
      editor.dispose()
    }
  })
})
