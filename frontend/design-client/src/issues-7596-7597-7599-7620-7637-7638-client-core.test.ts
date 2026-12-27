import { afterEach, describe, expect, test } from 'vitest'
import { insertInstance, stampKeys } from './components'
import { emptySystem } from './design-system'
import { readDevMeasures, writeDevMeasures } from './dev-measures'
import {
  applyDocumentPatch,
  documentPatch,
  documentPosePatch,
  documentTransition,
  equalValue,
  peekChangedNodes,
  shareDocument,
  type DocumentPatch,
} from './document-patch'
import { Editor } from './engine'
import {
  canDeleteContents,
  canRemoveAllAutoLayout,
  deleteContainerContentsInDoc,
  deleteSelectionContents,
  figmaObjectCommandReason,
  removeAllAutoLayoutForSelection,
  restoreMainComponentInDoc,
  suggestAutoLayoutForSelection,
} from './figma-object-commands'
import { importFigTextExtras, importFigTextLists, importFigTextRuns } from './import-fig-text'
import { interfacePreference } from './interface-preference'
import {
  blank,
  defaultLayout,
  defaultSizing,
  defaultTextStyle,
  node,
  paint,
  stroke,
  uid,
  validateDocument,
  type DesignDocument,
  type DesignNode,
  type Matrix,
  type Network,
} from './model'
import { copyProperties, pasteProperties, pasteSelectiveProperties, readProperties } from './property-clipboard'
import { evaluateShader } from './shader-eval'
import { makeShaderDefinition } from './shader-model'
import { readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'
import {
  commitSketchEdgeInsert,
  deleteSketchInteriorAnchor,
  joinSelectionPaths,
} from './sketch-path-commands'
import { readSliceIncludedLayerIds, setSliceIncludedLayerIds, setSliceLayerMode } from './slice-export-layers'
import { vectorVertexKey } from './vector-vertex-key'

const editors: Editor[] = []

function trackEditor(doc: DesignDocument): Editor {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
})

function closedQuadNetwork(size = 100): Network {
  return {
    vertices: [
      { id: 'v0', x: 0, y: 0 },
      { id: 'v1', x: size, y: 0 },
      { id: 'v2', x: size, y: size },
      { id: 'v3', x: 0, y: size },
    ],
    edges: [
      { id: 'e0', from: 'v0', to: 'v1' },
      { id: 'e1', from: 'v1', to: 'v2' },
      { id: 'e2', from: 'v2', to: 'v3' },
      { id: 'e3', from: 'v3', to: 'v0' },
    ],
    fillRule: 'evenodd',
  }
}

function openSegmentNetwork(x0: number, y0: number, x1: number, y1: number): Network {
  return {
    vertices: [
      { id: 'a', x: x0, y: y0 },
      { id: 'b', x: x1, y: y1 },
    ],
    edges: [{ id: 'e0', from: 'a', to: 'b' }],
    fillRule: 'evenodd',
  }
}

/* ========================================================================== */
/* Issue #7596: WGSL CPU reference evaluator (shader-eval.ts)                 */
/* ========================================================================== */

describe('#7596 shader-eval.ts WGSL syntax, bindings, control flow, swizzles, and round', () => {
  test('accepts standard unparenthesized WGSL if / else if / else syntax', () => {
    const shader = makeShaderDefinition({
      id: 'unparen-if-7596',
      name: 'Unparen If',
      source: `@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
        if uv.x > 0.5 {
          return vec4<f32>(1.0, 0.0, 0.0, 1.0);
        } else if uv.y > 0.5 {
          return vec4<f32>(0.0, 1.0, 0.0, 1.0);
        } else {
          return vec4<f32>(0.0, 0.0, 1.0, 1.0);
        }
      }`,
    })
    expect(evaluateShader(shader, [0.75, 0.25], [16, 16])).toEqual([1, 0, 0, 1])
    expect(evaluateShader(shader, [0.25, 0.75], [16, 16])).toEqual([0, 1, 0, 1])
    expect(evaluateShader(shader, [0.25, 0.25], [16, 16])).toEqual([0, 0, 1, 1])

    const compoundParens = makeShaderDefinition({
      id: 'compound-if-7596',
      name: 'Compound If',
      source: `@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
        if (uv.x > 0.2) && (uv.y > 0.2) {
          return vec4<f32>(0.5, 0.5, 0.5, 1.0);
        } else return vec4<f32>(0.0, 0.0, 0.0, 1.0);
      }`,
    })
    expect(evaluateShader(compoundParens, [0.5, 0.5], [16, 16])).toEqual([0.5, 0.5, 0.5, 1])
    expect(evaluateShader(compoundParens, [0.1, 0.5], [16, 16])).toEqual([0, 0, 0, 1])
  })

  test('rejects assigning to immutable let/const/params and undeclared variables without leaking', () => {
    const mutateLet = makeShaderDefinition({
      id: 'mutate-let-7596',
      name: 'Mutate Let',
      source: `@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
        let imm = 0.2;
        imm = 0.8;
        return vec4<f32>(imm, 0.0, 0.0, 1.0);
      }`,
    })
    expect(() => evaluateShader(mutateLet, [0.5, 0.5], [16, 16])).toThrow(/immutable/)

    const mutateConstSwizzle = makeShaderDefinition({
      id: 'mutate-const-swizzle-7596',
      name: 'Mutate Const Swizzle',
      source: `@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
        const c = vec4<f32>(0.1, 0.2, 0.3, 1.0);
        c.x = 0.9;
        return c;
      }`,
    })
    expect(() => evaluateShader(mutateConstSwizzle, [0.5, 0.5], [16, 16])).toThrow(/immutable/)

    const mutateParam = makeShaderDefinition({
      id: 'mutate-param-7596',
      name: 'Mutate Param',
      source: `@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
        uv.x = 0.5;
        return vec4<f32>(uv.x, 0.0, 0.0, 1.0);
      }`,
    })
    expect(() => evaluateShader(mutateParam, [0.25, 0.25], [16, 16])).toThrow(/immutable/)

    const undeclaredGhost = makeShaderDefinition({
      id: 'undeclared-ghost-7596',
      name: 'Undeclared Ghost',
      source: `@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
        if (true) { ghost += 0.5; }
        return vec4<f32>(ghost, 0.0, 0.0, 1.0);
      }`,
    })
    expect(() => evaluateShader(undeclaredGhost, [0.5, 0.5], [16, 16])).toThrow(/undeclared/)

    // Valid mutable var in outer scope remains writable from inner blocks and respects shadowing.
    const validVar = makeShaderDefinition({
      id: 'valid-var-7596',
      name: 'Valid Var',
      source: `@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
        var acc = 0.2;
        if true {
          acc += 0.3;
          var inner = 0.9;
          inner = 0.1;
        }
        return vec4<f32>(acc, 0.0, 0.0, 1.0);
      }`,
    })
    expect(evaluateShader(validVar, [0.5, 0.5], [16, 16])[0]).toBeCloseTo(0.5)
  })

  test('stops control flow on bare return inside if blocks and validates helper argument count', () => {
    const bareReturnInMain = makeShaderDefinition({
      id: 'bare-return-main-7596',
      name: 'Bare Return Main',
      source: `@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
        var hit = 0.0;
        if (true) { return; }
        hit = 0.75;
        return vec4<f32>(hit, 0.5, 0.0, 1.0);
      }`,
    })
    expect(() => evaluateShader(bareReturnInMain, [0.5, 0.5], [16, 16])).toThrow(/vec4<f32>/)

    const bareReturnInHelper = makeShaderDefinition({
      id: 'bare-return-helper-7596',
      name: 'Bare Return Helper',
      source: `fn helper(x: f32) -> f32 {
        if x > 0.0 { return; }
        return 0.5;
      }
      @fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
        return vec4<f32>(helper(1.0), 0.0, 0.0, 1.0);
      }`,
    })
    expect(() => evaluateShader(bareReturnInHelper, [0.5, 0.5], [16, 16])).toThrow(/did not return a value/)

    const extraArgs = makeShaderDefinition({
      id: 'extra-args-7596',
      name: 'Extra Args',
      source: `fn helper(x: f32) -> f32 {
        return x * 0.5;
      }
      @fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
        return vec4<f32>(helper(0.5, 1.0), 0.0, 0.0, 1.0);
      }`,
    })
    expect(() => evaluateShader(extraArgs, [0.5, 0.5], [16, 16])).toThrow(/expected 1 argument/)
  })

  test('validates vector comparison/builtin arity, swizzle rules, and WGSL round-half-to-even', () => {
    for (const badBody of [
      'let b = vec2<f32>(1.0, 2.0) == vec3<f32>(1.0, 2.0, 3.0); return vec4<f32>(0.0, 0.0, 0.0, 1.0);',
      'let r = reflect(vec2<f32>(1.0, 0.0), vec3<f32>(0.0, 1.0, 0.0)); return vec4<f32>(0.0, 0.0, 0.0, 1.0);',
      'let s = smoothstep(vec2<f32>(0.0, 0.0), vec3<f32>(1.0, 1.0, 1.0), uv); return vec4<f32>(0.0, 0.0, 0.0, 1.0);',
      'let m = mix(vec2<f32>(0.0, 0.0), vec3<f32>(1.0, 1.0, 1.0), 0.5); return vec4<f32>(0.0, 0.0, 0.0, 1.0);',
      'let f = fma(vec2<f32>(1.0, 1.0), vec3<f32>(1.0, 1.0, 1.0), 0.5); return vec4<f32>(0.0, 0.0, 0.0, 1.0);',
      'let longSwiz = uv.xxxxxxxx; return vec4<f32>(longSwiz[0], 0.0, 0.0, 1.0);',
      'let mixedSwiz = uv.xr; return vec4<f32>(mixedSwiz.x, mixedSwiz.y, 0.0, 1.0);',
      'var c = vec4<f32>(0.0); c.xr = vec2<f32>(1.0, 1.0); return c;',
    ]) {
      const bad = makeShaderDefinition({
        id: `bad-7596-${badBody.length}`,
        name: 'Bad',
        source: `@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> { ${badBody} }`,
      })
      expect(() => evaluateShader(bad, [0.4, 0.6], [16, 16]), badBody).toThrow()
    }

    const roundEven = makeShaderDefinition({
      id: 'round-even-7596',
      name: 'Round Even',
      source: `@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
        let a = round(2.5) / 10.0;
        let b = round(3.5) / 10.0;
        let c = (round(-2.5) + 4.0) / 10.0;
        let d = (round(-3.5) + 4.0) / 10.0;
        return vec4<f32>(a, b, c, d);
      }`,
    })
    const [r, g, b, a] = evaluateShader(roundEven, [0.5, 0.5], [16, 16])
    expect(r).toBeCloseTo(0.2)
    expect(g).toBeCloseTo(0.4)
    expect(b).toBeCloseTo(0.2)
    expect(a).toBeCloseTo(0.0)
  })
})

/* ========================================================================== */
/* Issue #7597: FIG rich-text importer (import-fig-text.ts)                   */
/* ========================================================================== */

describe('#7597 import-fig-text.ts bounds validation, emoji style IDs, list font remapping, and fallback wght', () => {
  test('sanitizes out-of-range fontSize and fill opacity/color so output passes validateDocument', () => {
    const doc = blank('FIG Text Bounds')
    doc.schemaVersion = 4
    const n1 = node('text', 0, 0, 100, 30)
    n1.text = 'Hello'
    n1.fontSize = 16
    n1.textStyle = defaultTextStyle()
    const w1 = new Set<string>()
    importFigTextRuns(n1, {
      textData: {
        characterStyleIDs: [1, 1, 1, 1, 1],
        styleOverrideTable: [{ styleID: 1, fontSize: 0 }],
      },
    }, w1)
    expect(n1.textRuns?.[0].fontSize).toBeUndefined()
    expect(w1.size).toBeGreaterThan(0)

    const n2 = node('text', 0, 40, 100, 30)
    n2.text = 'World'
    n2.fontSize = 16
    n2.textStyle = defaultTextStyle()
    const w2 = new Set<string>()
    importFigTextRuns(n2, {
      textData: {
        characterStyleIDs: [1, 1, 1, 1, 1],
        styleOverrideTable: [{
          styleID: 1,
          fillPaints: [{ type: 'SOLID', color: { r: 1, g: 0, b: 0, a: 1 }, opacity: 1.5 }],
        }],
      },
    }, w2)
    expect(n2.textRuns?.[0].color).toBe('color(srgb 1 0 0 / 1)')
    expect(w2.size).toBeGreaterThan(0)

    const n3 = node('text', 0, 80, 100, 30)
    n3.text = 'NaNs!'
    n3.fontSize = 16
    n3.textStyle = defaultTextStyle()
    const w3 = new Set<string>()
    importFigTextRuns(n3, {
      textData: {
        characterStyleIDs: [1, 1, 1, 1, 1],
        styleOverrideTable: [{
          styleID: 1,
          fontSize: 5000,
          fillPaints: [{ type: 'SOLID', color: { r: 1, g: 0, b: 0, a: 1 }, opacity: Number.NaN }],
        }],
      },
    }, w3)
    expect(n3.textRuns?.[0].fontSize).toBeUndefined()
    expect(n3.textRuns?.[0].color).toBeUndefined()
    expect(w3.size).toBeGreaterThan(0)

    doc.nodes[n1.id] = n1
    doc.nodes[n2.id] = n2
    doc.nodes[n3.id] = n3
    doc.pages[0].children = [n1.id, n2.id, n3.id]
    expect(() => validateDocument(doc)).not.toThrow()
  })

  test('expands code-point characterStyleIDs with trailing 0 sentinel past surrogate pairs', () => {
    const n = node('text', 0, 0, 100, 30)
    n.text = '😀a'
    n.fontSize = 16
    n.textStyle = defaultTextStyle()
    const warnings = new Set<string>()
    importFigTextRuns(n, {
      textData: {
        characterStyleIDs: [1, 2, 0],
        styleOverrideTable: [
          { styleID: 1, fontSize: 20 },
          { styleID: 2, fontSize: 28 },
        ],
      },
    }, warnings)
    expect(n.textRuns).toEqual([
      { start: 0, end: 2, fontSize: 20 },
      { start: 2, end: 3, fontSize: 28 },
    ])
  })

  test('remaps font/digest maps when importFigTextLists splits runs and warns on indented PLAIN lines', () => {
    const n = node('text', 0, 0, 120, 60)
    n.text = 'Plain\nItem'
    n.fontSize = 16
    n.textStyle = defaultTextStyle()
    const digest = Uint8Array.from({ length: 20 }, (_, i) => i + 1)
    const digestHex = [...digest].map(b => b.toString(16).padStart(2, '0')).join('')
    const record = {
      derivedTextData: {
        fontMetaData: [{ key: { family: 'Inter', style: 'Bold' }, fontDigest: digest }],
      },
      textData: {
        characterStyleIDs: Array.from({ length: n.text.length }, () => 1),
        styleOverrideTable: [{ styleID: 1, fontName: { family: 'Inter', style: 'Bold' }, fontSize: 18 }],
        lines: [
          { lineType: 'PLAIN', indentationLevel: 2 },
          { lineType: 'UNORDERED_LIST', indentationLevel: 0 },
        ],
      },
    }
    const runWarnings = new Set<string>()
    const fonts = importFigTextRuns(n, record, runWarnings)
    expect(Object.keys(fonts.runs)).toEqual(['0'])
    const listWarnings = new Set<string>()
    importFigTextLists(n, record, listWarnings)
    expect(n.textRuns).toHaveLength(2)
    expect(fonts.runs).toEqual({ 0: 'Inter Bold', 1: 'Inter Bold' })
    expect(fonts.runDigests).toEqual({ 0: digestHex, 1: digestHex })
    expect([...listWarnings].some(msg => msg.includes('PLAIN') && msg.includes('indentationLevel=2'))).toBe(true)

    // Plain-only document with indented line also warns instead of silently dropping.
    const plainOnly = node('text', 0, 0, 120, 40)
    plainOnly.text = 'Indented plain'
    plainOnly.textStyle = defaultTextStyle()
    const plainWarnings = new Set<string>()
    importFigTextLists(plainOnly, {
      textData: { lines: [{ lineType: 'PLAIN', indentationLevel: 1 }] },
    }, plainWarnings)
    expect([...plainWarnings].some(msg => msg.includes('PLAIN') && msg.includes('indentationLevel=1'))).toBe(true)
  })

  test('applies fallback axisName="wght" when axisTag is 0 and warns when value is out of range', () => {
    const n = node('text', 0, 0, 100, 30)
    n.text = 'Weight'
    n.textStyle = defaultTextStyle()
    const warnings = new Set<string>()
    importFigTextExtras(n, {
      fontVariations: [{ axisTag: 0, axisName: 'wght', value: 750 }],
    }, warnings)
    expect(n.textStyle.weight).toBe(750)
    expect(warnings.size).toBe(0)

    const bad = node('text', 0, 0, 100, 30)
    bad.text = 'BadWeight'
    bad.textStyle = defaultTextStyle()
    const badWarnings = new Set<string>()
    importFigTextExtras(bad, {
      fontVariations: [{ axisTag: 0, axisName: 'wght', value: 2500 }],
    }, badWarnings)
    expect(bad.textStyle.weight).toBe(400)
    expect(badWarnings.size).toBe(1)
  })
})

/* ========================================================================== */
/* Issue #7599: Document diff & patch engine (document-patch.ts)              */
/* ========================================================================== */

describe('#7599 document-patch.ts prototype safety, id guard, hasOwn diffing, pose validation, and Object.is', () => {
  test('applyDocumentPatch blocks __proto__ pollution, doc.id hijacking, and caller fields.nodes mutation', () => {
    const doc = blank('Patch Safety')
    const baseRect = node('rectangle', 0, 0, 50, 50)
    doc.nodes[baseRect.id] = baseRect
    doc.pages[0].children = [baseRect.id]

    const protoPayload = { ...node('rectangle', 0, 0, 333, 444), id: '__proto__' }
    const patchNodes = Object.create(null) as DocumentPatch['nodes']
    patchNodes['__proto__'] = protoPayload
    const patched = applyDocumentPatch(doc, { nodes: patchNodes, fields: {} })
    expect(Object.getPrototypeOf(patched.nodes)).toBe(Object.prototype)
    expect((patched.nodes as unknown as { width?: number }).width).toBeUndefined()
    expect(Object.hasOwn(patched.nodes, '__proto__')).toBe(true)

    expect(() =>
      applyDocumentPatch(doc, { nodes: {}, fields: { id: 'hijacked-doc-id' } }),
    ).toThrow(/文件标识/)
    expect(() =>
      applyDocumentPatch(doc, { nodes: {}, fields: { id: null } }),
    ).toThrow(/文件标识/)
    expect(() =>
      applyDocumentPatch(doc, { nodes: {}, fields: { nodes: null } }),
    ).toThrow(/节点表/)

    const extra = node('rectangle', 10, 10, 20, 20)
    const callerReplacement: Record<string, DesignNode> = { [baseRect.id]: baseRect }
    const replaced = applyDocumentPatch(doc, {
      nodes: { [extra.id]: extra },
      fields: { nodes: callerReplacement },
    })
    expect(Object.hasOwn(callerReplacement, extra.id)).toBe(false)
    expect(replaced.nodes[extra.id]).toEqual(extra)
  })

  test('documentPatch, peekChangedNodes, and shareDocument detect deletion of Object.prototype-named nodes', () => {
    const before = blank('Proto Name')
    const toStringNode = { ...node('rectangle', 0, 0, 20, 20), id: 'toString' }
    before.nodes = { toString: toStringNode }
    const after: DesignDocument = { ...before, nodes: {} }

    const patch = documentPatch(before, after)
    expect(Object.hasOwn(patch.nodes, 'toString')).toBe(true)
    expect(patch.nodes['toString']).toBeNull()

    const peek = peekChangedNodes(before, after)
    expect(Object.hasOwn(peek, 'toString')).toBe(true)
    expect(peek['toString']).toBeNull()

    const shared = shareDocument(before, after)
    expect(Object.hasOwn(shared.nodes, 'toString')).toBe(false)
  })

  test('documentPosePatch rejects NaN, Infinity, singular, and malformed transforms', () => {
    const before = blank('Pose Check')
    const rect = node('rectangle', 0, 0, 40, 40)
    before.nodes[rect.id] = rect
    before.pages[0].children = [rect.id]

    for (const badTransform of [
      [Number.NaN, 0, 0, 1, 0, 0],
      [Number.POSITIVE_INFINITY, 0, 0, 1, 0, 0],
      [0, 0, 0, 0, 0, 0],
      [1, 0, 0, 1, 0],
    ]) {
      const badAfter: DesignDocument = {
        ...before,
        nodes: { [rect.id]: { ...rect, transform: badTransform as unknown as Matrix } },
      }
      expect(documentPosePatch(before, badAfter)).toBeUndefined()
      expect(documentTransition(badAfter)).toBeUndefined()
    }
  })

  test('equalValue uses Object.is semantics consistently for -0 and NaN', () => {
    expect(equalValue({ t: [-0] }, { t: [0] })).toBe(false)
    expect(equalValue({ t: [0] }, { t: [0] })).toBe(true)
    expect(equalValue({ t: [Number.NaN] }, { t: [Number.NaN] })).toBe(true)
    expect(equalValue(-0, 0)).toBe(false)
    expect(equalValue(Number.NaN, Number.NaN)).toBe(true)
  })
})

/* ========================================================================== */
/* Issue #7620: Sketch path commands (sketch-path-commands.ts)                */
/* ========================================================================== */

describe('#7620 sketch-path-commands.ts instanceOrigin guards, cleanup pipeline, 4->2 sketchOpenPath, and join cleanup', () => {
  test('blocks deleteSketchInteriorAnchor, commitSketchEdgeInsert, and updatePointNetwork on instanceOrigin vectors', () => {
    const doc = blank('Instance Path Guard')
    const comp = node('frame', 0, 0, 120, 120)
    comp.component = { variants: {}, properties: {} }
    comp.componentKey = '$root'
    const vec = node('vector', 10, 10, 100, 100)
    vec.network = closedQuadNetwork(100)
    vec.componentKey = 'vec-key'
    comp.children = [vec.id]
    doc.nodes[comp.id] = comp
    doc.nodes[vec.id] = vec
    doc.pages[0].children = [comp.id]
    stampKeys(doc, comp.id)
    const instId = insertInstance(doc, comp.id, doc.pages[0].id, { x: 200, y: 0 })

    const editor = trackEditor(doc)
    const instChild = Object.values(editor.state.doc.nodes).find(
      candidate => candidate.instanceOrigin?.owner === instId && candidate.kind === 'vector',
    )!
    expect(instChild).toBeDefined()
    const origVertCount = instChild.network!.vertices.length

    editor.set({
      tool: 'vector',
      selection: [instChild.id],
      editingVertex: instChild.network!.vertices[0].id,
      editingVertices: [instChild.network!.vertices[0].id],
    })
    expect(deleteSketchInteriorAnchor(editor)).toBe(false)
    expect(editor.state.doc.nodes[instChild.id].network!.vertices.length).toBe(origVertCount)

    const insertedNet: Network = {
      ...structuredClone(instChild.network!),
      vertices: [...instChild.network!.vertices, { id: 'v-new', x: 50, y: 0 }],
    }
    expect(commitSketchEdgeInsert(editor, instChild.id, insertedNet, 'v-new')).toBe(false)
    expect(editor.state.doc.nodes[instChild.id].network!.vertices.length).toBe(origVertCount)
    expect(editor.updatePointNetwork(instChild.id, insertedNet, ['v-new'], 'Direct')).toBe(false)
    expect(editor.state.doc.nodes[instChild.id].network!.vertices.length).toBe(origVertCount)
  })

  test('multi-layer deleteSketchInteriorAnchors cleans pattern sources, dev measures, and slice includedLayerIds', () => {
    const doc = blank('Multi-Layer Delete Cleanup')
    doc.schemaVersion = 38
    const survivor = node('vector', 0, 0, 100, 100)
    survivor.network = closedQuadNetwork(100)
    const victimWithPattern = node('vector', 120, 0, 80, 20)
    victimWithPattern.network = openSegmentNetwork(0, 0, 80, 0)
    const victimWithRefs = node('vector', 220, 0, 80, 20)
    victimWithRefs.network = openSegmentNetwork(0, 0, 80, 0)
    const consumer = node('rectangle', 0, 150, 80, 80)
    consumer.fills = [{ ...paint('#3366ff', 'pattern'), sourceNodeId: victimWithPattern.id }]
    const slice = node('slice', 0, 0, 300, 250)
    doc.nodes[survivor.id] = survivor
    doc.nodes[victimWithPattern.id] = victimWithPattern
    doc.nodes[victimWithRefs.id] = victimWithRefs
    doc.nodes[consumer.id] = consumer
    doc.nodes[slice.id] = slice
    doc.pages[0].children = [survivor.id, victimWithPattern.id, victimWithRefs.id, consumer.id, slice.id]
    setSliceLayerMode(doc, slice, 2)
    setSliceIncludedLayerIds(doc, slice, [survivor.id, victimWithRefs.id])
    writeDevMeasures(doc, [
      { id: 'dm-valid', pageId: doc.pages[0].id, from: { x: 0, y: 0 }, to: { x: 20, y: 0 } },
      { id: 'dm-stale', pageId: victimWithRefs.id, from: { x: 0, y: 0 }, to: { x: 20, y: 0 } },
    ])

    const editor = trackEditor(doc)
    const keys = [
      vectorVertexKey(survivor.id, 'v0'),
      vectorVertexKey(victimWithPattern.id, 'a'),
      vectorVertexKey(victimWithPattern.id, 'b'),
      vectorVertexKey(victimWithRefs.id, 'a'),
      vectorVertexKey(victimWithRefs.id, 'b'),
    ]
    editor.set({
      tool: 'vector',
      selection: [survivor.id, victimWithPattern.id, victimWithRefs.id],
      editingVertex: keys[0],
      editingVertices: keys,
    })

    expect(deleteSketchInteriorAnchor(editor)).toBe(true)
    const after = editor.state.doc
    expect(after.nodes[victimWithPattern.id]).toBeUndefined()
    expect(after.nodes[victimWithRefs.id]).toBeUndefined()
    expect(after.nodes[survivor.id].network?.vertices).toHaveLength(3)
    expect(after.nodes[consumer.id].fills[0].kind).toBe('solid')
    expect(after.nodes[consumer.id].fills[0].sourceNodeId).toBeUndefined()
    expect(readSliceIncludedLayerIds(after, after.nodes[slice.id])).toEqual([survivor.id])
    expect(readDevMeasures(after).map(m => m.id)).toEqual(['dm-valid'])
    expect(() => validateDocument(after)).not.toThrow()
  })

  test('joinSelectionPaths cleans absorbed layer refs from slice includedLayerIds and prunes stale devMeasures', () => {
    const doc = blank('Join Cleanup')
    doc.schemaVersion = 38
    const v1 = node('vector', 0, 0, 50, 10)
    v1.fills = []
    v1.strokes = [stroke('#111111', 2)]
    v1.network = openSegmentNetwork(0, 0, 50, 0)
    const v2 = node('vector', 50, 0, 50, 10)
    v2.fills = []
    v2.strokes = [stroke('#111111', 2)]
    v2.network = openSegmentNetwork(0, 0, 50, 0)
    const slice = node('slice', 0, 0, 200, 200)
    doc.nodes[v1.id] = v1
    doc.nodes[v2.id] = v2
    doc.nodes[slice.id] = slice
    doc.pages[0].children = [v1.id, v2.id, slice.id]
    setSliceLayerMode(doc, slice, 2)
    setSliceIncludedLayerIds(doc, slice, [v1.id, v2.id])
    writeDevMeasures(doc, [
      { id: 'dm-keep', pageId: doc.pages[0].id, from: { x: 0, y: 0 }, to: { x: 10, y: 0 } },
      { id: 'dm-orphan', pageId: v2.id, from: { x: 0, y: 0 }, to: { x: 10, y: 0 } },
    ])

    const editor = trackEditor(doc)
    editor.select([v1.id, v2.id])
    expect(joinSelectionPaths(editor)).toBe(true)
    const after = editor.state.doc
    expect(after.nodes[v2.id]).toBeUndefined()
    expect(readSliceIncludedLayerIds(after, after.nodes[slice.id])).toEqual([v1.id])
    expect(readDevMeasures(after).map(m => m.id)).toEqual(['dm-keep'])
  })

  test('4->2 multi-vertex deletion sets sketchOpenPath="true" and locked single-layer returns false', () => {
    const doc = blank('4to2 OpenPath & Locked')
    const quad = node('vector', 0, 0, 100, 100)
    quad.network = closedQuadNetwork(100)
    const lockedQuad = node('vector', 140, 0, 100, 100)
    lockedQuad.network = closedQuadNetwork(100)
    lockedQuad.locked = true
    doc.nodes[quad.id] = quad
    doc.nodes[lockedQuad.id] = lockedQuad
    doc.pages[0].children = [quad.id, lockedQuad.id]

    const editor = trackEditor(doc)
    editor.set({
      tool: 'vector',
      selection: [quad.id],
      editingVertex: 'v0',
      editingVertices: ['v0', 'v1'],
    })
    expect(deleteSketchInteriorAnchor(editor)).toBe(true)
    const updated = editor.state.doc.nodes[quad.id]
    expect(updated.network?.vertices).toHaveLength(2)
    expect(updated.network?.edges).toHaveLength(1)
    expect(readSketchNodeBinding(editor.state.doc, updated, 'sketchOpenPath')).toBe('true')

    editor.set({
      tool: 'vector',
      selection: [lockedQuad.id],
      editingVertex: 'v0',
      editingVertices: ['v0'],
    })
    expect(deleteSketchInteriorAnchor(editor)).toBe(false)
    expect(editor.state.doc.nodes[lockedQuad.id].network?.vertices).toHaveLength(4)
  })
})

/* ========================================================================== */
/* Issue #7637: Property clipboard & selective paste (property-clipboard.ts)  */
/* ========================================================================== */

describe('#7637 property-clipboard.ts schema promotion, page variableModes, layout guards, instanceOrigin overrides, and size stretch clear', () => {
  test('promotes schemaVersion for ImageAdjust, tile, pattern, markers, and variableModes on old target docs', () => {
    const src = blank('Rich Source')
    src.schemaVersion = 39
    const sys = (src.designSystem = emptySystem())
    sys.collections.c1 = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    const n = node('rectangle', 0, 0, 100, 100)
    const imgPaint = paint('#ffffff', 'image')
    imgPaint.image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
    imgPaint.adjust = { exposure: 0.3, contrast: 0.1, color: 0, temperature: 0, tint: 0, highlights: 0, shadows: 0 }
    imgPaint.tile = { mode: 'grid', size: [32, 32], offset: [0, 0], scale: 1, rotation: 0, spacing: [0, 0] }
    n.fills = [imgPaint]
    n.strokes = [{ ...stroke('#000000', 2), startMarker: 'arrow' }]
    n.variableModes = { c1: 'Dark' }
    src.nodes[n.id] = n
    src.pages[0].children = [n.id]

    const packet = readProperties(copyProperties(src, n.id))
    const dst = blank('Legacy Schema 2 Target')
    expect(dst.schemaVersion).toBe(2)
    const dstRect = node('rectangle', 0, 0, 80, 80)
    dst.nodes[dstRect.id] = dstRect
    dst.pages[0].children = [dstRect.id]

    pasteProperties(dst, [dstRect.id], packet)
    expect(dst.schemaVersion).toBeGreaterThanOrEqual(14)
    expect(() => validateDocument(dst)).not.toThrow()
  })

  test('copyProperties inherits page.variableModes when node itself has no local variableModes', () => {
    const src = blank('Page Modes')
    src.schemaVersion = 6
    const sys = (src.designSystem = emptySystem())
    sys.collections.c1 = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    sys.variables.v1 = {
      name: 'Brand',
      collection: 'c1',
      kind: 'color',
      values: { Light: '#ffffff', Dark: '#111111' },
    }
    src.pages[0].variableModes = { c1: 'Dark' }
    const rect = node('rectangle', 0, 0, 60, 60)
    rect.bindings = { 'fills.0.color': 'v1' }
    src.nodes[rect.id] = rect
    src.pages[0].children = [rect.id]

    const packet = readProperties(copyProperties(src, rect.id))
    expect(packet.node.variableModes).toEqual({ c1: 'Dark' })
  })

  test('layout paste preserves locked child sizing and refuses overwriting componentSet/instanceOrigin constraints', () => {
    const src = blank('Layout Sources')
    const noneFrame = node('frame', 0, 0, 200, 100)
    noneFrame.layout = { ...defaultLayout(), mode: 'none' }
    const plainWithConstraints = node('rectangle', 0, 0, 50, 50)
    plainWithConstraints.constraints = { horizontal: 'center', vertical: 'center' }
    plainWithConstraints.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }
    src.nodes[noneFrame.id] = noneFrame
    src.nodes[plainWithConstraints.id] = plainWithConstraints
    src.pages[0].children = [noneFrame.id, plainWithConstraints.id]

    const nonePacket = readProperties(copyProperties(src, noneFrame.id))
    const constraintOnlyPacket = readProperties(copyProperties(src, plainWithConstraints.id))

    const dst = blank('Layout Targets')
    const autoFrame = node('frame', 0, 0, 200, 100)
    autoFrame.layout = { ...defaultLayout(), mode: 'horizontal', gap: 8 }
    const lockedChild = node('rectangle', 0, 0, 40, 40)
    lockedChild.locked = true
    lockedChild.sizing = { ...defaultSizing(), width: 'fill', height: 'fixed' }
    const unlockedChild = node('rectangle', 0, 0, 40, 40)
    unlockedChild.sizing = { ...defaultSizing(), width: 'fill', height: 'fixed' }
    autoFrame.children = [lockedChild.id, unlockedChild.id]

    const setNode = node('frame', 240, 0, 200, 120)
    setNode.componentSet = true
    setNode.constraints = { horizontal: 'start', vertical: 'start' }
    const variant = node('frame', 10, 10, 80, 40)
    variant.component = { variants: { Size: 'M' }, properties: {} }
    variant.componentKey = '$root'
    const variantChild = node('rectangle', 5, 5, 30, 30)
    variantChild.componentKey = 'child-key'
    variantChild.constraints = { horizontal: 'start', vertical: 'start' }
    variant.children = [variantChild.id]
    setNode.children = [variant.id]

    dst.nodes[autoFrame.id] = autoFrame
    dst.nodes[lockedChild.id] = lockedChild
    dst.nodes[unlockedChild.id] = unlockedChild
    dst.nodes[setNode.id] = setNode
    dst.nodes[variant.id] = variant
    dst.nodes[variantChild.id] = variantChild
    dst.pages[0].children = [autoFrame.id, setNode.id]
    stampKeys(dst, variant.id)
    const instId = insertInstance(dst, variant.id, dst.pages[0].id, { x: 480, y: 0 })

    const editor = trackEditor(dst)
    const live = structuredClone(editor.state.doc)
    const instChild = Object.values(live.nodes).find(candidate => candidate.instanceOrigin?.owner === instId)!
    expect(instChild).toBeDefined()

    pasteSelectiveProperties(live, [autoFrame.id], nonePacket, 'layout')
    expect(live.nodes[lockedChild.id].sizing?.width).toBe('fill')
    expect(live.nodes[unlockedChild.id].sizing?.width).toBe('fixed')

    expect(() =>
      pasteSelectiveProperties(live, [setNode.id, instChild.id], constraintOnlyPacket, 'layout'),
    ).toThrow(/不支持粘贴此布局配置/)
    expect(live.nodes[setNode.id].constraints?.horizontal).toBe('start')
    expect(live.nodes[instChild.id].constraints?.horizontal).toBe('start')
  })

  test('pasteProperties on instanceOrigin child records owner.instance.overrides', () => {
    const doc = blank('Instance Override Paste')
    const comp = node('frame', 0, 0, 100, 60)
    comp.component = { variants: {}, properties: {} }
    comp.componentKey = '$root'
    const child = node('rectangle', 10, 10, 40, 40)
    child.fills = [paint('#333333')]
    child.componentKey = 'swatch'
    comp.children = [child.id]
    const styled = node('rectangle', 260, 0, 40, 40)
    styled.fills = [paint('#00ffaa')]
    doc.nodes[comp.id] = comp
    doc.nodes[child.id] = child
    doc.nodes[styled.id] = styled
    doc.pages[0].children = [comp.id, styled.id]
    stampKeys(doc, comp.id)
    const instId = insertInstance(doc, comp.id, doc.pages[0].id, { x: 140, y: 0 })

    const editor = trackEditor(doc)
    const liveDoc = structuredClone(editor.state.doc)
    const instChild = Object.values(liveDoc.nodes).find(candidate => candidate.instanceOrigin?.owner === instId)!
    const packet = readProperties(copyProperties(liveDoc, styled.id))

    pasteProperties(liveDoc, [instChild.id], packet)
    expect(liveDoc.nodes[instChild.id].fills[0].color).toBe('#00ffaa')
    const overrides = liveDoc.nodes[instId].instance?.overrides ?? {}
    expect(Object.keys(overrides).length).toBeGreaterThan(0)
    expect((overrides[instChild.instanceOrigin!.key]?.fills as { color: string }[])?.[0]?.color).toBe('#00ffaa')
    expect(() => validateDocument(liveDoc)).not.toThrow()
  })

  test('pasteSelectiveProperties("size") clears alignSelf="stretch" in auto-layout parents', () => {
    const doc = blank('Size Stretch Clear')
    const donor = node('rectangle', 0, 0, 120, 44)
    const autoParent = node('frame', 200, 0, 300, 120)
    autoParent.layout = { ...defaultLayout(), mode: 'horizontal', gap: 8 }
    const child = node('rectangle', 0, 0, 60, 120)
    child.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed', alignSelf: 'stretch' }
    autoParent.children = [child.id]
    doc.nodes[donor.id] = donor
    doc.nodes[autoParent.id] = autoParent
    doc.nodes[child.id] = child
    doc.pages[0].children = [donor.id, autoParent.id]

    const packet = readProperties(copyProperties(doc, donor.id))
    pasteSelectiveProperties(doc, [child.id], packet, 'size')
    expect(doc.nodes[child.id].width).toBe(120)
    expect(doc.nodes[child.id].height).toBe(44)
    expect(doc.nodes[child.id].sizing?.alignSelf).not.toBe('stretch')
    expect(() => validateDocument(doc)).not.toThrow()
  })
})

/* ========================================================================== */
/* Issue #7638: Figma Object menu commands (figma-object-commands.ts)         */
/* ========================================================================== */

describe('#7638 figma-object-commands.ts deleteContents cleanup/guards, locked topSelection, readOnly reason, recreate & hidden set cleanup', () => {
  test('deleteContainerContentsInDoc prunes devMeasures & sketchTextPathSource, and blocks deleting referenced main components', () => {
    const doc = blank('Delete Contents Refs')
    const box = node('frame', 0, 0, 200, 150)
    const pathChild = node('vector', 10, 10, 80, 20)
    pathChild.network = openSegmentNetwork(0, 0, 80, 0)
    box.children = [pathChild.id]
    const textOnPath = node('text', 240, 0, 120, 30)
    textOnPath.text = 'Curved'
    textOnPath.textStyle = defaultTextStyle()
    doc.nodes[box.id] = box
    doc.nodes[pathChild.id] = pathChild
    doc.nodes[textOnPath.id] = textOnPath
    doc.pages[0].children = [box.id, textOnPath.id]
    setSketchNodeBinding(doc, textOnPath, 'sketchTextPathSource', pathChild.id)
    writeDevMeasures(doc, [
      { id: 'dm-live', pageId: doc.pages[0].id, from: { x: 0, y: 0 }, to: { x: 10, y: 0 } },
      { id: 'dm-stale', pageId: pathChild.id, from: { x: 0, y: 0 }, to: { x: 10, y: 0 } },
    ])

    const draft = structuredClone(doc)
    const removed = deleteContainerContentsInDoc(doc, draft, [box.id])
    expect(removed.has(pathChild.id)).toBe(true)
    expect(readSketchNodeBinding(draft, draft.nodes[textOnPath.id], 'sketchTextPathSource')).toBeUndefined()
    expect(readDevMeasures(draft).map(m => m.id)).toEqual(['dm-live'])

    // External surviving instance referencing a main component inside the container blocks Delete Contents.
    const docComp = blank('Referenced Main Guard')
    const holder = node('frame', 0, 0, 200, 200)
    const comp = node('frame', 10, 10, 80, 40)
    comp.component = { variants: {}, properties: {} }
    comp.componentKey = '$root'
    holder.children = [comp.id]
    docComp.nodes[holder.id] = holder
    docComp.nodes[comp.id] = comp
    docComp.pages[0].children = [holder.id]
    stampKeys(docComp, comp.id)
    const extInst = insertInstance(docComp, comp.id, docComp.pages[0].id, { x: 260, y: 0 })

    expect(canDeleteContents(docComp, [holder.id])).toMatchObject({ ok: false, reason: 'referenced-main-component' })
    const edComp = trackEditor(docComp)
    edComp.select([holder.id])
    expect(figmaObjectCommandReason('delete-contents', edComp, 'en')).toMatch(/main component/i)
    expect(deleteSelectionContents(edComp)).toBe(false)
    expect(edComp.state.doc.nodes[comp.id]).toBeDefined()
  })

  test('reports locked reason for locked selections and fails closed on mixed [unlocked, locked] multi-selection', () => {
    const doc = blank('Locked TopSelection')
    const unlockedAuto = node('frame', 0, 0, 160, 80)
    unlockedAuto.layout = { ...defaultLayout(), mode: 'horizontal', gap: 8 }
    const uChild = node('rectangle', 0, 0, 40, 40)
    unlockedAuto.children = [uChild.id]

    const lockedAuto = node('frame', 200, 0, 160, 80)
    lockedAuto.locked = true
    lockedAuto.layout = { ...defaultLayout(), mode: 'horizontal', gap: 8 }
    const lChild = node('rectangle', 0, 0, 40, 40)
    lockedAuto.children = [lChild.id]

    doc.nodes[unlockedAuto.id] = unlockedAuto
    doc.nodes[uChild.id] = uChild
    doc.nodes[lockedAuto.id] = lockedAuto
    doc.nodes[lChild.id] = lChild
    doc.pages[0].children = [unlockedAuto.id, lockedAuto.id]

    const editor = trackEditor(doc)
    editor.select([lockedAuto.id])
    expect(figmaObjectCommandReason('remove-all-auto-layout', editor, 'en')).toMatch(/locked/i)
    expect(figmaObjectCommandReason('delete-contents', editor, 'en')).toMatch(/locked/i)
    expect(figmaObjectCommandReason('suggest-auto-layout', editor, 'en')).toMatch(/locked/i)
    expect(suggestAutoLayoutForSelection(editor)).toBe(false)

    // Mixed selection [unlockedAuto, lockedAuto] must fail closed and leave unlockedAuto intact.
    editor.select([unlockedAuto.id, lockedAuto.id])
    expect(canRemoveAllAutoLayout(editor.state.doc, [unlockedAuto.id, lockedAuto.id])).toMatchObject({ ok: false, reason: 'locked' })
    expect(figmaObjectCommandReason('remove-all-auto-layout', editor, 'en')).toMatch(/locked/i)
    expect(removeAllAutoLayoutForSelection(editor)).toBe(false)
    expect(editor.state.doc.nodes[unlockedAuto.id].layout?.mode).toBe('horizontal')

    expect(deleteSelectionContents(editor)).toBe(false)
    expect(editor.state.doc.nodes[unlockedAuto.id].children).toEqual([uChild.id])
  })

  test('figmaObjectCommandReason reports read-only when editor mutation restriction is active', () => {
    const doc = blank('ReadOnly Reason')
    const frame = node('frame', 0, 0, 160, 80)
    frame.layout = { ...defaultLayout(), mode: 'horizontal', gap: 8 }
    const child = node('rectangle', 0, 0, 40, 40)
    frame.children = [child.id]
    doc.nodes[frame.id] = frame
    doc.nodes[child.id] = child
    doc.pages[0].children = [frame.id]

    const editor = trackEditor(doc)
    editor.select([frame.id])
    editor.setMutationRestriction('read-only')
    expect(figmaObjectCommandReason('remove-all-auto-layout', editor, 'en')).toMatch(/read-only/i)
    expect(figmaObjectCommandReason('delete-contents', editor, 'en')).toMatch(/read-only/i)
    expect(figmaObjectCommandReason('suggest-auto-layout', editor, 'zh-CN')).toContain('只读')
  })

  test('recreateMissingMainComponent preserves opacity/blend/bindings/layoutGrids and move-hidden cleans empty componentSet', () => {
    // 1. recreateMissingMainComponent preserves appearance, bindings (minus variant axis), and layoutGrids.
    const doc1 = blank('Recreate Missing')
    doc1.schemaVersion = 38
    const sys = (doc1.designSystem = emptySystem())
    sys.collections.c1 = { name: 'C', modes: ['M'], defaultMode: 'M' }
    sys.variables.v1 = { name: 'Fill', collection: 'c1', kind: 'color', values: { M: '#ff0000' } }
    const orphanInst = node('frame', 40, 40, 120, 60)
    orphanInst.opacity = 0.45
    orphanInst.blend = 'multiply'
    orphanInst.bindings = { 'fills.0.color': 'v1', 'componentVariants.Size': 'v1' }
    orphanInst.layoutGrids = [{ axis: 'column', count: 4, gutter: 12, margin: 8, alignment: 'stretch', color: '#ff0000', opacity: 0.1, visible: true }]
    orphanInst.instance = { componentId: uid(), overrides: {}, propertyValues: {} }
    doc1.nodes[orphanInst.id] = orphanInst
    doc1.pages[0].children = [orphanInst.id]

    const recreatedId = restoreMainComponentInDoc(doc1, doc1.pages[0].id, orphanInst.id, 'en')
    expect(recreatedId).toBeDefined()
    const main = doc1.nodes[recreatedId!]
    expect(main.opacity).toBeCloseTo(0.45)
    expect(main.blend).toBe('multiply')
    expect(main.bindings).toEqual({ 'fills.0.color': 'v1' })
    expect(main.layoutGrids).toEqual(orphanInst.layoutGrids)
    expect(() => validateDocument(doc1)).not.toThrow()

    // 2. move-hidden removes empty componentSet when its sole variant is moved out.
    const doc2 = blank('Hidden Single Variant Set')
    doc2.schemaVersion = 38
    const hiddenPage = { id: uid(), name: 'Internal', children: [] as string[], background: '#ffffff' }
    doc2.pages.push(hiddenPage)
    const setNode = node('frame', 0, 0, 140, 80)
    setNode.componentSet = true
    const soleVariant = node('frame', 10, 10, 100, 40)
    soleVariant.component = { variants: { State: 'Default' }, properties: {} }
    soleVariant.componentKey = '$root'
    setNode.children = [soleVariant.id]
    hiddenPage.children.push(setNode.id)
    const inst = node('frame', 40, 40, 100, 40)
    inst.instance = { componentId: soleVariant.id, overrides: {}, propertyValues: {} }
    doc2.pages[0].children.push(inst.id)
    doc2.nodes[setNode.id] = setNode
    doc2.nodes[soleVariant.id] = soleVariant
    doc2.nodes[inst.id] = inst
    doc2.designSystem = emptySystem()
    doc2.designSystem.sketchContainers = { figDocument: { source: 'figma', internalPages: [hiddenPage.id] } }

    const movedId = restoreMainComponentInDoc(doc2, doc2.pages[0].id, inst.id, 'en')
    expect(movedId).toBe(soleVariant.id)
    expect(doc2.nodes[setNode.id]).toBeUndefined()
    expect(hiddenPage.children).not.toContain(setNode.id)
    expect(() => validateDocument(doc2)).not.toThrow()
  })
})
