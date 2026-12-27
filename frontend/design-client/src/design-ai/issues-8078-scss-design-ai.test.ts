// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createScssColorSession } from '../automation/scss-export'
import { AutomationError } from '../automation/types'
import { emptySystem } from '../design-system'
import { Editor } from '../engine'
import { interfacePreference } from '../interface-preference'
import { blank, node, paint, uid, type DesignDocument } from '../model'
import {
  clearAiCheckpoints,
  recordAiTurnCheckpoint,
  restoreAiCheckpoint,
} from './ai-checkpoints'
import {
  addAnnotation,
  addAnnotationsForSelection,
  annotationQueueActionLabel,
  annotationQueueCopy,
  annotationQueueLabel,
  annotationQueueSnapshot,
  annotationWorldPoint,
  resetAnnotationQueueForTests,
  sendAnnotationQueue,
  updateAnnotation,
} from './annotation-queue'
import {
  createCritiqueRatchet,
  parsePanelistTags,
  seedCritiqueFromLinter,
} from './critique-ratchet'
import type { DesignLintReport } from './design-linter'
import {
  commitExpandedImage,
  commitTracedImage,
  expandedSize,
  extractVisibleImagePixels,
  type ExpandAspect,
} from './image-operations'
import { AGENT_TARGET_EVENT } from './target-event'

const ONE_PIXEL_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

function makeEditor(doc: DesignDocument) {
  return new Editor(doc)
}

afterEach(() => {
  vi.restoreAllMocks()
  resetAnnotationQueueForTests()
  clearAiCheckpoints()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
})

describe('Issue #8078: SCSS export & local Design AI fixes', () => {
  it('guards cyclic parent chains in scss-export nestRules and handles stale variableModes without false mismatch', () => {
    const doc = blank('SCSS Export Fixes')
    doc.designSystem = emptySystem()
    doc.designSystem.collections.c1 = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    doc.designSystem.activeModes = { c1: 'Light' }
    doc.designSystem.variables.v1 = {
      name: 'Brand',
      collection: 'c1',
      kind: 'color',
      values: { Light: '#ff0000', Dark: '#0000ff' },
    }

    const a = node('frame', 0, 0, 100, 100)
    const b = node('frame', 0, 0, 50, 50)
    const c = node('rectangle', 0, 0, 20, 20)
    c.fills = [paint('#ff0000')]
    c.bindings = { 'fills.0.color': 'v1' }
    c.variableModes = { c1: 'DeletedMode' }
    doc.nodes[a.id] = a
    doc.nodes[b.id] = b
    doc.nodes[c.id] = c
    doc.pages[0].children.push(a.id, b.id, c.id)

    let mismatches = 0
    const session = createScssColorSession(
      doc,
      value => value.toLowerCase(),
      { colorMismatch: () => { mismatches += 1 }, numberMismatch: () => {} },
      value => String(value),
    )
    const token = session.color(c, 'fills.0.color', '#ff0000')
    expect(mismatches).toBe(0)
    expect(token).not.toBe('#ff0000')

    const validOut = session.render([{ nodeId: c.id, scss: `#c{color:${token}}` }], [{ node: c, parentId: null }])
    expect(validOut.scss).toContain('$Brand: #ff0000;')
    expect(validOut.scss).toContain('color:$Brand')

    // Cyclic parent chain A -> B -> C -> B must throw AutomationError, never RangeError stack overflow.
    expect(() =>
      session.render(
        [
          { nodeId: a.id, scss: '#a{width:100px}' },
          { nodeId: b.id, scss: '#b{width:50px}' },
          { nodeId: c.id, scss: '#c{width:20px}' },
        ],
        [
          { node: a, parentId: null },
          { node: b, parentId: a.id },
          { node: c, parentId: b.id },
          { node: b, parentId: c.id },
        ],
      ),
    ).toThrow(AutomationError)

    // Pure disconnected cycle B -> C -> B must also fail closed with AutomationError.
    expect(() =>
      session.render(
        [
          { nodeId: b.id, scss: '#b{width:50px}' },
          { nodeId: c.id, scss: '#c{width:20px}' },
        ],
        [
          { node: b, parentId: c.id },
          { node: c, parentId: b.id },
        ],
      ),
    ).toThrow(AutomationError)
  })

  it('protects external library pages during ai-checkpoints restore, reports storage quota failures, and localizes errors', () => {
    const doc = blank('Checkpoint Protection')
    doc.schemaVersion = 38
    const box = node('rectangle', 0, 0, 100, 50)
    doc.nodes[box.id] = box
    doc.pages[0].children.push(box.id)
    const editor = makeEditor(doc)

    // Snapshot taken BEFORE external library page existed.
    const earlierSnapshot = JSON.parse(JSON.stringify(editor.state.doc)) as DesignDocument
    const checkpoint = recordAiTurnCheckpoint({
      documentId: doc.id,
      sessionId: 's1',
      turnId: 't1',
      prompt: 'Before library import',
      before: new Map(),
      changes: [],
      snapshot: earlierSnapshot,
    })

    // Add a protected external library page and stay on normal page 0.
    const libPageId = uid()
    const libNode = node('frame', 0, 0, 80, 40)
    libNode.name = 'ExternalButton'
    const libImport = editor.change('Import external library page', draft => {
      draft.designSystem ??= emptySystem()
      draft.designSystem.libraries['ext-lib-1'] = {
        name: 'UI Kit',
        version: 1,
        digest: 'digest-ext-lib-1',
        pageId: libPageId,
        componentIds: [],
        nodeMap: {},
      }
      draft.pages.push({ id: libPageId, name: 'UI Kit', children: [libNode.id], background: '#ffffff' })
      draft.nodes[libNode.id] = libNode
    })
    expect(libImport.status).toBe('committed')
    expect(editor.state.page).toBe(doc.pages[0].id)

    interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
    const blocked = restoreAiCheckpoint(editor, checkpoint)
    expect(blocked.ok).toBe(false)
    expect(blocked.error).toMatch(/protected external library/i)
    // Protected library page and its node MUST remain intact.
    expect(editor.state.doc.pages.some(p => p.id === libPageId)).toBe(true)
    expect(editor.state.doc.nodes[libNode.id]).toBeDefined()

    // English errors for wrong document ID.
    const wrongDoc = restoreAiCheckpoint(editor, { ...checkpoint, documentId: 'other-doc' })
    expect(wrongDoc.ok).toBe(false)
    expect(wrongDoc.error).toMatch(/does not belong to the current document/i)

    // Unchanged protected library page STILL permits restoring edits on normal page.
    const withLibSnapshot = JSON.parse(JSON.stringify(editor.state.doc)) as DesignDocument
    const cpWithLib = recordAiTurnCheckpoint({
      documentId: doc.id,
      sessionId: 's1',
      turnId: 't2',
      prompt: 'With library intact',
      before: new Map(),
      changes: [],
      snapshot: withLibSnapshot,
    })
    editor.change('Edit box', draft => { draft.nodes[box.id].width = 250 })
    expect(restoreAiCheckpoint(editor, cpWithLib).ok).toBe(true)
    expect(editor.state.doc.nodes[box.id].width).toBe(100)
    expect(editor.state.doc.nodes[libNode.id]).toBeDefined()

    // QuotaExceededError must fail explicitly instead of returning an unpersisted ghost checkpoint.
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError')
    })
    expect(() =>
      recordAiTurnCheckpoint({
        documentId: doc.id,
        sessionId: 's1',
        turnId: 't3',
        prompt: 'Will fail quota',
        before: new Map(),
        changes: [],
      }),
    ).toThrow(/local storage/i)
  })

  it('handles regional en-US locale, blocks locked layers, rejects NaN positions, and validates cross-page protected targets in annotation-queue', () => {
    expect(annotationQueueCopy('en-US').title).toBe('AI annotation queue')
    expect(annotationQueueLabel('en-US')).toBe('AI canvas annotation queue')
    expect(annotationQueueActionLabel('en-US')).toBe('AI annotations…')

    const doc = blank('Annotation Queue Fixes')
    doc.schemaVersion = 38
    const page1Id = doc.pages[0].id
    const page2Id = uid()
    doc.pages.push({ id: page2Id, name: 'Page 2', children: [], background: '#ffffff' })

    const unlocked = node('rectangle', 10, 10, 80, 40)
    const locked = node('rectangle', 100, 10, 80, 40)
    locked.locked = true
    const page2Layer = node('rectangle', 20, 20, 60, 30)
    doc.nodes[unlocked.id] = unlocked
    doc.nodes[locked.id] = locked
    doc.nodes[page2Layer.id] = page2Layer
    doc.pages[0].children.push(unlocked.id, locked.id)
    doc.pages[1].children.push(page2Layer.id)

    const editor = makeEditor(doc)

    // Locked layer cannot be added directly or via selection.
    expect(addAnnotation(editor, locked.id, 'Locked note')).toBeNull()
    editor.select([locked.id, unlocked.id])
    const bulk = addAnnotationsForSelection(editor)
    expect(bulk).toEqual({ added: 1, skipped: 1 })
    resetAnnotationQueueForTests()

    // updateAnnotation rejects NaN/Infinity position without polluting world coordinates.
    const added = addAnnotation(editor, unlocked.id, 'Check position', { x: 12, y: 8 })
    expect(added).not.toBeNull()
    updateAnnotation(added!.id, { position: { x: Number.NaN, y: Number.POSITIVE_INFINITY } })
    const afterBadUpdate = annotationQueueSnapshot().items[0]
    expect(afterBadUpdate.position).toEqual({ x: 12, y: 8 })
    const worldPt = annotationWorldPoint(editor, afterBadUpdate)
    expect(worldPt).not.toBeNull()
    expect(Number.isFinite(worldPt!.x)).toBe(true)
    expect(Number.isFinite(worldPt!.y)).toBe(true)

    // Cross-page annotation whose page later becomes a protected external library page blocks sending.
    resetAnnotationQueueForTests()
    editor.switchPage(page2Id)
    expect(addAnnotation(editor, page2Layer.id, 'Update cross-page card')).not.toBeNull()
    editor.switchPage(page1Id)
    const protectCommit = editor.change('Protect page 2 as library', draft => {
      draft.designSystem ??= emptySystem()
      draft.designSystem.libraries['ext-lib-99'] = {
        name: 'Protected Lib',
        version: 1,
        digest: 'digest-ext-lib-99',
        pageId: page2Id,
        componentIds: [],
        nodeMap: {},
      }
    })
    expect(protectCommit.status).toBe('committed')

    const dispatched: unknown[] = []
    const onTarget = (event: Event) => dispatched.push((event as CustomEvent).detail)
    window.addEventListener(AGENT_TARGET_EVENT, onTarget)
    try {
      const sent = sendAnnotationQueue(editor, 'en-US')
      expect(sent.sent).toBe(false)
      expect(dispatched).toHaveLength(0)
      expect(annotationQueueSnapshot().items).toHaveLength(1)
    } finally {
      window.removeEventListener(AGENT_TARGET_EVENT, onTarget)
    }
  })

  it('rejects /100 scores, returns bestRound composite on ship_best, and degrades out-of-range linter scores cleanly', () => {
    const outOf100 = parsePanelistTags(`
      <PANELIST role="critic">score: 9.5 / 100\nLow contrast</PANELIST>
      <PANELIST role="brand">score: 8.5 / 10</PANELIST>
      <PANELIST role="accessibility">score: 8.5 / 10</PANELIST>
      <PANELIST role="copy">score: 8.5</PANELIST>
    `)
    expect(outOf100.complete).toBe(false)
    expect(outOf100.scores.critic).toBeUndefined()
    expect(outOf100.missingRoles).toContain('critic')

    // Regressing final round at maxRounds must expose best.composite at decision.composite.
    const ratchet = createCritiqueRatchet<string>({ threshold: 8.5, maxRounds: 2 })
    const round1 = ratchet.recordRound(
      parsePanelistTags(`
        <PANELIST role="critic">score: 7.8 / 10</PANELIST>
        <PANELIST role="brand">score: 7.8 / 10</PANELIST>
        <PANELIST role="accessibility">score: 7.8 / 10</PANELIST>
        <PANELIST role="copy">score: 7.8 / 10</PANELIST>
      `),
      'snap-1',
    )
    expect(round1.status).toBe('iterate')
    const round2 = ratchet.recordRound(
      parsePanelistTags(`
        <PANELIST role="critic">score: 5.2 / 10</PANELIST>
        <PANELIST role="brand">score: 5.2 / 10</PANELIST>
        <PANELIST role="accessibility">score: 5.2 / 10</PANELIST>
        <PANELIST role="copy">score: 5.2 / 10</PANELIST>
      `),
      'snap-2',
    )
    expect(round2.status).toBe('ship_best')
    expect(round2.bestRound?.composite).toBe(7.8)
    expect(round2.composite).toBe(7.8)

    // Out-of-range linter axis score degrades instead of throwing RangeError.
    const badReport = {
      scannedNodes: 1,
      findings: [],
      byAxis: { critic: 15, brand: 8, accessibility: 8, copy: 8 },
      composite: 10,
    } as unknown as DesignLintReport
    const seeded = seedCritiqueFromLinter(badReport)
    expect(seeded.complete).toBe(false)
    expect(seeded.missingRoles).toEqual(['critic'])
    const degradedRatchet = createCritiqueRatchet()
    const decision = degradedRatchet.recordRound(seeded)
    expect(decision.status).toBe('degraded')
    expect(decision.composite).toBeNull()
    expect(decision.missingRoles).toContain('critic')
  })

  it('unbinds width/height variables and fill styles on commitExpandedImage and validates aspect/transform/trace dimensions', () => {
    expect(() => expandedSize(100, 100, '1:0' as ExpandAspect)).toThrow(RangeError)
    expect(() => expandedSize(Number.NaN, 100, '16:9')).toThrow(RangeError)
    expect(() => expandedSize(0, 100, '16:9')).toThrow(RangeError)

    const pixels = { width: 2, height: 2, data: new Uint8ClampedArray(16).fill(255) }
    expect(() =>
      extractVisibleImagePixels(pixels, { fit: 'cover', transform: [0, 0, 0, 0, 0, 0] }, 100, 100),
    ).toThrow(/图片裁切变换无效/)

    const doc = blank('Image Ops Fixes')
    doc.schemaVersion = 38
    doc.designSystem = emptySystem()
    doc.designSystem.collections.sizes = { name: 'Sizes', modes: ['Default'], defaultMode: 'Default' }
    doc.designSystem.activeModes = { sizes: 'Default' }
    doc.designSystem.variables.wVar = {
      name: 'CardWidth',
      collection: 'sizes',
      kind: 'number',
      values: { Default: 100 },
    }
    const img = node('rectangle', 0, 0, 100, 200)
    const imgFill = paint('#ffffff', 'image')
    imgFill.image = ONE_PIXEL_PNG
    imgFill.fit = 'cover'
    doc.designSystem.styles.fillStyle1 = {
      name: 'PhotoFill',
      kind: 'paint',
      value: [structuredClone(imgFill)],
    }
    img.fills = [imgFill]
    img.bindings = { width: 'wVar' }
    img.styleRefs = { fills: 'fillStyle1' }
    doc.nodes[img.id] = img
    doc.pages[0].children.push(img.id)

    const editor = makeEditor(doc)
    // Zero-dimension VectorizeResult fails closed before mutating document.
    expect(() =>
      commitTracedImage(editor, editor.state.doc.nodes[img.id], {
        mode: 'mono',
        width: 0,
        height: 0,
        palette: [{ color: '#000000', count: 1, pathCount: 1 }],
        pathCount: 1,
        svg: '<svg/>',
        groups: [{ color: '#000000', count: 1, contours: [[{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }]] }],
      }),
    ).toThrow(/矢量化尺寸无效/)

    // Expanding image unbinds width/height variables so kernel variable resolution does not snap width back to 100.
    const expanded = commitExpandedImage(editor, editor.state.doc.nodes[img.id], '16:9')
    expect(expanded.width).toBeCloseTo(355.56, 2)
    const committedNode = editor.state.doc.nodes[img.id]
    expect(committedNode.width).toBeCloseTo(355.56, 2)
    expect(committedNode.bindings?.width).toBeUndefined()
    expect(committedNode.styleRefs?.fills).toBeUndefined()
    expect(committedNode.fills[0].fit).toBe('contain')
  })
})
