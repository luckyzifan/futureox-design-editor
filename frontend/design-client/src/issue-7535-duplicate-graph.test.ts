import { afterEach, describe, expect, test } from 'vitest'
import { createClip } from './animation'
import { resolvePlaybackTrack } from './animation-orchestrator'
import { emptySystem } from './design-system'
import { duplicateGraph } from './duplicate-graph'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { decodeDocumentBinary, encodeDocumentBinary } from './kernel/binfmt'
import { blank, node, paint, uid, validateDocument, type DesignDocument, type DesignNode } from './model'
import { initialPrototype, prototypeEvent, type Interaction } from './prototype'
import { addPrototypeFlow, prototypeFlowsOnPage } from './prototype-flows'
import { assetTree, copyAssets } from './sketch-asset-actions'

const editors: Editor[] = []

function track(doc: DesignDocument): Editor {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
})

function subtreeMap(doc: DesignDocument, roots: readonly string[]): Record<string, DesignNode> {
  const nodes: Record<string, DesignNode> = Object.create(null)
  const visit = (id: string) => {
    const item = doc.nodes[id]
    if (!item || nodes[id]) return
    nodes[id] = item
    item.children.forEach(visit)
  }
  roots.forEach(visit)
  return nodes
}

describe('#7535 duplicate-graph prototype flows, set-variable targetNodeId, animation clip pageId & nested master negative control', () => {
  test('same-page and batch frame duplication allocates unique prototype flow names while preserving non-colliding cross-page names', () => {
    const doc = blank('Flow names 7535')
    doc.schemaVersion = 39
    const page1 = doc.pages[0].id
    const screen1 = node('frame', 0, 0, 320, 480)
    screen1.name = 'Screen1'
    const screen2 = node('frame', 380, 0, 320, 480)
    screen2.name = 'Screen2'
    const custom = node('frame', 760, 0, 320, 480)
    custom.name = 'CheckoutScreen'
    doc.nodes = {
      [screen1.id]: screen1,
      [screen2.id]: screen2,
      [custom.id]: custom,
    }
    doc.pages[0].children = [screen1.id, screen2.id, custom.id]
    addPrototypeFlow(doc, page1, screen1.id)
    addPrototypeFlow(doc, page1, screen2.id)
    doc.prototype!.flows!.push({ id: uid(), name: 'Checkout', startNode: custom.id, description: 'Primary checkout' })

    const editor = track(doc)

    // 1) Same-page single frame duplicate allocates next unused Flow N (Flow 3, never duplicate Flow 1).
    editor.select([screen1.id])
    expect(editor.duplicate()?.status).toBe('committed')
    const singleFlows = prototypeFlowsOnPage(editor.state.doc, page1)
    expect(singleFlows.map(flow => flow.name)).toEqual(['Flow 1', 'Flow 2', 'Checkout', 'Flow 3'])
    expect(new Set(singleFlows.map(flow => flow.name)).size).toBe(4)
    expect(new Set(singleFlows.map(flow => flow.id)).size).toBe(4)

    // Undo and verify multi-select batch duplicate of two flow frames never collides inside the batch.
    editor.undo()
    expect(prototypeFlowsOnPage(editor.state.doc, page1).map(flow => flow.name)).toEqual(['Flow 1', 'Flow 2', 'Checkout'])
    editor.select([screen1.id, screen2.id])
    expect(editor.duplicate()?.status).toBe('committed')
    const batchFlows = prototypeFlowsOnPage(editor.state.doc, page1)
    expect(batchFlows.map(flow => flow.name)).toEqual(['Flow 1', 'Flow 2', 'Checkout', 'Flow 3', 'Flow 4'])
    expect(new Set(batchFlows.map(flow => flow.name)).size).toBe(5)

    // 2) Same-page duplicate of custom-named flow allocates next unused Flow N (Flow 5) and preserves description.
    editor.select([custom.id])
    expect(editor.duplicate()?.status).toBe('committed')
    const afterCustomDup = prototypeFlowsOnPage(editor.state.doc, page1)
    expect(afterCustomDup.map(flow => flow.name)).toEqual(['Flow 1', 'Flow 2', 'Checkout', 'Flow 3', 'Flow 4', 'Flow 5'])
    expect(afterCustomDup[5].description).toBe('Primary checkout')

    // 3) Cross-page duplication onto a brand-new empty page preserves original names (no collision on target page).
    expect(editor.duplicatePage(page1, 'figma')).toBe(true)
    const page2 = editor.state.doc.pages.find(page => page.id !== page1)!.id
    const page2Flows = prototypeFlowsOnPage(editor.state.doc, page2)
    expect(page2Flows.map(flow => flow.name)).toEqual(['Flow 1', 'Flow 2', 'Checkout', 'Flow 3', 'Flow 4', 'Flow 5'])

    // 4) Copying a Flow 1 frame into a section on page2 (which already has Flow 1..5) resolves page2 and allocates Flow 6.
    editor.change('Add section on page 2 and duplicate Screen1 into it', draft => {
      const sec = node('section', 0, 600, 500, 600)
      sec.name = 'Page2Section'
      draft.nodes[sec.id] = sec
      draft.pages.find(p => p.id === page2)!.children.push(sec.id)
      duplicateGraph(draft, { document: draft, nodes: subtreeMap(draft, [screen1.id]), roots: [screen1.id] }, { page: sec.id })
    })
    const page2AfterSectionDup = prototypeFlowsOnPage(editor.state.doc, page2)
    expect(page2AfterSectionDup.map(flow => flow.name)).toEqual([
      'Flow 1', 'Flow 2', 'Checkout', 'Flow 3', 'Flow 4', 'Flow 5', 'Flow 6',
    ])

    // Binary save/reopen preserves all unique flows cleanly.
    const reopened = validateDocument(decodeDocumentBinary(encodeDocumentBinary(editor.state.doc)))
    expect(prototypeFlowsOnPage(reopened, page1).map(flow => flow.name)).toEqual([
      'Flow 1', 'Flow 2', 'Checkout', 'Flow 3', 'Flow 4', 'Flow 5',
    ])
    expect(prototypeFlowsOnPage(reopened, page2).map(flow => flow.name)).toEqual([
      'Flow 1', 'Flow 2', 'Checkout', 'Flow 3', 'Flow 4', 'Flow 5', 'Flow 6',
    ])
  })

  test('same-page flow deduplication also respects legacy prototype.startNode ("Flow 1")', () => {
    const doc = blank('Legacy flow 7535')
    doc.schemaVersion = 39
    const page1 = doc.pages[0].id
    const legacyStart = node('frame', 0, 0, 240, 320)
    const second = node('frame', 300, 0, 240, 320)
    doc.nodes = { [legacyStart.id]: legacyStart, [second.id]: second }
    doc.pages[0].children = [legacyStart.id, second.id]
    doc.prototype = {
      startNode: legacyStart.id,
      flows: [{ id: uid(), name: 'Flow 2', startNode: second.id }],
      interactions: {},
    }

    const editor = track(doc)
    editor.select([second.id])
    expect(editor.duplicate()?.status).toBe('committed')
    expect(prototypeFlowsOnPage(editor.state.doc, page1).map(flow => flow.name)).toEqual(['Flow 1', 'Flow 2', 'Flow 3'])
  })

  test('remapCopiedPrototypeTargets remaps set-variable targetNodeId across direct, conditional (then/elseIf/else), endActions, overrides, and page copy', () => {
    const doc = blank('SetVariableMode targetNodeId 7535')
    doc.schemaVersion = 39
    const sys = (doc.designSystem = emptySystem())
    sys.collections.theme = { name: 'Theme', modes: ['Light', 'Dark', 'Contrast'], defaultMode: 'Light' }
    sys.activeModes.theme = 'Light'
    sys.variables.flag = { name: 'flag', kind: 'boolean', collection: 'theme', values: { Light: true, Dark: true, Contrast: true } }
    sys.variables.tier = { name: 'tier', kind: 'number', collection: 'theme', values: { Light: 1, Dark: 1, Contrast: 1 } }

    const externalFrame = node('frame', 900, 0, 240, 240)
    externalFrame.name = 'ExternalPanel'
    const screen1 = node('frame', 0, 0, 320, 480)
    screen1.name = 'Screen1'
    screen1.variableModes = { theme: 'Light' }
    const nestedCard = node('frame', 20, 120, 200, 120)
    nestedCard.name = 'NestedCard'
    const directBtn = node('rectangle', 20, 20, 100, 40)
    directBtn.name = 'DirectModeBtn'
    const branchBtn = node('rectangle', 140, 20, 100, 40)
    branchBtn.name = 'BranchModeBtn'

    // Master component + instance with override prototypeInteractions targeting screen1 and nestedCard.
    const master = node('frame', 0, 560, 120, 40)
    master.name = 'ActionButtonMaster'
    master.component = { variants: {}, properties: {} }
    const masterLabel = node('rectangle', 4, 4, 80, 24)
    masterLabel.componentKey = 'btn-inner'
    master.children = [masterLabel.id]

    const instance = node('frame', 20, 280, 120, 40)
    instance.name = 'ActionButtonInstance'
    const overrideEvents: Interaction[] = [{
      trigger: 'click',
      actions: [{
        kind: 'if',
        expression: { kind: 'variable', id: 'flag' },
        thenActions: [{ kind: 'set-variable', targetVariableSetId: 'theme', targetVariableModeId: 'Dark', targetNodeId: screen1.id }],
        elseIf: [{
          condition: { kind: 'binary', op: 'eq', left: { kind: 'variable', id: 'tier' }, right: { kind: 'literal', value: 2 } },
          actions: [{ kind: 'set-variable', targetVariableSetId: 'theme', targetVariableModeId: 'Contrast', targetNodeId: nestedCard.id }],
        }],
        elseActions: [{ kind: 'set-variable', targetVariableSetId: 'theme', targetVariableModeId: 'Light', targetNodeId: externalFrame.id }],
      }],
    }]
    instance.instance = {
      componentId: master.id,
      propertyValues: {},
      overrides: {
        $root: { prototypeInteractions: overrideEvents },
      },
    }

    screen1.children = [directBtn.id, branchBtn.id, nestedCard.id, instance.id]
    for (const item of [externalFrame, screen1, nestedCard, directBtn, branchBtn, master, masterLabel, instance]) {
      doc.nodes[item.id] = item
    }
    doc.pages[0].children = [screen1.id, externalFrame.id, master.id]
    doc.prototype = {
      flows: [{ id: uid(), name: 'Flow 1', startNode: screen1.id }],
      interactions: {
        [directBtn.id]: [{
          trigger: 'click',
          actions: [{
            kind: 'set-variable',
            targetVariableSetId: 'theme',
            targetVariableModeId: 'Dark',
            targetNodeId: screen1.id,
          }],
        }],
        [branchBtn.id]: [{
          trigger: 'while-pressing',
          actions: [{
            kind: 'if',
            expression: { kind: 'variable', id: 'flag' },
            thenActions: [{
              kind: 'set-variable',
              targetVariableSetId: 'theme',
              targetVariableModeId: 'Dark',
              targetNodeId: screen1.id,
            }],
            elseIf: [{
              condition: { kind: 'binary', op: 'eq', left: { kind: 'variable', id: 'tier' }, right: { kind: 'literal', value: 2 } },
              actions: [{
                kind: 'set-variable',
                targetVariableSetId: 'theme',
                targetVariableModeId: 'Contrast',
                targetNodeId: nestedCard.id,
              }],
            }],
            elseActions: [{
              kind: 'set-variable',
              targetVariableSetId: 'theme',
              targetVariableModeId: 'Light',
              targetNodeId: externalFrame.id,
            }],
          }],
          endActions: [{
            kind: 'set-variable',
            targetVariableSetId: 'theme',
            targetVariableModeId: 'Light',
            targetNodeId: screen1.id,
          }],
        }],
      },
    }

    const editor = track(doc)
    editor.select([screen1.id])
    expect(editor.duplicate()?.status).toBe('committed')

    const after = editor.state.doc
    const screen1CopyId = editor.state.selection[0]
    expect(screen1CopyId).not.toBe(screen1.id)
    const screen1Copy = after.nodes[screen1CopyId]
    const [directBtnCopyId, branchBtnCopyId, nestedCardCopyId, instanceCopyId] = screen1Copy.children

    // Flow name on duplicated Screen1 was also deduplicated to Flow 2.
    expect(prototypeFlowsOnPage(after, after.pages[0].id).map(flow => flow.name)).toEqual(['Flow 1', 'Flow 2'])

    // Direct set-variable mode action targets screen1Copy (not stale original screen1).
    const copiedDirectAction = after.prototype!.interactions[directBtnCopyId][0].actions[0]
    expect(copiedDirectAction.targetNodeId).toBe(screen1CopyId)
    expect(after.prototype!.interactions[directBtn.id][0].actions[0].targetNodeId).toBe(screen1.id)

    // Executing prototype click on copied button switches ONLY screen1Copy's theme mode, never screen1's.
    const runtimeBefore = initialPrototype(after, screen1CopyId, after.pages[0].id)
    const runtimeAfter = prototypeEvent(after, runtimeBefore, directBtnCopyId, 'click')
    expect(runtimeAfter.nodeVariableModes?.[screen1CopyId]?.theme).toBe('Dark')
    expect(runtimeAfter.nodeVariableModes?.[screen1.id]).toBeUndefined()

    // Conditional branches (thenActions, elseIf, elseActions) and endActions remap copied targets and preserve external targets.
    const copiedBranchEvent = after.prototype!.interactions[branchBtnCopyId][0]
    const copiedIf = copiedBranchEvent.actions[0]
    expect(copiedIf.thenActions![0].targetNodeId).toBe(screen1CopyId)
    expect(copiedIf.elseIf![0].actions[0].targetNodeId).toBe(nestedCardCopyId)
    expect(copiedIf.elseActions![0].targetNodeId).toBe(externalFrame.id)
    expect(copiedBranchEvent.endActions![0].targetNodeId).toBe(screen1CopyId)

    // Instance override prototypeInteractions remap copied targets (including elseIf) and preserve external targets.
    const copiedOverrideEvents = after.nodes[instanceCopyId].instance!.overrides.$root.prototypeInteractions as Interaction[]
    const copiedOverrideIf = copiedOverrideEvents[0].actions[0]
    expect(copiedOverrideIf.thenActions![0].targetNodeId).toBe(screen1CopyId)
    expect(copiedOverrideIf.elseIf![0].actions[0].targetNodeId).toBe(nestedCardCopyId)
    expect(copiedOverrideIf.elseActions![0].targetNodeId).toBe(externalFrame.id)

    // Whole-page duplication remaps all page-local targetNodeIds onto Page 2 nodes.
    const page1 = after.pages[0].id
    expect(editor.duplicatePage(page1, 'figma')).toBe(true)
    const afterPageDup = editor.state.doc
    const page2 = afterPageDup.pages.find(p => p.id !== page1)!
    const page2Screen = page2.children.map(id => afterPageDup.nodes[id]).find(n => n.name === 'Screen1')!
    const page2DirectBtnId = page2Screen.children[0]
    expect(afterPageDup.prototype!.interactions[page2DirectBtnId][0].actions[0].targetNodeId).toBe(page2Screen.id)

    // Document validation + binary roundtrip remain clean.
    const reopened = validateDocument(decodeDocumentBinary(encodeDocumentBinary(afterPageDup)))
    expect(reopened.prototype!.interactions[directBtnCopyId][0].actions[0].targetNodeId).toBe(screen1CopyId)
  })

  test('duplicateGraph resolves real owning pageId for cloned animation clips when options.page is a container node ID', () => {
    const doc = blank('Animation clip pageId 7535')
    doc.schemaVersion = 39
    const page1Id = doc.pages[0].id
    const page2Id = uid()
    doc.pages.push({ id: page2Id, name: 'Page 2', background: '#f5f5f5', children: [] })

    const section1 = node('section', 0, 0, 500, 400)
    section1.name = 'SectionOnPage1'
    const symbol = node('frame', 20, 20, 120, 80)
    symbol.name = 'AnimatedSymbol'
    symbol.component = { variants: {}, properties: {} }
    symbol.fills = [paint('#3b82f6')]
    const badge = node('rectangle', 10, 10, 40, 20)
    badge.name = 'Badge'
    symbol.children = [badge.id]
    section1.children = [symbol.id]

    const outerSec2 = node('section', 0, 0, 600, 500)
    outerSec2.name = 'OuterSecPage2'
    const innerFrame2 = node('frame', 24, 24, 400, 320)
    innerFrame2.name = 'InnerFramePage2'
    outerSec2.children = [innerFrame2.id]

    for (const item of [section1, symbol, badge, outerSec2, innerFrame2]) doc.nodes[item.id] = item
    doc.pages[0].children = [section1.id]
    doc.pages[1].children = [outerSec2.id]

    const clip = createClip(doc, page1Id, [symbol.id], true, 'en')
    doc.animations = [clip]
    doc.prototype = {
      interactions: {
        [badge.id]: [{ trigger: 'click', actions: [{ kind: 'play-animation', clipId: clip.id }] }],
      },
    }

    // 1) Direct duplicateGraph with options.page = section1.id (same-page container, mirroring sketch-asset-actions.ts:161)
    const dupInSection = duplicateGraph(
      doc,
      { document: doc, nodes: assetTree(doc, symbol.id), roots: [symbol.id] },
      { page: section1.id },
    )
    expect(doc.animations).toHaveLength(2)
    const copiedClip1 = doc.animations![1]
    expect(copiedClip1.id).not.toBe(clip.id)
    expect(copiedClip1.pageId).toBe(page1Id)
    expect(copiedClip1.pageId).not.toBe(section1.id)
    expect(copiedClip1.tracks.map(t => t.nodeId)).toEqual(expect.arrayContaining([dupInSection.roots[0], dupInSection.ids.get(badge.id)!]))
    expect(doc.prototype!.interactions[dupInSection.ids.get(badge.id)!][0].actions[0].clipId).toBe(copiedClip1.id)
    const gate = resolvePlaybackTrack(doc, { clipId: copiedClip1.id, pageId: page1Id }, { isKernelReady: () => true })
    expect(gate.outcome).toBe('activated')
    expect(gate.fallbackReason).toBeUndefined()

    // 2) Direct duplicateGraph with options.page = nested container on Page 2 (OuterSecPage2 -> InnerFramePage2)
    const dupInPage2Nested = duplicateGraph(
      doc,
      { document: doc, nodes: assetTree(doc, symbol.id), roots: [symbol.id] },
      { page: innerFrame2.id },
    )
    expect(doc.animations).toHaveLength(3)
    const copiedClip2 = doc.animations![2]
    expect(copiedClip2.pageId).toBe(page2Id)
    expect(copiedClip2.pageId).not.toBe(innerFrame2.id)
    expect(copiedClip2.pageId).not.toBe(outerSec2.id)
    expect(copiedClip2.pageId).not.toBe(page1Id)
    expect(copiedClip2.tracks[0].nodeId).toBe(dupInPage2Nested.roots[0])

    // 3) End-to-end Sketch copyAssets (sketch-asset-actions.ts:161) through real Rust WASM Editor + binary roundtrip.
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const editor = track(doc)
    const clipCountBefore = editor.state.doc.animations!.length
    const ok = copyAssets(editor, editor.authoredDocument, 'symbols', [{
      id: symbol.id,
      name: symbol.name,
    }])
    expect(ok).toBe(true)
    const afterAssetDup = editor.state.doc
    expect(afterAssetDup.animations!.length).toBe(clipCountBefore + 1)
    const assetCopiedClip = afterAssetDup.animations![afterAssetDup.animations!.length - 1]
    expect(assetCopiedClip.pageId).toBe(page1Id)
    expect(assetCopiedClip.pageId).not.toBe(section1.id)

    const validPageIds = new Set(afterAssetDup.pages.map(p => p.id))
    for (const item of afterAssetDup.animations!) {
      expect(validPageIds.has(item.pageId)).toBe(true)
    }

    const reopened = validateDocument(decodeDocumentBinary(encodeDocumentBinary(afterAssetDup)))
    expect(reopened.animations!.every(item => validPageIds.has(item.pageId))).toBe(true)
  })

  test('negative control: duplicating a master component nested inside Page 2 OuterSec -> InnerFrame mounts in InnerFrame without leaking to Page 1', () => {
    const doc = blank('Nested master negative control 7535')
    doc.schemaVersion = 39
    const page1Id = doc.pages[0].id
    const page2Id = uid()
    doc.pages.push({ id: page2Id, name: 'Page 2', background: '#ffffff', children: [] })

    const page1Rect = node('rectangle', 10, 10, 80, 40)
    page1Rect.name = 'Page1Marker'
    const outerSec = node('section', 0, 0, 500, 400)
    outerSec.name = 'OuterSec'
    const innerFrame = node('frame', 24, 24, 360, 260)
    innerFrame.name = 'InnerFrame'
    const master = node('frame', 16, 16, 100, 60)
    master.name = 'NestedMaster'
    master.component = { variants: {}, properties: {} }
    const child = node('rectangle', 8, 8, 40, 20)
    master.children = [child.id]
    innerFrame.children = [master.id]
    outerSec.children = [innerFrame.id]

    for (const item of [page1Rect, outerSec, innerFrame, master, child]) doc.nodes[item.id] = item
    doc.pages[0].children = [page1Rect.id]
    doc.pages[1].children = [outerSec.id]

    const editor = track(doc)
    editor.switchPage(page2Id)
    editor.select([master.id])
    expect(editor.duplicate()?.status).toBe('committed')

    const after = editor.state.doc
    const createdId = editor.state.selection[0]
    expect(createdId).not.toBe(master.id)
    expect(after.nodes[createdId].instance?.componentId).toBe(master.id)
    expect(after.nodes[innerFrame.id].children).toEqual([master.id, createdId])
    expect(after.pages.find(p => p.id === page1Id)!.children).toEqual([page1Rect.id])
    expect(after.pages.find(p => p.id === page2Id)!.children).toEqual([outerSec.id])

    const reopened = validateDocument(decodeDocumentBinary(encodeDocumentBinary(after)))
    expect(reopened.nodes[innerFrame.id].children).toEqual([master.id, createdId])
    expect(reopened.pages[0].children).toEqual([page1Rect.id])
  })
})
