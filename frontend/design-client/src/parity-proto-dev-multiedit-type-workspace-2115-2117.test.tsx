// @ts-expect-error jsdom is a test-only dependency
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { blank, defaultLayout, node, paint, validateDocument, type DesignNode, type Kind } from './model'
import { Editor } from './engine'
import { initialPrototype, prototypeEase, prototypeEvent, SPRING_PRESETS } from './prototype'
import { generateDevCode } from './dev-codegen'
import { DevInspector } from './DevInspector'
import { CommentDraftComposer, ReviewsPanel, formatPinnedPropertyValue } from './ReviewsPanel'
import { DesignTools } from './DesignTools'
import { arrangePatches } from './align-engine'
import { applyMultiEditText, isMultiFrameSelection, multiFrameLocalTransform, multiFramePasteTargets } from './multi-edit'
import { MultiSelectionInspector } from './MultiSelectionInspector'
import * as fontFvar from './font-fvar'
import { parseFvarBytes } from './font-fvar'
import { TextStylePanel } from './TextStylePanel'
import { gridLayoutOverlay, mutateGridTrackCount, resizeGridTrack, updateGridChildSpan } from './canvas-layout-handles'
import { CanvasLayoutHandles } from './CanvasLayoutHandles'
import { interfacePreference } from './interface-preference'
import { useSketchAppearance } from './sketch-appearance'
import { InterfaceSettings, useAdaptivePanels } from './AdaptivePanels'
import { commandSearchEntries, filterCommandSearch, runCommandSearch } from './command-search'
import { ViewControls } from './ViewControls'
import { CanvasOverview } from './CanvasOverview'
import { PageList } from './PageList'
import { encodePngBytesToAvifBlob } from './export'
import { layerExportFormatOptions, layerExportFormatLabel } from './layer-export-choices'
import { planAllAssets } from './all-assets-plan'
import { importFigTextLists } from './import-fig-text'

function mk(kind: Kind, overrides: Partial<DesignNode> = {}): DesignNode {
  return { ...node(kind, 0, 0, overrides.width ?? 100, overrides.height ?? 100), ...overrides }
}

function setupDom() {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'https://design.invalid',
  })
  const globals = [
    'window',
    'document',
    'navigator',
    'HTMLElement',
    'HTMLInputElement',
    'HTMLSelectElement',
    'HTMLTextAreaElement',
    'HTMLButtonElement',
    'SVGElement',
    'Node',
    'Event',
    'CustomEvent',
    'KeyboardEvent',
    'PointerEvent',
    'MouseEvent',
  ] as const
  for (const name of globals) {
    const val = name === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[name]
    if (val !== undefined) vi.stubGlobal(name, val)
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  return dom
}

afterEach(() => {
  interfacePreference.reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function chooseOption(trigger: HTMLButtonElement, value: string) {
  await act(async () => { trigger.click() })
  const option = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]')]
    .find(item => item.dataset.value === value)
  if (!option) throw new Error(`Missing option ${value}`)
  await act(async () => { option.click() })
}

async function readOptions(trigger: HTMLButtonElement) {
  await act(async () => { trigger.click() })
  const values = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]')]
    .map(item => item.dataset.value!)
  await act(async () => { trigger.click() })
  return values
}

/** Build a synthetic minimal OpenType SFNT buffer with a valid `fvar` + `name` table. */
function makeSyntheticVariableFontBytes(): Uint8Array {
  const numTables = 2
  const headerSize = 12 + numTables * 16
  const strings = [
    { id: 256, text: 'Width' },
    { id: 257, text: 'Optical Size' },
    { id: 258, text: 'Condensed Bold' },
  ]
  const nameStorageOff = 6 + strings.length * 12
  const encodedStrings = strings.map((s) => {
    const bytes = new Uint8Array(s.text.length * 2)
    for (let i = 0; i < s.text.length; i++) {
      const code = s.text.charCodeAt(i)
      bytes[i * 2] = (code >> 8) & 0xff
      bytes[i * 2 + 1] = code & 0xff
    }
    return bytes
  })
  const nameTotalBytes = nameStorageOff + encodedStrings.reduce((sum, b) => sum + b.length, 0)
  const nameTable = new Uint8Array(nameTotalBytes)
  const nameView = new DataView(nameTable.buffer)
  nameView.setUint16(0, 0, false)
  nameView.setUint16(2, strings.length, false)
  nameView.setUint16(4, nameStorageOff, false)
  let strCursor = 0
  for (let i = 0; i < strings.length; i++) {
    const rec = 6 + i * 12
    nameView.setUint16(rec, 3, false)
    nameView.setUint16(rec + 2, 1, false)
    nameView.setUint16(rec + 4, 0x0409, false)
    nameView.setUint16(rec + 6, strings[i].id, false)
    nameView.setUint16(rec + 8, encodedStrings[i].length, false)
    nameView.setUint16(rec + 10, strCursor, false)
    nameTable.set(encodedStrings[i], nameStorageOff + strCursor)
    strCursor += encodedStrings[i].length
  }

  const fvarTable = new Uint8Array(16 + 40 + 12)
  const fvarView = new DataView(fvarTable.buffer)
  fvarView.setUint16(0, 1, false)
  fvarView.setUint16(2, 0, false)
  fvarView.setUint16(4, 16, false)
  fvarView.setUint16(6, 2, false)
  fvarView.setUint16(8, 2, false)
  fvarView.setUint16(10, 20, false)
  fvarView.setUint16(12, 1, false)
  fvarView.setUint16(14, 12, false)
  const writeTag = (view: DataView, off: number, tag: string) => {
    for (let i = 0; i < 4; i++) view.setUint8(off + i, tag.charCodeAt(i))
  }
  const writeFixed = (view: DataView, off: number, val: number) => {
    view.setInt32(off, Math.round(val * 65536), false)
  }
  writeTag(fvarView, 16, 'wdth')
  writeFixed(fvarView, 20, 75)
  writeFixed(fvarView, 24, 100)
  writeFixed(fvarView, 28, 125)
  fvarView.setUint16(32, 0, false)
  fvarView.setUint16(34, 256, false)
  writeTag(fvarView, 36, 'opsz')
  writeFixed(fvarView, 40, 8)
  writeFixed(fvarView, 44, 14)
  writeFixed(fvarView, 48, 72)
  fvarView.setUint16(52, 0, false)
  fvarView.setUint16(54, 257, false)
  fvarView.setUint16(56, 258, false)
  fvarView.setUint16(58, 0, false)
  writeFixed(fvarView, 60, 80)
  writeFixed(fvarView, 64, 24)

  const fvarOff = headerSize
  const nameOff = fvarOff + fvarTable.length
  const sfnt = new Uint8Array(nameOff + nameTable.length)
  const sfntView = new DataView(sfnt.buffer)
  sfntView.setUint32(0, 0x00010000, false)
  sfntView.setUint16(4, numTables, false)
  writeTag(sfntView, 12, 'fvar')
  sfntView.setUint32(20, fvarOff, false)
  sfntView.setUint32(24, fvarTable.length, false)
  writeTag(sfntView, 28, 'name')
  sfntView.setUint32(36, nameOff, false)
  sfntView.setUint32(40, nameTable.length, false)
  sfnt.set(fvarTable, fvarOff)
  sfnt.set(nameTable, nameOff)
  return sfnt
}

describe('#2115 Prototyping & Dev Mode parity', () => {
  test('stateful section navigation remembers last visited frame and custom spring curves evaluate distinctly', () => {
    const doc = blank('Section Nav')
    doc.schemaVersion = 39
    const home = mk('frame', { name: 'Home' })
    const section = mk('section', { name: 'Checkout' })
    const step1 = mk('frame', { name: 'Step 1' })
    const step2 = mk('frame', { name: 'Step 2' })
    const btnToSection = mk('rectangle', { name: 'Open Checkout' })
    const btnToStep2 = mk('rectangle', { name: 'Go Step 2' })
    const btnBackHome = mk('rectangle', { name: 'Back Home' })

    home.children = [btnToSection.id]
    step1.children = [btnToStep2.id]
    step2.children = [btnBackHome.id]
    section.children = [step1.id, step2.id]

    doc.pages[0].children = [home.id, section.id]
    for (const n of [home, section, step1, step2, btnToSection, btnToStep2, btnBackHome]) {
      doc.nodes[n.id] = n
    }
    doc.prototype = {
      startNode: home.id,
      interactions: {
        [btnToSection.id]: [{
          trigger: 'click',
          actions: [{
            kind: 'navigate',
            target: section.id,
            transitionStyle: 'push-left',
            durationMs: 300,
            easingCurve: 'bouncy-spring',
            springPreset: 'bouncy',
            springParams: { ...SPRING_PRESETS.bouncy },
          }],
        }],
        [btnToStep2.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: step2.id }] }],
        [btnBackHome.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: home.id }] }],
      },
    }

    validateDocument(doc)

    let state = initialPrototype(doc)
    state = prototypeEvent(doc, state, btnToSection.id, 'click')
    expect(state.current).toBe(step1.id)
    expect(state.transitionStyle).toBe('push-left')
    expect(state.transitionSpringParams).toEqual(SPRING_PRESETS.bouncy)

    state = prototypeEvent(doc, state, btnToStep2.id, 'click')
    expect(state.current).toBe(step2.id)
    state = prototypeEvent(doc, state, btnBackHome.id, 'click')
    expect(state.current).toBe(home.id)

    state = prototypeEvent(doc, state, btnToSection.id, 'click')
    expect(state.current).toBe(step2.id)

    const gentle = prototypeEase('gentle-spring', 0.25)
    const bouncy = prototypeEase('bouncy-spring', 0.25)
    const custom = prototypeEase('custom-spring', 0.25, { mass: 1, stiffness: 800, damping: 10 })
    expect(bouncy).not.toBeCloseTo(gentle, 2)
    expect(custom).not.toBeCloseTo(gentle, 2)
  })

  test('DesignTools prototype inspector wires change-to, swap-overlay, open-link, set-variable-mode, transitions, spring & bezier', async () => {
    const dom = setupDom()
    const doc = blank('Proto UI')
    doc.schemaVersion = 39
    const f1 = mk('frame', { name: 'Frame 1' })
    const f2 = mk('frame', { name: 'Frame 2' })
    const sec = mk('section', { name: 'Sec A' })
    const comp = mk('frame', { name: 'Variant B', component: { variants: { State: 'Hover' }, properties: {} } })
    doc.pages[0].children = [f1.id, f2.id, sec.id, comp.id]
    for (const n of [f1, f2, sec, comp]) doc.nodes[n.id] = n
    doc.prototype = {
      startNode: f1.id,
      interactions: {
        [f1.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: f2.id, durationMs: 300, easingCurve: 'bouncy-spring', springPreset: 'bouncy', springParams: { ...SPRING_PRESETS.bouncy } }] }],
      },
    }
    const editor = new Editor(doc)
    editor.select([f1.id])
    const root = createRoot(document.getElementById('root')!)
    try {
      await act(async () => {
        root.render(<DesignTools editor={editor} onClose={() => {}} initialTab="prototype" embedded />)
      })
      expect(document.querySelectorAll('select')).toHaveLength(0)
      const actionSelect = document.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="交互动作"]')!
      const actionValues = await readOptions(actionSelect)
      expect(actionValues).toEqual(expect.arrayContaining(['change-to', 'swap-overlay', 'open-link', 'set-variable-mode']))

      const transitionSelect = document.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="过渡方式"]')!
      const transitionValues = await readOptions(transitionSelect)
      expect(transitionValues).toEqual(expect.arrayContaining(['move-in-left', 'move-out-right', 'push-left', 'slide-out-bottom']))

      const targetSelect = document.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="动作目标"]')!
      expect((await readOptions(targetSelect)).includes(sec.id)).toBe(true)

      expect(document.querySelector('[data-testid="prototype-spring-editor"]')).not.toBeNull()
      expect(document.querySelector<HTMLInputElement>('[data-testid="prototype-spring-stiffness"]')?.value).toBe('600')

      const easingSelect = document.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="过渡曲线"]')!
      await chooseOption(easingSelect, 'custom-bezier')
      expect(document.querySelector('[data-testid="prototype-bezier-editor"]')).not.toBeNull()
    } finally {
      await act(async () => root.unmount())
      editor.dispose()
      dom.window.close()
    }
  })

  test('DevInspector generates Tailwind/SwiftUI/Compose with unit scaling, prints all codeSyntax platforms, and transitions to completed', async () => {
    const dom = setupDom()
    const doc = blank('Dev Handoff')
    doc.schemaVersion = 39
    const frame = mk('frame', {
      name: 'Card',
      width: 320,
      height: 160,
      radii: [12, 12, 12, 12],
      fills: [paint('#0c8ce9', 'solid')],
      devStatus: 'ready',
      bindings: { 'fills.0.color': 'v1' },
    })
    doc.pages[0].children = [frame.id]
    doc.nodes[frame.id] = frame
    doc.designSystem = {
      collections: { c1: { name: 'Tokens', modes: ['Light'], defaultMode: 'Light' } },
      activeModes: { c1: 'Light' },
      variables: {
        v1: {
          name: 'Brand Blue',
          collection: 'c1',
          kind: 'color',
          values: { Light: '#0c8ce9' },
          codeSyntax: { WEB: 'var(--brand-blue)', iOS: 'Color.brandBlue', ANDROID: 'BrandColors.Blue' },
        },
      },
      styles: {},
      libraries: {},
    }

    const pageId = doc.pages[0].id
    expect(generateDevCode(doc, { pageId, nodeIds: [frame.id], platform: 'tailwind', unit: 'rem', unitScale: 1, remBase: 16 })).toContain('w-[20rem]')
    expect(generateDevCode(doc, { pageId, nodeIds: [frame.id], platform: 'swiftui', unit: 'pt', unitScale: 1 })).toContain('Color.brandBlue')
    expect(generateDevCode(doc, { pageId, nodeIds: [frame.id], platform: 'compose', unit: 'dp', unitScale: 2 })).toContain('640.dp')
    expect(generateDevCode(doc, { pageId, nodeIds: [frame.id], platform: 'compose', unit: 'dp', unitScale: 1 })).toContain('BrandColors.Blue')

    const editor = new Editor(doc)
    editor.select([frame.id])
    const root = createRoot(document.getElementById('root')!)
    try {
      await act(async () => {
        root.render(<DevInspector editor={editor} document={editor.state.doc} page={pageId} selection={[frame.id]} locale="en" />)
      })
      expect(document.body.textContent).toContain('var(--brand-blue)')
      expect(document.body.textContent).toContain('Color.brandBlue')
      expect(document.body.textContent).toContain('BrandColors.Blue')

      const completedBtn = document.querySelector<HTMLButtonElement>('[data-testid="dev-status-completed"]')!
      await act(async () => completedBtn.click())
      expect(editor.state.doc.nodes[frame.id].devStatus).toBe('completed')

      const langTrigger = document.querySelector<HTMLButtonElement>('[data-testid="dev-code-lang"]')!
      expect(langTrigger.getAttribute('role')).toBe('combobox')
      await act(async () => langTrigger.click())
      const swiftOption = document.querySelector<HTMLButtonElement>(
        '[role="listbox"][aria-label="Code language"] [role="option"][data-value="swiftui"]',
      )!
      expect(swiftOption).not.toBeNull()
      await act(async () => swiftOption.click())
      const genBtn = document.querySelector<HTMLButtonElement>('[data-testid="dev-generate-code"]')!
      await act(async () => genBtn.click())
      expect(document.querySelector('[data-testid="dev-generated-code"]')?.textContent).toContain('RoundedRectangle')
    } finally {
      await act(async () => root.unmount())
      editor.dispose()
      dom.window.close()
    }
  })

  test('ReviewsPanel supports Dev Mode annotation categories and live pinned property chips', async () => {
    const dom = setupDom()
    const doc = blank('Annotations')
    doc.schemaVersion = 39
    const rect = mk('rectangle', { name: 'CTA', width: 144, height: 48, radii: [8, 8, 8, 8] })
    doc.pages[0].children = [rect.id]
    doc.nodes[rect.id] = rect
    doc.reviews = [{
      id: 'ann-1',
      pageId: doc.pages[0].id,
      nodeId: rect.id,
      position: { x: 10, y: 10 },
      kind: 'annotation',
      category: 'accessibility',
      pinnedProperties: ['width', 'cornerRadius'],
      resolved: false,
      messages: [{ id: 'm-1', author: 'Designer', text: 'Min touch target 48px', createdAt: 1000 }],
    }]
    validateDocument(doc)
    expect(formatPinnedPropertyValue(rect, 'width')).toBe('144px')
    expect(formatPinnedPropertyValue(rect, 'cornerRadius')).toBe('8px')

    const editor = new Editor(doc)
    editor.set({ commentSelection: 'ann-1' })
    const root = createRoot(document.getElementById('root')!)
    try {
      await act(async () => {
        root.render(<ReviewsPanel editor={editor} />)
      })
      expect(document.querySelector<HTMLButtonElement>('[data-testid="annotation-category-select"]')?.dataset.value).toBe('accessibility')
      expect(document.querySelector('select[data-testid="annotation-category-select"]')).toBeNull()
      expect(document.querySelector('[data-testid="annotation-chip-width"]')?.textContent).toContain('144px')
      expect(document.querySelector('[data-testid="annotation-chip-cornerRadius"]')?.textContent).toContain('8px')
    } finally {
      await act(async () => root.unmount())
      editor.dispose()
      dom.window.close()
    }
  })

  test('ReviewsPanel keeps empty pinned properties, localizes labels, and syncs resolved filtering with canvas pins', async () => {
    const dom = setupDom()
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN', figmaResolved: false, figmaComments: true, figmaAnnotations: true })
    const doc = blank('Reviews')
    doc.schemaVersion = 39
    const rect = mk('rectangle', { name: 'CTA', width: 144, height: 48, radii: [8, 8, 8, 8] })
    doc.pages[0].children = [rect.id]
    doc.nodes[rect.id] = rect
    const pageId = doc.pages[0].id
    doc.reviews = [
      {
        id: 'ann-1', pageId, nodeId: rect.id, position: { x: 10, y: 10 }, kind: 'annotation',
        category: 'development', properties: ['width', 'height'], pinnedProperties: ['width'], resolved: false,
        messages: [{ id: 'm-1', author: 'Designer', text: 'Open note', createdAt: 1 }],
      },
      {
        id: 'ann-2', pageId, nodeId: rect.id, position: { x: 20, y: 20 }, kind: 'annotation',
        category: 'development', resolved: true,
        messages: [{ id: 'm-2', author: 'Designer', text: 'Resolved note', createdAt: 2 }],
      },
    ]
    validateDocument(doc)
    const editor = new Editor(doc)
    editor.set({ commentSelection: 'ann-1' })
    const root = createRoot(document.getElementById('root')!)
    const composerHost = document.createElement('div')
    document.body.append(composerHost)
    const composerRoot = createRoot(composerHost)
    try {
      await act(async () => { root.render(<ReviewsPanel editor={editor} />) })
      expect(document.querySelector('[data-testid="annotation-chip-width"]')?.textContent).toBe('宽度: 144px')
      expect(document.querySelector('[data-testid="annotation-chip-cornerRadius"]')).toBeNull()
      const widthToggle = document.querySelector<HTMLInputElement>('[data-testid="annotation-pin-width"]')!
      expect(widthToggle.checked).toBe(true)
      await act(async () => { widthToggle.click() })
      expect(editor.state.doc.reviews![0].pinnedProperties).toEqual([])
      expect(document.querySelector('[data-testid="annotation-pin-chips"]')).toBeNull()
      expect(document.querySelector<HTMLInputElement>('[data-testid="annotation-pin-height"]')!.checked).toBe(false)

      const resolvedButton = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '已解决')!
      await act(async () => { resolvedButton.click() })
      expect(interfacePreference.getSnapshot().figmaResolved).toBe(true)
      const resolvedThreads = [...document.querySelectorAll('.review-thread')]
      expect(resolvedThreads).toHaveLength(1)
      expect(resolvedThreads[0].textContent).toContain('Resolved note')
      const showResolved = [...document.querySelectorAll<HTMLLabelElement>('label')]
        .find(label => label.textContent?.includes('显示已解决'))!.querySelector('input')!
      await act(async () => { showResolved.click() })
      expect(interfacePreference.getSnapshot().figmaResolved).toBe(false)
      const visibleThreads = [...document.querySelectorAll('.review-thread')]
      expect(visibleThreads).toHaveLength(1)
      expect(visibleThreads[0].textContent).toContain('Open note')

      editor.set({ tool: 'annotate', commentSelection: undefined })
      await act(async () => {
        composerRoot.render(<CommentDraftComposer editor={editor} draft={{ position: { x: 50, y: 50 }, nodeId: rect.id, kind: 'annotation' }} view={{ x: 0, y: 0, zoom: 1 }} viewport={{ width: 800, height: 600 }} />)
      })
      const labels = [...composerHost.querySelectorAll('.annotation-pin-selector label')].map(label => label.textContent?.trim())
      expect(labels).toContain('宽度')
      expect(labels).toContain('圆角')
      expect(labels).not.toContain('cornerRadius')
    } finally {
      await act(async () => { composerRoot.unmount(); root.unmount() })
      composerHost.remove()
      editor.dispose()
      dom.window.close()
    }
  })
})

describe('#2116 Multi-Edit, Typography & Auto Layout Grid Handles', () => {
  test('multi-frame alignment aligns locally per parent frame, flips/rotates around own center, and edits multi-text atomically', async () => {
    const dom = setupDom()
    const doc = blank('Multi Edit')
    doc.schemaVersion = 39
    const f1 = mk('frame', { name: 'Card 1', width: 200, height: 100, transform: [1, 0, 0, 1, 0, 0] })
    const f2 = mk('frame', { name: 'Card 2', width: 200, height: 100, transform: [1, 0, 0, 1, 400, 0] })
    const t1 = mk('text', { name: 'Label', text: 'Buy', width: 60, height: 20, transform: [1, 0, 0, 1, 20, 10] })
    const t2 = mk('text', { name: 'Label', text: 'Buy', width: 60, height: 20, transform: [1, 0, 0, 1, 80, 10] })
    f1.children = [t1.id]
    f2.children = [t2.id]
    doc.pages[0].children = [f1.id, f2.id]
    for (const n of [f1, f2, t1, t2]) doc.nodes[n.id] = n

    expect(isMultiFrameSelection(doc, [t1.id, t2.id])).toBe(true)
    expect(multiFramePasteTargets(doc, [t1.id, t2.id])).toEqual([f1.id, f2.id])

    const patches = arrangePatches(doc, doc.pages[0].id, [t1.id, t2.id], 'align-left')!
    expect(patches[t1.id].transform[4]).toBeCloseTo(0, 5)
    expect(patches[t2.id].transform[4]).toBeCloseTo(0, 5)

    const editor = new Editor(doc)
    editor.select([t1.id, t2.id])
    expect(multiFrameLocalTransform(editor, [t1.id, t2.id], 'flip-horizontal')).toBe(true)
    expect(editor.state.doc.nodes[t1.id].transform[0]).toBeCloseTo(1, 5)
    expect(editor.state.doc.nodes[t1.id].transform[4]).toBeCloseTo(20, 5)
    expect(editor.state.doc.nodes[t2.id].transform[4]).toBeCloseTo(80, 5)

    expect(applyMultiEditText(editor, [t1.id, t2.id], 'Order Now')).toBe(true)
    expect(editor.state.doc.nodes[t1.id].text).toBe('Order Now')
    expect(editor.state.doc.nodes[t2.id].text).toBe('Order Now')

    const root = createRoot(document.getElementById('root')!)
    try {
      await act(async () => {
        root.render(<MultiSelectionInspector editor={editor} nodes={[editor.state.doc.nodes[t1.id], editor.state.doc.nodes[t2.id]]} />)
      })
      expect(document.querySelector('[data-testid="multi-edit-frames-badge"]')).not.toBeNull()
      const textarea = document.querySelector<HTMLTextAreaElement>('[data-testid="multi-edit-text-input"]')!
      expect(textarea.value).toBe('Order Now')
    } finally {
      await act(async () => root.unmount())
      editor.dispose()
      dom.window.close()
    }
  })

  test('TextStylePanel exposes maxLines, fvar sliders & named instances, vertical trim, hanging punctuation/list, and % letter spacing', async () => {
    const dom = setupDom()
    const sfnt = makeSyntheticVariableFontBytes()
    const parsed = parseFvarBytes(sfnt)
    expect(parsed.axes).toHaveLength(2)
    expect(parsed.axes[0]).toMatchObject({ tag: 'wdth', name: 'Width', min: 75, default: 100, max: 125 })
    expect(parsed.instances[0]).toMatchObject({ name: 'Condensed Bold', coordinates: { wdth: 80, opsz: 24 } })

    vi.spyOn(fontFvar, 'parseEmbeddedFontVariations').mockReturnValue(parsed)
    const doc = blank('Typography')
    doc.schemaVersion = 39
    const txt = mk('text', {
      name: 'Heading',
      text: 'Hello World',
      fontSize: 20,
      textStyle: {
        fontId: 'default',
        fallbacks: [],
        weight: 400,
        lineHeight: 1.4,
        letterSpacing: 2,
        wrap: true,
        truncation: 'ending',
        maxLines: 2,
        align: 'start',
        direction: 'auto',
      },
    })
    doc.pages[0].children = [txt.id]
    doc.nodes[txt.id] = txt

    const warnings: string[] = []
    const sampleTextNode = mk('text', { text: 'Item 1', textStyle: { ...txt.textStyle! } })
    importFigTextLists(
      sampleTextNode,
      { textData: { characters: 'Item 1' }, hangingList: true },
      { add: (msg: string) => warnings.push(msg) },
    )
    expect(sampleTextNode.textStyle?.hangingList).toBe(true)
    expect(warnings.some((w) => w.includes('hangingList is not applied'))).toBe(false)

    const editor = new Editor(doc)
    editor.select([txt.id])
    const root = createRoot(document.getElementById('root')!)
    try {
      await act(async () => {
        root.render(<TextStylePanel editor={editor} node={editor.state.doc.nodes[txt.id]} ids={[txt.id]} />)
      })
      expect(document.querySelector<HTMLInputElement>('[data-testid="text-max-lines"]')?.value).toBe('2')
      expect(document.querySelector('[data-testid="fvar-axis-sliders"]')).not.toBeNull()
      expect(document.querySelector('[data-testid="fvar-axis-slider-wdth"]')).not.toBeNull()
      expect(document.querySelector('[data-testid="fvar-instance-select"]')).not.toBeNull()
      expect(document.querySelector('[data-testid="text-leading-trim"]')).not.toBeNull()
      expect(document.querySelector('[data-testid="text-hanging-punctuation"]')).not.toBeNull()
      expect(document.querySelector('[data-testid="text-hanging-list"]')).not.toBeNull()
      expect(document.querySelector('[data-testid="letter-spacing-unit"]')).not.toBeNull()

      const trimTrigger = document.querySelector<HTMLButtonElement>('[data-testid="text-leading-trim"]')!
      expect(trimTrigger.getAttribute('aria-haspopup')).toBe('listbox')
      await act(async () => { trimTrigger.click() })
      const trimOption = document.querySelector<HTMLButtonElement>('[role="listbox"] [role="option"][data-value="cap-height"]')!
      expect(trimOption).not.toBeNull()
      await act(async () => { trimOption.click() })
      expect(editor.state.doc.nodes[txt.id].textStyle?.leadingTrim).toBe('cap-height')
    } finally {
      await act(async () => root.unmount())
      editor.dispose()
      dom.window.close()
    }
  })

  test('Auto Layout Grid overlay computes tracks/dividers and CanvasLayoutHandles renders interactive grid & child span controls', async () => {
    const dom = setupDom()
    const doc = blank('Grid Handles')
    doc.schemaVersion = 39
    const gridFrame = mk('frame', {
      name: 'Grid',
      width: 340,
      height: 220,
      layout: { ...defaultLayout(), mode: 'grid', columns: 3, gap: 10, lineGap: 10, padding: [10, 10, 10, 10] },
    })
    const child = mk('rectangle', { name: 'Cell 1', width: 90, height: 80 })
    gridFrame.children = [child.id]
    doc.pages[0].children = [gridFrame.id]
    doc.nodes[gridFrame.id] = gridFrame
    doc.nodes[child.id] = child

    const overlay = gridLayoutOverlay(doc, gridFrame.id)!
    expect(overlay.columns).toBe(3)
    expect(overlay.cells).toHaveLength(3)
    expect(overlay.columnDividers).toHaveLength(2)

    const resized = resizeGridTrack(gridFrame.layout!, 'col', 0, 20, overlay.colSizes)
    expect(resized.gridColumns?.[0].mode).toBe('flex')
    expect(resizeGridTrack(gridFrame.layout!, 'col', 0, 20, overlay.colSizes, { preserveFr: false }).gridColumns?.[0].mode).toBe('fixed')
    expect(mutateGridTrackCount(gridFrame.layout!, 'col', 1, overlay.rows).columns).toBe(4)
    expect(updateGridChildSpan(child.sizing, 'col', 1, 3).columnSpan).toBe(2)

    const editor = new Editor(doc)
    editor.select([gridFrame.id])
    const root = createRoot(document.getElementById('root')!)
    try {
      await act(async () => {
        root.render(<CanvasLayoutHandles editor={editor} view={{ x: 0, y: 0, zoom: 1 }} size={{ width: 800, height: 600 }} visible />)
      })
      expect(document.querySelectorAll('[data-testid="grid-cell-outline"]').length).toBe(3)
      expect(document.querySelector('[data-testid="grid-col-divider-0"]')).not.toBeNull()
      expect(document.querySelector('[data-testid="grid-add-col"]')).not.toBeNull()

      await act(async () => {
        document.querySelector<HTMLButtonElement>('[data-testid="grid-add-col"]')!.click()
      })
      expect(editor.state.doc.nodes[gridFrame.id].layout?.columns).toBe(4)

      await act(async () => {
        editor.select([child.id])
      })
      expect(document.querySelector('[data-testid="grid-span-col-inc"]')).not.toBeNull()
      await act(async () => {
        document.querySelector<HTMLButtonElement>('[data-testid="grid-span-col-inc"]')!.click()
      })
      expect(editor.state.doc.nodes[child.id].sizing?.columnSpan).toBe(2)
    } finally {
      await act(async () => root.unmount())
      editor.dispose()
      dom.window.close()
    }
  })
})

describe('#2117 Workspace, Dark Mode, ⌘K, Minimap/Outlines, Dividers & AVIF', () => {
  test('Figma mode supports Dark appearance and Interface Scale in AdaptivePanels & InterfaceSettings', async () => {
    const dom = setupDom()
    interfacePreference.set({ uiMode: 'figma', sketchAppearance: 'dark', interfaceScale: 1.25 })
    function Harness() {
      useAdaptivePanels(false)
      const appearance = useSketchAppearance()
      return <div data-figma-dark={String(appearance.figmaDark)}><InterfaceSettings /></div>
    }
    const root = createRoot(document.getElementById('root')!)
    try {
      await act(async () => root.render(<Harness />))
      expect(document.documentElement.getAttribute('data-figma-appearance')).toBe('dark')
      expect(document.documentElement.getAttribute('data-interface-scale')).toBe('1.25')
      expect(document.querySelector<HTMLButtonElement>('[data-testid="sketchAppearance"]')).toBeNull()
      expect(document.querySelector<HTMLButtonElement>('[data-testid="interface-scale-select"]')?.textContent).toContain('125%')
    } finally {
      await act(async () => root.unmount())
      dom.window.close()
    }
  })

  test('⌘K command search includes plugins, pages, panels, typography, and un-gated Figma commands', async () => {
    const dom = setupDom()
    const doc = blank('Cmd Search')
    const p2Id = crypto.randomUUID()
    doc.pages.push({ id: p2Id, name: 'Design Tokens', children: [], background: '#f5f5f5' })
    const editor = new Editor(doc)
    const context = { profile: 'figma-like' as const, platform: 'mac' as const, desktop: true, uiMode: 'figma' as const, figmaDraw: false }
    const entries = commandSearchEntries(editor, context, 'en', {
      plugins: [{
        grant: '00000000-0000-4000-8000-000000000001',
        id: 'sample.icon',
        name: 'Iconify Pro',
        displayName: 'Iconify Pro',
        manifestText: '{}',
        editorType: ['figma'],
        capabilities: [],
      }],
    })
    const ids = new Set(entries.map((e) => e.id))
    expect(ids.has('swap-fills-and-strokes')).toBe(true)
    expect(ids.has('fit-frame-content')).toBe(true)
    expect(ids.has('close-path')).toBe(true)
    expect(ids.has('join-paths')).toBe(true)
    expect(ids.has('tidy-selection')).toBe(true)
    expect(ids.has('toggle-rulers')).toBe(true)
    expect(ids.has('toggle-outlines')).toBe(true)
    expect(ids.has('go-to-main-component')).toBe(true)
    expect(ids.has('combine-as-variants')).toBe(true)
    expect(ids.has('reset-instance')).toBe(true)
    expect(ids.has('panel-variables')).toBe(true)
    expect(ids.has('panel-dev-mode')).toBe(true)
    expect(ids.has(`go-to-page-${p2Id}`)).toBe(true)
    expect(filterCommandSearch(entries, 'Iconify')[0]?.action).toEqual({
      kind: 'run-plugin',
      grant: '00000000-0000-4000-8000-000000000001',
      name: 'Iconify Pro',
    })

    const pageEntry = entries.find((e) => e.id === `go-to-page-${p2Id}`)!
    await runCommandSearch(editor, pageEntry, context)
    expect(editor.state.page).toBe(p2Id)
    editor.dispose()
    dom.window.close()
  })

  test('ViewControls shows minimap in Figma and outlines in Sketch; CanvasOverview drags; PageList renders --- dividers; AVIF fails closed', async () => {
    const dom = setupDom()
    const doc = blank('Workspace Extras')
    doc.schemaVersion = 39
    const rect = mk('rectangle', {
      name: 'Box',
      width: 100,
      height: 100,
      exportSettings: [{ id: 'e1', format: 'avif', scale: 1, suffix: '' }],
    })
    doc.pages[0].children = [rect.id]
    doc.nodes[rect.id] = rect
    doc.pages.push({ id: crypto.randomUUID(), name: '---', children: [], background: '#f5f5f5' })
    validateDocument(doc)

    // The Sketch export row lists AVIF only when the runtime can encode it
    // (jsdom cannot), but an authored AVIF setting always keeps its entry.
    expect(layerExportFormatOptions(false, 'png')).not.toContain('avif')
    expect(layerExportFormatOptions(false, 'avif')).toContain('avif')
    expect(layerExportFormatOptions(true, 'avif')).toContain('avif')
    expect(layerExportFormatLabel('avif', true, (s) => s)).toBe('AVIF')
    const plan = planAllAssets(doc, { scope: 'page', pageId: doc.pages[0].id, revision: 1 })
    expect(plan.tasks[0]?.executable).toBe(true)
    expect(plan.tasks[0]?.path).toBe('Box.avif')
    await expect(encodePngBytesToAvifBlob(new Uint8Array([1, 2, 3]))).rejects.toThrow('AVIF')

    const editor = new Editor(doc)
    const root = createRoot(document.getElementById('root')!)
    try {
      interfacePreference.set({ uiMode: 'figma' })
      await act(async () => {
        root.render(<ViewControls editor={editor} size={{ width: 800, height: 600 }} fit={() => {}} />)
      })
      expect(document.querySelector('[data-testid="view-toggle-minimap"]')).not.toBeNull()

      interfacePreference.set({ uiMode: 'sketch' })
      await act(async () => {
        root.render(<ViewControls editor={editor} size={{ width: 800, height: 600 }} fit={() => {}} />)
      })
      expect(document.querySelector('[data-testid="view-outline-options"]')).not.toBeNull()

      await act(async () => {
        root.render(<PageList editor={editor} onRename={() => {}} />)
      })
      expect(document.querySelector('[data-testid="page-divider-row"]')).not.toBeNull()
      expect(document.querySelector('[data-testid="add-page-divider"]')).not.toBeNull()

      await act(async () => {
        root.render(
          <CanvasOverview
            editor={editor}
            entries={[]}
            view={{ x: 0, y: 0, zoom: 1 }}
            size={{ width: 800, height: 600 }}
            contentBounds={{ x: 0, y: 0, width: 1000, height: 1000 }}
            label="Minimap"
          />,
        )
      })
      const svg = document.querySelector<SVGSVGElement>('[data-testid="canvas-overview"]')!
      svg.getBoundingClientRect = () => ({ left: 0, top: 0, width: 156, height: 112, right: 156, bottom: 112, x: 0, y: 0, toJSON: () => {} })
      const initialX = editor.state.view.x
      await act(async () => {
        svg.dispatchEvent(new dom.window.MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 40, clientY: 40 }))
        svg.dispatchEvent(new dom.window.MouseEvent('pointermove', { bubbles: true, clientX: 120, clientY: 80 }))
        svg.dispatchEvent(new dom.window.MouseEvent('pointerup', { bubbles: true, clientX: 120, clientY: 80 }))
      })
      expect(editor.state.view.x).not.toBe(initialX)
    } finally {
      await act(async () => root.unmount())
      editor.dispose()
      dom.window.close()
    }
  })
})
