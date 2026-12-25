// @vitest-environment jsdom
import { afterEach, describe, expect, test } from 'vitest'
import { createRoot, type Root } from 'react-dom/client'
import { act } from 'react'
import { Editor } from './engine'
import { boardObjects, resizeTable } from './board-tools'
import {
  createMain,
  detach,
  effectiveComponentProperties,
  insertInstance,
  pushInstanceChanges,
  stampKeys,
} from './components'
import { ComponentPanel } from './ComponentPanel'
import { canvasContextItems } from './canvas-menu-model'
import { emptySystem, installLibrary, publishLibrary } from './design-system'
import { interfacePreference } from './interface-preference'
import { applyLayoutSuggestion, previewLayoutSuggestion } from './layout-suggestions'
import { createClip, pose } from './animation'
import { linkTextPathToSource, produceTextPathSyncedDraft, TEXT_PATH_SOURCE_BINDING } from './text-path-link'
import { PendingEditContext } from './pending-edit-context'
import {
  blank,
  defaultLayout,
  defaultSizing,
  node,
  paint,
  stroke,
  uid,
  validateDocument,
  type DesignDocument,
  type DesignNode,
} from './model'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const editors: Editor[] = []
const mounts: { root: Root; host: HTMLDivElement }[] = []

function makeEditor(doc: DesignDocument): Editor {
  const ed = new Editor(doc)
  editors.push(ed)
  return ed
}

function originChild(doc: DesignDocument, instanceId: string, sourceId: string): DesignNode {
  const found = Object.values(doc.nodes).find(
    n => n.instanceOrigin?.owner === instanceId && n.instanceOrigin.source === sourceId,
  )
  if (!found) throw new Error(`Missing generated child for source ${sourceId} under ${instanceId}`)
  return found
}

function mountPanel(ui: React.ReactElement): HTMLDivElement {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  act(() => {
    root.render(ui)
  })
  mounts.push({ root, host })
  return host
}

afterEach(() => {
  while (mounts.length) {
    const item = mounts.pop()
    if (item) {
      act(() => {
        item.root.unmount()
      })
      item.host.remove()
    }
  }
  editors.splice(0).forEach(e => e.dispose())
  interfacePreference.reset()
})

// ---------------------------------------------------------------------------
// Issue #6933: Whiteboard table resizeTable with custom gridColumns / gridRows
// and variable-bound width/height
// ---------------------------------------------------------------------------

describe('#6933 resizeTable custom grid tracks and dimension variable bindings', () => {
  function makeTableDoc(rows = 2, cols = 3) {
    const doc = blank('TableTest')
    doc.schemaVersion = 12
    const built = boardObjects('table', { x: 40, y: 40, width: 480, height: 192 }, 'en')
    for (const n of built.nodes) doc.nodes[n.id] = n
    doc.pages[0].children = [built.root]
    const ed = makeEditor(doc)
    if (rows !== 3 || cols !== 3) resizeTable(ed, built.root, rows, cols, 'en')
    return { ed, tableId: built.root }
  }

  test('adding and removing columns preserves custom gridColumns and keeps length synchronized', () => {
    const { ed, tableId } = makeTableDoc(2, 3)
    const setTracks = ed.change('set custom gridColumns', d => {
      const table = d.nodes[tableId]
      table.layout = {
        ...defaultLayout(),
        ...table.layout,
        mode: 'grid',
        columns: 3,
        fillRows: true,
        gridColumns: [
          { mode: 'fixed', value: 100 },
          { mode: 'flex', value: 1 },
          { mode: 'fixed', value: 100 },
        ],
      }
    })
    expect(setTracks.status).toBe('committed')

    // Add a column: 2x3 -> 2x4 must not fail validation and appends a default 1fr track.
    resizeTable(ed, tableId, 2, 4, 'en')
    const afterAdd = ed.state.doc.nodes[tableId]
    expect(afterAdd.board).toEqual({ kind: 'table', rows: 2, columns: 4 })
    expect(afterAdd.children).toHaveLength(8)
    expect(afterAdd.layout?.columns).toBe(4)
    expect(afterAdd.layout?.gridColumns).toEqual([
      { mode: 'fixed', value: 100 },
      { mode: 'flex', value: 1 },
      { mode: 'fixed', value: 100 },
      { mode: 'flex', value: 1 },
    ])
    expect(() => validateDocument(ed.state.doc)).not.toThrow()

    // Remove two columns: 2x4 -> 2x2 trims trailing tracks cleanly.
    resizeTable(ed, tableId, 2, 2, 'en')
    const afterTrim = ed.state.doc.nodes[tableId]
    expect(afterTrim.board).toEqual({ kind: 'table', rows: 2, columns: 2 })
    expect(afterTrim.children).toHaveLength(4)
    expect(afterTrim.layout?.columns).toBe(2)
    expect(afterTrim.layout?.gridColumns).toEqual([
      { mode: 'fixed', value: 100 },
      { mode: 'flex', value: 1 },
    ])
    expect(() => validateDocument(ed.state.doc)).not.toThrow()
  })

  test('adding and removing rows synchronizes explicit gridRows track length', () => {
    const { ed, tableId } = makeTableDoc(2, 2)
    const setRows = ed.change('set custom gridRows', d => {
      const table = d.nodes[tableId]
      table.layout = {
        ...defaultLayout(),
        ...table.layout,
        mode: 'grid',
        columns: 2,
        fillRows: true,
        gridRows: [
          { mode: 'fixed', value: 60 },
          { mode: 'flex', value: 1 },
        ],
      }
    })
    expect(setRows.status).toBe('committed')

    resizeTable(ed, tableId, 4, 2, 'en')
    expect(ed.state.doc.nodes[tableId].layout?.gridRows).toEqual([
      { mode: 'fixed', value: 60 },
      { mode: 'flex', value: 1 },
      { mode: 'flex', value: 1 },
      { mode: 'flex', value: 1 },
    ])
    resizeTable(ed, tableId, 1, 2, 'en')
    expect(ed.state.doc.nodes[tableId].layout?.gridRows).toEqual([{ mode: 'fixed', value: 60 }])
    expect(() => validateDocument(ed.state.doc)).not.toThrow()
  })

  test('unbinds affected width/height variables on resize so dimensions do not bounce back', () => {
    const { ed, tableId } = makeTableDoc(3, 3)
    const bindRes = ed.change('bind table dims and fill', d => {
      const sys = (d.designSystem = emptySystem())
      sys.collections.tokens = { name: 'Tokens', modes: ['Default'], defaultMode: 'Default' }
      sys.activeModes.tokens = 'Default'
      sys.variables['v-w'] = { name: 'W', collection: 'tokens', kind: 'number', values: { Default: 480 } }
      sys.variables['v-h'] = { name: 'H', collection: 'tokens', kind: 'number', values: { Default: 192 } }
      sys.variables['v-bg'] = { name: 'BG', collection: 'tokens', kind: 'color', values: { Default: '#f8fafc' } }
      const table = d.nodes[tableId]
      table.fills = [paint('#f8fafc')]
      table.bindings = { width: 'v-w', height: 'v-h', 'fills.0.color': 'v-bg' }
    })
    expect(bindRes.status).toBe('committed')

    // Resize rows only (3x3 -> 5x3): height unbinds and expands; width stays bound at 480.
    resizeTable(ed, tableId, 5, 3, 'en')
    const afterRows = ed.state.doc.nodes[tableId]
    expect(afterRows.height).toBeCloseTo(320, 4)
    expect(afterRows.width).toBeCloseTo(480, 4)
    expect(afterRows.bindings?.height).toBeUndefined()
    expect(afterRows.bindings?.width).toBe('v-w')
    expect(afterRows.bindings?.['fills.0.color']).toBe('v-bg')

    // Resize columns (5x3 -> 5x4): width unbinds and expands to 640 while fill stays bound.
    resizeTable(ed, tableId, 5, 4, 'en')
    const afterCols = ed.state.doc.nodes[tableId]
    expect(afterCols.width).toBeCloseTo(640, 4)
    expect(afterCols.height).toBeCloseTo(320, 4)
    expect(afterCols.bindings?.width).toBeUndefined()
    expect(afterCols.bindings?.height).toBeUndefined()
    expect(afterCols.bindings?.['fills.0.color']).toBe('v-bg')
    expect(() => validateDocument(ed.state.doc)).not.toThrow()
  })
})

// ---------------------------------------------------------------------------
// Issue #6932: pushInstanceChanges root protection, sibling variantValues,
// and read-only external library guard
// ---------------------------------------------------------------------------

describe('#6932 pushInstanceChanges root isolation, variantValues preservation, and library guard', () => {
  test('top-level push skips root transform/locked/visible/sizing/constraints/name while pushing visual fills', () => {
    const doc = blank('RootPushTest')
    doc.schemaVersion = 12
    const master = node('frame', 460, 40, 140, 48)
    master.name = 'PrimaryBtn'
    master.fills = [paint('#2563eb')]
    master.component = { variants: {}, properties: {} }
    doc.nodes[master.id] = master
    doc.pages[0].children = [master.id]
    stampKeys(doc, master.id)

    const instId = insertInstance(doc, master.id, doc.pages[0].id, { x: 40, y: 260 })
    const ed = makeEditor(doc)

    // Inject root overrides including pose, lock, visibility, sizing, constraints, name, plus fill.
    const editRes = ed.change('override root fields', d => {
      const inst = d.nodes[instId]
      inst.instance = {
        ...inst.instance!,
        overrides: {
          ...inst.instance!.overrides,
          $root: {
            fills: [paint('#dc2626')],
            transform: [1, 0, 0, 1, 40, 260],
            locked: true,
            visible: false,
            sizing: { ...defaultSizing(), width: 'fill', absolute: true },
            constraints: { horizontal: 'stretch', vertical: 'end' },
            name: 'BtnInstance',
          },
        },
      }
    })
    expect(editRes.status).toBe('committed')

    const pushRes = ed.change('push changes', d => {
      expect(pushInstanceChanges(d, instId)).toBe(true)
    })
    expect(pushRes.status).toBe('committed')

    const masterAfter = ed.state.doc.nodes[master.id]
    expect(masterAfter.fills[0].color).toBe('#dc2626')
    expect(masterAfter.transform).toEqual([1, 0, 0, 1, 460, 40])
    expect(masterAfter.locked).toBe(false)
    expect(masterAfter.visible).toBe(true)
    expect(masterAfter.sizing).toBeUndefined()
    expect(masterAfter.constraints).toBeUndefined()
    expect(masterAfter.name).toBe('PrimaryBtn')

    // Local skipped overrides stay on the instance; only fills was consumed.
    const remainingRoot = ed.state.doc.nodes[instId].instance?.overrides.$root
    expect(remainingRoot?.fills).toBeUndefined()
    expect(remainingRoot?.locked).toBe(true)
    expect(remainingRoot?.visible).toBe(false)
    expect(remainingRoot?.sizing).toBeDefined()
    expect(remainingRoot?.constraints).toBeDefined()
    expect(remainingRoot?.name).toBe('BtnInstance')

    // Pushing again with only skipped root fields returns false without touching master.
    const draft = structuredClone(ed.state.doc)
    expect(pushInstanceChanges(draft, instId)).toBe(false)
    expect(() => validateDocument(ed.state.doc)).not.toThrow()
  })

  test('nested instance push skips root sizing while pushing nested visual changes', () => {
    const doc = blank('NestedSizingPush')
    doc.schemaVersion = 12
    const inner = node('frame', 0, 0, 100, 40)
    inner.name = 'InnerBtn'
    inner.fills = [paint('#2563eb')]
    const outer = node('frame', 200, 0, 240, 120)
    outer.name = 'OuterCard'
    doc.nodes[inner.id] = inner
    doc.nodes[outer.id] = outer
    doc.pages[0].children = [inner.id, outer.id]

    const ed = makeEditor(doc)
    ed.select([inner.id])
    const innerMainId = ed.createComponent()
    ed.insertComponent(innerMainId, { x: 210, y: 20 }, outer.id)
    ed.select([outer.id])
    const outerMainId = ed.createComponent()
    const outerInstId = ed.insertComponent(outerMainId, { x: 500, y: 0 })

    const nestedInst = Object.values(ed.state.doc.nodes).find(
      n => n.instanceOrigin?.owner === outerInstId && !!n.instance,
    )
    expect(nestedInst).toBeDefined()

    const editRes = ed.change('override nested sizing and fill', d => {
      const outerNode = d.nodes[outerInstId]
      const key = nestedInst!.instanceOrigin!.key
      outerNode.instance!.overrides[key] = {
        ...(outerNode.instance!.overrides[key] ?? {}),
        fills: [paint('#16a34a')],
        sizing: { ...defaultSizing(), width: 'fill', absolute: true },
      }
    })
    expect(editRes.status).toBe('committed')

    const pushRes = ed.change('push nested', d => {
      expect(pushInstanceChanges(d, nestedInst!.id)).toBe(true)
    })
    expect(pushRes.status).toBe('committed')
    expect(ed.state.doc.nodes[innerMainId].fills[0].color).toBe('#16a34a')
    expect(ed.state.doc.nodes[innerMainId].sizing).toBeUndefined()
    expect(() => validateDocument(ed.state.doc)).not.toThrow()
  })

  test('pushing variant property override preserves sibling variantValues defaults', () => {
    const doc = blank('VariantPropPush')
    doc.schemaVersion = 12

    const small = node('frame', 16, 16, 100, 36)
    small.name = 'Size=Small'
    small.component = { variants: { Size: 'Small' }, properties: {} }
    const smallLabel = node('text', 8, 8, 84, 20)
    smallLabel.name = 'Label'
    smallLabel.componentKey = 'lbl'
    smallLabel.text = 'Small'
    small.children = [smallLabel.id]

    const large = node('frame', 140, 16, 140, 48)
    large.name = 'Size=Large'
    large.component = { variants: { Size: 'Large' }, properties: {} }
    const largeLabel = node('text', 8, 8, 120, 24)
    largeLabel.name = 'Label'
    largeLabel.componentKey = 'lbl'
    largeLabel.text = 'Large'
    large.children = [largeLabel.id]

    const medium = node('frame', 300, 16, 120, 42)
    medium.name = 'Size=Medium'
    medium.component = { variants: { Size: 'Medium' }, properties: {} }
    const medLabel = node('text', 8, 8, 100, 22)
    medLabel.name = 'Label'
    medLabel.componentKey = 'lbl'
    medLabel.text = 'Small'
    medium.children = [medLabel.id]

    const set = node('section', 0, 0, 460, 100)
    set.name = 'ButtonSet'
    set.componentSet = true
    set.fills = []
    set.children = [small.id, large.id, medium.id]
    set.componentSetProperties = {
      pLabel: {
        name: 'Label',
        kind: 'text',
        targetKey: 'lbl',
        defaultValue: 'Small',
        variantValues: { [large.id]: 'Large' },
      },
    }

    for (const n of [small, smallLabel, large, largeLabel, medium, medLabel, set]) doc.nodes[n.id] = n
    doc.pages[0].children = [set.id]
    stampKeys(doc, small.id)
    stampKeys(doc, large.id)
    stampKeys(doc, medium.id)

    const instSmallId = insertInstance(doc, small.id, doc.pages[0].id, { x: 20, y: 140 })
    const ed = makeEditor(doc)
    ed.setComponentProperty(instSmallId, 'pLabel', 'Compact')

    const pushRes = ed.change('push variant prop', d => {
      expect(pushInstanceChanges(d, instSmallId)).toBe(true)
    })
    expect(pushRes.status).toBe('committed')

    const setPropAfter = ed.state.doc.nodes[set.id].componentSetProperties?.pLabel
    expect(setPropAfter?.variantValues?.[small.id]).toBe('Compact')
    expect(setPropAfter?.variantValues?.[large.id]).toBe('Large')
    expect(effectiveComponentProperties(ed.state.doc, small.id).pLabel.defaultValue).toBe('Compact')
    expect(effectiveComponentProperties(ed.state.doc, large.id).pLabel.defaultValue).toBe('Large')
    expect(effectiveComponentProperties(ed.state.doc, medium.id).pLabel.defaultValue).toBe('Small')
    expect(ed.state.doc.nodes[smallLabel.id].text).toBe('Compact')
    expect(ed.state.doc.nodes[largeLabel.id].text).toBe('Large')
    expect(() => validateDocument(ed.state.doc)).not.toThrow()
  })

  test('refuses pushing changes to a read-only external library master and disables UI controls', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const sourceDoc = blank('ExternalLib')
    sourceDoc.schemaVersion = 12
    const libMaster = node('frame', 0, 0, 120, 40)
    libMaster.name = 'LibBtn'
    libMaster.fills = [paint('#3b82f6')]
    sourceDoc.nodes[libMaster.id] = libMaster
    sourceDoc.pages[0].children = [libMaster.id]
    createMain(sourceDoc, [libMaster.id], 'LibBtn')
    const libPkg = await publishLibrary(sourceDoc, 1)

    const consumerDoc = blank('Consumer')
    consumerDoc.schemaVersion = 12
    installLibrary(consumerDoc, libPkg)
    const installedCompId = consumerDoc.designSystem!.libraries[libPkg.id].componentIds[0]
    const instId = insertInstance(consumerDoc, installedCompId, consumerDoc.pages[0].id, { x: 80, y: 80 })
    const ed = makeEditor(consumerDoc)

    ed.updateProperties([instId], n => {
      n.fills = [paint('#ef4444')]
    }, 'override lib instance fill')

    const beforeDoc = ed.state.doc
    const pushRes = ed.change('push to library', d => {
      pushInstanceChanges(d, instId)
    })
    expect(pushRes.status).toBe('rejected')
    expect(ed.state.doc).toBe(beforeDoc)
    expect(ed.state.doc.nodes[installedCompId].fills[0].color).toBe('#3b82f6')
    expect(() => pushInstanceChanges(structuredClone(beforeDoc), instId)).toThrow(/external library/i)

    // Right-click menu and ComponentPanel both disable Push changes to main component.
    ed.select([instId])
    const menuItem = canvasContextItems(ed, { profile: 'figma-like', platform: 'mac' }, 'figma').find(
      item => item.command === 'push-instance-changes',
    )
    expect(menuItem?.disabled).toBe(true)

    const host = mountPanel(
      <PendingEditContext.Provider value={ed}>
        <ComponentPanel editor={ed} node={ed.state.doc.nodes[instId]} ids={[instId]} />
      </PendingEditContext.Provider>,
    )
    const pushBtn = host.querySelector<HTMLButtonElement>('[data-testid="push-instance-changes"]')
    expect(pushBtn?.disabled).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// Issue #6927: Cross-page reparentMany / moveLayersToPage animation preservation
// and sketchTextPathSource cross-page unlinking + sync guard
// ---------------------------------------------------------------------------

describe('#6927 cross-page move preserves animations/play-animation and unlinks cross-page text-on-path', () => {
  function twoPageDoc() {
    const doc = blank('CrossPageMove')
    doc.schemaVersion = 38
    doc.pages.push({ id: uid(), name: 'Page 2', background: '#ffffff', children: [] })
    return doc
  }

  test('moving an animated frame across pages migrates its clip and preserves play-animation interaction', () => {
    const doc = twoPageDoc()
    const page1 = doc.pages[0].id
    const page2 = doc.pages[1].id

    const screen = node('frame', 20, 20, 320, 240)
    screen.name = 'ScreenA'
    const box = node('rectangle', 20, 20, 80, 80)
    box.name = 'AnimBox'
    box.fills = [paint('#3b82f6')]
    const playBtn = node('rectangle', 20, 140, 120, 40)
    playBtn.name = 'PlayBtn'
    screen.children = [box.id, playBtn.id]
    for (const n of [screen, box, playBtn]) doc.nodes[n.id] = n
    doc.pages[0].children = [screen.id]

    const clip = createClip(doc, page1, [box.id], false, 'en')
    clip.name = 'IntroAnim'
    clip.durationMs = 1000
    const movedPoseBox = structuredClone(box)
    movedPoseBox.transform = [1, 0, 0, 1, 180, 20]
    clip.tracks = [{
      nodeId: box.id,
      rotationTurns: 0,
      keyframes: [
        { timeMs: 0, value: pose(box), easing: { kind: 'linear' } },
        { timeMs: 1000, value: pose(movedPoseBox), easing: { kind: 'linear' } },
      ],
    }]
    doc.animations = [clip]
    doc.prototype = {
      interactions: {
        [playBtn.id]: [{ trigger: 'click', actions: [{ kind: 'play-animation', clipId: clip.id }] }],
      },
    }

    const ed = makeEditor(doc)
    expect(ed.moveLayersToPage(page2, [screen.id])).toBe(true)

    const after = ed.state.doc
    expect(after.animations).toHaveLength(1)
    expect(after.animations![0].id).toBe(clip.id)
    expect(after.animations![0].pageId).toBe(page2)
    expect(after.animations![0].tracks).toHaveLength(1)
    expect(after.animations![0].tracks[0].nodeId).toBe(box.id)
    expect(after.prototype?.interactions[playBtn.id]?.[0].actions[0]).toEqual({
      kind: 'play-animation',
      clipId: clip.id,
    })
    expect(() => validateDocument(after)).not.toThrow()

    // Undo cleanly returns clip.pageId and layer back to page 1.
    ed.undo()
    expect(ed.state.doc.animations![0].pageId).toBe(page1)
    expect(ed.state.doc.prototype?.interactions[playBtn.id]?.[0].actions[0]).toEqual({
      kind: 'play-animation',
      clipId: clip.id,
    })
  })

  test('partially moving one track of a multi-track clip splits it onto the target page and remaps moved triggers', () => {
    const doc = twoPageDoc()
    const page1 = doc.pages[0].id
    const page2 = doc.pages[1].id

    const screen1 = node('frame', 20, 20, 200, 200)
    const box1 = node('rectangle', 10, 10, 50, 50)
    const btn1 = node('rectangle', 10, 120, 80, 32)
    screen1.children = [box1.id, btn1.id]

    const screen2 = node('frame', 260, 20, 200, 200)
    const box2 = node('rectangle', 10, 10, 50, 50)
    const btn2 = node('rectangle', 10, 120, 80, 32)
    screen2.children = [box2.id, btn2.id]

    for (const n of [screen1, box1, btn1, screen2, box2, btn2]) doc.nodes[n.id] = n
    doc.pages[0].children = [screen1.id, screen2.id]

    const clip = createClip(doc, page1, [box1.id, box2.id], false, 'en')
    clip.name = 'DualAnim'
    clip.durationMs = 800
    const b1End = structuredClone(box1)
    b1End.transform = [1, 0, 0, 1, 90, 10]
    const b2End = structuredClone(box2)
    b2End.transform = [1, 0, 0, 1, 90, 10]
    clip.tracks = [
      {
        nodeId: box1.id,
        rotationTurns: 0,
        keyframes: [
          { timeMs: 0, value: pose(box1), easing: { kind: 'linear' } },
          { timeMs: 800, value: pose(b1End), easing: { kind: 'linear' } },
        ],
      },
      {
        nodeId: box2.id,
        rotationTurns: 0,
        keyframes: [
          { timeMs: 0, value: pose(box2), easing: { kind: 'linear' } },
          { timeMs: 800, value: pose(b2End), easing: { kind: 'linear' } },
        ],
      },
    ]
    doc.animations = [clip]
    doc.prototype = {
      interactions: {
        [btn1.id]: [{ trigger: 'click', actions: [{ kind: 'play-animation', clipId: clip.id }] }],
        [btn2.id]: [{ trigger: 'click', actions: [{ kind: 'play-animation', clipId: clip.id }] }],
      },
    }

    const ed = makeEditor(doc)
    expect(ed.moveLayersToPage(page2, [screen1.id]), `partial split failed: msg=${ed.state.message} outcome=${ed.lastChangeOutcome}`).toBe(true)

    const after = ed.state.doc
    expect(after.animations).toHaveLength(2)
    const p1Clip = after.animations!.find(c => c.pageId === page1)!
    const p2Clip = after.animations!.find(c => c.pageId === page2)!
    expect(p1Clip.id).toBe(clip.id)
    expect(p1Clip.tracks.map(t => t.nodeId)).toEqual([box2.id])
    expect(p2Clip.tracks.map(t => t.nodeId)).toEqual([box1.id])
    expect(after.prototype?.interactions[btn2.id]?.[0].actions[0]).toEqual({
      kind: 'play-animation',
      clipId: p1Clip.id,
    })
    expect(after.prototype?.interactions[btn1.id]?.[0].actions[0]).toEqual({
      kind: 'play-animation',
      clipId: p2Clip.id,
    })
    expect(() => validateDocument(after)).not.toThrow()
  })

  test('moving text-on-path without its source unlinks sketchTextPathSource and prevents cross-page hijacking', () => {
    const doc = twoPageDoc()
    const page2 = doc.pages[1].id

    const arc = node('vector', 40, 40, 160, 60)
    arc.name = 'ArcPath'
    arc.network = {
      vertices: [
        { id: 'v0', x: 0, y: 60 },
        { id: 'v1', x: 160, y: 60 },
      ],
      edges: [{ id: 'e0', from: 'v0', to: 'v1', c1: { x: 50, y: 0 }, c2: { x: 110, y: 0 } }],
      fillRule: 'nonzero',
    }
    const label = node('text', 40, 40, 160, 60)
    label.name = 'CurvedLabel'
    label.text = 'Curved'
    label.textPath = { network: structuredClone(arc.network), offset: 0, normal: 0, reverse: false }
    linkTextPathToSource(label, arc.id)

    doc.nodes[arc.id] = arc
    doc.nodes[label.id] = label
    doc.pages[0].children = [arc.id, label.id]

    const ed = makeEditor(doc)
    expect(ed.moveLayersToPage(page2, [label.id])).toBe(true)

    // Source binding is cleared while baked textPath geometry stays intact.
    expect(ed.state.doc.nodes[label.id].bindings?.[TEXT_PATH_SOURCE_BINDING]).toBeUndefined()
    expect(ed.state.doc.nodes[label.id].textPath?.network.vertices).toHaveLength(2)

    // Editing ArcPath on Page 1 must NOT move CurvedLabel on Page 2.
    ed.switchPage(doc.pages[0].id)
    ed.change('move arc on page 1', d => {
      d.nodes[arc.id].transform = [1, 0, 0, 1, 500, 40]
      d.nodes[arc.id].width = 320
    })
    expect(ed.state.doc.nodes[label.id].transform[4]).toBe(40)
    expect(ed.state.doc.nodes[label.id].width).toBe(160)

    // Same-page guard in produceTextPathSyncedDraft also blocks pre-existing cross-page links.
    const legacy = structuredClone(ed.state.doc)
    linkTextPathToSource(legacy.nodes[label.id], arc.id)
    const synced = produceTextPathSyncedDraft(legacy, draft => {
      draft.nodes[arc.id].transform = [1, 0, 0, 1, 700, 40]
    })
    expect(synced.nodes[label.id].transform[4]).toBe(40)
  })

  test('moving source path and linked text together preserves their link; moving only source unlinks', () => {
    const doc = twoPageDoc()
    const page2 = doc.pages[1].id

    const arc = node('vector', 40, 40, 160, 60)
    arc.network = {
      vertices: [
        { id: 'v0', x: 0, y: 30 },
        { id: 'v1', x: 160, y: 30 },
      ],
      edges: [{ id: 'e0', from: 'v0', to: 'v1' }],
      fillRule: 'nonzero',
    }
    const label = node('text', 40, 40, 160, 60)
    label.text = 'Follow'
    label.textPath = { network: structuredClone(arc.network), offset: 0, normal: 0, reverse: false }
    linkTextPathToSource(label, arc.id)
    doc.nodes[arc.id] = arc
    doc.nodes[label.id] = label
    doc.pages[0].children = [arc.id, label.id]

    // Moving BOTH together keeps the link active on Page 2.
    const edBoth = makeEditor(structuredClone(doc))
    expect(edBoth.moveLayersToPage(page2, [arc.id, label.id])).toBe(true)
    expect(edBoth.state.doc.nodes[label.id].bindings?.[TEXT_PATH_SOURCE_BINDING]).toBe(arc.id)

    // Moving ONLY the source path to Page 2 unlinks CurvedLabel on Page 1.
    const edSourceOnly = makeEditor(structuredClone(doc))
    expect(edSourceOnly.moveLayersToPage(page2, [arc.id])).toBe(true)
    expect(edSourceOnly.state.doc.nodes[label.id].bindings?.[TEXT_PATH_SOURCE_BINDING]).toBeUndefined()
  })
})

// ---------------------------------------------------------------------------
// Issue #6926: Auto-Layout / Suggest Auto Layout preserving masks, Sketch Group
// Tint, and Figma Section contract
// ---------------------------------------------------------------------------

describe('#6926 Auto-Layout and Suggest Auto Layout mask, Sketch Group Tint, and Figma Section guards', () => {
  test('autoLayout (Figma Shift+A, Sketch ^L, and explicit mode) preserves mask hierarchy and overlap inside a Mask group', () => {
    for (const uiMode of ['figma', 'sketch'] as const) {
      interfacePreference.set({ uiMode, locale: 'en' })
      const doc = blank('MaskAutoLayout')
      doc.schemaVersion = 12
      const frame = node('frame', 0, 0, 260, 140)
      frame.name = 'MaskFrame'
      const mask = node('rectangle', 120, 20, 90, 90)
      mask.name = 'BottomMask'
      mask.mask = true
      mask.maskType = 'shape'
      mask.fills = [paint('#2563eb')]
      const photo = node('rectangle', 30, 20, 140, 90)
      photo.name = 'MaskedPhoto'
      photo.fills = [paint('#dc2626')]
      frame.children = [mask.id, photo.id]
      for (const n of [frame, mask, photo]) doc.nodes[n.id] = n
      doc.pages[0].children = [frame.id]

      const ed = makeEditor(doc)
      ed.select([frame.id])
      ed.autoLayout()

      const afterFrame = ed.state.doc.nodes[frame.id]
      expect(afterFrame.layout?.mode).not.toBe('none')
      expect(afterFrame.children).toHaveLength(1)
      const maskGroup = ed.state.doc.nodes[afterFrame.children[0]]
      expect(maskGroup.kind).toBe('group')
      // BottomMask remains at index 0 beneath MaskedPhoto, with identical relative overlap!
      expect(maskGroup.children).toEqual([mask.id, photo.id])
      const afterMask = ed.state.doc.nodes[mask.id]
      const afterPhoto = ed.state.doc.nodes[photo.id]
      expect(afterMask.transform[4] - afterPhoto.transform[4]).toBeCloseTo(90, 6)
      expect(afterMask.transform[5] - afterPhoto.transform[5]).toBeCloseTo(0, 6)
      expect(() => validateDocument(ed.state.doc)).not.toThrow()
    }
  })

  test('explicit autoLayout("horizontal") preserves mask runs and mixed unmasked siblings', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('MixedMaskFrame')
    doc.schemaVersion = 12
    const frame = node('frame', 0, 0, 360, 140)
    const mask = node('rectangle', 20, 20, 80, 80)
    mask.mask = true
    mask.maskType = 'shape'
    const photo = node('rectangle', 10, 20, 100, 80)
    const badge = node('rectangle', 150, 40, 80, 32)
    badge.maskChain = 'break'
    frame.children = [mask.id, photo.id, badge.id]
    for (const n of [frame, mask, photo, badge]) doc.nodes[n.id] = n
    doc.pages[0].children = [frame.id]

    const ed = makeEditor(doc)
    ed.select([frame.id])
    ed.autoLayout('horizontal')

    const afterFrame = ed.state.doc.nodes[frame.id]
    expect(afterFrame.layout?.mode).toBe('horizontal')
    expect(afterFrame.children).toHaveLength(2)
    const maskGroup = ed.state.doc.nodes[afterFrame.children[0]]
    expect(maskGroup.kind).toBe('group')
    expect(maskGroup.children).toEqual([mask.id, photo.id])
    expect(afterFrame.children[1]).toBe(badge.id)
    expect(() => validateDocument(ed.state.doc)).not.toThrow()
  })

  test('autoLayout on a standalone Mask group wraps it in a new Auto Layout frame instead of flattening it', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('StandaloneMaskGroup')
    doc.schemaVersion = 12
    const maskGroup = node('group', 40, 40, 140, 90)
    maskGroup.name = 'Mask group'
    const mask = node('rectangle', 40, 0, 90, 90)
    mask.mask = true
    mask.maskType = 'shape'
    const photo = node('rectangle', 0, 0, 140, 90)
    maskGroup.children = [mask.id, photo.id]
    for (const n of [maskGroup, mask, photo]) doc.nodes[n.id] = n
    doc.pages[0].children = [maskGroup.id]

    const ed = makeEditor(doc)
    ed.select([maskGroup.id])
    ed.autoLayout()

    const wrapperId = ed.state.selection[0]
    expect(wrapperId).not.toBe(maskGroup.id)
    const wrapper = ed.state.doc.nodes[wrapperId]
    expect(wrapper.kind).toBe('frame')
    expect(wrapper.layout?.mode).not.toBe('none')
    expect(wrapper.children).toEqual([maskGroup.id])
    expect(ed.state.doc.nodes[maskGroup.id].kind).toBe('group')
    expect(ed.state.doc.nodes[maskGroup.id].children).toEqual([mask.id, photo.id])
    expect(() => validateDocument(ed.state.doc)).not.toThrow()
  })

  test('previewLayoutSuggestion declines containers with direct mask children instead of reordering the mask', () => {
    const doc = blank('MaskSuggest')
    doc.schemaVersion = 12
    const frame = node('frame', 0, 0, 240, 120)
    const mask = node('rectangle', 100, 20, 60, 60)
    mask.mask = true
    mask.maskType = 'shape'
    const sibling = node('rectangle', 20, 20, 60, 60)
    frame.children = [mask.id, sibling.id]
    for (const n of [frame, mask, sibling]) doc.nodes[n.id] = n
    doc.pages[0].children = [frame.id]

    const preview = previewLayoutSuggestion(doc, frame.id)
    expect(preview.suggestions).toEqual([])
    expect(preview.warnings.length).toBeGreaterThan(0)
  })

  test('Sketch Group Tint fails closed across autoLayout (Figma/Sketch), explicit mode, and Suggest Auto Layout', () => {
    const makeTintGroupDoc = () => {
      const doc = blank('TintGroupDoc')
      doc.schemaVersion = 12
      const group = node('group', 20, 20, 200, 100)
      group.name = 'TintGroup'
      group.fills = [paint('#ef4444')]
      const a = node('rectangle', 10, 10, 60, 60)
      a.fills = [paint('#94a3b8')]
      const b = node('rectangle', 90, 10, 60, 60)
      b.fills = [paint('#64748b')]
      group.children = [a.id, b.id]
      for (const n of [group, a, b]) doc.nodes[n.id] = n
      doc.pages[0].children = [group.id]
      return { doc, groupId: group.id }
    }

    for (const uiMode of ['figma', 'sketch'] as const) {
      interfacePreference.set({ uiMode, locale: 'en' })
      const { doc, groupId } = makeTintGroupDoc()
      const ed = makeEditor(doc)
      ed.select([groupId])
      expect(() => ed.autoLayout()).toThrow(/group tints/i)
      expect(() => ed.autoLayout('horizontal')).toThrow(/group tints/i)
      expect(ed.state.doc.nodes[groupId].kind).toBe('group')
      expect(ed.state.doc.nodes[groupId].fills[0].color).toBe('#ef4444')
      expect(ed.state.doc.nodes[groupId].layout).toBeUndefined()
    }

    const { doc, groupId } = makeTintGroupDoc()
    const preview = previewLayoutSuggestion(doc, groupId)
    expect(preview.suggestions).toEqual([])
    expect(preview.warnings.length).toBeGreaterThan(0)
  })

  test('Figma Section is rejected by previewLayoutSuggestion/applyLayoutSuggestion and disabled/omitted in Figma right-click menu', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('SectionGuard')
    doc.schemaVersion = 12
    const section = node('section', 0, 0, 300, 200)
    section.name = 'MySection'
    const a = node('rectangle', 20, 20, 60, 60)
    const b = node('rectangle', 100, 20, 60, 60)
    section.children = [a.id, b.id]
    for (const n of [section, a, b]) doc.nodes[n.id] = n
    doc.pages[0].children = [section.id]

    const ed = makeEditor(doc)
    ed.select([section.id])

    const figmaMenu = canvasContextItems(ed, { profile: 'figma-like', platform: 'mac' }, 'figma')
    expect(figmaMenu.find(item => item.command === 'suggest-auto-layout')).toBeUndefined()
    expect(figmaMenu.find(item => item.command === 'auto-layout')?.disabled).toBe(true)

    expect(() => ed.previewSuggestedLayout(section.id)).toThrow(/Sections do not support Auto Layout/)
    expect(() => previewLayoutSuggestion(doc, section.id)).toThrow(/Sections do not support Auto Layout/)
    expect(() => applyLayoutSuggestion(structuredClone(doc), section.id, 'any', 'preserve-geometry')).toThrow(
      /Sections do not support Auto Layout/,
    )
    expect(ed.state.doc.nodes[section.id].kind).toBe('section')

    // Negative control: Sketch single section still enables Add Stack in Sketch mode.
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const sketchMenu = canvasContextItems(ed, { profile: 'sketch-like', platform: 'mac' }, 'sketch')
    expect(sketchMenu.find(item => item.command === 'auto-layout')?.disabled).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// Issue #6925: Component instantiation & detach remapping internal connectors
// and pattern.sourceNodeId references + cross-page connector isolation
// ---------------------------------------------------------------------------

describe('#6925 component instantiation and detach remap internal connectors and pattern sourceNodeId', () => {
  test('instantiating, moving cross-page, and detaching a component with an internal connector remaps endpoints', () => {
    const doc = blank('ConnectorComp')
    doc.schemaVersion = 12
    const page2Id = uid()
    doc.pages.push({ id: page2Id, name: 'Page 2', background: '#ffffff', children: [] })

    const master = node('frame', 40, 40, 240, 100)
    master.name = 'FlowMaster'
    master.component = { variants: {}, properties: {} }
    const boxA = node('rectangle', 20, 20, 60, 60)
    boxA.name = 'BoxA'
    boxA.fills = [paint('#2563eb')]
    const boxB = node('rectangle', 160, 20, 60, 60)
    boxB.name = 'BoxB'
    boxB.fills = [paint('#16a34a')]
    const link = node('vector', 0, 0, 10, 10)
    link.name = 'FlowLink'
    link.strokes = [stroke('#dc2626', 2)]
    link.connector = {
      from: { point: { x: 120, y: 90 }, nodeId: boxA.id, anchor: { x: 1, y: 0.5 } },
      to: { point: { x: 200, y: 90 }, nodeId: boxB.id, anchor: { x: 0, y: 0.5 } },
      style: 'straight',
    }
    master.children = [boxA.id, boxB.id, link.id]
    for (const n of [master, boxA, boxB, link]) doc.nodes[n.id] = n
    doc.pages[0].children = [master.id]
    stampKeys(doc, master.id)

    const instId = insertInstance(doc, master.id, doc.pages[0].id, { x: 400, y: 210 })
    const ed = makeEditor(doc)

    // Same-page instance: connector endpoints remap to instance's own generated BoxA & BoxB
    // and resolve at FlowInst's world coordinates (400+20+60=480, 210+20+30=260) -> (560, 260).
    const instBoxA = originChild(ed.state.doc, instId, boxA.id)
    const instBoxB = originChild(ed.state.doc, instId, boxB.id)
    const instLink = originChild(ed.state.doc, instId, link.id)
    expect(instLink.connector?.from.nodeId).toBe(instBoxA.id)
    expect(instLink.connector?.to.nodeId).toBe(instBoxB.id)
    expect(instLink.connector?.from.point.x).toBeCloseTo(480, 2)
    expect(instLink.connector?.from.point.y).toBeCloseTo(260, 2)
    expect(instLink.connector?.to.point.x).toBeCloseTo(560, 2)
    expect(instLink.connector?.to.point.y).toBeCloseTo(260, 2)

    // Cross-page instance: move FlowInst to Page 2; connector stays attached to Page 2's BoxA/BoxB.
    const moved = ed.moveLayersToPage(page2Id, [instId])
    expect(moved, `moveLayersToPage failed: msg=${ed.state.message} outcome=${ed.lastChangeOutcome}`).toBe(true)
    const p2BoxA = originChild(ed.state.doc, instId, boxA.id)
    const p2BoxB = originChild(ed.state.doc, instId, boxB.id)
    const p2Link = originChild(ed.state.doc, instId, link.id)
    expect(p2Link.connector?.from.nodeId).toBe(p2BoxA.id)
    expect(p2Link.connector?.to.nodeId).toBe(p2BoxB.id)
    expect(p2Link.connector?.from.point.x).toBeCloseTo(480, 2)
    expect(p2Link.connector?.to.point.x).toBeCloseTo(560, 2)

    // Detach instance: connector remains bound to detached BoxA/BoxB, decoupled from master.
    ed.detachInstance(instId)
    const detachedRoot = ed.state.doc.nodes[instId]
    expect(detachedRoot.instance).toBeUndefined()
    const [detBoxAId, detBoxBId, detLinkId] = detachedRoot.children
    expect(ed.state.doc.nodes[detLinkId].connector?.from.nodeId).toBe(detBoxAId)
    expect(ed.state.doc.nodes[detLinkId].connector?.to.nodeId).toBe(detBoxBId)
    expect(ed.state.doc.nodes[detLinkId].connector?.from.nodeId).not.toBe(boxA.id)
    expect(() => validateDocument(ed.state.doc)).not.toThrow()
  })

  test('instantiating, overriding tile, and detaching a component with pattern sourceNodeId remaps fill and stroke refs', () => {
    const doc = blank('PatternComp')
    doc.schemaVersion = 14

    const master = node('frame', 20, 20, 200, 100)
    master.name = 'PatMaster'
    master.component = { variants: {}, properties: {} }
    const tile = node('rectangle', 10, 10, 24, 24)
    tile.name = 'PatTile'
    tile.fills = [paint('#f59e0b')]
    const box = node('rectangle', 60, 10, 100, 80)
    box.name = 'PatBox'
    box.fills = [{ ...paint('#ffffff'), kind: 'pattern', sourceNodeId: tile.id }]
    box.strokes = [{ ...stroke('#ffffff', 4), paint: { ...paint('#ffffff'), kind: 'pattern', sourceNodeId: tile.id } }]
    master.children = [tile.id, box.id]
    for (const n of [master, tile, box]) doc.nodes[n.id] = n
    doc.pages[0].children = [master.id]
    stampKeys(doc, master.id)

    const instId = insertInstance(doc, master.id, doc.pages[0].id, { x: 260, y: 20 })
    const ed = makeEditor(doc)

    const instTile = originChild(ed.state.doc, instId, tile.id)
    const instBox = originChild(ed.state.doc, instId, box.id)
    expect(instBox.fills[0].sourceNodeId).toBe(instTile.id)
    expect(instBox.strokes[0].paint.sourceNodeId).toBe(instTile.id)
    expect(ed.state.doc.nodes[box.id].fills[0].sourceNodeId).toBe(tile.id)

    // Overriding the instance's PatTile color keeps PatBox pointing to the instance's remapped PatTile.
    ed.updateProperties([instTile.id], n => {
      n.fills = [paint('#2563eb')]
    }, 'override pattern tile color')
    const afterOverrideTile = originChild(ed.state.doc, instId, tile.id)
    const afterOverrideBox = originChild(ed.state.doc, instId, box.id)
    expect(afterOverrideTile.fills[0].color).toBe('#2563eb')
    expect(afterOverrideBox.fills[0].sourceNodeId).toBe(afterOverrideTile.id)
    expect(ed.state.doc.nodes[tile.id].fills[0].color).toBe('#f59e0b')

    // Detaching preserves the remapped local PatTile sourceNodeId.
    ed.detachInstance(instId)
    const [detTileId, detBoxId] = ed.state.doc.nodes[instId].children
    expect(ed.state.doc.nodes[detBoxId].fills[0].sourceNodeId).toBe(detTileId)
    expect(ed.state.doc.nodes[detBoxId].strokes[0].paint.sourceNodeId).toBe(detTileId)
    expect(ed.state.doc.nodes[detTileId].fills[0].color).toBe('#2563eb')
    expect(() => validateDocument(ed.state.doc)).not.toThrow()
  })

  test('direct detach() remaps legacy un-remapped master connector and pattern refs on generated children', () => {
    const doc = blank('LegacyDetach')
    doc.schemaVersion = 14
    const master = node('frame', 0, 0, 200, 100)
    master.component = { variants: {}, properties: {} }
    const tile = node('rectangle', 10, 10, 20, 20)
    const box = node('rectangle', 60, 10, 60, 60)
    box.fills = [{ ...paint('#ffffff'), kind: 'pattern', sourceNodeId: tile.id }]
    const conn = node('vector', 0, 0, 10, 10)
    conn.connector = {
      from: { point: { x: 30, y: 20 }, nodeId: tile.id, anchor: { x: 1, y: 0.5 } },
      to: { point: { x: 60, y: 40 }, nodeId: box.id, anchor: { x: 0, y: 0.5 } },
      style: 'straight',
    }
    master.children = [tile.id, box.id, conn.id]

    const inst = node('frame', 300, 0, 200, 100)
    inst.instance = { componentId: master.id, overrides: {}, propertyValues: {} }
    const genTile = { ...structuredClone(tile), id: 'gen-tile', instanceOrigin: { owner: inst.id, key: tile.id, source: tile.id } }
    const genBox = { ...structuredClone(box), id: 'gen-box', instanceOrigin: { owner: inst.id, key: box.id, source: box.id } }
    const genConn = { ...structuredClone(conn), id: 'gen-conn', instanceOrigin: { owner: inst.id, key: conn.id, source: conn.id } }
    inst.children = [genTile.id, genBox.id, genConn.id]

    for (const n of [master, tile, box, conn, inst, genTile, genBox, genConn]) doc.nodes[n.id] = n
    doc.pages[0].children = [master.id, inst.id]

    detach(doc, inst.id)
    expect(doc.nodes[genBox.id].fills[0].sourceNodeId).toBe(genTile.id)
    expect(doc.nodes[genConn.id].connector?.from.nodeId).toBe(genTile.id)
    expect(doc.nodes[genConn.id].connector?.to.nodeId).toBe(genBox.id)
  })

  test('nested component instance remaps both inner and outer connectors and pattern sourceNodeId', () => {
    const doc = blank('NestedRefsComp')
    doc.schemaVersion = 14

    const innerMaster = node('frame', 0, 0, 140, 80)
    innerMaster.name = 'InnerMaster'
    innerMaster.component = { variants: {}, properties: {} }
    const innerTile = node('rectangle', 10, 10, 20, 20)
    innerTile.fills = [paint('#f59e0b')]
    const innerPatBox = node('rectangle', 50, 10, 60, 60)
    innerPatBox.fills = [{ ...paint('#ffffff'), kind: 'pattern', sourceNodeId: innerTile.id }]
    const innerLink = node('vector', 0, 0, 10, 10)
    innerLink.connector = {
      from: { point: { x: 30, y: 20 }, nodeId: innerTile.id, anchor: { x: 1, y: 0.5 } },
      to: { point: { x: 50, y: 40 }, nodeId: innerPatBox.id, anchor: { x: 0, y: 0.5 } },
      style: 'straight',
    }
    innerMaster.children = [innerTile.id, innerPatBox.id, innerLink.id]

    const outerMaster = node('frame', 200, 0, 320, 140)
    outerMaster.name = 'OuterMaster'
    outerMaster.component = { variants: {}, properties: {} }
    const outerBox = node('rectangle', 20, 20, 60, 60)
    for (const n of [innerMaster, innerTile, innerPatBox, innerLink, outerMaster, outerBox]) doc.nodes[n.id] = n
    doc.pages[0].children = [innerMaster.id, outerMaster.id]
    stampKeys(doc, innerMaster.id)

    const nestedInstInMasterId = insertInstance(doc, innerMaster.id, doc.pages[0].id, { x: 140, y: 20 }, outerMaster.id)
    const outerLink = node('vector', 0, 0, 10, 10)
    outerLink.connector = {
      from: { point: { x: 80, y: 50 }, nodeId: outerBox.id, anchor: { x: 1, y: 0.5 } },
      to: { point: { x: 140, y: 50 }, nodeId: nestedInstInMasterId, anchor: { x: 0, y: 0.5 } },
      style: 'straight',
    }
    doc.nodes[outerLink.id] = outerLink
    outerMaster.children = [outerBox.id, nestedInstInMasterId, outerLink.id]
    stampKeys(doc, outerMaster.id)

    const outerInstId = insertInstance(doc, outerMaster.id, doc.pages[0].id, { x: 200, y: 240 })
    const ed = makeEditor(doc)

    const genOuterBox = originChild(ed.state.doc, outerInstId, outerBox.id)
    const genNestedInst = originChild(ed.state.doc, outerInstId, nestedInstInMasterId)
    const genOuterLink = originChild(ed.state.doc, outerInstId, outerLink.id)
    const genInnerTile = originChild(ed.state.doc, outerInstId, innerTile.id)
    const genInnerPatBox = originChild(ed.state.doc, outerInstId, innerPatBox.id)
    const genInnerLink = originChild(ed.state.doc, outerInstId, innerLink.id)

    expect(genOuterLink.connector?.from.nodeId).toBe(genOuterBox.id)
    expect(genOuterLink.connector?.to.nodeId).toBe(genNestedInst.id)
    expect(genInnerPatBox.fills[0].sourceNodeId).toBe(genInnerTile.id)
    expect(genInnerLink.connector?.from.nodeId).toBe(genInnerTile.id)
    expect(genInnerLink.connector?.to.nodeId).toBe(genInnerPatBox.id)
    expect(() => validateDocument(ed.state.doc)).not.toThrow()
  })
})
