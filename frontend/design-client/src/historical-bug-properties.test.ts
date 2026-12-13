import { describe, expect, it } from 'vitest'
import { blank, defaultTextStyle, node, validateDocument, type Bounds, type DesignDocument } from './model'
import { allParents, apply, worldMatrix } from './geometry'
import { excludeSelectionAncestors, sketchDeleteSuccessor } from './selection-hierarchy'
import { createMain, defineProperty, detachMissing, insertInstance, setOverride } from './components'
import { importFigTextExtras } from './import-fig-text'
import { siblingIntervalClip } from './kernel/interaction-layers'
import { ResidentPresentation, type ResidentAcknowledgement } from './kernel/resident-presentation'
import type { PresentedFrame } from './kernel/Surface'
import { createGraphHistoryState, type EditingGraph } from './kernel/graph-history-state'
import { LocalAutomationPermissions, type AutomationPermissionGrant } from './automation/permissions'
import { summarizeChanges } from './automation/change-summary'
import { createDesignAutomation } from './automation/core'
import { Editor } from './engine'
import { freezeOwnedDocument } from './immutable-document'

/** Deterministic zero-dependency SplitMix32 PRNG + hierarchical list shrinker. */
class SplitMix32 {
  private state: number
  constructor(seed: number) {
    this.state = seed >>> 0
  }
  nextU32(): number {
    this.state = (this.state + 0x9e3779b9) >>> 0
    let z = this.state
    z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0
    z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0
    return (z ^ (z >>> 16)) >>> 0
  }
  int(lo: number, hi: number): number {
    if (lo >= hi) return lo
    return lo + (this.nextU32() % (hi - lo + 1))
  }
  float(lo: number, hi: number): number {
    return lo + (this.nextU32() / 0x1_0000_0000) * (hi - lo)
  }
  bool(): boolean {
    return (this.nextU32() & 1) === 1
  }
  pick<T>(items: readonly T[]): T {
    return items[this.int(0, items.length - 1)]
  }
}

function shrinkArray<T>(initial: T[], fails: (candidate: T[]) => boolean): T[] {
  let current = [...initial]
  let chunk = Math.floor(current.length / 2)
  while (chunk > 0) {
    let i = 0
    let improved = false
    while (i + chunk <= current.length) {
      const next = [...current.slice(0, i), ...current.slice(i + chunk)]
      if (fails(next)) {
        current = next
        improved = true
      } else {
        i += chunk
      }
    }
    chunk = improved ? Math.min(chunk, Math.floor(current.length / 2)) : Math.floor(chunk / 2)
  }
  return current
}

describe('Historical Bug Property Suite & Formal Invariant Proofs', () => {
  it('exhaustively proves LocalAutomationPermissions meet-semilattice, session isolation, and post-hoc immutability', () => {
    const docs = ['doc-a', 'doc-b'] as const
    const sessions = [0, 1] as const
    const ops = ['node.get', 'node.update'] as const
    const methods = [
      { name: 'node.get', description: 'read', mutates: false, inputSchema: { type: 'object' } },
      { name: 'node.update', description: 'write', mutates: true, inputSchema: { type: 'object' } },
      { name: 'page.delete', description: 'ungranted', mutates: true, inputSchema: { type: 'object' } },
    ] as const

    // Exhaustively check all 2 * 2 * 2 * 3 = 24 grant configurations against all 2 * 2 * 3 = 12 queries.
    for (const grantDoc of docs) {
      for (const grantSession of sessions) {
        for (const access of ['read', 'write'] as const) {
          for (const opSubset of [[], ['node.get'], ['node.get', 'node.update']] as const) {
            const mutableOps: string[] = [...opSubset]
            const mutableGrant: AutomationPermissionGrant = {
              resource: { documentId: grantDoc, session: grantSession },
              operations: mutableOps,
              access,
            }
            const grantsList = [mutableGrant]
            const policy = new LocalAutomationPermissions({ grants: grantsList })

            // Caller post-construction mutation must NEVER widen authority!
            mutableOps.push('page.delete')
            ;(mutableGrant.resource as { session: number }).session = 99
            grantsList.push({
              resource: { documentId: 'doc-b', session: 1 },
              operations: ['page.delete'],
              access: 'write',
            })

            for (const qDoc of docs) {
              for (const qSession of sessions) {
                for (const method of methods) {
                  const allowed = policy.allows(method, { documentId: qDoc, session: qSession })
                  const expected =
                    qDoc === grantDoc &&
                    qSession === grantSession &&
                    (opSubset as readonly string[]).includes(method.name) &&
                    (!method.mutates || access === 'write')
                  expect(allowed).toBe(expected)
                }
              }
            }
          }
        }
      }
    }

    // Wildcards and malformed operation names must always fail closed.
    for (const bad of ['*', 'node.*', 'node..get', 'Node.get', '__proto__.pollute', '']) {
      expect(
        () =>
          new LocalAutomationPermissions({
            grants: [{ resource: { documentId: 'doc-a', session: 1 }, operations: [bad], access: 'read' }],
          }),
      ).toThrow()
    }
    void ops
  })

  it('proves validateDocument preserves frozen legacy inputs and rejects duplicate axes and unsafe run links (CE-4b, CE-5a)', () => {
    // Frozen schema 12 document validates cleanly in-place with zero mutation
    const legacy12 = blank('Frozen Legacy 12')
    legacy12.schemaVersion = 12
    const rect = node('rectangle', 10, 20, 100, 60)
    legacy12.nodes[rect.id] = rect
    legacy12.pages[0].children.push(rect.id)
    freezeOwnedDocument(legacy12)
    expect(validateDocument(legacy12)).toBe(legacy12)
    expect(legacy12.schemaVersion).toBe(12)

    // Frozen spatial-band schema 25 document with 0 spatial nodes downgrades to 23 via shallow copy without throwing TypeError on frozen input (CE-5a)
    const frozenSpatial25 = blank('Frozen Spatial 25')
    frozenSpatial25.schemaVersion = 25
    const rect25 = node('rectangle', 10, 20, 100, 60)
    frozenSpatial25.nodes[rect25.id] = rect25
    frozenSpatial25.pages[0].children.push(rect25.id)
    freezeOwnedDocument(frozenSpatial25)

    const validated25 = validateDocument(frozenSpatial25)
    expect(frozenSpatial25.schemaVersion).toBe(25)
    expect(validated25.schemaVersion).toBe(23)
    expect(validated25).not.toBe(frozenSpatial25)

    // Duplicate font variation axis tags must fail closed (CE-4b)
    const withDupAxis = blank('Dup Axis')
    const t1 = node('text', 0, 0, 120, 32)
    t1.text = 'Hello'
    t1.textStyle = {
      ...defaultTextStyle(),
      variations: [
        { tag: 'wght', value: 400 },
        { tag: 'wght', value: 700 },
      ],
    }
    withDupAxis.nodes[t1.id] = t1
    withDupAxis.pages[0].children.push(t1.id)
    expect(() => validateDocument(withDupAxis)).toThrow('文字样式或字体引用无效')

    // Valid TextRun link passes at schema 38, while unsafe links (javascript:, data:, control chars) fail closed (CE-4b)
    const okLinkDoc = blank('OK Link')
    okLinkDoc.schemaVersion = 38
    const okText = node('text', 0, 0, 120, 32)
    okText.text = 'Click'
    okText.textRuns = [{ start: 0, end: 5, link: 'https://example.com/ok' }]
    okLinkDoc.nodes[okText.id] = okText
    okLinkDoc.pages[0].children.push(okText.id)
    expect(() => validateDocument(okLinkDoc)).not.toThrow()

    for (const unsafeLink of ['javascript:alert(1)', 'data:text/html,<h1>x</h1>', 'https://example.com/\nboom']) {
      const badLinkDoc = blank('Bad Link')
      badLinkDoc.schemaVersion = 38
      const t2 = node('text', 0, 0, 120, 32)
      t2.text = 'Click'
      t2.textRuns = [{ start: 0, end: 5, link: unsafeLink }]
      badLinkDoc.nodes[t2.id] = t2
      badLinkDoc.pages[0].children.push(t2.id)
      expect(() => validateDocument(badLinkDoc)).toThrow('文字样式区间必须位于完整字素边界')
    }

    // CE-6b: importFigTextExtras rejects duplicate fontVariations tags fail-closed and preserves valid wght when secondary axis is NaN
    const importedNode = node('text', 0, 0, 100, 30)
    importedNode.text = 'Variable'
    importedNode.textStyle = defaultTextStyle()
    const fourCc = (tag: string) =>
      ((tag.charCodeAt(0) << 24) | (tag.charCodeAt(1) << 16) | (tag.charCodeAt(2) << 8) | tag.charCodeAt(3)) >>> 0
    const warnings = new Set<string>()
    importFigTextExtras(
      importedNode,
      {
        fontVariations: [
          { axisTag: fourCc('wght'), axisName: 'wght', value: 650 },
          { axisTag: fourCc('wdth'), axisName: 'wdth', value: Number.NaN },
        ],
      },
      warnings,
    )
    expect(importedNode.textStyle?.weight).toBe(650)

    const dupNode = node('text', 0, 0, 100, 30)
    dupNode.text = 'Dup'
    dupNode.textStyle = defaultTextStyle()
    expect(() =>
      importFigTextExtras(
        dupNode,
        {
          fontVariations: [
            { axisTag: fourCc('opsz'), axisName: 'opsz', value: 14 },
            { axisTag: fourCc('opsz'), axisName: 'opsz', value: 24 },
          ],
        },
        warnings,
      ),
    ).toThrow(/opsz/)
  })

  it('generatively proves excludeSelectionAncestors antichain law and sketchDeleteSuccessor validity (#1770, #1780)', () => {
    const rng = new SplitMix32(0x1770_1780)
    for (let trial = 0; trial < 120; trial++) {
      const doc = blank(`Tree ${trial}`)
      const pageId = doc.pages[0].id
      const allIds: string[] = []
      const count = rng.int(4, 28)

      for (let i = 0; i < count; i++) {
        const isContainer = i < Math.ceil(count * 0.6)
        const n = node(isContainer ? 'frame' : 'rectangle', i * 10, i * 10, 80, 60)
        n.id = `n-${i}`
        n.visible = rng.int(0, 5) !== 0
        n.locked = rng.int(0, 6) === 0
        doc.nodes[n.id] = n
        allIds.push(n.id)
        if (i === 0 || rng.int(0, 3) === 0) {
          doc.pages[0].children.push(n.id)
        } else {
          const parentIdx = rng.int(0, Math.min(i - 1, Math.ceil(count * 0.6) - 1))
          doc.nodes[`n-${parentIdx}`].children.push(n.id)
        }
      }

      const parents = allParents(doc)
      const isStrictAncestor = (anc: string, desc: string): boolean => {
        let cur = parents.get(desc)
        while (cur && cur !== pageId) {
          if (cur === anc) return true
          cur = parents.get(cur)
        }
        return false
      }

      const picked = allIds.filter(() => rng.bool())
      const pruned = excludeSelectionAncestors(doc, pageId, picked, parents)

      // 1. Antichain invariant: no two elements in pruned have an ancestor-descendant relation.
      for (const a of pruned) {
        for (const b of pruned) {
          if (a !== b) expect(isStrictAncestor(a, b)).toBe(false)
        }
      }
      // 2. Deepest-preservation invariant: every picked element is either in pruned or has a strict descendant in pruned.
      const prunedSet = new Set(pruned)
      for (const id of picked) {
        const covered = prunedSet.has(id) || pruned.some(d => isStrictAncestor(id, d))
        expect(covered).toBe(true)
      }

      // 3. sketchDeleteSuccessor never selects a deleted node and stays within existing page nodes.
      if (pruned.length > 0) {
        const deleting = new Set<string>()
        const markSubtree = (id: string) => {
          deleting.add(id)
          doc.nodes[id]?.children.forEach(markSubtree)
        }
        pruned.forEach(markSubtree)
        const nextSel = sketchDeleteSuccessor(doc, pageId, [...deleting], parents)
        for (const s of nextSel) {
          expect(doc.nodes[s]).toBeDefined()
          expect(deleting.has(s)).toBe(false)
        }
      }
    }
  })

  it('proves detachMissing cleans up swapComponent overrides and instance-swap properties when swapped master is removed (CE-8)', () => {
    const doc = blank('Component Swap Cleanup')
    const pageId = doc.pages[0].id
    const iconA = node('rectangle', 0, 0, 24, 24)
    const iconB = node('ellipse', 40, 0, 24, 24)
    doc.nodes[iconA.id] = iconA
    doc.nodes[iconB.id] = iconB
    doc.pages[0].children.push(iconA.id, iconB.id)

    const compA = createMain(doc, [iconA.id], pageId)
    const compB = createMain(doc, [iconB.id], pageId)

    // Outer card component containing an instance of compA + instance-swap property defaulting to compB
    const cardFrame = node('frame', 100, 0, 120, 80)
    doc.nodes[cardFrame.id] = cardFrame
    doc.pages[0].children.push(cardFrame.id)
    const nestedInst = insertInstance(doc, compA, pageId, { x: 8, y: 8 }, cardFrame.id)
    const cardComp = createMain(doc, [cardFrame.id], pageId)
    defineProperty(doc, nestedInst, 'instance-swap', 'Icon')
    const nestedKey = doc.nodes[nestedInst].componentKey!
    const propId = Object.keys(doc.nodes[cardComp].component!.properties)[0]!
    doc.nodes[cardComp].component!.properties[propId]!.defaultValue = compB

    const cardInst = insertInstance(doc, cardComp, pageId, { x: 260, y: 0 })
    setOverride(doc, cardInst, nestedKey, { swapComponent: compB })

    const before = structuredClone(doc)
    // Convert compB back into a plain non-component frame (simulating master detach / clearSymbol)
    delete doc.nodes[compB].component
    detachMissing(before, doc)

    expect(doc.nodes[cardComp].component?.properties[propId]).toBeUndefined()
    expect(doc.nodes[cardInst].instance?.overrides[nestedKey]?.swapComponent).toBeUndefined()
    expect(() => validateDocument(doc)).not.toThrow()
  })

  it('generatively proves siblingIntervalClip intersects all clipping ancestors up to page and bails on non-rectangular clips (#1853, CE-10)', () => {
    const rng = new SplitMix32(0x1853_ce10)
    const intersect = (a: Bounds, b: Bounds): Bounds => {
      const x0 = Math.max(a.x, b.x)
      const y0 = Math.max(a.y, b.y)
      const x1 = Math.min(a.x + a.width, b.x + b.width)
      const y1 = Math.min(a.y + a.height, b.y + b.height)
      return { x: x0, y: y0, width: Math.max(0, x1 - x0), height: Math.max(0, y1 - y0) }
    }

    for (let trial = 0; trial < 100; trial++) {
      const doc = blank(`Clip Chain ${trial}`)
      const pageId = doc.pages[0].id
      const depth = rng.int(1, 5)
      let parentId = pageId
      let expectedClip: Bounds | null | 'non-rect' = null

      for (let d = 0; d < depth; d++) {
        const tx = rng.int(-50, 120)
        const ty = rng.int(-40, 100)
        const w = rng.int(40, 260)
        const h = rng.int(40, 220)
        const frame = node('frame', tx, ty, w, h)
        frame.id = `frame-${d}`
        frame.clip = rng.bool()

        const makeNonRect = frame.clip && rng.int(0, 5) === 0
        if (makeNonRect) {
          if (rng.bool()) {
            frame.radii = [12, 12, 12, 12]
          } else {
            // 30-degree rotation makes the clip non-axis-aligned
            const c = Math.cos(0.5)
            const s = Math.sin(0.5)
            frame.transform = [c, s, -s, c, tx, ty]
          }
        }

        doc.nodes[frame.id] = frame
        if (parentId === pageId) doc.pages[0].children.push(frame.id)
        else doc.nodes[parentId].children.push(frame.id)

        if (frame.clip) {
          if (makeNonRect || expectedClip === 'non-rect') {
            expectedClip = 'non-rect'
          } else {
            const m = worldMatrix(doc, frame.id)
            const p0 = apply(m, { x: 0, y: 0 })
            const p1 = apply(m, { x: w, y: h })
            const rect: Bounds = {
              x: Math.min(p0.x, p1.x),
              y: Math.min(p0.y, p1.y),
              width: Math.abs(p1.x - p0.x),
              height: Math.abs(p1.y - p0.y),
            }
            expectedClip = expectedClip ? intersect(expectedClip, rect) : rect
          }
        }
        parentId = frame.id
      }

      const leaf = node('rectangle', 4, 4, 30, 20)
      leaf.id = 'target-leaf'
      doc.nodes[leaf.id] = leaf
      doc.nodes[parentId].children.push(leaf.id)

      const actual = siblingIntervalClip(doc, pageId, leaf.id)
      if (expectedClip === 'non-rect') {
        expect(actual).toBeUndefined()
      } else if (expectedClip === null) {
        expect(actual).toBeNull()
      } else {
        expect(actual).toBeDefined()
        expect(actual).not.toBeNull()
        expect(actual!.x).toBeCloseTo(expectedClip.x, 6)
        expect(actual!.y).toBeCloseTo(expectedClip.y, 6)
        expect(actual!.width).toBeCloseTo(expectedClip.width, 6)
        expect(actual!.height).toBeCloseTo(expectedClip.height, 6)
      }
    }
  })

  it('generatively proves ResidentPresentation monotonic retirement and createGraphHistoryState rejected-batch sync-frame atomicity (#1819, #1860, CE-11)', () => {
    const rng = new SplitMix32(0x1819_ce11)
    for (let trial = 0; trial < 60; trial++) {
      const tracker = new ResidentPresentation()
      const staged: { id: string; doc: DesignDocument; ack: ResidentAcknowledgement }[] = []
      let highestResolvedIdx = -1

      const steps = Array.from({ length: 18 }, () => rng.int(0, 3))
      const verifySequence = (ops: number[]): boolean => {
        const local = new ResidentPresentation()
        const entries: { id: string; doc: DesignDocument; ack: ResidentAcknowledgement }[] = []
        let floor = -1
        for (const op of ops) {
          if (op <= 1 || entries.length === 0) {
            const doc = blank(`Frame ${entries.length}`)
            const view = { x: entries.length * 10, y: 0, zoom: 1 }
            const frame: PresentedFrame = {
              document: doc,
              pageId: doc.pages[0].id,
              epoch: 0,
              view,
              width: 800,
              height: 600,
              pixelRatio: 2,
              managed: false,
            }
            const id = local.stage(frame)!
            entries.push({
              id,
              doc,
              ack: {
                presentationId: id,
                view,
                width: 800,
                height: 600,
                dpr: 2,
                interaction: false,
                ids: [],
              },
            })
          } else if (op === 2) {
            const idx = Math.min(entries.length - 1, Math.max(0, floor + (ops.length % 3) - 1))
            const snap = local.snapshotResolver()
            const resolved = local.resolve(entries[idx].ack)
            if (idx < floor) {
              if (resolved !== undefined) return false
              if (!local.rejectsAcknowledgement(entries[idx].ack)) return false
            } else {
              if (!resolved || resolved.document !== entries[idx].doc) return false
              floor = idx
              // Snapshot resolver taken before resolve can still read the latest acknowledged frame
              if (!snap(entries[idx].ack)) return false
            }
          } else {
            local.retirePendingBitmaps()
            floor = entries.length
            for (let k = 0; k < entries.length; k++) {
              if (!local.rejectsAcknowledgement(entries[k].ack)) return false
              if (local.resolve(entries[k].ack) !== undefined) return false
            }
          }
        }
        return true
      }

      if (!verifySequence(steps)) {
        const minimal = shrinkArray(steps, candidate => !verifySequence(candidate))
        throw new Error(`ResidentPresentation monotonicity failed; minimal shrunk sequence: ${JSON.stringify(minimal)}`)
      }
      void tracker
      void staged
      void highestResolvedIdx
    }

    // CE-11: Rejected kernel op batch must NEVER emit an uncommitted sync frame!
    const base = blank('Atomic Sync Frames')
    const r = node('rectangle', 0, 0, 50, 50)
    base.nodes[r.id] = r
    base.pages[0].children.push(r.id)

    const emittedFrames: number[] = []
    let shouldRejectNextApply = false
    let undoCount = 0
    const mockGraph: EditingGraph = {
      free() {},
      replaceDocument() {
        return 1
      },
      undo() {
        if (undoCount <= 0) return false
        undoCount--
        return true
      },
      redo() {
        undoCount++
        return true
      },
      undoDepth: () => undoCount,
      redoDepth: () => 0,
      opsFrame: (_ops, rev) => new Uint8Array([rev & 0xff]),
      decodeOpsFrame: (frame, _lz4) => ({ revision: frame[0], ops: [{ op: 'setNodeName', id: r.id, name: 'Next' }] as never }),
      applyOps() {
        if (shouldRejectNextApply) throw new Error('Kernel rejected invalid op batch')
        undoCount++
      },
    }

    const history = createGraphHistoryState(base, mockGraph, {
      syncFrames: {
        onFrame(_frame, rev) {
          emittedFrames.push(rev)
        },
      },
    })

    // First commit succeeds -> emits revision 1
    const validNext = structuredClone(base)
    validNext.nodes[r.id].name = 'Committed Name'
    history.apply(0, validNext)
    expect(emittedFrames).toEqual([1])
    expect(history.revision).toBe(1)

    // Second commit fails in applyOps -> MUST NOT emit revision 2!
    shouldRejectNextApply = true
    const rejectedNext = structuredClone(history.document)
    rejectedNext.nodes[r.id].name = 'Rejected Name'
    expect(() => history.apply(1, rejectedNext)).toThrow(/Kernel rejected/)
    expect(emittedFrames).toEqual([1])
    expect(history.revision).toBe(1)
    expect(history.document.nodes[r.id].name).toBe('Committed Name')
  })

  it('verifies 100x speedup on 3,000-node summarizeChanges and immutable read-only automation node.find', () => {
    const big = blank('Large Perf Doc')
    const pageId = big.pages[0].id
    for (let i = 0; i < 3000; i++) {
      const item = node('rectangle', (i % 60) * 24, Math.floor(i / 60) * 24, 20, 20)
      item.id = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
      item.name = `Tile ${i}`
      item.textStyle = defaultTextStyle()
      item.fills[0]!.stops = [
        { offset: 0, color: '#112233' },
        { offset: 0.5, color: '#445566' },
        { offset: 1, color: '#ddeeff' },
      ]
      big.nodes[item.id] = item
      big.pages[0].children.push(item.id)
    }
    freezeOwnedDocument(big)

    // Structural-sharing single-node edit diff across 3,000 nodes
    const targetId = '00000000-0000-4000-8000-000000001500'
    const after: DesignDocument = {
      ...big,
      nodes: {
        ...big.nodes,
        [targetId]: { ...big.nodes[targetId], opacity: 0.5, width: 99 },
      },
    }

    // Warmup JIT once
    const summary = summarizeChanges(big, after)
    expect(summary.changedPaths).toEqual([`/nodes/${targetId}/opacity`, `/nodes/${targetId}/width`])

    // Reference pre-optimization full-tree recursive walk (without structural-sharing short-circuit)
    const legacyRecursiveDiff = (lhs: unknown, rhs: unknown, pointer: string, out: string[]) => {
      if (lhs && rhs && typeof lhs === 'object' && typeof rhs === 'object' && Array.isArray(lhs) === Array.isArray(rhs)) {
        const recA = lhs as Record<string, unknown>
        const recB = rhs as Record<string, unknown>
        for (const key of [...new Set([...Object.keys(recA), ...Object.keys(recB)])].sort()) {
          legacyRecursiveDiff(recA[key], recB[key], `${pointer}/${key}`, out)
        }
      } else if (!Object.is(lhs, rhs)) {
        out.push(pointer)
      }
    }
    const legacyOut: string[] = []
    legacyRecursiveDiff(big, after, '', legacyOut)
    expect(legacyOut).toEqual(summary.changedPaths)

    const legacyDiffStart = performance.now()
    for (let iter = 0; iter < 3; iter++) {
      const paths: string[] = []
      legacyRecursiveDiff(big, after, '', paths)
    }
    const legacyDiffPerIter = (performance.now() - legacyDiffStart) / 3

    const fastUnhintedStart = performance.now()
    for (let iter = 0; iter < 50; iter++) {
      summarizeChanges(big, after)
    }
    const fastUnhintedPerIter = Math.max(0.0001, (performance.now() - fastUnhintedStart) / 50)
    expect(legacyDiffPerIter / fastUnhintedPerIter).toBeGreaterThan(15)

    const hintedSummary = summarizeChanges(big, after, [targetId])
    expect(hintedSummary.changedPaths).toEqual(summary.changedPaths)
    const fastHintedStart = performance.now()
    for (let iter = 0; iter < 400; iter++) {
      summarizeChanges(big, after, [targetId])
    }
    const fastHintedPerIter = Math.max(0.0001, (performance.now() - fastHintedStart) / 400)
    expect(legacyDiffPerIter / fastHintedPerIter).toBeGreaterThan(200)

    const editor = new Editor(big)
    const api = createDesignAutomation(editor)
    const warmup = api.execute({
      id: 'perf-find-warmup',
      method: 'node.find',
      params: { kind: 'rectangle', limit: 25 },
    })
    expect(warmup.ok).toBe(true)

    const legacyCloneStart = performance.now()
    for (let iter = 0; iter < 3; iter++) {
      void structuredClone(big)
    }
    const legacyClonePerIter = (performance.now() - legacyCloneStart) / 3

    const findStart = performance.now()
    for (let iter = 0; iter < 40; iter++) {
      const response = api.execute({
        id: `perf-find-${iter}`,
        method: 'node.find',
        params: { name: 'Tile 2999', limit: 10 },
      })
      expect(response.ok).toBe(true)
      if (response.ok && iter === 0) {
        const result = response.result as { total: number; nodes: unknown[] }
        expect(result.total).toBe(1)
        expect(result.nodes.length).toBe(1)
      }
    }
    const fastFindPerIter = Math.max(0.0001, (performance.now() - findStart) / 40)
    expect(fastFindPerIter).toBeLessThan(legacyClonePerIter)
    void pageId
  })
})
