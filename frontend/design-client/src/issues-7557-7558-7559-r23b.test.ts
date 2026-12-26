import { afterEach, describe, expect, it, vi } from 'vitest'
import { Editor } from './engine'
import { blank, node, uid, validateDocument, type DesignDocument } from './model'
import { emptySystem } from './design-system'
import {
  applyPasteReplaceSemantics,
  captureClipboardSemantics,
  dropCrossPageClipboardTargets,
  dropUnavailableClipboardTargets,
  normalizedClipboardOverrideInteractions,
} from './clipboard-semantics'
import { safeRegex } from './safe-regex'
import {
  createLayerFindIndex,
  layerFindRegexStatus,
  layerFindResultsFromIndex,
  layerFindTextSpans,
} from './layer-find'
import {
  AnimationPlayback,
  clipHasMotion,
  createClipBakeSource,
  resolvePlaybackTrack,
  startOrchestratedPlayback,
} from './animation-orchestrator'
import { createClip, type AnimationClip } from './animation'

const editors: Editor[] = []
afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
})

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

// ===========================================================================
// #7557: Clipboard prototype semantics & paste-to-replace
// ===========================================================================
describe('#7557 clipboard prototype semantics (elseIf, linkParam, targetNodeId)', () => {
  function buildElseIfAndLinkParamDoc() {
    const doc = blank('r23b-7557-source')
    doc.schemaVersion = 39
    const src = node('frame', 10, 20, 120, 80)
    const dst = node('frame', 200, 20, 120, 80)
    doc.nodes = { [src.id]: src, [dst.id]: dst }
    doc.pages[0].children = [src.id, dst.id]
    const system = (doc.designSystem = emptySystem())
    system.collections.c1 = { name: 'Vars', modes: ['M1', 'M2'], defaultMode: 'M1' }
    system.activeModes.c1 = 'M1'
    system.variables.vCond = { name: 'Cond', collection: 'c1', kind: 'boolean', values: { M1: false, M2: true } }
    system.variables.vElseIfCond = { name: 'ElseIfCond', collection: 'c1', kind: 'boolean', values: { M1: true, M2: false } }
    system.variables.vElseIfTarget = { name: 'ElseIfTarget', collection: 'c1', kind: 'number', values: { M1: 1, M2: 2 } }
    system.variables.vLinkParam = { name: 'LinkParam', collection: 'c1', kind: 'string', values: { M1: 'https://example.com/a', M2: 'https://example.com/b' } }
    doc.prototype = {
      interactions: {
        [src.id]: [
          {
            trigger: 'click',
            actions: [
              {
                kind: 'if',
                expression: { kind: 'variable', id: 'vCond' },
                thenActions: [{ kind: 'navigate', target: dst.id }],
                elseIf: [
                  {
                    condition: { kind: 'variable', id: 'vElseIfCond' },
                    actions: [
                      { kind: 'set-variable', target: 'vElseIfTarget', value: 42 },
                      {
                        kind: 'open-link',
                        url: 'https://example.com/fallback',
                        linkParam: { kind: 'variable', id: 'vLinkParam' },
                      },
                    ],
                  },
                ],
                elseActions: [],
              },
            ],
          },
        ],
      },
    }
    validateDocument(doc)
    return { doc, src, dst }
  }

  it('collects and remaps elseIf[].condition and open-link.linkParam variables across documents via real Editor', () => {
    const { doc, src, dst } = buildElseIfAndLinkParamDoc()
    const semantics = captureClipboardSemantics(doc, [src, dst], [src.id, dst.id], { external: true })
    expect([...semantics.variables].sort()).toEqual(['vCond', 'vElseIfCond', 'vElseIfTarget', 'vLinkParam'])

    const sourceEditor = makeEditor(doc)
    sourceEditor.select([src.id, dst.id])
    const encoded = sourceEditor.exportClipboard()
    expect(encoded).toBeTruthy()
    const payload = JSON.parse(encoded!)
    expect(Object.keys(payload.document.designSystem.variables).sort()).toEqual([
      'vCond',
      'vElseIfCond',
      'vElseIfTarget',
      'vLinkParam',
    ])

    // Destination document has colliding variable IDs so every copied variable MUST be remapped.
    const target = blank('r23b-7557-target')
    target.schemaVersion = 39
    target.designSystem = emptySystem()
    target.designSystem.collections.c1 = { name: 'Existing', modes: ['M1'], defaultMode: 'M1' }
    target.designSystem.activeModes.c1 = 'M1'
    target.designSystem.variables.vCond = { name: 'OldCond', collection: 'c1', kind: 'boolean', values: { M1: true } }
    target.designSystem.variables.vElseIfCond = { name: 'OldElseIfCond', collection: 'c1', kind: 'boolean', values: { M1: false } }
    target.designSystem.variables.vElseIfTarget = { name: 'OldTarget', collection: 'c1', kind: 'number', values: { M1: 99 } }
    target.designSystem.variables.vLinkParam = { name: 'OldLink', collection: 'c1', kind: 'string', values: { M1: 'https://old.example' } }

    const destEditor = makeEditor(target)
    const before = destEditor.state.doc
    destEditor.importClipboard(encoded!)
    destEditor.paste(true)

    const [pastedSrc, pastedDst] = destEditor.state.selection
    const pastedDoc = destEditor.state.doc
    expect(() => validateDocument(pastedDoc)).not.toThrow()

    const ifAction = pastedDoc.prototype!.interactions[pastedSrc][0].actions[0]
    expect(ifAction.kind).toBe('if')
    expect(ifAction.thenActions![0].target).toBe(pastedDst)

    const exprVar = (ifAction.expression as { kind: 'variable'; id: string }).id
    const elseIfCondVar = (ifAction.elseIf![0].condition as { kind: 'variable'; id: string }).id
    const elseIfTargetVar = ifAction.elseIf![0].actions[0].target!
    const linkParamVar = (ifAction.elseIf![0].actions[1].linkParam as { kind: 'variable'; id: string }).id

    expect(exprVar).not.toBe('vCond')
    expect(elseIfCondVar).not.toBe('vElseIfCond')
    expect(elseIfTargetVar).not.toBe('vElseIfTarget')
    expect(linkParamVar).not.toBe('vLinkParam')

    expect(pastedDoc.designSystem!.variables[exprVar].name).toBe('Cond')
    expect(pastedDoc.designSystem!.variables[elseIfCondVar].name).toBe('ElseIfCond')
    expect(pastedDoc.designSystem!.variables[elseIfTargetVar].name).toBe('ElseIfTarget')
    expect(pastedDoc.designSystem!.variables[linkParamVar].values.M1).toBe('https://example.com/a')

    destEditor.undo()
    expect(destEditor.state.doc).toEqual(before)
  })

  it('prunes unavailable and cross-page targets inside elseIf without destroying valid branches or leaving dangling IDs', () => {
    const doc = blank('r23b-7557-prune')
    doc.schemaVersion = 39
    const page1 = doc.pages[0]
    const page2 = { id: uid(), name: 'Page 2', background: '#ffffff', children: [] as string[] }
    doc.pages.push(page2)

    const src = node('frame', 0, 0, 100, 100)
    const dstKeep = node('frame', 150, 0, 100, 100)
    const dstDrop = node('frame', 300, 0, 100, 100)
    const dstPage2 = node('frame', 0, 0, 100, 100)
    doc.nodes = { [src.id]: src, [dstKeep.id]: dstKeep, [dstDrop.id]: dstDrop, [dstPage2.id]: dstPage2 }
    page1.children = [src.id, dstKeep.id, dstDrop.id]
    page2.children = [dstPage2.id]
    doc.designSystem = emptySystem()
    doc.designSystem.collections.c1 = { name: 'C', modes: ['M1'], defaultMode: 'M1' }
    doc.designSystem.activeModes.c1 = 'M1'
    doc.designSystem.variables.v1 = { name: 'V1', collection: 'c1', kind: 'boolean', values: { M1: true } }
    doc.designSystem.variables.v2 = { name: 'V2', collection: 'c1', kind: 'boolean', values: { M1: true } }

    // Case 1: thenActions targets uncopied dstDrop, elseIf[0].actions targets copied dstKeep.
    // The if action MUST be preserved with its valid elseIf branch intact.
    doc.prototype = {
      interactions: {
        [src.id]: [
          {
            trigger: 'click',
            actions: [
              {
                kind: 'if',
                expression: { kind: 'variable', id: 'v1' },
                thenActions: [{ kind: 'navigate', target: dstDrop.id }],
                elseIf: [{ condition: { kind: 'variable', id: 'v2' }, actions: [{ kind: 'navigate', target: dstKeep.id }] }],
                elseActions: [],
              },
            ],
          },
        ],
      },
    }
    const sem1 = captureClipboardSemantics(doc, [src, dstKeep], [src.id, dstKeep.id], {
      external: true,
      rejectExternalTargets: false,
    })
    dropUnavailableClipboardTargets(sem1)
    const kept1 = sem1.prototype?.interactions[src.id]?.[0]?.actions
    expect(kept1).toHaveLength(1)
    expect(kept1![0].kind).toBe('if')
    expect(kept1![0].thenActions).toEqual([])
    expect(kept1![0].elseIf).toHaveLength(1)
    expect(kept1![0].elseIf![0].actions).toEqual([{ kind: 'navigate', target: dstKeep.id }])

    // Case 2: thenActions targets copied dstKeep, elseIf[0].actions targets uncopied dstDrop.
    // The dangling elseIf branch MUST be pruned (and its exclusive condition variable dropped).
    doc.prototype = {
      interactions: {
        [src.id]: [
          {
            trigger: 'click',
            actions: [
              {
                kind: 'if',
                expression: { kind: 'variable', id: 'v1' },
                thenActions: [{ kind: 'navigate', target: dstKeep.id }],
                elseIf: [{ condition: { kind: 'variable', id: 'v2' }, actions: [{ kind: 'navigate', target: dstDrop.id }] }],
                elseActions: [],
              },
            ],
          },
        ],
      },
    }
    const sem2 = captureClipboardSemantics(doc, [src, dstKeep], [src.id, dstKeep.id], {
      external: true,
      rejectExternalTargets: false,
    })
    dropUnavailableClipboardTargets(sem2)
    const kept2 = sem2.prototype?.interactions[src.id]?.[0]?.actions
    expect(kept2).toHaveLength(1)
    expect(kept2![0].thenActions).toEqual([{ kind: 'navigate', target: dstKeep.id }])
    expect(kept2![0].elseIf).toBeUndefined()
    expect(sem2.variables.has('v1')).toBe(true)
    expect(sem2.variables.has('v2')).toBe(false)

    // Case 3: all branches (thenActions, elseIf, elseActions) point to dstDrop -> entire if action removed.
    doc.prototype = {
      interactions: {
        [src.id]: [
          {
            trigger: 'click',
            actions: [
              {
                kind: 'if',
                expression: { kind: 'variable', id: 'v1' },
                thenActions: [{ kind: 'navigate', target: dstDrop.id }],
                elseIf: [{ condition: { kind: 'variable', id: 'v2' }, actions: [{ kind: 'navigate', target: dstDrop.id }] }],
                elseActions: [{ kind: 'navigate', target: dstDrop.id }],
              },
            ],
          },
        ],
      },
    }
    const sem3 = captureClipboardSemantics(doc, [src], [src.id], {
      external: true,
      rejectExternalTargets: false,
    })
    dropUnavailableClipboardTargets(sem3)
    expect(sem3.prototype).toBeUndefined()

    // Case 4: cross-page paste keeps page2 target in elseIf and strips page1 uncopied target.
    doc.prototype = {
      interactions: {
        [src.id]: [
          {
            trigger: 'click',
            actions: [
              {
                kind: 'if',
                expression: { kind: 'variable', id: 'v1' },
                thenActions: [{ kind: 'navigate', target: dstDrop.id }],
                elseIf: [{ condition: { kind: 'variable', id: 'v2' }, actions: [{ kind: 'navigate', target: dstPage2.id }] }],
                elseActions: [],
              },
            ],
          },
        ],
      },
    }
    const sem4 = captureClipboardSemantics(doc, [src], [src.id], {
      external: false,
      rejectExternalTargets: false,
    })
    dropCrossPageClipboardTargets(sem4, doc, page2.id)
    const kept4 = sem4.prototype?.interactions[src.id]?.[0]?.actions
    expect(kept4).toHaveLength(1)
    expect(kept4![0].thenActions).toEqual([])
    expect(kept4![0].elseIf![0].actions).toEqual([{ kind: 'navigate', target: dstPage2.id }])
  })

  it('remaps set-variable targetNodeId (including nested elseIf) on Paste-to-Replace while keeping slice non-mask negative control', () => {
    const doc = blank('r23b-7557-replace')
    doc.schemaVersion = 39
    const trigger = node('frame', 0, 0, 100, 50)
    const oldBox = node('rectangle', 140, 0, 100, 100)
    oldBox.mask = true
    const newSlice = node('slice', 140, 0, 100, 100)
    doc.nodes = { [trigger.id]: trigger, [oldBox.id]: oldBox, [newSlice.id]: newSlice }
    doc.pages[0].children = [trigger.id, oldBox.id, newSlice.id]
    doc.designSystem = emptySystem()
    doc.designSystem.collections.c1 = { name: 'Theme', modes: ['M1', 'M2'], defaultMode: 'M1' }
    doc.designSystem.activeModes.c1 = 'M1'
    doc.designSystem.variables.flag = { name: 'Flag', collection: 'c1', kind: 'boolean', values: { M1: true, M2: false } }
    doc.prototype = {
      interactions: {
        [trigger.id]: [
          {
            trigger: 'click',
            actions: [
              { kind: 'set-variable', targetVariableSetId: 'c1', targetNodeId: oldBox.id, targetVariableModeId: 'M2' },
              {
                kind: 'if',
                expression: { kind: 'variable', id: 'flag' },
                thenActions: [],
                elseIf: [
                  {
                    condition: { kind: 'variable', id: 'flag' },
                    actions: [{ kind: 'set-variable', targetVariableSetId: 'c1', targetNodeId: oldBox.id, targetVariableModeId: 'M1' }],
                  },
                ],
                elseActions: [],
              },
            ],
          },
        ],
      },
    }
    validateDocument(doc)

    // Cut without replacement is blocked when an external set-variable.targetNodeId points at oldBox.
    expect(() =>
      captureClipboardSemantics(doc, [oldBox], [oldBox.id], { cut: true, external: false }),
    ).toThrow('选区外的原型交互')

    // Cut with replacement map succeeds for set-variable.targetNodeId.
    expect(() =>
      captureClipboardSemantics(doc, [oldBox], [oldBox.id], {
        cut: true,
        external: false,
        replaceRootTargets: new Map([[oldBox.id, newSlice]]),
      }),
    ).not.toThrow()

    applyPasteReplaceSemantics(doc, oldBox.id, newSlice.id)
    const actions = doc.prototype.interactions[trigger.id][0].actions
    expect(actions[0].targetNodeId).toBe(newSlice.id)
    expect(actions[1].elseIf![0].actions[0].targetNodeId).toBe(newSlice.id)
    // Negative control: slice MUST NOT inherit mask = true.
    expect(Boolean(newSlice.mask)).toBe(false)
  })

  it('validates action.elseIf structure and nested actions in normalizedClipboardOverrideInteractions', () => {
    const valid = [
      {
        trigger: 'click',
        actions: [
          {
            kind: 'if',
            expression: { kind: 'literal', value: true },
            thenActions: [],
            elseIf: [{ condition: { kind: 'variable', id: 'v1' }, actions: [{ kind: 'back' }] }],
            elseActions: [],
          },
        ],
      },
    ]
    expect(normalizedClipboardOverrideInteractions(valid)).toEqual(valid)

    const invalidCases: unknown[] = [
      [{ trigger: 'click', actions: [{ kind: 'if', elseIf: 'not-an-array' }] }],
      [{ trigger: 'click', actions: [{ kind: 'if', elseIf: [null] }] }],
      [{ trigger: 'click', actions: [{ kind: 'if', elseIf: [{ actions: [] }] }] }],
      [{ trigger: 'click', actions: [{ kind: 'if', elseIf: [{ condition: { kind: 123 }, actions: [] }] }] }],
      [{ trigger: 'click', actions: [{ kind: 'if', elseIf: [{ condition: { kind: 'literal', value: true }, actions: 'bad' }] }] }],
      [{ trigger: 'click', actions: [{ kind: 'if', elseIf: [{ condition: { kind: 'literal', value: true }, actions: [{ kind: 42 }] }] }] }],
    ]
    for (const candidate of invalidCases) {
      expect(normalizedClipboardOverrideInteractions(candidate)).toBeUndefined()
    }
  })
})

// ===========================================================================
// #7558: Safe regex ReDoS gate & layer find
// ===========================================================================
describe('#7558 safeRegex zero-width assertions & case-insensitive folding', () => {
  it('never clears lastRepeating on \\B, \\b, ^, $ zero-width assertions', () => {
    const bypasses = [
      'a+\\Ba+',
      '\\w+\\B\\w+\\B\\w+\\B\\w+X',
      'a+^a+',
      'a+$a+',
      'a+\\ba+',
      'a+(?:^|$)a+',
    ]
    for (const pattern of bypasses) {
      expect(safeRegex(pattern), pattern).toBe(false)
      expect(safeRegex(pattern, { ignoreCase: true }), `${pattern} /i`).toBe(false)
      expect(layerFindRegexStatus(pattern, true, false, true), `${pattern} matchCase=true`).toBe('unsafe')
      expect(layerFindRegexStatus(pattern, false, false, true), `${pattern} matchCase=false`).toBe('unsafe')
    }

    // Linear-time controls stay accepted.
    const safeControls = [
      '^([a-z]+)(\\d+)$',
      '^Layer\\s+\\d+$',
      '(\\w+)\\b(\\s+)',
      'a+\\b\\d+',
      '^a+|^a+',
      '(card|btn)?',
      'Icon\\.(small|large)',
    ]
    for (const pattern of safeControls) {
      expect(safeRegex(pattern), pattern).toBe(true)
      expect(layerFindRegexStatus(pattern, true, false, true), pattern).toBe('ok')
    }
  })

  it('folds ASCII and Unicode /iu case equivalents when ignoreCase is true', () => {
    expect(safeRegex('a+A+a+A+X')).toBe(true)
    expect(safeRegex('a+A+a+A+X', { ignoreCase: true })).toBe(false)
    expect(safeRegex('([A-Z]+)([a-z]+)')).toBe(true)
    expect(safeRegex('([A-Z]+)([a-z]+)', { ignoreCase: true })).toBe(false)
    // Unicode /iu case folding: ſ (U+017F) <-> s/S and K (U+212A) <-> k/K
    expect(safeRegex('s+\\u017f+', { ignoreCase: true })).toBe(false)
    expect(safeRegex('k+\\u212a+', { ignoreCase: true })).toBe(false)
    expect(safeRegex('[a-z]+[A-Z]+', { ignoreCase: true })).toBe(false)
    // Disjoint negated class under /i stays allowed, overlapping negated class is rejected.
    expect(safeRegex('[^a]+A+', { ignoreCase: true })).toBe(true)
    expect(safeRegex('[^a-m]+[N-Z]+', { ignoreCase: true })).toBe(false)

    // Layer find passes `{ ignoreCase: !matchCase }` into safeRegex.
    expect(layerFindRegexStatus('a+A+a+A+X', false, false, true)).toBe('unsafe')
    expect(layerFindRegexStatus('a+A+a+A+X', true, false, true)).toBe('ok')
    expect(layerFindRegexStatus('([A-Z]+)([a-z]+)', false, false, true)).toBe('unsafe')
    expect(layerFindRegexStatus('([A-Z]+)([a-z]+)', true, false, true)).toBe('ok')
  })

  it('blocks ReDoS patterns before execution in layerFindResultsFromIndex and layerFindTextSpans', () => {
    const doc = blank('r23b-7558-redos')
    const txt = node('text', 0, 0, 200, 40)
    txt.name = 'a'.repeat(56)
    txt.text = 'a'.repeat(56)
    doc.nodes = { [txt.id]: txt }
    doc.pages[0].children = [txt.id]
    const index = createLayerFindIndex(doc)

    const start = performance.now()
    expect(
      layerFindResultsFromIndex(index, {
        query: '\\w+\\B\\w+\\B\\w+\\B\\w+X',
        scope: 'page',
        pageId: doc.pages[0].id,
        matchCase: true,
        wholeWords: false,
        types: new Set(),
        useRegex: true,
      }),
    ).toEqual([])
    expect(
      layerFindResultsFromIndex(index, {
        query: 'a+A+a+A+X',
        scope: 'page',
        pageId: doc.pages[0].id,
        matchCase: false,
        wholeWords: false,
        types: new Set(),
        useRegex: true,
      }),
    ).toEqual([])
    expect(layerFindTextSpans('a'.repeat(56), 'a+A+a+A+X', false, false, true)).toEqual([])
    expect(performance.now() - start).toBeLessThan(100)
  })
})

// ===========================================================================
// #7559: Animation orchestrator & playback state machine
// ===========================================================================
describe('#7559 animation orchestrator pure-motion clips, loop/alternate progress, and NaN fail-closed guards', () => {
  function pureMotionDoc() {
    const doc = blank('r23b-7559-motion')
    const txt = node('text', 10, 10, 120, 30)
    txt.text = 'Hello'
    const rect = node('rectangle', 10, 60, 100, 60)
    doc.nodes = { [txt.id]: txt, [rect.id]: rect }
    doc.pages[0].children = [txt.id, rect.id]
    return { doc, pageId: doc.pages[0].id, txt, rect }
  }

  it('activates JIT playback for pure textAnimation, pathTrim, and audio clips with tracks: []', () => {
    const { doc, pageId, txt, rect } = pureMotionDoc()
    const textClip: AnimationClip = {
      id: 'clip-text-motion',
      name: 'Text reveal',
      pageId,
      durationMs: 1000,
      delayMs: 0,
      repeat: 'once',
      tracks: [],
      motion: {
        textAnimations: [
          {
            nodeId: txt.id,
            effects: [
              {
                property: 'opacity',
                unit: 'character',
                amount: 0,
                durationMs: 600,
                staggerMs: 25,
                reverse: false,
                exit: false,
                easing: { kind: 'linear' },
              },
            ],
          },
        ],
      },
    }
    const trimClip: AnimationClip = {
      id: 'clip-trim-motion',
      name: 'Trim path',
      pageId,
      durationMs: 800,
      delayMs: 0,
      repeat: 'once',
      tracks: [],
      motion: {
        pathTrims: [
          {
            nodeId: rect.id,
            end: [
              { timeMs: 0, value: 0, easing: { kind: 'linear' } },
              { timeMs: 800, value: 1, easing: { kind: 'linear' } },
            ],
          },
        ],
      },
    }
    const emptyClip: AnimationClip = {
      id: 'clip-empty',
      name: 'Empty',
      pageId,
      durationMs: 500,
      delayMs: 0,
      repeat: 'once',
      tracks: [],
    }
    const danglingMotionClip: AnimationClip = {
      ...textClip,
      id: 'clip-dangling-motion',
      motion: {
        textAnimations: [{ ...textClip.motion!.textAnimations![0], nodeId: 'missing-node' }],
      },
    }
    doc.animations = [textClip, trimClip, emptyClip, danglingMotionClip]

    expect(clipHasMotion(textClip)).toBe(true)
    const source = createClipBakeSource(() => true)
    expect(resolvePlaybackTrack(doc, { clipId: textClip.id, pageId }, { bakeSource: source })).toEqual({
      implementation: 'jit',
      outcome: 'activated',
    })
    const started = startOrchestratedPlayback(doc, { clipId: textClip.id, pageId }, { bakeSource: source })
    expect(started.gate).toEqual({ implementation: 'jit', outcome: 'activated' })
    expect(started.bake?.nodeIds).toEqual([txt.id])
    expect(started.bake?.tracks).toEqual([])

    expect(resolvePlaybackTrack(doc, { clipId: trimClip.id, pageId }, { bakeSource: source })).toEqual({
      implementation: 'jit',
      outcome: 'activated',
    })
    expect(source.bake(doc, trimClip.id, pageId)?.nodeIds).toEqual([rect.id])

    // Negative controls: truly empty clip -> missing_source; dangling motion node -> materialization_failed.
    expect(resolvePlaybackTrack(doc, { clipId: emptyClip.id, pageId }, { bakeSource: source })).toMatchObject({
      implementation: 'legacy',
      fallbackReason: 'missing_source',
    })
    expect(resolvePlaybackTrack(doc, { clipId: danglingMotionClip.id, pageId }, { bakeSource: source })).toMatchObject({
      implementation: 'legacy',
      fallbackReason: 'materialization_failed',
    })
  })

  it('wraps loop progress modulo durationMs and ping-pongs alternate progress across cycles', () => {
    const loop = new AnimationPlayback({ durationMs: 1000, repeat: 'loop' })
    loop.start(0)
    expect(loop.tick(500)).toMatchObject({ state: 'PLAYING', timeMs: 500, progress: 0.5 })
    expect(loop.tick(1000)).toMatchObject({ state: 'PLAYING', timeMs: 1000, progress: 0 })
    expect(loop.tick(1500)).toMatchObject({ state: 'PLAYING', timeMs: 1500, progress: 0.5 })
    expect(loop.tick(2250)).toMatchObject({ state: 'PLAYING', timeMs: 2250, progress: 0.25 })
    expect(loop.tick(5000)).toMatchObject({ state: 'PLAYING', timeMs: 5000, progress: 0, ended: null })

    const alt = new AnimationPlayback({ durationMs: 1000, repeat: 'alternate', easingGet: t => t * t })
    alt.start(0)
    expect(alt.tick(500)).toMatchObject({ state: 'PLAYING', timeMs: 500, progress: 0.5 })
    expect(alt.easedTransitionProgress()).toBeCloseTo(0.25, 10)
    expect(alt.tick(1000)).toMatchObject({ state: 'PLAYING', timeMs: 1000, progress: 1 })
    expect(alt.tick(1250)).toMatchObject({ state: 'PLAYING', timeMs: 1250, progress: 0.75 })
    expect(alt.tick(1500)).toMatchObject({ state: 'PLAYING', timeMs: 1500, progress: 0.5 })
    expect(alt.tick(1750)).toMatchObject({ state: 'PLAYING', timeMs: 1750, progress: 0.25 })
    expect(alt.easedTransitionProgress()).toBeCloseTo(0.0625, 10)
    expect(alt.tick(2000)).toMatchObject({ state: 'PLAYING', timeMs: 2000, progress: 0 })
    expect(alt.tick(2250)).toMatchObject({ state: 'PLAYING', timeMs: 2250, progress: 0.25 })

    // Delay shifts both loop and alternate windows cleanly.
    const delayedLoop = new AnimationPlayback({ durationMs: 1000, delayMs: 200, repeat: 'loop' })
    delayedLoop.start(0)
    expect(delayedLoop.tick(100).progress).toBe(0)
    expect(delayedLoop.tick(1700).progress).toBeCloseTo(0.5, 10)
  })

  it('rejects non-finite seek/tick/start/advance inputs without corrupting elapsedMs or coalescing', () => {
    const onSample = vi.fn()
    const p = new AnimationPlayback({
      durationMs: 1000,
      dirtyNodeIds: ['n1'],
      onSample,
    })
    expect(p.start(Number.NaN)).toBe(false)
    expect(p.state).toBe('IDLE')

    expect(p.start(0)).toBe(true)
    expect(p.tick(400)).toMatchObject({ state: 'PLAYING', timeMs: 400, progress: 0.4, emitted: true })
    expect(onSample).toHaveBeenCalledTimes(1)
    expect(p.dirtyTracker.framesMarked).toBe(1)

    // Repeated seek(NaN), tick(NaN), advance(NaN), and Infinity must fail closed without emitting or corrupting state.
    for (const bad of [Number.NaN, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const seekRes = p.seek(bad)
      expect(seekRes).toMatchObject({ state: 'PLAYING', timeMs: 400, progress: 0.4, emitted: false })
      const tickRes = p.tick(bad)
      expect(tickRes).toMatchObject({ state: 'PLAYING', timeMs: 400, progress: 0.4, emitted: false })
      const advRes = p.advance(bad)
      expect(advRes).toMatchObject({ state: 'PLAYING', timeMs: 400, progress: 0.4, emitted: false })
    }
    expect(onSample).toHaveBeenCalledTimes(1)
    expect(p.dirtyTracker.framesMarked).toBe(1)
    expect(p.timeMs).toBe(400)
    expect(p.progress).toBe(0.4)

    // Constructor & startOrchestratedPlayback sanitize non-finite durationMs and negative delayMs.
    const { doc, pageId, rect } = pureMotionDoc()
    const badClip = createClip(doc, pageId, [rect.id])
    badClip.id = 'bad-clip'
    badClip.name = 'Bad clip'
    badClip.durationMs = Number.NaN
    badClip.delayMs = -50
    doc.animations = [badClip]
    const samples: Array<{ timeMs: number; progress: number }> = []
    const started = startOrchestratedPlayback(
      doc,
      { clipId: badClip.id, pageId },
      {
        bakeSource: createClipBakeSource(() => true),
        onSample: ev => samples.push({ timeMs: ev.timeMs, progress: ev.progress }),
      },
    )
    expect(started.gate).toMatchObject({ implementation: 'legacy', fallbackReason: 'materialization_failed' })
    expect(started.playback).toBeInstanceOf(AnimationPlayback)
    started.playback!.start(0)
    const tick = started.playback!.tick(0)
    expect(Number.isFinite(tick.timeMs)).toBe(true)
    expect(Number.isFinite(tick.progress)).toBe(true)
    expect(samples.every(s => Number.isFinite(s.timeMs) && Number.isFinite(s.progress))).toBe(true)
  })
})
