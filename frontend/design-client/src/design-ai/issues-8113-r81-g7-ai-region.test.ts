import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../engine'
import { blank, node, paint, uid, type DesignDocument } from '../model'
import { emptySystem } from '../design-system'
import { captureImmutable } from '../immutable-document'
import { rememberDocumentTransition } from '../document-patch'
import { vectorizeBitmap } from './bitmap-vectorize'
import {
  agentFence,
  applyAgentOperations,
  explainApplyFailure,
  summarizeAgentOperations,
} from './apply-operations'
import {
  buildLocalTaskPlan,
  executeApprovedLocalPlan,
  finalizeEditedPlan,
  planExecutedMessage,
  planExecutionPrompt,
  type PendingLocalPlan,
} from './plan-mode'
import {
  buildLayerContextBlock,
  formatLayerRef,
  listMentionableLayers,
  localizedLayerKind,
  parseLayerRefs,
} from './layer-references'
import { regionCandidates } from '../automation/region-query'

const editors: Editor[] = []
function makeEditor(doc: DesignDocument = blank('R81-G7 Regression')): Editor {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
})

describe('Issue #8113 (R81-G7): local Design AI and automation region-query regressions', () => {
  describe('bitmap-vectorize.ts', () => {
    it('vectorizes uniform alpha=100 semi-transparent bitmaps into non-empty groups and SVG', () => {
      const width = 8
      const height = 8
      const data = new Uint8ClampedArray(width * height * 4)
      for (let i = 0; i < width * height; i += 1) {
        data[i * 4] = 40
        data[i * 4 + 1] = 120
        data[i * 4 + 2] = 220
        data[i * 4 + 3] = 100
      }
      const res = vectorizeBitmap({ width, height, data }, { mode: 'color', maxColors: 3 })
      expect(res.palette.length).toBeGreaterThan(0)
      expect(res.groups.length).toBeGreaterThan(0)
      expect(res.pathCount).toBeGreaterThan(0)
      expect(res.svg).toContain('<path')
    })

    it('filters NaN/Infinity pixel channels and never emits #NaNNaNNaN in SVG', () => {
      const width = 6
      const height = 6
      const data = new Array<number>(width * height * 4).fill(0)
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const offset = (y * width + x) * 4
          if (x === 0 && y === 0) {
            data[offset] = Number.NaN
            data[offset + 1] = Number.POSITIVE_INFINITY
            data[offset + 2] = Number.NaN
            data[offset + 3] = 255
          } else {
            data[offset] = 200
            data[offset + 1] = 50
            data[offset + 2] = 60
            data[offset + 3] = 255
          }
        }
      }
      const res = vectorizeBitmap({ width, height, data }, { mode: 'color', maxColors: 3 })
      expect(res.svg).not.toContain('NaN')
      expect(res.palette.every(p => /^#[0-9a-f]{6}$/i.test(p.color))).toBe(true)
    })

    it('deduplicates closed loop start/end vertex before Chaikin smoothing so contours have no seam pinch', () => {
      const size = 20
      const data = new Uint8ClampedArray(size * size * 4)
      for (let y = 0; y < size; y += 1) {
        for (let x = 0; x < size; x += 1) {
          const dx = x + 0.5 - size / 2
          const dy = y + 0.5 - size / 2
          if (dx * dx + dy * dy <= 7 * 7) {
            const o = (y * size + x) * 4
            data[o] = 20; data[o + 1] = 80; data[o + 2] = 240; data[o + 3] = 255
          }
        }
      }
      const res = vectorizeBitmap({ width: size, height: size, data }, { mode: 'color', tolerance: 0.2 })
      expect(res.groups).toHaveLength(1)
      const contour = res.groups[0].contours[0]
      expect(contour.length).toBeGreaterThan(6)
      // No adjacent duplicate points and no corner pinch returning to the raw integer seam vertex
      for (let i = 0; i < contour.length; i += 1) {
        const a = contour[i]
        const b = contour[(i + 1) % contour.length]
        expect(Math.hypot(b.x - a.x, b.y - a.y)).toBeGreaterThan(0.05)
      }
    })
  })

  describe('apply-operations.ts', () => {
    it('excludes skipped selection.set from moreChanges count and guards lookups with Object.hasOwn', () => {
      const doc = blank('Summary Ops')
      const r1 = node('rectangle', 0, 0, 50, 50)
      r1.name = 'BoxA'
      doc.nodes[r1.id] = r1
      doc.pages[0].children = [r1.id]
      const editor = makeEditor(doc)

      const ops = [
        { method: 'selection.set', params: { ids: [r1.id] } },
        { method: 'node.update', params: { id: r1.id } },
        { method: 'selection.set', params: { ids: [r1.id] } },
        { method: 'node.update', params: { id: 'toString' } },
        { method: 'style.update', params: { styleId: 'toString' } },
        { method: 'selection.set', params: { ids: [] } },
      ]
      const lines = summarizeAgentOperations(editor, ops, 2, 'en-US')
      expect(lines).toHaveLength(3)
      // 3 visible ops, limit 2 => exactly 1 more change (not 4!)
      expect(lines[2]).toContain('1 more change')
      // Prototype key 'toString' never resolves to Function stringification
      expect(lines.join('\n')).not.toContain('function toString')
      expect(lines[1]).toContain('toString')

      // Only 2 visible ops with maxLines=2 => no moreChanges line at all
      const exact = summarizeAgentOperations(editor, ops.slice(0, 4), 2, 'en-US')
      expect(exact).toHaveLength(2)
      expect(exact.join('\n')).not.toContain('more')
    })

    it('normalizes en-US in explainApplyFailure and enforces readOnly + fence on empty operations', async () => {
      expect(explainApplyFailure({ code: 'stale_revision' }, 'en-US')).not.toMatch(/[\u4e00-\u9fff]/)
      expect(explainApplyFailure({ code: 'read_only' }, 'en-GB')).not.toMatch(/[\u4e00-\u9fff]/)

      const doc = blank('Empty Fence')
      const box = node('rectangle', 0, 0, 40, 40)
      doc.nodes[box.id] = box
      doc.pages[0].children = [box.id]
      const editor = makeEditor(doc)

      // 1. Read-only editor rejects empty operations
      const roFence = agentFence(editor)
      editor.setMutationRestriction('Locked policy')
      const roRes = await applyAgentOperations(editor, [], 'Empty', 'm-ro', roFence, 'en-US')
      expect(roRes.ok).toBe(false)
      expect(roRes.error?.code).toBe('read_only')
      editor.setMutationRestriction(undefined)

      // 2. Stale revision rejects empty operations
      const staleFence = agentFence(editor)
      editor.change('bump', draft => { draft.nodes[box.id].name = 'Renamed' })
      const staleRes = await applyAgentOperations(editor, [], 'Empty', 'm-stale', staleFence, 'en-US')
      expect(staleRes.ok).toBe(false)
      expect(staleRes.error?.code).toBe('stale_revision')
      expect(staleRes.error?.message).not.toMatch(/[\u4e00-\u9fff]/)

      // 3. Document/session mismatch rejects empty operations
      const oldDocFence = agentFence(editor)
      editor.load(blank('Other Doc'))
      const docRes = await applyAgentOperations(editor, [], 'Empty', 'm-doc', oldDocFence, 'en-US')
      expect(docRes.ok).toBe(false)
      expect(['document_mismatch', 'session_mismatch']).toContain(docRes.error?.code)
    })
  })

  describe('plan-mode.ts', () => {
    it('normalizes regional locales like en-US without throwing TypeError', () => {
      const plan = buildLocalTaskPlan(['Recolor header'], 'en-US', 1000)
      expect(plan.title).toBe('Pending edit plan')
      expect(planExecutionPrompt(plan, 'en-US')).toContain('approved')
      expect(planExecutedMessage(plan, 2, 'en-US')).toContain('Executed')
      expect(planExecutionPrompt(plan, 'fr-FR')).toContain('已批准')
    })

    it('advances updatedAt on edit and blocks stale, emptied, or wrong-page local plans', async () => {
      const doc = blank('Plan Guard')
      const page2Id = uid()
      doc.pages.push({ id: page2Id, name: 'Page 2', children: [], background: '#ffffff' })
      const rect = node('rectangle', 0, 0, 100, 100)
      rect.opacity = 1
      doc.nodes[rect.id] = rect
      doc.pages[0].children = [rect.id]
      const editor = makeEditor(doc)

      const plan = buildLocalTaskPlan(['Adjust opacity'], 'en-US', 1000)
      const pending: PendingLocalPlan = {
        planUpdatedAt: plan.updatedAt,
        operations: [{ method: 'node.patch', params: { ids: [rect.id], patch: { opacity: 0.25 } } }],
        mutationId: 'plan-op-1',
        fence: agentFence(editor),
        pageId: editor.state.page,
      }

      // Unedited finalize keeps updatedAt intact
      const unedited = finalizeEditedPlan(plan, plan.title, plan.steps, plan.constraints ?? [], 2000)
      expect(unedited.updatedAt).toBe(plan.updatedAt)

      // Edited or cleared steps advance updatedAt -> stale plan rejected
      const edited = finalizeEditedPlan(plan, plan.title, [{ id: 'local-step-1', title: 'Changed step', status: 'pending' }], plan.constraints ?? [], 2000)
      expect(edited.updatedAt).toBeGreaterThan(plan.updatedAt)
      const editedOutcome = await executeApprovedLocalPlan(editor, pending, edited, 'en-US')
      expect(editedOutcome.ok).toBe(false)
      expect(editor.state.doc.nodes[rect.id].opacity).toBe(1)

      const cleared = finalizeEditedPlan(plan, plan.title, [], plan.constraints ?? [], 2000)
      expect(cleared.steps).toEqual([])
      expect(cleared.updatedAt).toBeGreaterThan(plan.updatedAt)
      const clearedOutcome = await executeApprovedLocalPlan(editor, pending, cleared, 'en-US')
      expect(clearedOutcome.ok).toBe(false)

      // Even with artificially matching updatedAt, 0 steps is blocked
      const zeroStepsSameTs = await executeApprovedLocalPlan(editor, pending, { ...plan, steps: [] }, 'en-US')
      expect(zeroStepsSameTs.ok).toBe(false)

      // Switching away from pending.pageId blocks execution
      expect(editor.switchPage(page2Id)).toBe(true)
      const wrongPage = await executeApprovedLocalPlan(editor, pending, plan, 'en-US')
      expect(wrongPage.ok).toBe(false)
      expect(editor.state.doc.nodes[rect.id].opacity).toBe(1)

      // Returning to original page with unedited plan executes cleanly
      expect(editor.switchPage(pending.pageId)).toBe(true)
      const ok = await executeApprovedLocalPlan(editor, pending, unedited, 'en-US')
      expect(ok.ok).toBe(true)
      expect(editor.state.doc.nodes[rect.id].opacity).toBe(0.25)
    })
  })

  describe('layer-references.ts', () => {
    it('does not swallow preceding unclosed [ brackets while preserving escaped brackets', () => {
      const refs = parseLayerRefs('check [draft - see [Header](layer:n1)')
      expect(refs).toHaveLength(1)
      expect(refs[0]).toMatchObject({ label: 'Header', id: 'n1', raw: '[Header](layer:n1)' })

      const escaped = formatLayerRef('Hero [Main]', 'h1')
      expect(parseLayerRefs(`edit ${escaped}`)).toMatchObject([{ label: 'Hero [Main]', id: 'h1' }])
    })

    it('sanitizes formatted IDs, protects prototype lookups, and excludes protected library layers', () => {
      const formatted = formatLayerRef('Card', 'id with (spaces)')
      const parsed = parseLayerRefs(formatted)
      expect(parsed).toHaveLength(1)
      expect(parsed[0].label).toBe('Card')
      expect(parsed[0].id).toBe('idwithspaces')

      expect(localizedLayerKind('toString', 'zh-CN')).toBe('toString')
      expect(typeof localizedLayerKind('toString', 'zh-CN')).toBe('string')

      const doc = blank('Layer Ref Protection')
      const libPageId = 'ext-lib-page'
      const ds = emptySystem()
      ds.libraries = {
        lib1: { name: 'External Kit', version: 1, digest: 'abc', componentIds: [], nodeMap: {}, pageId: libPageId },
      }
      doc.designSystem = ds

      const normalRect = node('rectangle', 0, 0, 120, 60)
      normalRect.name = 'NormalCard'
      normalRect.fills = [paint('#3b82f6')]
      doc.nodes[normalRect.id] = normalRect
      doc.pages[0].children = [normalRect.id]

      const secretLibNode = node('rectangle', 0, 0, 120, 60)
      secretLibNode.name = 'SecretLibAsset'
      doc.nodes[secretLibNode.id] = secretLibNode
      doc.pages.push({ id: libPageId, name: 'External Kit', children: [secretLibNode.id], background: '#ffffff' })

      const block = buildLayerContextBlock(doc, [normalRect.id, secretLibNode.id], ['toString', secretLibNode.id], 'figma')
      expect(block).toContain('NormalCard')
      expect(block).not.toContain('SecretLibAsset')
      expect(block).not.toContain('toString')

      expect(listMentionableLayers(doc, libPageId, [], '', 'figma')).toEqual([])
    })
  })

  describe('region-query.ts', () => {
    it('terminates on cyclic parent chains in regionCandidates and skips dangling children in incremental update()', () => {
      // A node whose children list includes its own page ID passes worldMatrixFrom
      // (since pageId is not in doc.nodes) yet creates a page <-> node parent cycle.
      const cyclicDoc = blank('Cyclic Region')
      const pageId = cyclicDoc.pages[0].id
      const a = node('frame', 0, 0, 100, 100)
      a.children = [pageId]
      cyclicDoc.nodes[a.id] = a
      cyclicDoc.pages[0].children = [a.id]

      const res = regionCandidates(cyclicDoc, [{ x: 0, y: 0, width: 100, height: 100 }], 'nonexistent-ancestor')
      expect(res.nodes).toEqual([])

      // Incremental immutable update with a dangling child ID inside a moved parent must not crash
      const baseDoc = blank('Dangling Child Update')
      const parent = node('frame', 0, 0, 100, 100)
      const child = node('rectangle', 10, 10, 20, 20)
      parent.children = [child.id, 'dangling-missing-child']
      baseDoc.nodes[parent.id] = parent
      baseDoc.nodes[child.id] = child
      baseDoc.pages[0].children = [parent.id]

      const snap1 = captureImmutable(baseDoc)
      expect(snap1).toBeTruthy()
      const hit1 = regionCandidates(snap1 as DesignDocument, [{ x: 0, y: 0, width: 120, height: 120 }])
      expect(hit1.nodes.map(n => n.id)).toContain(parent.id)

      const movedParent = { ...parent, transform: [1, 0, 0, 1, 200, 0] as [number, number, number, number, number, number] }
      const nextDocRaw: DesignDocument = {
        ...baseDoc,
        nodes: { ...baseDoc.nodes, [parent.id]: movedParent },
      }
      const snap2 = captureImmutable(nextDocRaw)
      expect(snap2).toBeTruthy()
      rememberDocumentTransition(snap1 as DesignDocument, snap2 as DesignDocument, [parent.id])

      const hit2 = regionCandidates(snap2 as DesignDocument, [{ x: 190, y: 0, width: 120, height: 120 }])
      expect(hit2.nodes.map(n => n.id)).toEqual(expect.arrayContaining([parent.id, child.id]))
    })
  })
})
