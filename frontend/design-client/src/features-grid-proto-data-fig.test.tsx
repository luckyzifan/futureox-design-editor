// @ts-expect-error jsdom is a test-only dependency
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vitest'

const bootstrap = await vi.hoisted(async () => {
  // @ts-expect-error jsdom is a test-only dependency
  const { JSDOM: HoistedJsdom } = await import('jsdom')
  const dom = new HoistedJsdom('<!doctype html><html><body></body></html>')
  for (const name of ['window', 'document', 'navigator'] as const) {
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  }
  return dom
})
bootstrap.window.close()

vi.mock('./kernel/Surface', () => ({
  KernelSurface(props: { document: DesignDocument; pageId: string }) {
    return React.createElement('div', {
      'data-testid': 'surface-boundary',
      'data-page-id': props.pageId,
    })
  },
}))
import { Editor } from './engine'
import {
  blank,
  defaultSizing,
  formatGridTrackTemplate,
  node,
  paint,
  parseGridTrackTemplate,
  validateDocument,
  type DesignDocument,
} from './model'
import { emptySystem } from './design-system'
import { appendDocument } from './append-document'
import {
  endPrototypeMaintainedTrigger,
  initialPrototype,
  prototypeDocument,
  prototypeEvent,
} from './prototype'
import { validatePrototype } from './automation/interactions'
import { PrototypePlayer } from './PrototypePlayer'
import { LayoutPanel } from './LayoutPanel'
import { SketchDataDialog } from './SketchDataDialog'
import {
  countBoundSketchDataNodes,
  detachSketchData,
  sketchDataTargets,
  parseJsonDataset,
  parseTxtDataset,
  populateSketchData,
  registerSketchDataset,
  refreshSketchData,
} from './sketch-data'
import { decodeFig, importFig } from './import-fig'
import { initializePicking, kernelLayout } from './kernel/picking'
import { encodeDocumentBinary, decodeDocumentBinary } from './kernel/binfmt'
import { export_fig_json } from './generated/design-kernel/design_kernel'

function withJsdom(run: (dom: JSDOM) => Promise<void>) {
  const dom = new JSDOM('<html><body><div id="root"></div></body></html>', { url: 'https://design.invalid' })
  ;(dom.window as any).matchMedia = (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })
  const keys = ['window', 'document', 'navigator', 'HTMLElement', 'HTMLVideoElement', 'HTMLMediaElement', 'HTMLInputElement', 'HTMLSelectElement', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent'] as const
  for (const name of keys) {
    vi.stubGlobal(name, name === 'window' ? dom.window : (dom.window as any)[name])
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  return run(dom).finally(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    dom.window.close()
  })
}

test('1. Non-uniform Grid auto-layout tracks (120px 1fr 2fr, 60px hug 1fr) and explicit cell placement resolve exact WASM geometry and edit cleanly in LayoutPanel', async () => {
  await initializePicking()
  expect(parseGridTrackTemplate('120px 1fr 2fr')).toEqual([
    { mode: 'fixed', value: 120 },
    { mode: 'flex', value: 1 },
    { mode: 'flex', value: 2 },
  ])
  expect(formatGridTrackTemplate([
    { mode: 'fixed', value: 60 },
    { mode: 'hug' },
    { mode: 'flex', value: 1 },
  ])).toBe('60px hug 1fr')

  const doc = blank()
  doc.schemaVersion = 38
  const grid = node('frame', 0, 0, 520, 320)
  grid.name = 'Heterogeneous Grid'
  grid.layout = {
    mode: 'grid',
    columns: 3,
    gap: 10,
    lineGap: 10,
    padding: [10, 10, 10, 10],
    align: 'stretch',
    justify: 'start',
    wrap: false,
    fillRows: false,
    gridColumns: parseGridTrackTemplate('120px 1fr 2fr')!,
    gridRows: parseGridTrackTemplate('60px hug 1fr')!,
  }

  const sidebar = node('rectangle', 0, 0, 50, 50)
  sidebar.name = 'Sidebar'
  sidebar.sizing = { ...defaultSizing(), width: 'fill', height: 'fill', columnStart: 1, rowStart: 1, rowSpan: 3 }

  const header = node('rectangle', 0, 0, 80, 44)
  header.name = 'Header'
  header.sizing = { ...defaultSizing(), width: 'fill', height: 'fill', columnStart: 2, rowStart: 1, columnSpan: 2 }

  const hugCard = node('rectangle', 0, 0, 90, 90)
  hugCard.name = 'Intrinsic Card'
  hugCard.sizing = { ...defaultSizing(), width: 'fill', height: 'fixed', columnStart: 2, rowStart: 2 }

  const mainPanel = node('rectangle', 0, 0, 100, 100)
  mainPanel.name = 'Main Panel'
  mainPanel.sizing = { ...defaultSizing(), width: 'fill', height: 'fill', columnStart: 3, rowStart: 2, rowSpan: 2 }

  grid.children = [sidebar.id, header.id, hugCard.id, mainPanel.id]
  for (const item of [grid, sidebar, header, hugCard, mainPanel]) doc.nodes[item.id] = item
  doc.pages[0].children = [grid.id]

  validateDocument(doc)
  const resolved = kernelLayout(doc)
  // Inner width = 520 - 20 = 500; gaps = 20 => available = 480; fixed 120 => 360 split 1:2 => [120, 120, 240]
  // Inner height = 320 - 20 = 300; gaps = 20 => available = 280; fixed 60 + hug 90 = 150 => flex 1fr = 130 => [60, 90, 130]
  const box = (id: string) => {
    const n = resolved.nodes[id]
    return { x: n.transform[4], y: n.transform[5], width: n.width, height: n.height }
  }
  expect(box(sidebar.id)).toEqual({ x: 10, y: 10, width: 120, height: 300 })
  expect(box(header.id)).toEqual({ x: 140, y: 10, width: 370, height: 60 })
  expect(box(hugCard.id)).toEqual({ x: 140, y: 80, width: 120, height: 90 })
  expect(box(mainPanel.id)).toEqual({ x: 270, y: 80, width: 240, height: 230 })

  await withJsdom(async () => {
    const editor = new Editor(doc)
    editor.select([grid.id])
    const root = createRoot(document.getElementById('root')!)
    try {
      await act(async () => root.render(<LayoutPanel editor={editor} node={editor.state.doc.nodes[grid.id]} ids={[grid.id]} />))
      const colInput = document.querySelector<HTMLInputElement>('input[aria-label="列轨道模板"]')!
      expect(colInput.value).toBe('120px 1fr 2fr')
      await act(async () => {
        colInput.focus()
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
        setter.call(colInput, '100px 1fr 3fr')
        colInput.dispatchEvent(new Event('input', { bubbles: true }))
        colInput.dispatchEvent(new Event('change', { bubbles: true }))
      })
      await act(async () => {
        colInput.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      })
      expect(editor.state.doc.nodes[grid.id].layout?.gridColumns).toEqual([
        { mode: 'fixed', value: 100 },
        { mode: 'flex', value: 1 },
        { mode: 'flex', value: 3 },
      ])
      editor.undo()
      expect(editor.state.doc.nodes[grid.id].layout?.gridColumns?.[0]).toEqual({ mode: 'fixed', value: 120 })
      editor.redo()
      expect(editor.state.doc.nodes[grid.id].layout?.gridColumns?.[0]).toEqual({ mode: 'fixed', value: 100 })
    } finally {
      await act(async () => root.unmount())
      editor.dispose()
    }
  })
})

test('2. Prototype media playback, transitionResetInteractiveComponents state reset, and Sketch set-visibility actions execute in PrototypeState and PrototypePlayer', async () => {
  await initializePicking()
  const doc = blank()
  doc.schemaVersion = 38
  doc.designSystem = emptySystem()
  doc.designSystem.collections.c = { name: 'UI', modes: ['m'], defaultMode: 'm' }

  const frameA = node('frame', 0, 0, 400, 300)
  frameA.name = 'Screen A'
  const frameB = node('frame', 500, 0, 400, 300)
  frameB.name = 'Screen B'

  const videoLayer = node('rectangle', 20, 20, 200, 120)
  videoLayer.name = 'Hero Video'
  const videoPaint = paint('#000000', 'image')
  // Minimal valid 1x1 PNG poster + valid ISO BMFF MP4 ftyp header
  const mp4Uri = 'data:video/mp4;base64,AAAAEGZ0eXBpc29tAAAAAA=='
  videoPaint.image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg=='
  videoPaint.video = mp4Uri
  videoLayer.fills = [videoPaint]

  const badge = node('rectangle', 20, 160, 100, 40)
  badge.name = 'Status Badge'
  badge.visible = true

  // Variant set + instance on Screen A to verify transitionResetInteractiveComponents
  const variantSet = node('frame', 0, 400, 240, 80)
  variantSet.name = 'ToggleSet'
  variantSet.componentSet = true
  const compDefault = node('frame', 10, 10, 80, 32)
  compDefault.name = 'State=Default'
  compDefault.component = { variants: { State: 'Default' }, properties: {} }
  const compActive = node('frame', 110, 10, 80, 32)
  compActive.name = 'State=Active'
  compActive.component = { variants: { State: 'Active' }, properties: {} }
  variantSet.children = [compDefault.id, compActive.id]

  const inst = node('frame', 140, 160, 80, 32)
  inst.name = 'Toggle Instance'
  inst.children = []
  inst.instance = { componentId: compDefault.id, overrides: {}, propertyValues: {} }

  const playBtn = node('rectangle', 240, 20, 60, 32)
  playBtn.name = 'Play Seek'
  const visBtn = node('rectangle', 240, 64, 60, 32)
  visBtn.name = 'Toggle Badge'
  const hoverBtn = node('rectangle', 240, 108, 60, 32)
  hoverBtn.name = 'Hover Hide'
  const navResetBtn = node('rectangle', 240, 152, 60, 32)
  navResetBtn.name = 'Go B With Reset'

  frameA.children = [videoLayer.id, badge.id, inst.id, playBtn.id, visBtn.id, hoverBtn.id, navResetBtn.id]
  for (const item of [frameA, frameB, videoLayer, badge, variantSet, compDefault, compActive, inst, playBtn, visBtn, hoverBtn, navResetBtn]) {
    doc.nodes[item.id] = item
  }
  doc.pages[0].children = [frameA.id, frameB.id, variantSet.id]

  doc.prototype = {
    startNode: frameA.id,
    interactions: {
      [playBtn.id]: [{
        trigger: 'click',
        actions: [
          { kind: 'media', target: videoLayer.id, mediaAction: 'play' },
          { kind: 'media', target: videoLayer.id, mediaAction: 'seek', mediaSkipToTime: 12.5 },
          { kind: 'media', target: videoLayer.id, mediaAction: 'forward', mediaSkipByAmount: 2.5 },
        ],
      }],
      [inst.id]: [{
        trigger: 'click',
        actions: [{ kind: 'change-to', target: compActive.id, transitionStyle: 'none' }],
      }],
      [visBtn.id]: [{
        trigger: 'click',
        actions: [{ kind: 'set-visibility', target: badge.id, value: 'toggle' }],
      }],
      [hoverBtn.id]: [{
        trigger: 'while-hovering',
        actions: [{ kind: 'set-visibility', target: badge.id, value: 'hide' }],
      }],
      [navResetBtn.id]: [{
        trigger: 'click',
        actions: [{
          kind: 'navigate',
          target: frameB.id,
          transitionStyle: 'dissolve',
          transitionResetInteractiveComponents: true,
        }],
      }],
    },
  }

  validateDocument(doc)
  expect(validatePrototype(doc, doc.prototype)).toEqual(doc.prototype)

  let state = initialPrototype(doc, frameA.id)
  state = prototypeEvent(doc, state, playBtn.id, 'click')
  expect(state.mediaRuntime?.[videoLayer.id]).toMatchObject({
    playing: true,
    currentTime: 15,
    muted: false,
  })

  state = prototypeEvent(doc, state, inst.id, 'click')
  expect(state.instanceStates?.[inst.id]).toBe(compActive.id)

  // Sketch-style one-click visibility toggle
  state = prototypeEvent(doc, state, visBtn.id, 'click')
  expect(state.layerVisibility?.[badge.id]).toBe(false)
  expect(prototypeDocument(doc, state).nodes[badge.id].visible).toBe(false)
  state = prototypeEvent(doc, state, visBtn.id, 'click')
  expect(state.layerVisibility?.[badge.id]).toBe(true)

  // while-hovering auto-reverts visibility on pointer leave
  state = prototypeEvent(doc, state, hoverBtn.id, 'while-hovering')
  expect(state.layerVisibility?.[badge.id]).toBe(false)
  state = endPrototypeMaintainedTrigger(doc, state, hoverBtn.id, 'while-hovering')
  expect(state.layerVisibility?.[badge.id]).toBe(true)

  // Hide badge again, then navigate with transitionResetInteractiveComponents: true.
  // Reset clears the destination frame only; the departing frame keeps its state.
  state = prototypeEvent(doc, state, visBtn.id, 'click')
  expect(state.layerVisibility?.[badge.id]).toBe(false)
  state = prototypeEvent(doc, state, navResetBtn.id, 'click')
  expect(state.current).toBe(frameB.id)
  expect(state.instanceStates?.[inst.id]).toBe(compActive.id)
  expect(state.layerVisibility?.[badge.id]).toBe(false)
  expect(state.mediaRuntime?.[videoLayer.id]).toBeDefined()

  // Verify PrototypePlayer mounts <video data-testid="prototype-video-..."> for real video layers
  await withJsdom(async () => {
    const playSpy = vi.fn(() => Promise.resolve())
    const pauseSpy = vi.fn()
    const loadSpy = vi.fn()
    const createdUrls: string[] = []
    const revokedUrls: string[] = []
    const origCreate = URL.createObjectURL
    const origRevoke = URL.revokeObjectURL
    URL.createObjectURL = vi.fn(() => {
      const next = `blob:design-app://app/video-${createdUrls.length + 1}`
      createdUrls.push(next)
      return next
    })
    URL.revokeObjectURL = vi.fn((url: string) => { revokedUrls.push(url) })
    Object.defineProperty(window.HTMLMediaElement.prototype, 'load', { configurable: true, value: loadSpy })
    Object.defineProperty(window.HTMLMediaElement.prototype, 'play', { configurable: true, value: playSpy })
    Object.defineProperty(window.HTMLMediaElement.prototype, 'pause', { configurable: true, value: pauseSpy })
    const root = createRoot(document.getElementById('root')!)
    try {
      await act(async () => root.render(<PrototypePlayer document={doc} startNode={frameA.id} onClose={() => {}} />))
      const videoEl = await vi.waitFor(() => {
        const found = document.querySelector<HTMLVideoElement>(`[data-testid="prototype-video-${videoLayer.id}"]`)
        expect(found).toBeTruthy()
        return found!
      })
      expect(videoEl.getAttribute('src')).toBe(createdUrls[0])
      expect(videoEl.getAttribute('src')?.startsWith('blob:')).toBe(true)
      const hotspot = document.querySelector<HTMLButtonElement>('button[aria-label="Play Seek"]')!
      expect(hotspot).toBeTruthy()
      await act(async () => hotspot.click())
      expect(playSpy).toHaveBeenCalled()
      expect(videoEl.getAttribute('data-playing')).toBe('true')
      expect(videoEl.getAttribute('data-current-time')).toBe('15')
      pauseSpy.mockClear()
    } finally {
      await act(async () => root.unmount())
      URL.createObjectURL = origCreate
      URL.revokeObjectURL = origRevoke
    }
    expect(revokedUrls).toEqual(createdUrls)
    expect(pauseSpy).toHaveBeenCalledOnce()
    expect(loadSpy).toHaveBeenCalledOnce()
  })
})

test('3. Sketch Data mounts local TXT/JSON datasets offline, populates text/images/component instances sequentially & randomly, refreshes, and roundtrips .fd binary + Undo/Redo', async () => {
  await initializePicking()

  const doc = blank()
  const card = node('frame', 0, 0, 320, 200)
  const titleA = node('text', 16, 16, 120, 24)
  titleA.text = 'Placeholder 1'
  const titleB = node('text', 16, 52, 120, 24)
  titleB.text = 'Placeholder 2'
  const avatar = node('ellipse', 180, 16, 48, 48)

  const masterText = node('text', 8, 8, 120, 24)
  masterText.text = 'Default Role'
  masterText.componentKey = 'role-text-key'
  const master = node('frame', 400, 0, 140, 48)
  master.name = 'MemberBadge'
  master.component = {
    variants: {},
    properties: {
      roleLabel: {
        name: 'Role',
        kind: 'text',
        targetKey: 'role-text-key',
        defaultValue: 'Default Role',
      },
    },
  }
  master.children = [masterText.id]

  const badgeInst = node('frame', 16, 96, 140, 48)
  badgeInst.name = 'MemberBadge Instance'
  badgeInst.children = []
  badgeInst.instance = {
    componentId: master.id,
    overrides: {},
    propertyValues: {},
  }

  card.children = [titleA.id, titleB.id, avatar.id, badgeInst.id]
  for (const item of [card, titleA, titleB, avatar, master, masterText, badgeInst]) doc.nodes[item.id] = item
  doc.pages[0].children = [card.id, master.id]

  const editor = new Editor(doc)
  try {
    const customTxt = registerSketchDataset(editor, parseTxtDataset('Product Cities', 'Hangzhou\nShanghai\nShenzhen'))
    const customJson = registerSketchDataset(editor, parseJsonDataset('Team JSON', JSON.stringify([
      { member: 'Lin Wei', title: 'Kernel Architect' },
      { member: 'Zhou Min', title: 'Design Engineer' },
    ])))
    expect(customJson.fields).toEqual(['member', 'title'])

    const textRes = populateSketchData(editor, {
      datasetId: customTxt.id,
      targetIds: [titleA.id, titleB.id],
      order: 'sequential',
      seed: 42,
    })
    expect(textRes.populated).toBe(2)

    const imgRes = populateSketchData(editor, {
      datasetId: 'builtin-avatars',
      targetIds: [avatar.id],
      order: 'sequential',
      seed: 42,
    })
    expect(imgRes.populated).toBe(1)

    const instRes = populateSketchData(editor, {
      datasetId: customJson.id,
      targetIds: [badgeInst.id],
      field: 'title',
      order: 'sequential',
      seed: 42,
    })
    expect(instRes.populated).toBe(1)

    expect(editor.state.doc.nodes[titleA.id].text).toBe('Hangzhou')
    expect(editor.state.doc.nodes[titleB.id].text).toBe('Shanghai')
    const avatarImageFill = editor.state.doc.nodes[avatar.id].fills.find(f => f.kind === 'image')
    expect(avatarImageFill?.image?.startsWith('data:image/png;base64,')).toBe(true)
    expect(editor.state.doc.nodes[badgeInst.id].instance?.propertyValues.roleLabel).toBe('Kernel Architect')
    expect([titleA.id, titleB.id, avatar.id, badgeInst.id].map(id => editor.state.doc.nodes[id].sketchData?.datasetId))
      .toEqual([customTxt.id, customTxt.id, 'builtin-avatars', customJson.id])
    expect(countBoundSketchDataNodes(editor.state.doc)).toBe(4)

    // Verify the binary retains node bindings and their shared dataset resources.
    const encodedFd = encodeDocumentBinary(editor.state.doc)
    const decodedFd = validateDocument(decodeDocumentBinary(encodedFd))
    expect(countBoundSketchDataNodes(decodedFd)).toBe(4)

    editor.select([master.id])
    const beforeUnbound = editor.state.doc
    expect(sketchDataTargets(editor)).toEqual([])
    expect(() => refreshSketchData(editor)).toThrow()
    expect(editor.state.doc).toBe(beforeUnbound)
    editor.select([master.id, avatar.id])
    expect(sketchDataTargets(editor)).toEqual([avatar.id])
    expect(refreshSketchData(editor).refreshed).toBe(1)
    expect(editor.state.doc.nodes[titleA.id]).toEqual(beforeUnbound.nodes[titleA.id])
    editor.undo()
    expect(detachSketchData(editor)).toBe(1)
    expect(editor.state.doc.nodes[avatar.id].fills).toEqual(beforeUnbound.nodes[avatar.id].fills)
    expect(editor.state.doc.nodes[avatar.id].sketchData).toBeUndefined()
    editor.undo()
    expect(editor.state.doc.nodes[avatar.id]).toEqual(beforeUnbound.nodes[avatar.id])
    editor.update([avatar.id], n => { n.locked = true })
    expect(sketchDataTargets(editor)).toEqual([])
    editor.undo()
    editor.select([])
    expect(() => refreshSketchData(editor, [])).toThrow()
    // One-click refresh advances bound nodes
    const refreshed = refreshSketchData(editor, undefined, 99)
    expect(refreshed.refreshed).toBe(4)
    expect(['Hangzhou', 'Shanghai', 'Shenzhen']).toContain(editor.state.doc.nodes[titleA.id].text)

    // Atomic undo restores pre-refresh values
    editor.undo()
    expect(editor.state.doc.nodes[titleA.id].text).toBe('Hangzhou')
    expect(editor.state.doc.nodes[badgeInst.id].instance?.propertyValues.roleLabel).toBe('Kernel Architect')

    // The component owns its binding. A new instance starts independently,
    // while an already-bound placement keeps its own refresh target.
    populateSketchData(editor, { datasetId: customJson.id, targetIds: [master.id], field: 'title' })
    const inserted = editor.insertComponent(master.id, { x: 350, y: 200 })
    expect(editor.state.doc.nodes[inserted].sketchData).toBeUndefined()
    expect(editor.state.doc.nodes[badgeInst.id].sketchData?.datasetId).toBe(customJson.id)
    expect(countBoundSketchDataNodes(editor.state.doc)).toBe(5)
  } finally {
    editor.dispose()
  }

  // Also verify SketchDataDialog mounts cleanly without network calls
  await withJsdom(async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const uiEditor = new Editor(doc)
    populateSketchData(uiEditor, { datasetId: 'builtin-avatars', targetIds: [avatar.id] })
    uiEditor.select([titleA.id])
    const root = createRoot(document.getElementById('root')!)
    try {
      await act(async () => root.render(<SketchDataDialog editor={uiEditor} onClose={() => {}} />))
      const dialog = document.querySelector('[data-testid="sketch-data-dialog"]')
      expect(dialog).toBeTruthy()
      expect(dialog!.querySelector('[role="status"]')?.textContent).toMatch(/\b0\b/)
      const refresh = [...dialog!.querySelectorAll('button')].find(b => /一键刷新数据|Refresh Data/.test(b.textContent!))
      expect(refresh?.disabled).toBe(true)
      expect(fetchSpy).not.toHaveBeenCalled()
    } finally {
      await act(async () => root.unmount())
      uiEditor.dispose()
    }
  })
})

test('Sketch Data saves large resources once, isolates documents and remaps bound resources on append', async () => {
  await initializePicking()
  const source = blank('Source')
  const text = node('text', 0, 0, 80, 32)
  source.nodes[text.id] = text
  source.pages[0].children.push(text.id)
  const original = new Editor(source)
  const destination = new Editor(blank('Destination'))
  const rows = [...Array.from({ length: 700 }, (_, i) => String(i) + 'x'.repeat(1800))]
  const dataset = parseTxtDataset('Large data', rows.join('\n'))
  let reopened: Editor | undefined
  try {
    registerSketchDataset(original, dataset)
    populateSketchData(original, { datasetId: dataset.id, targetIds: [text.id] })
    expect(original.state.doc.nodes[text.id].text).toBe(rows[0])
    expect(original.state.doc.fdCompatibility?.extensions).toBeUndefined()
    expect(destination.state.doc.designSystem?.sketchDatasets).toBeUndefined()
    const saved = validateDocument(decodeDocumentBinary(encodeDocumentBinary(original.state.doc)))
    reopened = new Editor(saved)
    expect(refreshSketchData(reopened).refreshed).toBe(1)
    expect(reopened.state.doc.nodes[text.id].text).toBe(rows[1])
    reopened.undo()
    expect(reopened.state.doc.nodes[text.id].text).toBe(rows[0])
    reopened.redo()
    expect(reopened.state.doc.nodes[text.id].text).toBe(rows[1])

    registerSketchDataset(destination, { ...dataset, items: ['Destination only'] })
    const appended = destination.change('Append bound layers', d => { appendDocument(d, saved, d.pages[0].id) })
    expect(appended.status, 'message' in appended ? appended.message : undefined).toBe('committed')
    const copy = Object.values(destination.state.doc.nodes).find(n => n.sketchData)!
    expect(copy.sketchData!.datasetId).not.toBe(dataset.id)
    expect(destination.state.doc.designSystem!.sketchDatasets![dataset.id].items).toEqual(['Destination only'])
    expect(refreshSketchData(destination, [copy.id]).refreshed).toBe(1)
    expect(destination.state.doc.nodes[copy.id].text).toBe(rows[1])

    const malformed = structuredClone(saved)
    Object.assign(malformed.designSystem!.sketchDatasets![dataset.id], { items: [null] })
    expect(() => validateDocument(malformed)).toThrow(/Sketch Data/)
    expect(() => registerSketchDataset(original, { ...dataset, id: 'invalid', items: [] })).toThrow()
    expect(original.state.doc.designSystem!.sketchDatasets).not.toHaveProperty('invalid')
  } finally {
    reopened?.dispose()
    original.dispose()
    destination.dispose()
  }
})

test('hiding an active prototype overlay releases the modal layer and re-enables the base hotspot', async () => {
  await initializePicking()
  const doc = blank('Overlay')
  doc.schemaVersion = 38
  const frame = node('frame', 0, 0, 300, 300)
  const overlay = node('frame', 420, 0, 120, 120)
  const show = node('rectangle', 5, 5, 30, 30)
  const hide = node('rectangle', 5, 5, 30, 30)
  show.name = 'Open overlay'
  hide.name = 'Hide overlay'
  frame.children = [show.id]
  overlay.children = [hide.id]
  for (const n of [frame, overlay, show, hide]) doc.nodes[n.id] = n
  doc.pages[0].children = [frame.id, overlay.id]
  doc.prototype = { interactions: {
    [show.id]: [{ trigger: 'click', actions: [{ kind: 'overlay', target: overlay.id }] }],
    [hide.id]: [{ trigger: 'click', actions: [{ kind: 'set-visibility', target: overlay.id, value: 'hide' }] }],
  }}
  await withJsdom(async () => {
    const root = createRoot(document.getElementById('root')!)
    try {
      await act(async () => root.render(<PrototypePlayer document={doc} startNode={frame.id} onClose={() => {}} />))
      const open = document.querySelector<HTMLButtonElement>('button[aria-label="Open overlay"]')!
      await act(async () => open.click())
      const close = document.querySelector<HTMLButtonElement>('.prototype-overlay button[aria-label="Hide overlay"]')!
      expect(close).toBeTruthy()
      await act(async () => close.click())
      expect(document.querySelector('.prototype-overlay')).toBeNull()
      expect(open.disabled).toBe(false)
    } finally {
      await act(async () => root.unmount())
    }
  })
})

test('4. Authored Futureox document exports directly to native .fig archive via WASM export_fig_json and roundtrips cleanly through TypeScript importFig', async () => {
  await initializePicking()
  const doc = blank()
  doc.name = 'Authored Native Fig Export'
  doc.schemaVersion = 38
  doc.designSystem = emptySystem()
  doc.designSystem.collections.theme = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
  doc.designSystem.variables.brandBg = {
    name: 'brand/bg',
    collection: 'theme',
    kind: 'color',
    values: { Light: '#2563eb', Dark: '#1e40af' },
  }

  const gridFrame = node('frame', 40, 40, 480, 320)
  gridFrame.name = 'Dashboard Grid'
  gridFrame.layout = {
    mode: 'grid',
    columns: 2,
    gap: 16,
    lineGap: 16,
    padding: [16, 16, 16, 16],
    align: 'stretch',
    justify: 'start',
    wrap: false,
    fillRows: false,
    gridColumns: [{ mode: 'fixed', value: 140 }, { mode: 'flex', value: 1 }],
    gridRows: [{ mode: 'fixed', value: 80 }, { mode: 'flex', value: 1 }],
  }

  const navCell = node('rectangle', 0, 0, 140, 80)
  navCell.name = 'Nav Cell'
  navCell.bindings = { 'fills.0.color': 'brandBg' }
  navCell.sizing = { ...defaultSizing(), width: 'fill', height: 'fill', columnStart: 1, rowStart: 1, rowSpan: 2 }

  const titleNode = node('text', 0, 0, 260, 40)
  titleNode.name = 'Heading'
  titleNode.text = 'Native FIG Export'
  titleNode.sizing = { ...defaultSizing(), width: 'fill', height: 'fixed', columnStart: 2, rowStart: 1 }

  const compLabel = node('text', 12, 10, 96, 24)
  compLabel.text = 'Submit'
  compLabel.componentKey = 'submit-label'
  const comp = node('frame', 600, 40, 120, 44)
  comp.name = 'PrimaryButton'
  comp.component = { variants: {}, properties: {} }
  comp.children = [compLabel.id]

  const inst = node('frame', 0, 0, 120, 44)
  inst.name = 'Submit Instance'
  inst.children = []
  inst.instance = { componentId: comp.id, overrides: {}, propertyValues: {} }
  inst.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed', columnStart: 2, rowStart: 2 }

  const secondFrame = node('frame', 40, 420, 480, 320)
  secondFrame.name = 'Confirmation Screen'

  gridFrame.children = [navCell.id, titleNode.id, inst.id]
  for (const item of [gridFrame, navCell, titleNode, comp, compLabel, inst, secondFrame]) doc.nodes[item.id] = item
  doc.pages[0].children = [gridFrame.id, comp.id, secondFrame.id]
  doc.prototype = {
    startNode: gridFrame.id,
    flows: [{ id: 'main-flow', name: 'Checkout', startNode: gridFrame.id }],
    interactions: {
      [inst.id]: [{
        trigger: 'click',
        actions: [{
          kind: 'navigate',
          target: secondFrame.id,
          transitionStyle: 'dissolve',
          durationMs: 250,
          transitionResetInteractiveComponents: true,
        }],
      }],
    },
  }

  validateDocument(doc)
  const figBytes = export_fig_json(JSON.stringify(doc))
  expect(figBytes.byteLength).toBeGreaterThan(256)
  // ZIP local file header magic PK\x03\x04
  expect(Array.from(figBytes.slice(0, 4))).toEqual([0x50, 0x4b, 0x03, 0x04])

  const reimported = importFig(figBytes, 'Roundtripped Authored Fig')
  validateDocument(reimported.document)

  const importedNodes = Object.values(reimported.document.nodes)
  const importedGrid = importedNodes.find(item => item.name === 'Dashboard Grid')!
  expect(importedGrid).toBeDefined()
  expect(importedGrid.layout?.mode).toBe('grid')
  expect(importedGrid.layout?.gridColumns).toEqual([
    { mode: 'fixed', value: 140 },
    { mode: 'flex', value: 1 },
  ])
  expect(importedGrid.layout?.gridRows).toEqual([
    { mode: 'fixed', value: 80 },
    { mode: 'flex', value: 1 },
  ])

  const importedInst = importedNodes.find(item => item.name === 'Submit Instance')!
  expect(importedInst?.instance).toBeDefined()
  expect(importedInst.sizing?.columnStart).toBe(2)
  expect(importedInst.sizing?.rowStart).toBe(2)

  const importedHeading = importedNodes.find(item => item.name === 'Heading')!
  expect(importedHeading?.text).toBe('Native FIG Export')

  expect(Object.values(reimported.document.designSystem?.variables ?? {}).some(v => v.name === 'brand/bg')).toBe(true)
  const importedInteractions = Object.values(reimported.document.prototype?.interactions ?? {}).flat()
  expect(importedInteractions.some(ev => ev.actions.some(a => a.kind === 'navigate' && a.transitionResetInteractiveComponents === true))).toBe(true)
})

test('exported FIG conditions execute both destinations with the remapped variable in the player', async () => {
  await initializePicking()
  const doc = blank('Conditional prototype')
  doc.schemaVersion = 38
  doc.designSystem = emptySystem()
  doc.designSystem.collections.mode = { name: 'Mode', modes: ['Default'], defaultMode: 'Default' }
  doc.designSystem.variables.enabled = { name: 'Enabled', kind: 'boolean', collection: 'mode', values: { Default: false } }
  const frames = ['Start', 'Enabled', 'Disabled'].map((name, index) => {
    const frame = node('frame', index * 120, 0, 100, 100)
    frame.name = name
    doc.nodes[frame.id] = frame
    doc.pages[0].children.push(frame.id)
    return frame
  })
  doc.prototype = { startNode: frames[0].id, interactions: { [frames[0].id]: [{
    trigger: 'click', actions: [{ kind: 'if', expression: { kind: 'variable', id: 'enabled' },
      thenActions: [{ kind: 'navigate', target: frames[1].id }],
      elseActions: [{ kind: 'navigate', target: frames[2].id }] }],
  }, {
    trigger: 'mouse-down', condition: { variable: 'enabled', equals: true },
    actions: [{ kind: 'navigate', target: frames[1].id }],
  }] } }
  const bytes = export_fig_json(JSON.stringify(doc))
  const change = decodeFig(bytes).data.nodeChanges.find((n: { name?: string }) => n.name === 'Start')
  const action = change.prototypeInteractions[0].actions[0]
  expect(action.connectionType).toBe('CONDITIONAL')
  expect(action.conditionalActions[0].condition.dataType).toBe('ALIAS')
  expect(action.conditionalActions[1].condition).toBeUndefined()
  const reopened = importFig(bytes).document
  const start = initialPrototype(reopened)
  const variable = Object.keys(reopened.designSystem!.variables)[0]
  for (const enabled of [false, true]) {
    const state = prototypeEvent(reopened, { ...start, values: { [variable]: enabled } }, start.current, 'click')
    expect(reopened.nodes[state.current].name).toBe(enabled ? 'Enabled' : 'Disabled')
    const guarded = prototypeEvent(reopened, { ...start, values: { [variable]: enabled } }, start.current, 'mouse-down')
    expect(reopened.nodes[guarded.current].name).toBe(enabled ? 'Enabled' : 'Start')
  }
  const actions = doc.prototype.interactions[frames[0].id][0].actions
  let alternative: typeof actions[number] = { kind: 'navigate', target: frames[2].id }
  for (let depth = 0; depth < 16; depth++)
    alternative = { kind: 'if', expression: { kind: 'literal', value: false },
      thenActions: [{ kind: 'navigate', target: frames[1].id }], elseActions: [alternative] }
  actions.splice(0, actions.length, alternative)
  const deep = importFig(export_fig_json(JSON.stringify(doc))).document
  const initial = initialPrototype(deep)
  expect(deep.nodes[prototypeEvent(deep, initial, initial.current, 'click').current].name).toBe('Disabled')
})
