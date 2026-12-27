import { runInNewContext } from 'node:vm'
import { zipSync } from 'fflate'
import { afterEach, describe, expect, test } from 'vitest'
import { insertInstance, stampKeys } from '../../components'
import { emptySystem, publishLibrary } from '../../design-system'
import { serializeDocumentJson } from '../../document-compact-json'
import { Editor } from '../../engine'
import { validate_document_json } from '../../generated/design-kernel/design_kernel'
import { compositorSpecialization, specializeWgslEntry } from '../../kernel/gpu/wgsl-specialization'
import { blank, node, paint, uid, validateDocument, type DesignDocument } from '../../model'
import { setSketchNodeBinding } from '../../sketch-node-bindings'
import { buildSketchLibraryUpdatePackage, sketchLibraryChanges } from '../../sketch-library-updates'
import { PluginApiError } from './errors'
import { figmaPluginExportSettingsExtension, parseFigmaExportSettings } from './figma-export-settings'
import { figmaPluginGroupExtension } from './figma-plugin-group'
import { colorVariableAlphas, variableBindPath } from './figma-variable-bind'
import { handleGridStyleHostOp, type GridStyleHost } from './grid-style-host'
import { extractZipBounded } from './load-zip'
import { isOfflineCodegenPluginManifest, parsePluginManifest, pluginLaunchContext } from './manifest'
import {
  gridStyleCreate,
  gridStyleGet,
  gridStyleUpdate,
  nodeGridStyleSet,
  pluginDataExtension,
  recordVariableModeAlias,
  relaunchDataSet,
  resolveVariableModeAlias,
  sharedPluginDataGet,
  sharedPluginDataKeys,
  sharedPluginDataSet,
  styleDescriptionGet,
  type PluginDataStore,
  type VariableModeAliases,
} from './plugin-data'
import { handleSketch2026HostOp, sketch2026Extension, type Sketch2026HostDeps } from './sketch-2026-host'
import { SKETCH_BUNDLE_DATA_SHIM } from './sketch-bundle-files'
import { SKETCH_COCOA_BRIDGE_SHIM } from './sketch-cocoa-bridge'
import { SKETCH_RECTANGLE_SOURCE, SKETCH_SCALE_SOURCE } from './sketch-geometry-runtime'
import {
  listSketchInstanceOverrides,
  sketchInstanceOverrideExtension,
} from './sketch-instance-overrides'
import { parseSketchMaskWriteParams, sketchMaskExtension } from './sketch-masking'
import { clearSketchPaletteColors, loadSketchPaletteColors } from './sketch-palettes'
import { SKETCH_STYLE_SOURCE } from './sketch-style-runtime'
import { sketchSymbolCreateExtension } from './sketch-symbol-creator'
import { fitVectorNetwork, readVectorNetwork } from './vector-network'

const editors: Editor[] = []
afterEach(() => {
  while (editors.length) editors.pop()?.dispose()
})

function assertWasmValid(doc: DesignDocument) {
  validateDocument(doc)
  validate_document_json(serializeDocumentJson(doc))
}

function makeProtectedExternalPage(doc: DesignDocument, libId: string, pageName = 'External Library') {
  const sys = (doc.designSystem ??= emptySystem())
  const pageId = uid()
  const rect = node('rectangle', 10, 10, 80, 40)
  rect.name = 'ProtectedRect'
  rect.fills = [paint('#334455')]
  doc.nodes[rect.id] = rect
  doc.pages.push({ id: pageId, name: pageName, children: [rect.id], background: '#ffffff' })
  sys.libraries[libId] = {
    name: pageName,
    version: 1,
    digest: `digest-${libId}`,
    componentIds: [],
    nodeMap: {},
    pageId,
  }
  return { pageId, rect }
}

describe('Issue #7809: sketch-library-updates, sketch-2026-host, and sketch-cocoa-bridge', () => {
  test('buildSketchLibraryUpdatePackage resolves dangling aliases inside extended collection overrides for Rust WASM', async () => {
    const prev = blank('Lib Prev')
    prev.schemaVersion = 38
    prev.designSystem = emptySystem()
    prev.designSystem.collections.baseCol = {
      name: 'Base',
      modes: ['Light', 'Dark'],
      defaultMode: 'Light',
    }
    prev.designSystem.collections.brandCol = {
      name: 'Brand',
      modes: ['Light', 'Dark'],
      defaultMode: 'Light',
      extendsCollectionId: 'baseCol',
      overrides: {
        vTarget: { Light: { alias: 'vDeleted' } },
      },
    }
    prev.designSystem.activeModes = { baseCol: 'Light', brandCol: 'Light' }
    prev.designSystem.variables.vDeleted = {
      name: 'Deleted Token',
      collection: 'baseCol',
      kind: 'color',
      values: { Light: '#112233', Dark: '#445566' },
    }
    prev.designSystem.variables.vTarget = {
      name: 'Target Token',
      collection: 'baseCol',
      kind: 'color',
      values: { Light: '#aaaaaa', Dark: '#bbbbbb' },
    }
    prev.designSystem.variables.vKeep = {
      name: 'Keep Token',
      collection: 'baseCol',
      kind: 'color',
      values: { Light: '#000000', Dark: '#ffffff' },
    }
    assertWasmValid(prev)

    const nextDoc = structuredClone(prev)
    delete nextDoc.designSystem!.variables.vDeleted
    delete nextDoc.designSystem!.collections.brandCol.overrides
    nextDoc.designSystem!.variables.vKeep.values.Light = '#123456'
    const nextPkg = await publishLibrary(nextDoc, 2, true)

    const changes = sketchLibraryChanges(prev, nextPkg.document)
    // Select deleting vDeleted, but leave brandCol collection change unchecked so old overrides restore.
    const selected = new Set(
      changes
        .filter(c => c.key === 'variable:vDeleted')
        .map(c => c.key),
    )
    const built = await buildSketchLibraryUpdatePackage(prev, nextPkg, selected)
    expect(Object.hasOwn(built.document.designSystem?.variables ?? {}, 'vDeleted')).toBe(false)
    expect(built.document.designSystem?.collections.brandCol.overrides?.vTarget?.Light).toBe('#112233')
    assertWasmValid(built.document)
  })

  test('sketch-2026-host blocks prototype keys, locked/protected setLayerFlag, and honors createVariantSet index', () => {
    const doc = blank('Sketch 2026 Guards')
    doc.schemaVersion = 38
    const existing = node('frame', 0, 0, 100, 80)
    existing.name = 'Existing'
    existing.locked = true
    doc.nodes[existing.id] = existing
    doc.pages[0].children.push(existing.id)
    const { rect: protectedRect } = makeProtectedExternalPage(doc, 'ext-2026')

    const deps: Sketch2026HostDeps = {
      sketchCompatibility: true,
      document: () => doc,
      pageId: () => doc.pages[0].id,
      requireDesignWrite: () => {},
      flushQueued: () => {},
      execute: (method, params) => {
        if (method === 'plugin.sketch.compat2026') {
          return sketch2026Extension.execute(doc, params, { pageId: doc.pages[0].id, selection: [], createdIds: [] })
        }
        throw new Error(`Unexpected method ${method}`)
      },
    }

    // Prototype key must throw not_found instead of returning a forged success payload.
    expect(() =>
      handleSketch2026HostOp('sketch2026Host', { action: 'variantRead', id: 'toString' }, deps),
    ).toThrow(PluginApiError)
    try {
      handleSketch2026HostOp('sketch2026Host', { action: 'variantRead', id: 'toString' }, deps)
    } catch (error) {
      expect((error as PluginApiError).code).toBe('not_found')
    }
    expect(() =>
      handleSketch2026HostOp('sketch2026Host', { action: 'layerFlagRead', id: 'constructor' }, deps),
    ).toThrow(PluginApiError)

    // setLayerFlag must reject locked layers and protected external library layers.
    expect(() =>
      handleSketch2026HostOp('sketch2026Host', { action: 'setLayerFlag', id: existing.id, flag: 'nameIsFixed', value: true }, deps),
    ).toThrow(/locked/i)
    expect(() =>
      handleSketch2026HostOp('sketch2026Host', { action: 'setLayerFlag', id: protectedRect.id, flag: 'nameIsFixed', value: true }, deps),
    ).toThrow(/protected/i)

    // createVariantSet with empty layerIds and index: 0 must insert at index 0.
    const res = handleSketch2026HostOp('sketch2026Host', {
      action: 'createVariantSet',
      name: 'EmptySet',
      layerIds: [],
      index: 0,
    }, deps)
    const createdId = (res.value as { id: string }).id
    expect(doc.pages[0].children[0]).toBe(createdId)
    expect(doc.pages[0].children[1]).toBe(existing.id)
    assertWasmValid(doc)
  })

  test('sketch-cocoa-bridge prevents prototype pollution/method clobbering, parses quoted/parenthesized NSPredicate, and handles lone surrogates', () => {
    const sandbox = runInNewContext(
      `${SKETCH_COCOA_BRIDGE_SHIM}
      const api = __installSketchCocoaBridge({
        host: () => null,
        textOf: (v) => (v && typeof v === 'object' && typeof v.__sketchText === 'string') ? v.__sketchText : String(v == null ? '' : v),
        toArray: (v) => Array.isArray(v) ? v : [],
        makeClassToken: (name, methods) => Object.assign({ __sketchClass: name }, methods || {}),
        makeList: (items) => items,
        getCurrentDocument: () => ({}),
        getLegacySelection: () => [],
        createFiber: () => ({}),
      })
      ;({
        api,
        NSDictionary: globalThis.NSDictionary,
        NSMutableDictionary: globalThis.NSMutableDictionary,
        NSPredicate: globalThis.NSPredicate,
        NSString: globalThis.NSString,
        probePollution: () => {
          const d = globalThis.NSMutableDictionary.dictionary()
          const box = {}
          d.setObject_forKey(box, 'box')
          let protoErr = null
          try { d.setValue_forKeyPath('R68_PWN', 'box.__proto__.r68CocoaPolluted') } catch (e) { protoErr = String(e) }
          let clobberErr = null
          try { d.setObject_forKey('clobbered', 'objectForKey') } catch (e) { clobberErr = String(e) }
          return {
            protoErr,
            polluted: ({}).r68CocoaPolluted,
            clobberErr,
            methodIntact: typeof d.objectForKey === 'function',
          }
        },
      })`,
    )

    const security = sandbox.probePollution()
    expect(security.protoErr).toMatch(/invalid_value/)
    expect(security.polluted).toBeUndefined()
    expect(security.clobberErr).toMatch(/invalid_value/)
    expect(security.methodIntact).toBe(true)

    const pAnd = sandbox.NSPredicate.predicateWithFormat("name == 'Black AND White'")
    expect(pAnd.evaluateWithObject({ name: 'Black AND White' })).toBe(true)
    expect(pAnd.evaluateWithObject({ name: 'Black' })).toBe(false)

    const pOr = sandbox.NSPredicate.predicateWithFormat("name == 'A OR B'")
    expect(pOr.evaluateWithObject({ name: 'A OR B' })).toBe(true)
    expect(pOr.evaluateWithObject({ name: 'A' })).toBe(false)

    const pGrouped = sandbox.NSPredicate.predicateWithFormat("(kind == 'text' OR kind == 'rect') AND visible == true")
    expect(pGrouped.evaluateWithObject({ kind: 'text', visible: true })).toBe(true)
    expect(pGrouped.evaluateWithObject({ kind: 'rect', visible: true })).toBe(true)
    expect(pGrouped.evaluateWithObject({ kind: 'oval', visible: true })).toBe(false)
    expect(pGrouped.evaluateWithObject({ kind: 'text', visible: false })).toBe(false)

    const pFn = sandbox.NSPredicate.predicateWithFormat("function(meta, 'valueForKeyPath:', %@).tag == %@", 'deep.key', 'ok')
    expect(pFn.evaluateWithObject({
      meta: { valueForKeyPath: (k: string) => (k === 'deep.key' ? { tag: 'ok' } : null) },
    })).toBe(true)

    // Lone UTF-16 surrogate must not throw URIError.
    const lone = sandbox.NSString.stringWithString('\uD800')
    expect(String(lone.stringByAddingPercentEncodingWithAllowedCharacters(null))).toBe('%EF%BF%BD')
    const emoji = sandbox.NSString.stringWithString('A😀B')
    expect(String(emoji.stringByAddingPercentEncodingWithAllowedCharacters(null))).toBe('A%F0%9F%98%80B')
  })
})

describe('Issue #7863: wgsl-specialization, manifest, plugin-data, and figma-variable-bind', () => {
  test('wgsl-specialization does not poison neededCaches across entries and splits generic array<f32, 4> parameters', () => {
    const wgslPoison = `
override MODE:i32=-1;
fn over(b:vec4<f32>,s:vec4<f32>,mode:i32)->vec4<f32>{return b+s;}
fn goodFn()->vec4<f32>{let m=MODE;if(m==1){return vec4<f32>(1.);}return vec4<f32>(0.);}
fn badFn()->vec4<f32>{let x=MODE+1;return vec4<f32>(f32(x));}
@fragment fn entry1()->@location(0) vec4<f32>{return badFn();}
@fragment fn entry2()->@location(0) vec4<f32>{return goodFn()+badFn();}
`
    const standalone = compositorSpecialization(wgslPoison, [{ entryPoint: 'entry2', constants: { MODE: 1 } }])
    expect(standalone.entry('entry2', { MODE: 1 })).toEqual({ entryPoint: 'entry2', constants: { MODE: 1 } })

    const sequential = compositorSpecialization(wgslPoison, [
      { entryPoint: 'entry1', constants: { MODE: 0 } },
      { entryPoint: 'entry2', constants: { MODE: 1 } },
    ])
    expect(sequential.entry('entry1', { MODE: 0 })).toEqual({ entryPoint: 'entry1', constants: { MODE: 0 } })
    expect(sequential.entry('entry2', { MODE: 1 })).toEqual({ entryPoint: 'entry2', constants: { MODE: 1 } })
    expect(sequential.entries).toBe(0)

    const wgslArrayParam = `
fn helper(w: array<f32, 4>, mode: i32) -> f32 {
  if (mode == 0) { return w[0]; }
  return w[1];
}
@fragment fn main() -> @location(0) vec4<f32> {
  return vec4<f32>(helper(array<f32, 4>(1., 2., 3., 4.), 0));
}
`
    const specialized = specializeWgslEntry(wgslArrayParam, 'main', [
      { kind: 'argument', fn: 'helper', variable: 'mode', value: 0 },
    ])
    expect(specialized).toBeDefined()
    expect(specialized?.entryPoint).toBe('main_mode0')
    expect(specialized?.code).toContain('fn helper_mode0(w: array<f32, 4>)')
    expect(specialized?.code).toContain('helper_mode0(array<f32, 4>(1., 2., 3., 4.))')
  })

  test('manifest allows dual-purpose textreview normal commands, deduplicates editorType/capabilities, and rejects DEL & blank domains', () => {
    const dual = parsePluginManifest({
      name: 'Dual Purpose',
      id: 'dual-1',
      api: '1.0.0',
      main: 'code.js',
      editorType: ['figma'],
      capabilities: ['textreview'],
      networkAccess: { allowedDomains: ['none'] },
    })
    expect(pluginLaunchContext(dual, 'default', 'normal-cmd')).toEqual({ editorType: 'figma', mode: 'default' })
    expect(() => pluginLaunchContext(dual, 'default', 'textreview')).toThrow(/Text Review/)
    expect(() => pluginLaunchContext(dual, 'default')).toThrow(/Text Review/)

    const dupDev = parsePluginManifest({
      name: 'Offline Codegen',
      id: 'codegen-dup',
      api: '1.0.0',
      main: 'code.js',
      editorType: ['dev', 'dev'],
      capabilities: ['codegen', 'codegen'],
      codegenLanguages: [{ label: 'CSS', value: 'css' }],
      networkAccess: { allowedDomains: ['none'] },
    })
    expect(dupDev.editorType).toEqual(['dev'])
    expect(dupDev.capabilities).toEqual(['codegen'])
    expect(isOfflineCodegenPluginManifest(dupDev)).toBe(true)
    expect(isOfflineCodegenPluginManifest({
      editorType: ['dev', 'dev'],
      capabilities: ['codegen', 'codegen'],
      networkIgnored: false,
      networkDomains: [],
    })).toBe(true)

    expect(() => parsePluginManifest({
      name: 'Bad\u007fName',
      id: 'bad-del',
      api: '1.0.0',
      main: 'code.js',
      editorType: ['figma'],
    })).toThrow(/control characters/i)

    expect(() => parsePluginManifest({
      name: 'Blank Domain',
      id: 'blank-dom',
      api: '1.0.0',
      main: 'code.js',
      editorType: ['figma'],
      networkAccess: { allowedDomains: ['   '] },
    })).toThrow(/allowedDomains/i)
  })

  test('plugin-data handles 3-step mode swaps without cycles, blocks prototype keys, and preserves paintStyle shared data', () => {
    const aliases: VariableModeAliases = new Map()
    recordVariableModeAlias(aliases, 'col1', 'Light', 'Temp')
    recordVariableModeAlias(aliases, 'col1', 'Dark', 'Light')
    recordVariableModeAlias(aliases, 'col1', 'Temp', 'Dark')
    expect(resolveVariableModeAlias(aliases, 'col1', 'Light')).toBe('Dark')
    expect(resolveVariableModeAlias(aliases, 'col1', 'Dark')).toBe('Light')
    expect(resolveVariableModeAlias(aliases, 'col1', 'Temp')).toBe('Dark')
    // Follow-up rename of current 'Light' (originally 'Dark') must not clobber original 'Light' -> 'Dark'.
    recordVariableModeAlias(aliases, 'col1', 'Light', 'Bright')
    expect(resolveVariableModeAlias(aliases, 'col1', 'Light')).toBe('Dark')
    expect(resolveVariableModeAlias(aliases, 'col1', 'Dark')).toBe('Bright')

    const store: PluginDataStore = { gridStyles: {}, styleDescriptions: {} }
    expect(gridStyleGet(store, 'toString')).toBeNull()
    expect(() => gridStyleUpdate(store, 'toString', { name: 'x' })).toThrow(/does not exist/i)
    expect(() => nodeGridStyleSet(store, 'n1', 'valueOf')).toThrow(/does not exist/i)
    expect(styleDescriptionGet(store, 'toString')).toBe('')
    expect(() => gridStyleCreate(store, '__proto__', { name: 'Bad', layoutGrids: [] })).toThrow(/Invalid/i)

    // paintStyle shared plugin data persists across pluginDataExtension dropMissing.
    const doc = blank('PaintStyle Shared Data')
    doc.schemaVersion = 4
    doc.designSystem = emptySystem()
    doc.designSystem.styles.ps1 = { name: 'Brand Fill', kind: 'paint', value: [paint('#ff0000')] }
    const psStore: PluginDataStore = {}
    sharedPluginDataSet(psStore, 'paintStyle', 'ps1', 'team.ns', 'token', 'primary')
    expect(psStore.shared?.['team.ns']?.paintStyles?.ps1?.token).toBe('primary')
    expect(sharedPluginDataGet(psStore, 'paintStyle', 'ps1', 'team.ns', 'token')).toBe('primary')
    expect(sharedPluginDataKeys(psStore, 'paintStyle', 'ps1', 'team.ns')).toEqual(['token'])
    expect(() => relaunchDataSet(psStore, 'paintStyle', 'ps1', 'plug', { run: 'Run' })).toThrow(/not supported/i)

    pluginDataExtension.execute(doc, { json: JSON.stringify(psStore) }, { pageId: doc.pages[0].id, selection: [], createdIds: [] })
    expect(doc.fdCompatibility).not.toBeNull()
    assertWasmValid(doc)
    const persisted = doc.fdCompatibility?.extensions['design.futureox/plugin-data'] as PluginDataStore
    expect(sharedPluginDataGet(persisted, 'paintStyle', 'ps1', 'team.ns', 'token')).toBe('primary')
  })

  test('figma-variable-bind rejects cross-wired paths, updates defaultMode on mode removal, and honors ancestor mode scopes', () => {
    for (const invalid of ['fills.0.paint.color', 'fills.0.paint.opacity', 'fills.0.width', 'strokes.0.color', 'strokes.0.opacity']) {
      expect(() => variableBindPath(invalid)).toThrow(/not available/i)
    }
    for (const valid of ['fills.0.color', 'fills.0.opacity', 'strokes.0.paint.color', 'strokes.0.paint.opacity', 'strokes.0.width']) {
      expect(variableBindPath(valid)).toBe(valid)
    }

    const doc = blank('Variable Bind Overlay')
    doc.schemaVersion = 38
    const rect = node('rectangle', 0, 0, 50, 50)
    rect.fills = [paint('#ff0000')]
    doc.nodes[rect.id] = rect
    doc.pages[0].children.push(rect.id)
    doc.designSystem = emptySystem()
    doc.designSystem.collections.c1 = { name: 'Colors', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    doc.designSystem.activeModes = { c1: 'Light' }
    doc.designSystem.variables.v1 = {
      name: 'Accent',
      collection: 'c1',
      kind: 'color',
      values: { Light: 'color(srgb 1 0 0 / 0.2)', Dark: '#ff0000' },
    }
    rect.bindings = { 'fills.0.color': 'v1' }
    assertWasmValid(doc)

    // Also test 8-digit hex values in colorVariableAlphas directly as reported in #7863.
    const hexDoc = structuredClone(doc)
    hexDoc.designSystem!.variables.v1.values = { Light: '#ff000033', Dark: '#ff0000ff' }
    const removed = colorVariableAlphas(
      hexDoc,
      [{ type: 'collectionRemoveMode', id: 'c1', mode: 'Light' }],
      'v1',
      rect.id,
      'srgb',
    )
    expect(removed?.defaultAlpha).toBeCloseTo(1, 5)
    expect(removed?.effectiveAlpha).toBeCloseTo(1, 5)

    // Extended collection fallback honors base collection's scoped mode instead of only base defaultMode.
    const extDoc = blank('Extended Mode Fallback')
    extDoc.schemaVersion = 38
    const frame = node('frame', 0, 0, 100, 100)
    frame.variableModes = { base: 'Dark', ext: 'BrandOnly' }
    extDoc.nodes[frame.id] = frame
    extDoc.pages[0].children.push(frame.id)
    extDoc.designSystem = emptySystem()
    extDoc.designSystem.collections.base = { name: 'Base', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    extDoc.designSystem.collections.ext = { name: 'Ext', modes: ['Light', 'BrandOnly'], defaultMode: 'Light', extendsCollectionId: 'base' }
    extDoc.designSystem.activeModes = { base: 'Light', ext: 'Light' }
    extDoc.designSystem.variables.vBase = {
      name: 'Surface',
      collection: 'base',
      kind: 'color',
      values: { Light: '#00000033', Dark: '#000000cc' },
    }
    const extAlphas = colorVariableAlphas(extDoc, undefined, 'vBase', frame.id, 'srgb')
    expect(extAlphas?.effectiveAlpha).toBeCloseTo(0xcc / 255, 5)
  })
})

describe('Issue #7912 (plugin runtime): sketch-instance-overrides and sketch-style-runtime', () => {
  test('nested instance respects inner component allowsOverrides=false and blocks writing locked target descendants', () => {
    const doc = blank('Nested Sketch Overrides')
    doc.schemaVersion = 38
    const pageId = doc.pages[0].id

    const innerSym = node('frame', 0, 0, 80, 32)
    innerSym.name = 'IconBadge'
    innerSym.component = { variants: {}, properties: {} }
    const innerText = node('text', 4, 4, 60, 20)
    innerText.name = 'BadgeLabel'
    innerText.text = 'Badge'
    innerSym.children = [innerText.id]
    doc.nodes[innerSym.id] = innerSym
    doc.nodes[innerText.id] = innerText
    doc.pages[0].children.push(innerSym.id)
    stampKeys(doc, innerSym.id)
    setSketchNodeBinding(doc, innerSym, 'sketchLayerFlags', JSON.stringify({ allowsOverrides: false }))

    const outerSym = node('frame', 120, 0, 160, 80)
    outerSym.name = 'Card'
    outerSym.component = { variants: {}, properties: {} }
    doc.nodes[outerSym.id] = outerSym
    doc.pages[0].children.push(outerSym.id)
    insertInstance(doc, innerSym.id, pageId, { x: 8, y: 8 }, outerSym.id)
    stampKeys(doc, outerSym.id)

    const directInstId = insertInstance(doc, innerSym.id, pageId, { x: 0, y: 120 })
    const outerInstId = insertInstance(doc, outerSym.id, pageId, { x: 120, y: 120 })
    assertWasmValid(doc)

    const ed = new Editor(doc)
    editors.push(ed)
    const matDoc = structuredClone(ed.state.doc)

    const directRows = listSketchInstanceOverrides(matDoc, directInstId)
    expect(directRows.find(r => r.property === 'stringValue')?.editable).toBe(false)

    const outerRows = listSketchInstanceOverrides(matDoc, outerInstId)
    const nestedTextRow = outerRows.find(r => r.property === 'stringValue')
    expect(nestedTextRow).toBeDefined()
    expect(nestedTextRow?.editable).toBe(false)
    expect(() =>
      sketchInstanceOverrideExtension.execute(
        matDoc,
        { id: outerInstId, overrideId: nestedTextRow!.id, value: 'BYPASSED' },
        { pageId, selection: [], createdIds: [] },
      ),
    ).toThrow(/disabled/i)

    // Now allow overrides on innerSym, then lock targetChild: write must fail closed with locked.
    setSketchNodeBinding(matDoc, matDoc.nodes[innerSym.id], 'sketchLayerFlags', JSON.stringify({ allowsOverrides: true }))
    const editableRow = listSketchInstanceOverrides(matDoc, outerInstId).find(r => r.property === 'stringValue')
    expect(editableRow?.editable).toBe(true)
    matDoc.nodes[editableRow!.childNodeId].locked = true
    expect(() =>
      sketchInstanceOverrideExtension.execute(
        matDoc,
        { id: outerInstId, overrideId: editableRow!.id, value: 'BYPASSED_LOCK' },
        { pageId, selection: [], createdIds: [] },
      ),
    ).toThrow(/locked/i)
    expect(matDoc.nodes[editableRow!.childNodeId].text).toBe('Badge')
  })

  test('sketch-style-runtime rejects NaN numeric fields and passes size to sketchFillToFigma for textColor', () => {
    const receivedSizes: unknown[] = []
    const hostCalls: unknown[] = []
    const api = runInNewContext(
      `
      function parseSketchColor() { return { r: 0, g: 0, b: 0, a: 1 } }
      function sketchNodeSize(n) { return [n.width, n.height] }
      function resolveSketchBlendingMode(m) { return String(m) }
      function sketchFillToFigma(item, size) { receivedSizes.push(size); return { type: 'SOLID', color: { r: 0, g: 0, b: 0 }, opacity: 1 } }
      function host(op, body) { hostCalls.push({ op, body }); return {} }
      ${SKETCH_STYLE_SOURCE}
      ;({ applyStyleObject, sketchShadowEffect, sketchBlurEffect })
      `,
      { receivedSizes, hostCalls },
    )

    const target = {
      id: 'txt-1',
      type: 'TEXT',
      width: 120,
      height: 36,
      opacity: 0.75,
      fontSize: 16,
      letterSpacing: { unit: 'PIXELS', value: 1 },
      fills: [] as unknown[],
      effects: [] as Array<Record<string, unknown>>,
    }
    api.applyStyleObject(target, {
      opacity: Number.NaN,
      fontSize: Number.NaN,
      kerning: Number.NaN,
      textColor: '#112233ff',
      shadows: [{ x: Number.NaN, y: Number.POSITIVE_INFINITY, blur: Number.NaN, spread: Number.NaN }],
      blur: { radius: Number.NaN },
    })
    expect(target.opacity).toBe(0.75)
    expect(target.fontSize).toBe(16)
    expect(target.letterSpacing).toEqual({ unit: 'PIXELS', value: 1 })
    expect(receivedSizes).toEqual([[120, 36]])
    expect(target.effects).toHaveLength(2)
    expect(Number.isFinite((target.effects[0].offset as { x: number }).x)).toBe(true)
    expect(Number.isFinite((target.effects[0].offset as { y: number }).y)).toBe(true)
    expect(Number.isFinite(target.effects[0].radius as number)).toBe(true)
    expect(Number.isFinite(target.effects[0].spread as number)).toBe(true)
    expect(Number.isFinite(target.effects[1].radius as number)).toBe(true)
  })
})

describe('Issue #7950: geometry-runtime, masking, symbol-creator, vector-network, grid-style, export-settings, load-zip', () => {
  test('sketch-geometry-runtime parses spaced scale origins, rejects topssssleft, and rejects NaN in applyFrame/makeFrameProxy', () => {
    const runtime = runInNewContext(
      `
      const frameProxies = new WeakMap()
      const coordinatePageNodes = new WeakMap()
      const selectionLayerNodes = new WeakMap()
      const SCALE_ORIGIN_AXES = {
        topleft: [0, 0], top: [0.5, 0], topright: [1, 0],
        left: [0, 0.5], center: [0.5, 0.5], right: [1, 0.5],
        bottomleft: [0, 1], bottom: [0.5, 1], bottomright: [1, 1],
      }
      function host() { return false }
      ${SKETCH_RECTANGLE_SOURCE}
      ${SKETCH_SCALE_SOURCE}
      ;({ normalizeScaleOrigin, applyFrame, makeFrameProxy })
      `,
    )

    expect(runtime.normalizeScaleOrigin('Top Left')).toEqual({ x: 0, y: 0 })
    expect(runtime.normalizeScaleOrigin('bottom-right')).toEqual({ x: 1, y: 1 })
    expect(() => runtime.normalizeScaleOrigin('topssssleft')).toThrow(/Unknown Layer\.scale origin/)

    const target = {
      id: 'r1',
      x: 10,
      y: 20,
      width: 100,
      height: 50,
      relativeTransform: [[1, 0, 10], [0, 1, 20]],
      resize(w: number, h: number) { this.width = w; this.height = h },
    }
    expect(() => runtime.applyFrame(target, { x: Number.NaN, y: 30, width: Number.NaN, height: 60 })).toThrow(/invalid_value/)
    expect(target.x).toBe(10)
    expect(target.y).toBe(20)
    expect(target.width).toBe(100)
    expect(target.height).toBe(50)

    const proxy = runtime.makeFrameProxy(target)
    expect(() => { proxy.x = Number.NaN }).toThrow(/invalid_value/)
    expect(() => { proxy.width = Number.POSITIVE_INFINITY }).toThrow(/invalid_value/)
    expect(() => proxy.offset(Number.NaN, 1)).toThrow(/invalid_value/)
    expect(() => proxy.scale(Number.NaN)).toThrow(/invalid_value/)
    expect(target.x).toBe(10)
    expect(target.width).toBe(100)
  })

  test('sketch-masking blocks protected external library pages and rejects simultaneous mask + break', () => {
    const doc = blank('Mask Guard')
    doc.schemaVersion = 38
    const normal = node('rectangle', 0, 0, 40, 40)
    doc.nodes[normal.id] = normal
    doc.pages[0].children.push(normal.id)
    const { rect: extRect } = makeProtectedExternalPage(doc, 'ext-1')

    expect(() =>
      parseSketchMaskWriteParams({ masksSiblings: true, breaksMaskChain: true }, normal.id),
    ).toThrow(/simultaneously/i)

    expect(() =>
      sketchMaskExtension.execute(
        doc,
        { id: extRect.id, masksSiblings: true },
        { pageId: doc.pages[0].id, selection: [], createdIds: [] },
      ),
    ).toThrow(/protected/i)
    expect(extRect.mask).toBe(false)

    expect(() =>
      sketchMaskExtension.execute(
        doc,
        { id: normal.id, masksSiblings: true, breaksMaskChain: true },
        { pageId: doc.pages[0].id, selection: [], createdIds: [] },
      ),
    ).toThrow(/simultaneously/i)
    expect(normal.mask).toBe(false)
    expect(normal.maskChain).toBeUndefined()

    // Enabling masksSiblings first, then setting breaksMaskChain without disabling mask must also reject.
    sketchMaskExtension.execute(
      doc,
      { id: normal.id, masksSiblings: true },
      { pageId: doc.pages[0].id, selection: [], createdIds: [] },
    )
    expect(() =>
      sketchMaskExtension.execute(
        doc,
        { id: normal.id, breaksMaskChain: true },
        { pageId: doc.pages[0].id, selection: [], createdIds: [] },
      ),
    ).toThrow(/simultaneously/i)
    expect(normal.mask).toBe(true)
    expect(normal.maskChain).not.toBe('break')
  })

  test('sketch-symbol-creator skips protected external Symbols page and computes affine bounds for rotated layers', () => {
    const doc = blank('Symbol Creator 7950')
    doc.schemaVersion = 38
    const rotated = node('rectangle', 100, 100, 100, 20)
    rotated.name = 'RotatedBar'
    rotated.transform = [0, 1, -1, 0, 100, 100]
    doc.nodes[rotated.id] = rotated
    doc.pages[0].children.push(rotated.id)

    const { pageId: extSymbolsPageId, rect: extRect } = makeProtectedExternalPage(doc, 'ext-kit', 'Symbols')

    // Source layer on protected page must reject.
    expect(() =>
      sketchSymbolCreateExtension.execute(
        doc,
        { layerIds: [extRect.id], name: 'Nope', sendToSymbolsPage: false, masterId: uid() },
        { pageId: extSymbolsPageId, selection: [], createdIds: [] },
      ),
    ).toThrow(/protected/i)

    // sendToSymbolsPage must skip protected external 'Symbols' page and create a local one.
    const masterId = uid()
    const res = sketchSymbolCreateExtension.execute(
      doc,
      { layerIds: [rotated.id], name: 'RotatedSymbol', sendToSymbolsPage: true, masterId },
      { pageId: doc.pages[0].id, selection: [], createdIds: [] },
    ) as { instanceId: string; masterId: string }

    const extSymbolsPage = doc.pages.find(p => p.id === extSymbolsPageId)!
    expect(extSymbolsPage.children).not.toContain(res.masterId)
    const localSymbolsPage = doc.pages.find(p => p.name === 'Symbols' && p.id !== extSymbolsPageId)
    expect(localSymbolsPage?.children).toContain(res.masterId)

    const master = doc.nodes[res.masterId]
    expect(master.width).toBeCloseTo(20, 5)
    expect(master.height).toBeCloseTo(100, 5)
    const inst = doc.nodes[res.instanceId]
    expect(inst.transform[4]).toBeCloseTo(80, 5)
    expect(inst.transform[5]).toBeCloseTo(100, 5)
    assertWasmValid(doc)
  })

  test('vector-network rejects unsupported vertex fields and self-loops, and maps independent to NONE', () => {
    expect(() =>
      fitVectorNetwork({
        vertices: [{ x: 0, y: 0, cornerRadius: 8 }, { x: 10, y: 0 }],
        segments: [{ start: 0, end: 1 }],
      }),
    ).toThrow(/cornerRadius/i)
    expect(() =>
      fitVectorNetwork({
        vertices: [{ x: 0, y: 0, strokeCap: 'ROUND' }, { x: 10, y: 0 }],
        segments: [{ start: 0, end: 1 }],
      }),
    ).toThrow(/strokeCap/i)
    expect(() =>
      fitVectorNetwork({
        vertices: [{ x: 0, y: 0, strokeJoin: 'BEVEL' }, { x: 10, y: 0 }],
        segments: [{ start: 0, end: 1 }],
      }),
    ).toThrow(/strokeJoin/i)

    expect(() =>
      fitVectorNetwork({
        vertices: [{ x: 10, y: 10 }],
        segments: [{ start: 0, end: 0 }],
        regions: [{ windingRule: 'NONZERO', loops: [[0]] }],
      }),
    ).toThrow(/distinct vertices/i)

    const vec = node('vector', 0, 0, 20, 20)
    vec.network = {
      vertices: [{ id: 'v0', x: 0, y: 0 }, { id: 'v1', x: 20, y: 0 }],
      edges: [{ id: 'e0', from: 'v0', to: 'v1' }],
      curveModes: { v0: 'independent', v1: 'asymmetric' },
      fillRule: 'nonzero',
    }
    const read = readVectorNetwork(vec)
    expect(read.vertices[0].handleMirroring).toBe('NONE')
    expect(read.vertices[1].handleMirroring).toBe('ANGLE')
  })

  test('grid-style-host blocks gridStylePatch when referenced by a locked or protected library layer', () => {
    const doc = blank('Grid Style Patch Guard')
    doc.schemaVersion = 38
    doc.designSystem = emptySystem()
    doc.designSystem.styles['grid-1'] = { name: 'Orig Grid', kind: 'grid', value: [] }
    const lockedFrame = node('frame', 0, 0, 100, 100)
    lockedFrame.locked = true
    lockedFrame.styleRefs = { layoutGrids: 'grid-1' }
    doc.nodes[lockedFrame.id] = lockedFrame
    doc.pages[0].children.push(lockedFrame.id)

    let writes = 0
    const store: PluginDataStore = {}
    const makeHost = (body: Record<string, unknown>): GridStyleHost => ({
      body,
      stagedDocument: () => doc,
      styleRecord: (id) => {
        const s = doc.designSystem?.styles[id]
        return s ? { id, name: s.name, kind: s.kind, value: s.value, hiddenFromPublishing: s.hiddenFromPublishing } : null
      },
      writeStyle: () => { writes++ },
      pushCommand: () => {},
      newId: () => 'new-grid',
      requireDesignWrite: () => {},
      ensureRoom: () => {},
      markCommandsDirty: () => {},
      loadStore: () => store,
      currentStore: () => store,
      setStoreDirty: () => {},
      validateLayoutGrids: (v) => v as never,
    })

    expect(() =>
      handleGridStyleHostOp('gridStylePatch', makeHost({ id: 'grid-1', name: 'Hijacked' })),
    ).toThrow(/locked/i)
    expect(writes).toBe(0)

    // Unlock frame, attach style to a protected external library layer: must reject with protected_page.
    lockedFrame.locked = false
    delete lockedFrame.styleRefs
    const { rect: extLayer } = makeProtectedExternalPage(doc, 'ext-grid')
    extLayer.styleRefs = { layoutGrids: 'grid-1' }
    expect(() =>
      handleGridStyleHostOp('gridStylePatch', makeHost({ id: 'grid-1', name: 'HijackedExt' })),
    ).toThrow(/protected/i)
    expect(writes).toBe(0)
  })

  test('figma-export-settings rejects unknown/cross-format keys and protected external library layers', () => {
    expect(() => parseFigmaExportSettings([{ format: 'PNG', svgOutlineText: true }])).toThrow(/not supported/i)
    expect(() => parseFigmaExportSettings([{ format: 'PNG', quality: 0.25 }])).toThrow(/not supported/i)
    expect(() => parseFigmaExportSettings([{ format: 'PDF', svgIdAttribute: true }])).toThrow(/not supported/i)
    expect(() => parseFigmaExportSettings([{ format: 'PNG', constraint: { type: 'SCALE', value: 2, extra: 1 } }])).toThrow(/not supported/i)

    const validRows = parseFigmaExportSettings([{ format: 'PNG', constraint: { type: 'SCALE', value: 2 } }])
    expect(validRows).toHaveLength(1)

    const doc = blank('Export Settings Guard')
    doc.schemaVersion = 38
    const { rect: extRect } = makeProtectedExternalPage(doc, 'ext-9')
    expect(() =>
      figmaPluginExportSettingsExtension.execute(
        doc,
        { id: extRect.id, rows: validRows },
        { pageId: doc.pages[0].id, selection: [], createdIds: [] },
      ),
    ).toThrow(/protected/i)
    expect(extRect.exportSettings).toBeUndefined()
  })

  test('load-zip rejects nested __proto__, constructor, and prototype path segments', () => {
    for (const badPath of ['sub/__proto__', 'constructor', 'a/prototype/file.js', 'a/constructor/b.js']) {
      const archive = zipSync({ [badPath]: new Uint8Array([123, 125]) }, { level: 0 })
      expect(() => extractZipBounded(archive)).toThrow(/unsafe or duplicate path/i)
    }
  })
})

describe('Issue #7968: figma-plugin-group, sketch-palettes, and sketch-bundle-files', () => {
  test('figma-plugin-group blocks protected library pages/targets and returns structured PluginApiError on singular parent', () => {
    const doc = blank('Group Guard')
    doc.schemaVersion = 38
    const { pageId: libPageId, rect: libA } = makeProtectedExternalPage(doc, 'ext-group')
    const libB = node('rectangle', 100, 10, 40, 40)
    doc.nodes[libB.id] = libB
    doc.pages.find(p => p.id === libPageId)!.children.push(libB.id)

    try {
      figmaPluginGroupExtension.execute(
        doc,
        { ids: [libA.id, libB.id], parentId: libPageId, id: 'grp-lib' },
        { pageId: libPageId, selection: [], createdIds: [] },
      )
      expect.unreachable('should reject protected library page')
    } catch (error) {
      expect(error).toBeInstanceOf(PluginApiError)
      expect((error as PluginApiError).code).toBe('protected_page')
    }
    expect(doc.nodes['grp-lib']).toBeUndefined()

    // Singular parent transform must throw structured PluginApiError('unsupported_transform'), never raw Chinese error.
    const singularParent = node('frame', 0, 0, 100, 100)
    singularParent.transform = [0, 0, 0, 0, 0, 0]
    const childA = node('rectangle', 0, 0, 20, 20)
    const childB = node('rectangle', 30, 0, 20, 20)
    singularParent.children = [childA.id, childB.id]
    doc.nodes[singularParent.id] = singularParent
    doc.nodes[childA.id] = childA
    doc.nodes[childB.id] = childB
    doc.pages[0].children.push(singularParent.id)

    try {
      figmaPluginGroupExtension.execute(
        doc,
        { ids: [childA.id, childB.id], parentId: singularParent.id, id: 'grp-singular' },
        { pageId: doc.pages[0].id, selection: [], createdIds: [] },
      )
      expect.unreachable('should reject singular parent')
    } catch (error) {
      expect(error).toBeInstanceOf(PluginApiError)
      expect((error as PluginApiError).code).toBe('unsupported_transform')
      expect((error as Error).message).not.toContain('不可逆变换')
    }
  })

  test('sketch-palettes clearSketchPaletteColors is atomic and uses exact swatch ID matching in sketchContainers', () => {
    const doc = blank('Palette Atomic Clear')
    doc.schemaVersion = 38
    const rect = node('rectangle', 0, 0, 40, 40)
    rect.fills = [paint('#0000ff')]
    doc.nodes[rect.id] = rect
    doc.pages[0].children.push(rect.id)

    loadSketchPaletteColors(doc, [
      { name: 'Unref Red', red: 1, green: 0, blue: 0, alpha: 1 },
      { name: 'Ref Blue', red: 0, green: 0, blue: 1, alpha: 1 },
    ])
    const varIds = Object.keys(doc.designSystem!.variables)
    expect(varIds).toHaveLength(2)
    rect.bindings = { 'fills.0.color': varIds[1] }

    expect(() => clearSketchPaletteColors(doc)).toThrow(/referenced/i)
    // Atomicity: Unref Red must NOT have been deleted!
    expect(Object.keys(doc.designSystem!.variables)).toEqual(varIds)

    // Unanchored substring in sketchContainers must NOT falsely block clearing.
    delete rect.bindings
    const shortId = varIds[0]
    doc.designSystem!.sketchContainers = {
      ...(doc.designSystem!.sketchContainers ?? {}),
      nodeMetadata: {
        [rect.id]: { bindings: { note: `${shortId}-longer-unrelated-string` } },
      },
    }
    expect(clearSketchPaletteColors(doc)).toBe(2)
    expect(Object.keys(doc.designSystem!.variables)).toHaveLength(0)

    // Exact swatch ID inside nested JSON binding string MUST still block clearing.
    loadSketchPaletteColors(doc, [{ name: 'Exact Meta', red: 0, green: 1, blue: 0, alpha: 1 }])
    const exactId = Object.keys(doc.designSystem!.variables)[0]
    doc.designSystem!.sketchContainers!.nodeMetadata = {
      [rect.id]: { bindings: { sketchMeta: JSON.stringify({ swatchID: exactId }) } },
    }
    expect(() => clearSketchPaletteColors(doc)).toThrow(/preserved Sketch metadata/i)
    expect(Object.keys(doc.designSystem!.variables)).toEqual([exactId])
  })

  test('sketch-bundle-files NSJSONSerialization enforces MAX_JSON_BYTES against UTF-8 byte length', () => {
    const sandbox = runInNewContext(
      `
      function utf8DecodeBytes(bytes) { return new TextDecoder().decode(bytes) }
      function makeData(str) { return { __sketchText: str, length: () => str.length } }
      ${SKETCH_BUNDLE_DATA_SHIM}
      __installSketchBundleDataApis(
        () => ({ base64: '' }),
        (v) => (v && typeof v === 'object' && typeof v.__sketchText === 'string') ? v.__sketchText : String(v == null ? '' : v),
        makeData,
      )
      ;({ NSJSONSerialization: globalThis.NSJSONSerialization })
      `,
      { TextDecoder },
    )

    const cjkPayload = { s: '中'.repeat(100_000) }
    expect(() =>
      sandbox.NSJSONSerialization.dataWithJSONObject_options_error(cjkPayload, 0, null),
    ).toThrow(/plugin_limit/)

    const cjkJson = JSON.stringify(cjkPayload)
    expect(cjkJson.length).toBeLessThan(256 * 1024)
    expect(new TextEncoder().encode(cjkJson).byteLength).toBeGreaterThan(256 * 1024)
    expect(() =>
      sandbox.NSJSONSerialization.JSONObjectWithData_options_error({ __sketchText: cjkJson }, 0, null),
    ).toThrow(/plugin_limit/)
    expect(() =>
      sandbox.NSJSONSerialization.JSONObjectWithData_options_error(cjkJson, 0, null),
    ).toThrow(/plugin_limit/)

    // Valid CJK payload under 256 KiB UTF-8 succeeds.
    const small = sandbox.NSJSONSerialization.dataWithJSONObject_options_error({ s: '中'.repeat(1000) }, 0, null)
    const parsed = sandbox.NSJSONSerialization.JSONObjectWithData_options_error(small, 0, null)
    expect(parsed.objectForKey('s')).toBe('中'.repeat(1000))
  })
})
