import { afterEach, describe, expect, test } from 'vitest'
import { buildAppMenuBarModel } from './app-menu-bar'
import { commandSearchEntries, runCommandSearch } from './command-search'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import {
  formatLayerExportPath,
  readSketchExportSize,
  setPageShowsBackgroundInExports,
  setSketchExportSize,
  setSketchExportTrim,
  sketchExportScale,
  sliceExportTarget,
  sliceRegionTarget,
} from './export-metadata'
import {
  FIGMA_KEYBOARD_LAYOUTS,
  interfacePreference,
} from './interface-preference'
import {
  LibraryTokenExportError,
  exportDocumentTokens,
  exportDocumentTokensCss,
  exportLibraryTokens,
  exportLibraryTokensCss,
} from './library-token-export'
import { blank, effect, node, paint, stroke, uid, type DesignDocument } from './model'
import { resourceLimits } from './resource-budget'
import {
  resolveShortcut,
  shortcutBindings,
  shortcutComboSignature,
  type ShortcutContext,
  type ShortcutKey,
} from './shortcut-profiles'

const editors: Editor[] = []

afterEach(() => {
  editors.splice(0).forEach(ed => ed.dispose())
  interfacePreference.reset()
})

function keyEvent(key: string, overrides: Partial<ShortcutKey> = {}): ShortcutKey {
  return {
    key,
    code: key.length === 1 && /[a-z]/i.test(key) ? `Key${key.toUpperCase()}` : key,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
    isComposing: false,
    defaultPrevented: false,
    ...overrides,
  }
}

describe('#7553 design token export (library-token-export.ts)', () => {
  test('cross-collection aliases to hidden variables or hidden collections inline-resolve literals instead of emitting dangling DTCG pointers', () => {
    const doc = blank('Hidden Aliases')
    doc.schemaVersion = 42
    const system = (doc.designSystem = emptySystem())
    system.collections.primitives = { name: 'Primitives', modes: ['Light'], defaultMode: 'Light' }
    system.collections.semantic = { name: 'Semantic', modes: ['Light'], defaultMode: 'Light' }
    system.collections.colHidden = {
      name: 'InternalPrivate',
      modes: ['Light'],
      defaultMode: 'Light',
      hiddenFromPublishing: true,
    }
    system.activeModes = { primitives: 'Light', semantic: 'Light', colHidden: 'Light' }
    system.variables.secretBrand = {
      name: 'secret/brand',
      kind: 'color',
      collection: 'primitives',
      hiddenFromPublishing: true,
      values: { Light: '#ff0055' },
    }
    system.variables.publicBase = {
      name: 'base/surface',
      kind: 'color',
      collection: 'primitives',
      values: { Light: '#ffffff' },
    }
    system.variables.inHiddenCol = {
      name: 'private/accent',
      kind: 'color',
      collection: 'colHidden',
      values: { Light: '#00aa88' },
    }
    system.variables.accentPrimary = {
      name: 'accent/primary',
      kind: 'color',
      collection: 'semantic',
      values: { Light: { alias: 'secretBrand' } },
    }
    system.variables.accentFromHiddenCol = {
      name: 'accent/from-hidden-col',
      kind: 'color',
      collection: 'semantic',
      values: { Light: { alias: 'inHiddenCol' } },
    }
    system.variables.surfaceAlias = {
      name: 'surface/card',
      kind: 'color',
      collection: 'semantic',
      values: { Light: { alias: 'publicBase' } },
    }

    const docJson = JSON.parse(exportDocumentTokens(doc).json) as Record<string, any>
    const colIds = docJson.collections.map((c: { id: string }) => c.id)
    expect(colIds).toEqual(['primitives', 'semantic'])
    expect(colIds).not.toContain('colHidden')

    const primitivesCol = docJson.collections.find((c: { id: string }) => c.id === 'primitives')
    expect(primitivesCol.variables.Light.secret).toBeUndefined()
    expect(primitivesCol.variables.Light.base.surface.$value).toEqual({
      colorSpace: 'srgb',
      components: [1, 1, 1],
      alpha: 1,
    })

    const semanticCol = docJson.collections.find((c: { id: string }) => c.id === 'semantic')
    // Alias to hidden variable in another collection inline-resolves instead of dangling "{Primitives.secret.brand}"
    expect(semanticCol.variables.Light.accent.primary).toMatchObject({
      $type: 'color',
      $value: { colorSpace: 'srgb', components: [1, 0, 0.333333], alpha: 1 },
    })
    expect(semanticCol.variables.Light.accent.primary.$extensions['com.futureox.alias']).toBeUndefined()
    // Alias to variable inside hidden collection inline-resolves instead of dangling "{InternalPrivate.private.accent}"
    expect(semanticCol.variables.Light.accent['from-hidden-col']).toMatchObject({
      $type: 'color',
      $value: { colorSpace: 'srgb', components: [0, 0.666667, 0.533333], alpha: 1 },
    })
    expect(semanticCol.variables.Light.accent['from-hidden-col'].$extensions['com.futureox.alias']).toBeUndefined()
    // Cross-collection alias to visible variable in visible collection stays an external DTCG alias
    expect(semanticCol.variables.Light.surface.card.$value).toBe('{Primitives.base.surface}')

    // Single-collection exportLibraryTokens agrees with exportDocumentTokens
    const libJson = JSON.parse(exportLibraryTokens(doc, 'semantic').json) as Record<string, any>
    expect(libJson.variables.Light.accent.primary.$value).toEqual({
      colorSpace: 'srgb',
      components: [1, 0, 0.333333],
      alpha: 1,
    })
    expect(libJson.variables.Light.accent['from-hidden-col'].$value).toEqual({
      colorSpace: 'srgb',
      components: [0, 0.666667, 0.533333],
      alpha: 1,
    })

    // CSS document export also omits hidden collections and inline-resolves literal colors
    const docCss = exportDocumentTokensCss(doc).css
    expect(docCss).not.toContain('InternalPrivate')
    expect(docCss).not.toContain('secret-brand')
    expect(docCss).toContain('--Semantic-accent-primary: #ff0055;')
    expect(docCss).toContain('--Semantic-accent-from-hidden-col: #00aa88;')
    expect(docCss).toContain('--Semantic-surface-card: var(--Primitives-base-surface);')

    // Explicit opt-in includeHidden: true exports hidden collections and preserves aliases
    const withHidden = JSON.parse(exportDocumentTokens(doc, { includeHidden: true }).json) as Record<string, any>
    expect(withHidden.collections.map((c: { id: string }) => c.id)).toEqual(['colHidden', 'primitives', 'semantic'])
    const withHiddenSemantic = withHidden.collections.find((c: { id: string }) => c.id === 'semantic')
    expect(withHiddenSemantic.variables.Light.accent.primary.$value).toBe('{Primitives.secret.brand}')
    expect(withHiddenSemantic.variables.Light.accent['from-hidden-col'].$value).toBe('{InternalPrivate.private.accent}')
  })

  test('dtcgTypeForVariable matches target easing $type across named presets, cubic-bezier, multi-mode, and multi-hop aliases', () => {
    const doc = blank('Easing Aliases')
    doc.schemaVersion = 42
    const system = (doc.designSystem = emptySystem())
    system.collections.motion = { name: 'Motion', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    system.collections.other = { name: 'External', modes: ['Default'], defaultMode: 'Default' }
    system.activeModes = { motion: 'Light', other: 'Default' }
    system.variables.vNamed = {
      name: 'curve/named',
      kind: 'easing',
      collection: 'motion',
      values: { Light: 'spring', Dark: 'cubic-bezier(0.2, 0, 0.2, 1)' },
    }
    system.variables.vAlias1 = {
      name: 'curve/alias1',
      kind: 'easing',
      collection: 'motion',
      values: { Light: { alias: 'vNamed' }, Dark: { alias: 'vNamed' } },
    }
    system.variables.vAlias2 = {
      name: 'curve/alias2',
      kind: 'easing',
      collection: 'motion',
      values: { Light: { alias: 'vAlias1' }, Dark: { alias: 'vAlias1' } },
    }
    system.variables.vExtNamed = {
      name: 'ext/spring',
      kind: 'easing',
      collection: 'other',
      values: { Default: 'ease-in-out' },
    }
    system.variables.vCrossAlias = {
      name: 'curve/cross',
      kind: 'easing',
      collection: 'motion',
      values: { Light: { alias: 'vExtNamed' }, Dark: { alias: 'vExtNamed' } },
    }

    const root = JSON.parse(exportLibraryTokens(doc, 'motion').json) as Record<string, any>
    expect(root.variables.Light.curve.named.$type).toBe('com.futureox.easing')
    expect(root.variables.Light.curve.alias1.$type).toBe('com.futureox.easing')
    expect(root.variables.Light.curve.alias1.$value).toBe('{variables.Light.curve.named}')
    expect(root.variables.Light.curve.alias2.$type).toBe('com.futureox.easing')
    expect(root.variables.Light.curve.cross.$type).toBe('com.futureox.easing')
    expect(root.variables.Light.curve.cross.$value).toBe('{External.ext.spring}')

    expect(root.variables.Dark.curve.named.$type).toBe('cubicBezier')
    expect(root.variables.Dark.curve.alias1.$type).toBe('cubicBezier')
    expect(root.variables.Dark.curve.alias2.$type).toBe('cubicBezier')
  })

  test('readStyleOwnership excludes foreignSwatches from local document styles and fails closed on malformed tables', () => {
    const doc = blank('Foreign Swatches')
    doc.schemaVersion = 42
    const system = (doc.designSystem = emptySystem())
    system.collections.theme = { name: 'Theme', modes: ['Light'], defaultMode: 'Light' }
    system.activeModes = { theme: 'Light' }
    system.variables.c = { name: 'color/a', kind: 'color', collection: 'theme', values: { Light: '#112233' } }
    system.styles.sLocalPaint = { name: 'Local/Paint', kind: 'paint', value: [paint('#224466')] }
    system.styles.sForeignSwatch = { name: 'External/Swatch', kind: 'paint', value: [paint('#ff5500')] }
    system.styles['aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'] = {
      name: 'External/UpperUUIDSwatch',
      kind: 'paint',
      value: [paint('#00ffaa')],
    }
    system.sketchContainers = {
      foreignSwatches: [
        { libraryID: 'LIB-1', remoteSwatchID: 'R-1', localSwatch: { do_objectID: 'sForeignSwatch', name: 'Swatch' } },
        { libraryID: 'LIB-1', remoteSwatchID: 'R-2', localSwatch: { do_objectID: 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE', name: 'UUIDSwatch' } },
      ],
    }

    const docRoot = JSON.parse(exportDocumentTokens(doc).json) as Record<string, any>
    expect(docRoot.styles.paint.Local.Paint).toBeDefined()
    expect(docRoot.styles.paint.External).toBeUndefined()
    expect(docRoot.$extensions['com.futureox.libraryTokens'].styles.counts.paint).toBe(1)

    const libRoot = JSON.parse(exportLibraryTokens(doc, 'theme').json) as Record<string, any>
    expect(libRoot.styles.paint.Local.Paint).toBeDefined()
    expect(libRoot.styles.paint.External).toBeUndefined()

    // Malformed foreignSwatches fails closed
    system.sketchContainers.foreignSwatches = 'bad-table'
    expect(() => exportDocumentTokens(doc)).toThrow(LibraryTokenExportError)
  })

  test('encodeColor decodes 8-digit, 4-digit, and 3-digit hex colors with alpha parity across JSON and CSS exports', () => {
    const doc = blank('Hex Alpha Parity')
    doc.schemaVersion = 42
    const system = (doc.designSystem = emptySystem())
    system.collections.theme = { name: 'Theme', modes: ['Light'], defaultMode: 'Light' }
    system.activeModes = { theme: 'Light' }
    system.variables.scrim = { name: 'overlay/scrim', kind: 'color', collection: 'theme', values: { Light: '#11223380' } }
    system.variables.short4 = { name: 'overlay/short4', kind: 'color', collection: 'theme', values: { Light: '#f08c' } }
    system.variables.short3 = { name: 'overlay/short3', kind: 'color', collection: 'theme', values: { Light: '#abc' } }

    const json = JSON.parse(exportLibraryTokens(doc, 'theme').json) as Record<string, any>
    expect(json.variables.Light.overlay.scrim).toMatchObject({
      $type: 'color',
      $value: { colorSpace: 'srgb', components: [0.066667, 0.133333, 0.2], alpha: 0.501961 },
    })
    expect(json.variables.Light.overlay.short4).toMatchObject({
      $type: 'color',
      $value: { colorSpace: 'srgb', components: [1, 0, 0.533333], alpha: 0.8 },
    })
    expect(json.variables.Light.overlay.short3).toMatchObject({
      $type: 'color',
      $value: { colorSpace: 'srgb', components: [0.666667, 0.733333, 0.8], alpha: 1 },
    })

    const css = exportLibraryTokensCss(doc, 'theme').css
    expect(css).toContain('--overlay-scrim: #11223380;')
    expect(css).toContain('--overlay-short4: #f08c;')
    expect(css).toContain('--overlay-short3: #abc;')

    // Invalid hex lengths remain rejected fail-closed
    system.variables.bad = { name: 'overlay/bad', kind: 'color', collection: 'theme', values: { Light: '#12345' } }
    expect(() => exportLibraryTokens(doc, 'theme')).toThrow(LibraryTokenExportError)
  })
})

describe('#7554 command search & quick actions against real Rust WASM Editor (command-search.ts)', () => {
  const figmaContext: ShortcutContext = { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma' }

  test('effect: clear detaches styleRefs.effects and removes effects.* bindings without Rust snap-back or errors', async () => {
    const doc = blank('Clear Effects')
    doc.schemaVersion = 42
    const system = (doc.designSystem = emptySystem())
    system.collections.c = { name: 'Tokens', modes: ['Light'], defaultMode: 'Light' }
    system.activeModes = { c: 'Light' }
    system.variables.vRadius = { name: 'fx/radius', kind: 'number', collection: 'c', values: { Light: 12 } }
    system.variables.vWidth = { name: 'size/w', kind: 'number', collection: 'c', values: { Light: 120 } }
    system.styles['st-fx'] = { name: 'Elevation/Card', kind: 'effect', value: [effect('shadow')] }

    const styled = node('rectangle', 10, 10, 120, 80)
    styled.effects = [effect('shadow')]
    styled.styleRefs = { effects: 'st-fx' }

    const bound = node('rectangle', 150, 10, 120, 80)
    bound.effects = [effect('blur')]
    bound.bindings = { 'effects.0.radius': 'vRadius', width: 'vWidth' }

    doc.nodes = { [styled.id]: styled, [bound.id]: bound }
    doc.pages[0].children = [styled.id, bound.id]

    const editor = new Editor(doc)
    editors.push(editor)

    // 1. Clear effects on layer linked to shared effect style -> must detach styleRefs.effects & stay cleared!
    editor.select([styled.id])
    const clearEntry1 = commandSearchEntries(editor, figmaContext, 'en').find(e => e.id === 'effect-clear-all')!
    expect(clearEntry1.disabled).toBe(false)
    await runCommandSearch(editor, clearEntry1, figmaContext)
    expect(editor.state.doc.nodes[styled.id].effects).toEqual([])
    expect(editor.state.doc.nodes[styled.id].styleRefs?.effects).toBeUndefined()
    // Undo cleanly restores shared style and effect
    editor.undo()
    expect(editor.state.doc.nodes[styled.id].effects).toHaveLength(1)
    expect(editor.state.doc.nodes[styled.id].styleRefs?.effects).toBe('st-fx')

    // 2. Clear effects on layer with effects.0.radius binding -> must drop effects.* binding and keep unrelated width binding!
    editor.select([bound.id])
    const clearEntry2 = commandSearchEntries(editor, figmaContext, 'en').find(e => e.id === 'effect-clear-all')!
    expect(clearEntry2.disabled).toBe(false)
    await runCommandSearch(editor, clearEntry2, figmaContext)
    expect(editor.state.doc.nodes[bound.id].effects).toEqual([])
    expect(editor.state.doc.nodes[bound.id].bindings?.['effects.0.radius']).toBeUndefined()
    expect(editor.state.doc.nodes[bound.id].bindings?.width).toBe('vWidth')
  })

  test('bind-variable enforces variable.scopes and requires solid fills/strokes in both listing and execution', async () => {
    const doc = blank('Variable Scopes')
    doc.schemaVersion = 42
    const system = (doc.designSystem = emptySystem())
    system.collections.c = { name: 'Tokens', modes: ['Light'], defaultMode: 'Light' }
    system.activeModes = { c: 'Light' }
    system.variables.vStrokeColor = {
      name: 'stroke/primary',
      kind: 'color',
      collection: 'c',
      scopes: ['STROKE_COLOR'],
      values: { Light: '#112233' },
    }
    system.variables.vFillColor = {
      name: 'fill/shape',
      kind: 'color',
      collection: 'c',
      scopes: ['SHAPE_FILL'],
      values: { Light: '#445566' },
    }
    system.variables.vFrameFill = {
      name: 'fill/frame',
      kind: 'color',
      collection: 'c',
      scopes: ['FRAME_FILL'],
      values: { Light: '#eeeeee' },
    }
    system.variables.vCornerRadius = {
      name: 'radius/md',
      kind: 'number',
      collection: 'c',
      scopes: ['CORNER_RADIUS'],
      values: { Light: 8 },
    }
    system.variables.vWidth = {
      name: 'size/width',
      kind: 'number',
      collection: 'c',
      scopes: ['WIDTH_HEIGHT'],
      values: { Light: 200 },
    }
    system.variables.vAnyColor = {
      name: 'color/any',
      kind: 'color',
      collection: 'c',
      values: { Light: '#ff0000' },
    }

    const fillOnlyRect = node('rectangle', 0, 0, 100, 60)
    fillOnlyRect.fills = [paint('#cccccc')]
    fillOnlyRect.strokes = []

    const fillAndStrokeRect = node('rectangle', 120, 0, 100, 60)
    fillAndStrokeRect.fills = [paint('#cccccc')]
    fillAndStrokeRect.strokes = [stroke('#000000', 2)]

    const gradRect = node('rectangle', 240, 0, 100, 60)
    gradRect.fills = [{ ...paint('#ff0000', 'linear'), stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }] }]
    gradRect.strokes = []

    const gradWithSolidStroke = node('rectangle', 360, 0, 100, 60)
    gradWithSolidStroke.fills = [{ ...paint('#ff0000', 'radial'), stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#00ff00' }] }]
    gradWithSolidStroke.strokes = [stroke('#222222', 2)]

    const frame = node('frame', 0, 100, 200, 120)
    frame.fills = [paint('#ffffff')]

    doc.nodes = {
      [fillOnlyRect.id]: fillOnlyRect,
      [fillAndStrokeRect.id]: fillAndStrokeRect,
      [gradRect.id]: gradRect,
      [gradWithSolidStroke.id]: gradWithSolidStroke,
      [frame.id]: frame,
    }
    doc.pages[0].children = [fillOnlyRect.id, fillAndStrokeRect.id, gradRect.id, gradWithSolidStroke.id, frame.id]

    const editor = new Editor(doc)
    editors.push(editor)

    // 1. Fill-only rectangle rejects STROKE_COLOR, FRAME_FILL, and CORNER_RADIUS; accepts SHAPE_FILL and WIDTH_HEIGHT
    editor.select([fillOnlyRect.id])
    const entriesFillOnly = commandSearchEntries(editor, figmaContext, 'en')
    const byId = (entries: ReturnType<typeof commandSearchEntries>, id: string) => entries.find(e => e.id === id)!
    expect(byId(entriesFillOnly, 'bind-variable-vStrokeColor').disabled).toBe(true)
    expect(byId(entriesFillOnly, 'bind-variable-vFrameFill').disabled).toBe(true)
    expect(byId(entriesFillOnly, 'bind-variable-vCornerRadius').disabled).toBe(true)
    expect(byId(entriesFillOnly, 'bind-variable-vFillColor').disabled).toBe(false)
    expect(byId(entriesFillOnly, 'bind-variable-vWidth').disabled).toBe(false)

    // Even forced execution fails closed without binding disallowed scopes
    const vBefore = editor.state.version
    await runCommandSearch(editor, { ...byId(entriesFillOnly, 'bind-variable-vStrokeColor'), disabled: false }, figmaContext)
    await runCommandSearch(editor, { ...byId(entriesFillOnly, 'bind-variable-vCornerRadius'), disabled: false }, figmaContext)
    await runCommandSearch(editor, { ...byId(entriesFillOnly, 'bind-variable-vFrameFill'), disabled: false }, figmaContext)
    expect(editor.state.version).toBe(vBefore)
    expect(editor.state.doc.nodes[fillOnlyRect.id].bindings).toBeUndefined()

    // Allowed scopes bind cleanly
    await runCommandSearch(editor, byId(entriesFillOnly, 'bind-variable-vFillColor'), figmaContext)
    await runCommandSearch(editor, byId(entriesFillOnly, 'bind-variable-vWidth'), figmaContext)
    expect(editor.state.doc.nodes[fillOnlyRect.id].bindings).toEqual({
      'fills.0.color': 'vFillColor',
      width: 'vWidth',
    })

    // 2. Rectangle with both solid fill and solid stroke: STROKE_COLOR falls through to strokes.0.paint.color
    editor.select([fillAndStrokeRect.id])
    const entriesBoth = commandSearchEntries(editor, figmaContext, 'en')
    expect(byId(entriesBoth, 'bind-variable-vStrokeColor').disabled).toBe(false)
    await runCommandSearch(editor, byId(entriesBoth, 'bind-variable-vStrokeColor'), figmaContext)
    expect(editor.state.doc.nodes[fillAndStrokeRect.id].bindings).toEqual({ 'strokes.0.paint.color': 'vStrokeColor' })

    // 3. Linear gradient fill (no stroke) rejects color variables in both listing and forced execution
    editor.select([gradRect.id])
    const entriesGrad = commandSearchEntries(editor, figmaContext, 'en')
    expect(byId(entriesGrad, 'bind-variable-vAnyColor').disabled).toBe(true)
    expect(byId(entriesGrad, 'bind-variable-vFillColor').disabled).toBe(true)
    const vGradBefore = editor.state.version
    await runCommandSearch(editor, { ...byId(entriesGrad, 'bind-variable-vAnyColor'), disabled: false }, figmaContext)
    expect(editor.state.version).toBe(vGradBefore)
    expect(editor.state.doc.nodes[gradRect.id].bindings).toBeUndefined()

    // 4. Radial gradient fill + solid stroke skips gradient fill and binds solid stroke color
    editor.select([gradWithSolidStroke.id])
    const entriesGradStroke = commandSearchEntries(editor, figmaContext, 'en')
    expect(byId(entriesGradStroke, 'bind-variable-vAnyColor').disabled).toBe(false)
    await runCommandSearch(editor, byId(entriesGradStroke, 'bind-variable-vAnyColor'), figmaContext)
    expect(editor.state.doc.nodes[gradWithSolidStroke.id].bindings).toEqual({ 'strokes.0.paint.color': 'vAnyColor' })

    // 5. Frame accepts FRAME_FILL
    editor.select([frame.id])
    const entriesFrame = commandSearchEntries(editor, figmaContext, 'en')
    expect(byId(entriesFrame, 'bind-variable-vFrameFill').disabled).toBe(false)
    await runCommandSearch(editor, byId(entriesFrame, 'bind-variable-vFrameFill'), figmaContext)
    expect(editor.state.doc.nodes[frame.id].bindings).toEqual({ 'fills.0.color': 'vFrameFill' })
  })

  test('paint: fill: add disables and fails closed on line, connector, and slice layers while still working on shapes', async () => {
    const doc = blank('No Solid Fill Layers')
    doc.schemaVersion = 42
    const line = node('line', 0, 0, 100, 1)
    line.fills = []
    line.strokes = [stroke('#000000', 2)]
    const connector = node('vector', 0, 40, 100, 40)
    connector.fills = []
    connector.strokes = [stroke('#000000', 2)]
    connector.network = {
      fillRule: 'nonzero',
      vertices: [{ id: 'c0', x: 0, y: 0 }, { id: 'c1', x: 100, y: 40 }],
      edges: [{ id: 'ce0', from: 'c0', to: 'c1' }],
    }
    connector.connector = {
      from: { point: { x: 0, y: 40 } },
      to: { point: { x: 100, y: 80 } },
      style: 'straight',
    }
    const rect = node('rectangle', 0, 80, 60, 40)
    rect.fills = []
    const slice = node('slice', 0, 140, 60, 40)
    doc.nodes = { [line.id]: line, [connector.id]: connector, [rect.id]: rect, [slice.id]: slice }
    doc.pages[0].children = [line.id, connector.id, rect.id, slice.id]

    const editor = new Editor(doc)
    editors.push(editor)

    for (const unsupported of [line, connector, slice]) {
      editor.select([unsupported.id])
      const addFill = commandSearchEntries(editor, figmaContext, 'en').find(e => e.id === 'style-add-fill')!
      expect(addFill.disabled, unsupported.kind).toBe(true)
      const versionBefore = editor.state.version
      await runCommandSearch(editor, { ...addFill, disabled: false }, figmaContext)
      expect(editor.state.version, unsupported.kind).toBe(versionBefore)
      expect(editor.state.doc.nodes[unsupported.id].fills, unsupported.kind).toEqual([])
    }

    // Mixed selection [rect, line]: only rect gets a fill; line stays untouched
    editor.select([rect.id, line.id])
    const mixedAddFill = commandSearchEntries(editor, figmaContext, 'en').find(e => e.id === 'style-add-fill')!
    expect(mixedAddFill.disabled).toBe(false)
    await runCommandSearch(editor, mixedAddFill, figmaContext)
    expect(editor.state.doc.nodes[rect.id].fills).toHaveLength(1)
    expect(editor.state.doc.nodes[line.id].fills).toEqual([])
  })
})

describe('#7555 export metadata & slice export target (export-metadata.ts)', () => {
  test('setSketchExportSize fails closed on non-finite, non-positive, non-integer absolute, and out-of-bounds values', () => {
    const doc = blank('Export Size Guards')
    const box = node('rectangle', 0, 0, 100, 80)
    box.exportSettings = [{ id: uid(), format: 'png', scale: 2, suffix: '@2x' }]
    doc.nodes[box.id] = box
    doc.pages[0].children = [box.id]

    const maxSide = resourceLimits().maxExportSide
    const invalidInputs = [
      { unit: 'x' as const, value: -2 },
      { unit: 'x' as const, value: 0 },
      { unit: 'x' as const, value: Number.NaN },
      { unit: 'x' as const, value: Number.POSITIVE_INFINITY },
      { unit: 'x' as const, value: 129 },
      { unit: 'w' as const, value: 0 },
      { unit: 'w' as const, value: -64 },
      { unit: 'w' as const, value: Number.NaN },
      { unit: 'w' as const, value: 128.5 },
      { unit: 'w' as const, value: maxSide + 1 },
      { unit: 'h' as const, value: 0 },
      { unit: 'h' as const, value: maxSide + 1 },
    ]
    for (const invalid of invalidInputs) {
      expect(() => setSketchExportSize(doc, box, 0, invalid), JSON.stringify(invalid)).toThrow()
      expect(box.exportSettings[0].scale).toBe(2)
      expect(readSketchExportSize(doc, box, 0)).toEqual({ unit: 'x', value: 2 })
    }

    // Valid absolute and multiplier sizes still work and round-trip cleanly
    setSketchExportSize(doc, box, 0, { unit: 'w', value: 512 })
    expect(readSketchExportSize(doc, box, 0)).toEqual({ unit: 'w', value: 512 })
    setSketchExportSize(doc, box, 0, { unit: 'x', value: 0.5 })
    expect(readSketchExportSize(doc, box, 0)).toEqual({ unit: 'x', value: 0.5 })
  })

  test('sketchExportScale guards against zero/non-positive/non-finite target extents and never returns Infinity or NaN', () => {
    const hLine = { x: 0, y: 0, width: 100, height: 0 }
    const vLine = { x: 0, y: 0, width: 0, height: 100 }
    const empty = { x: 0, y: 0, width: 0, height: 0 }
    expect(() => sketchExportScale({ unit: 'h', value: 64 }, hLine)).toThrow()
    expect(() => sketchExportScale({ unit: 'w', value: 64 }, vLine)).toThrow()
    expect(() => sketchExportScale({ unit: 'h', value: 0 }, empty)).toThrow()
    expect(() => sketchExportScale({ unit: 'x', value: Number.NaN }, { x: 0, y: 0, width: 100, height: 100 })).toThrow()
    expect(() => sketchExportScale({ unit: 'w', value: 64 }, { x: 0, y: 0, width: -10, height: 50 })).toThrow()

    expect(sketchExportScale({ unit: 'w', value: 200 }, hLine)).toBe(2)
    expect(sketchExportScale({ unit: 'h', value: 50 }, vLine)).toBe(0.5)
    expect(sketchExportScale({ unit: 'x', value: 3 }, empty)).toBe(3)
  })

  test('formatLayerExportPath preserves scale prefix for generic directory-only prefixes while keeping density folders and sanitization intact', () => {
    // Generic directory prefix preserves scale prefix for != 1 so 1x and 2x never collide
    expect(formatLayerExportPath('Button', { format: 'png', scale: 1, suffix: 'assets/' }, 'prefix')).toBe('assets/Button.png')
    expect(formatLayerExportPath('Button', { format: 'png', scale: 2, suffix: 'assets/' }, 'prefix')).toBe('assets/2x_Button.png')
    expect(formatLayerExportPath('Nav/Button', { format: 'png', scale: 2, suffix: 'assets/' }, 'prefix')).toBe('assets/Nav/2x_Button.png')

    // Android density and explicit scale directories keep bare filenames
    expect(formatLayerExportPath('Button', { format: 'png', scale: 2, suffix: 'xhdpi/' }, 'prefix')).toBe('xhdpi/Button.png')
    expect(formatLayerExportPath('icon', { format: 'png', scale: 2, suffix: 'drawable-xhdpi/' }, 'prefix')).toBe('drawable-xhdpi/icon.png')
    expect(formatLayerExportPath('Button', { format: 'png', scale: 2, suffix: 'icons/2x/' }, 'prefix')).toBe('icons/2x/Button.png')

    // Path traversal and Windows reserved-name sanitization remain intact
    expect(formatLayerExportPath('icons/../secret', { format: 'png', scale: 1, suffix: '' })).toBe('icons/secret.png')
    expect(formatLayerExportPath('btn', { format: 'png', scale: 1, suffix: '../../evil/' }, 'prefix')).toBe('evil/btn.png')
    expect(formatLayerExportPath('CON', { format: 'png', scale: 1, suffix: '' })).toBe('CON_.png')
  })

  test('sliceExportTarget carries includePageBackground consistently with sliceRegionTarget in Figma mode and Figma documents', () => {
    const doc = blank('Slice Page Bg')
    doc.pages[0].background = '#ffe4b5'
    const slice = node('slice', 10, 20, 120, 80)
    doc.nodes[slice.id] = slice
    doc.pages[0].children = [slice.id]

    const regionTarget = sliceRegionTarget(doc, { x: 10, y: 20, width: 120, height: 80 }, {
      selectedSliceId: slice.id,
      figmaMode: true,
    })
    expect(regionTarget.includePageBackground).toBe(true)

    // Both boolean and options-object forms match sliceRegionTarget
    expect(sliceExportTarget(doc, slice.id, true).includePageBackground).toBe(true)
    expect(sliceExportTarget(doc, slice.id, { figmaMode: true }).includePageBackground).toBe(true)

    // Default Sketch/non-Figma mode stays transparent
    expect(sliceExportTarget(doc, slice.id).includePageBackground).toBeUndefined()

    // Page showInExports: false disables includePageBackground in both paths
    setPageShowsBackgroundInExports(doc, doc.pages[0].id, false)
    expect(sliceExportTarget(doc, slice.id, true).includePageBackground).toBeUndefined()
    expect(sliceRegionTarget(doc, { x: 10, y: 20, width: 120, height: 80 }, {
      selectedSliceId: slice.id,
      figmaMode: true,
    }).includePageBackground).toBeUndefined()

    // Trimmed slice disables includePageBackground even when showInExports is true
    setPageShowsBackgroundInExports(doc, doc.pages[0].id, true)
    setSketchExportTrim(doc, slice, true)
    expect(sliceExportTarget(doc, slice.id, true).includePageBackground).toBeUndefined()

    // Figma-imported document (figReceipt source='figma') carries includePageBackground even with default arg
    const figDoc: DesignDocument = blank('Imported Fig')
    figDoc.pages[0].background = '#ffffff'
    const figSlice = node('slice', 0, 0, 64, 64)
    figDoc.nodes[figSlice.id] = figSlice
    figDoc.pages[0].children = [figSlice.id]
    figDoc.designSystem = emptySystem()
    figDoc.designSystem.sketchContainers = { figDocument: { source: 'figma' } }
    expect(sliceExportTarget(figDoc, figSlice.id).includePageBackground).toBe(true)
  })
})

describe('#7556 shortcut profiles (Dev Mode), app menu bar unique IDs, and Sketch outline gate', () => {
  test('figmaDev: true excludes all mutating shortcuts and has zero collisions across all 15 layouts x 3 platforms', () => {
    const mutatingCommands = [
      'group', 'ungroup', 'delete', 'delete-and-heal', 'duplicate', 'undo', 'redo',
      'cut', 'paste', 'paste-over-selection', 'paste-to-replace', 'paste-properties',
      'rename', 'frame-selection', 'auto-layout', 'remove-auto-layout', 'suggest-auto-layout',
      'create-component', 'detach-instance', 'convert-to-slot',
      'boolean-union', 'boolean-subtract', 'boolean-intersect', 'boolean-exclude',
      'toggle-text-bold', 'toggle-text-italic', 'toggle-text-underline', 'toggle-text-strikethrough',
      'swap-fills-and-strokes', 'remove-fill', 'remove-stroke', 'outline-stroke',
      'join-paths', 'smooth-join', 'flatten', 'mask-selection', 'opacity-digit',
      'toggle-lock', 'toggle-visibility', 'flip-horizontal', 'flip-vertical',
      'bring-forward', 'send-backward', 'bring-to-front', 'send-to-back',
      'resize-width-increase', 'resize-height-decrease', 'open-layer-find-replace',
    ]

    for (const keyboardLayout of FIGMA_KEYBOARD_LAYOUTS.map(entry => entry.id)) {
      for (const platform of ['mac', 'windows', 'linux'] as const) {
        for (const desktop of [true, false]) {
          const ctx: ShortcutContext = {
            profile: 'figma-like',
            platform,
            desktop,
            uiMode: 'figma',
            keyboardLayout,
            figmaDev: true,
          }
          const bindings = shortcutBindings(ctx)
          const commands = new Set(bindings.map(b => b.command))
          for (const forbidden of mutatingCommands) {
            expect(commands.has(forbidden as never), `${keyboardLayout}/${platform}/${desktop}: ${forbidden}`).toBe(false)
          }
          // Essential read-only / inspect / navigation / exit-dev shortcuts remain bound
          expect(commands.has('toggle-dev-mode')).toBe(true)
          expect(commands.has('copy')).toBe(true)
          expect(commands.has('select-all')).toBe(true)
          expect(commands.has('zoom-100')).toBe(true)
          expect(commands.has('set-tool-annotate')).toBe(true)
          expect(commands.has('open-command-search')).toBe(true)
          expect(commands.has('toggle-outlines')).toBe(true)

          // Zero same-context collisions
          const bySignature = new Map<string, Set<string>>()
          for (const binding of bindings) {
            const sig = shortcutComboSignature(binding.combo, platform)
            if (!sig) continue
            const owners = bySignature.get(sig) ?? new Set<string>()
            owners.add(binding.command)
            bySignature.set(sig, owners)
          }
          const collisions = [...bySignature.entries()].filter(([, owners]) => owners.size > 1)
          expect(collisions, `${keyboardLayout}/${platform}/${desktop}`).toEqual([])
        }
      }
    }

    const macDev: ShortcutContext = { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma', figmaDev: true }
    expect(resolveShortcut(keyEvent('g', { metaKey: true }), macDev)).toBeNull()
    expect(resolveShortcut(keyEvent('Backspace'), macDev)).toBeNull()
    expect(resolveShortcut(keyEvent('d', { metaKey: true }), macDev)).toBeNull()
    expect(resolveShortcut(keyEvent('D', { code: 'KeyD', shiftKey: true }), macDev)?.command).toBe('toggle-dev-mode')
    expect(resolveShortcut(keyEvent('c', { metaKey: true }), macDev)?.command).toBe('copy')
  })

  test('buildAppMenuBarModel produces globally unique item ids in both Figma and Sketch modes while preserving commands', () => {
    for (const mode of ['figma', 'sketch'] as const) {
      const menus = buildAppMenuBarModel(mode)
      const seen = new Map<string, string>()
      const duplicates: string[] = []
      for (const menu of menus) {
        for (const item of menu.items) {
          if (item.type !== 'command') continue
          if (seen.has(item.id)) duplicates.push(`${menu.id}:${item.id} (first in ${seen.get(item.id)})`)
          else seen.set(item.id, menu.id)
        }
      }
      expect(duplicates, mode).toEqual([])
    }

    // Figma keeps outline-stroke command in both Object and Vector menus with distinct IDs
    const figma = buildAppMenuBarModel('figma')
    const figmaOutlineItems = figma.flatMap(m => m.items.filter(i => i.type === 'command' && i.command === 'outline-stroke'))
    expect(figmaOutlineItems).toHaveLength(2)

    // Sketch keeps all dual-entry commands intact with distinct IDs
    const sketch = buildAppMenuBarModel('sketch')
    for (const command of ['select-containing-symbol', 'set-tool-text', 'outline-stroke', 'command-search'] as const) {
      const matches = sketch.flatMap(m => m.items.filter(i => i.type === 'command' && i.command === command))
      expect(matches.length, command).toBe(2)
    }
  })

  test('command-search.ts enables toggle-outlines in Sketch mode consistently with shortcut-profiles.ts', async () => {
    interfacePreference.set({ uiMode: 'sketch' })
    const doc = blank('Sketch Outlines')
    const rect = node('rectangle', 0, 0, 100, 60)
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = new Editor(doc)
    editors.push(editor)

    const sketchCtx: ShortcutContext = { profile: 'sketch-like', platform: 'mac', desktop: true, uiMode: 'sketch' }
    const entry = commandSearchEntries(editor, sketchCtx, 'en').find(e => e.id === 'toggle-outlines')!
    expect(entry).toBeDefined()
    expect(entry.disabled).toBe(false)
    expect(entry.reason).toBeUndefined()
    expect(editor.state.outlines).toBeFalsy()
    await runCommandSearch(editor, entry, sketchCtx)
    expect(editor.state.outlines).toBe(true)
  })
})
