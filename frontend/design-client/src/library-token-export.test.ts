import { describe, expect, test } from 'vitest'
import { blank, defaultImageAdjust, defaultLayoutGrid, defaultTextStyle, effect, paint, stroke } from './model'
import { emptySystem } from './design-system'
import {
  LibraryTokenExportError,
  exportLibraryTokens,
  libraryTokenExportErrorMessage,
} from './library-token-export'

function expectCode(run: () => unknown, code: string) {
  try {
    run()
    throw new Error('expected export to fail')
  } catch (error) {
    expect(error).toBeInstanceOf(LibraryTokenExportError)
    expect((error as LibraryTokenExportError).code).toBe(code)
  }
}

function tokenPaths(node: Record<string, unknown>, prefix: string[] = []): string[] {
  const out: string[] = []
  for (const [key, value] of Object.entries(node)) {
    if (key.startsWith('$')) continue
    const next = [...prefix, key]
    if (value && typeof value === 'object' && !Array.isArray(value) && '$value' in value) out.push(next.join('/'))
    else if (value && typeof value === 'object' && !Array.isArray(value)) out.push(...tokenPaths(value as Record<string, unknown>, next))
  }
  return out
}

function baseSystem(modes = ['Light', 'Dark']) {
  const doc = blank('Tokens')
  doc.schemaVersion = 42
  doc.designSystem = emptySystem()
  const system = doc.designSystem
  system.collections.theme = { name: 'Theme', modes, defaultMode: modes[0] }
  system.activeModes.theme = modes[0]
  return { doc, system }
}

describe('library token export variables', () => {
  test('export covers all modes, aliases, units, easing, display-p3 and extensions in deterministic order', () => {
    const { doc, system } = baseSystem()
    doc.colorManagement = { documentSpace: 'display-p3', referenceWhiteNits: 203, peakLuminanceNits: 1000 }
    system.collections.other = { name: 'Other', modes: ['Light'], defaultMode: 'Light' }
    system.activeModes.other = 'Light'
    system.variables.otherBrand = {
      name: 'Brand/Primary', kind: 'color', collection: 'other', values: { Light: '#abcdef' },
    }
    system.variables.spacingBase = {
      name: 'Spacing/Base', kind: 'number', collection: 'theme', description: 'Base spacing',
      codeSyntax: { WEB: 'var(--spacing-base)', ANDROID: 'spacing_base', iOS: 'spacingBase' },
      scopes: ['WIDTH_HEIGHT', 'GAP'],
      values: { Light: 16, Dark: 24 },
    }
    system.variables.spacingAlias = {
      name: 'Spacing/Alias', kind: 'number', collection: 'theme',
      values: { Light: { alias: 'spacingBase' }, Dark: 32 },
    }
    system.variables.accent = {
      name: 'Colors/Accent', kind: 'color', collection: 'theme',
      values: { Light: '#ff0000', Dark: 'color(display-p3 0.5 0.25 1 / 0.75)' },
    }
    system.variables.accentAlias = {
      name: 'Colors/Accent Alias', kind: 'color', collection: 'theme',
      values: { Light: { alias: 'accent' }, Dark: { alias: 'accent' } },
    }
    system.variables.crossAlias = {
      name: 'Cross/Alias', kind: 'color', collection: 'theme',
      values: { Light: { alias: 'otherBrand' }, Dark: { alias: 'otherBrand' } },
    }
    system.variables.duration = {
      name: 'Motion/Duration', kind: 'timing', collection: 'theme', values: { Light: 120, Dark: 240 },
    }
    system.variables.curve = {
      name: 'Motion/Curve', kind: 'easing', collection: 'theme',
      values: { Light: 'cubic-bezier(0.2, 0, 0.2, 1)', Dark: 'ease-in' },
    }
    system.variables.flag = {
      name: 'Ready', kind: 'boolean', collection: 'theme', values: { Light: true, Dark: false },
    }
    system.variables.label = {
      name: 'Copy/Label', kind: 'string', collection: 'theme', values: { Light: 'Hello', Dark: 'Night' },
    }
    const before = JSON.stringify(doc)
    const first = exportLibraryTokens(doc, 'theme')
    const second = exportLibraryTokens(doc, 'theme')
    expect(first).toEqual(second)
    expect(first.json).toBe(second.json)
    expect(JSON.stringify(doc)).toBe(before)
    expect(first.fileName).toBe('Theme.document.tokens.json')

    const root = JSON.parse(first.json) as Record<string, any>
    const manifest = root.$extensions['com.futureox.libraryTokens']
    expect(manifest).toMatchObject({
      format: 'forma-library-tokens',
      schemaVersion: 1,
      source: 'document',
      library: null,
      colorSpace: 'display-p3',
      collection: { id: 'theme', name: 'Theme', defaultMode: 'Light', modes: ['Light', 'Dark'] },
      variables: { count: 9, modes: ['Light', 'Dark'] },
    })
    expect(Object.keys(root.$extensions['com.futureox.libraryTokens'].collection)).toEqual([
      'id', 'name', 'defaultMode', 'modes', 'extendsCollectionId', 'inheritanceChain',
    ])
    expect(Object.keys(root.variables)).toEqual(['Light', 'Dark'])
    const lightPaths = tokenPaths(root.variables.Light as Record<string, unknown>)
    expect(lightPaths).toEqual([
      'Colors/Accent', 'Colors/Accent Alias', 'Copy/Label', 'Cross/Alias', 'Motion/Curve',
      'Motion/Duration', 'Ready', 'Spacing/Alias', 'Spacing/Base',
    ])
    expect(tokenPaths(root.variables.Dark as Record<string, unknown>)).toEqual(lightPaths)

    const base = root.variables.Light.Spacing.Base
    expect(base).toEqual({
      $type: 'number',
      $value: 16,
      $description: 'Base spacing',
      $extensions: {
        'com.figma.variableId': 'spacingBase',
        'com.figma.codeSyntax': { WEB: 'var(--spacing-base)', ANDROID: 'spacing_base', iOS: 'spacingBase' },
        'com.figma.scopes': ['WIDTH_HEIGHT', 'GAP'],
      },
    })
    expect(root.variables.Light.Spacing.Alias).toMatchObject({
      $type: 'number',
      $value: '{variables.Light.Spacing.Base}',
      $extensions: { 'com.futureox.alias': { variableId: 'spacingBase', collectionId: 'theme' } },
    })
    expect(root.variables.Dark.Spacing.Alias).toMatchObject({ $type: 'number', $value: 32 })

    expect(root.variables.Light.Colors.Accent).toMatchObject({
      $type: 'color',
      $value: { colorSpace: 'srgb', components: [1, 0, 0], alpha: 1 },
    })
    expect(root.variables.Dark.Colors.Accent).toMatchObject({
      $type: 'color',
      $value: { colorSpace: 'display-p3', components: [0.5, 0.25, 1], alpha: 0.75 },
    })
    expect(root.variables.Dark.Colors['Accent Alias'].$value).toBe('{variables.Dark.Colors.Accent}')
    expect(root.variables.Light.Cross.Alias).toMatchObject({
      $type: 'color',
      $value: '{Other.Brand.Primary}',
      $extensions: {
        'com.futureox.alias': {
          variableId: 'otherBrand', collectionId: 'other', collectionName: 'Other', external: true,
        },
      },
    })
    expect(root.variables.Light.Motion.Duration).toMatchObject({
      $type: 'duration',
      $value: { value: 120, unit: 'ms' },
      $extensions: { 'com.futureox.variableKind': 'timing' },
    })
    expect(root.variables.Light.Motion.Curve).toMatchObject({
      $type: 'cubicBezier',
      $value: [0.2, 0, 0.2, 1],
      $extensions: { 'com.futureox.variableKind': 'easing' },
    })
    expect(root.variables.Dark.Motion.Curve).toMatchObject({
      $type: 'com.futureox.easing',
      $value: { easing: 'ease-in' },
      $extensions: { 'com.futureox.variableKind': 'easing' },
    })
    expect(root.variables.Light.Ready.$value).toBe(true)
    expect(root.variables.Dark.Copy.Label.$value).toBe('Night')
  })

  test('extended collections export inherited effective values, mode fallbacks and explicit overrides', () => {
    const { doc, system } = baseSystem(['Light', 'Dark'])
    system.collections.parent = { name: 'Parent', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    system.collections.child = {
      name: 'Child', modes: ['Light', 'Dark', 'Contrast'], defaultMode: 'Light',
      extendsCollectionId: 'parent',
      overrides: {
        base: { Light: '#112233', Dark: { alias: 'accent' } },
      },
    }
    system.variables.base = {
      name: 'Color/Base', kind: 'color', collection: 'parent',
      values: { Light: '#000000', Dark: '#ffffff' },
    }
    system.variables.accent = {
      name: 'Color/Accent', kind: 'color', collection: 'parent',
      values: { Light: '#aa0000', Dark: '#00aa00' },
    }
    system.variables.size = {
      name: 'Size', kind: 'number', collection: 'parent', values: { Light: 1, Dark: 2 },
    }
    const file = exportLibraryTokens(doc, 'child')
    const root = JSON.parse(file.json) as Record<string, any>
    const manifest = root.$extensions['com.futureox.libraryTokens']
    expect(manifest.collection).toEqual({
      id: 'child', name: 'Child', defaultMode: 'Light', modes: ['Light', 'Dark', 'Contrast'],
      extendsCollectionId: 'parent', inheritanceChain: ['child', 'parent'],
    })
    expect(root.variables.Light.Color.Base.$value).toMatchObject({ colorSpace: 'srgb', components: [0.066667, 0.133333, 0.2], alpha: 1 })
    expect(root.variables.Dark.Color.Base).toMatchObject({
      $type: 'color',
      $value: '{variables.Dark.Color.Accent}',
      $extensions: { 'com.futureox.alias': { variableId: 'accent', collectionId: 'parent' } },
    })
    // Parent has no Contrast mode, so the extended lookup falls back to parent default mode.
    expect(root.variables.Contrast.Color.Base.$value).toMatchObject({ colorSpace: 'srgb', components: [0, 0, 0], alpha: 1 })
    expect(root.variables.Contrast.Color.Accent.$value).toMatchObject({ colorSpace: 'srgb', components: [0.666667, 0, 0], alpha: 1 })
    expect(root.variables.Contrast.Size.$value).toBe(1)
    expect(tokenPaths(root.variables.Contrast as Record<string, unknown>)).toEqual(['Color/Accent', 'Color/Base', 'Size'])
  })
})

describe('library token export styles', () => {
  test('text styles become DTCG typography composites with units, gamut and explicit variable bindings', () => {
    const { doc, system } = baseSystem()
    doc.schemaVersion = 38
    doc.colorManagement = { documentSpace: 'display-p3', referenceWhiteNits: 203, peakLuminanceNits: 1000 }
    system.variables.typeSize = {
      name: 'Type/Size', kind: 'number', collection: 'theme', values: { Light: 16, Dark: 18 },
    }
    system.variables.typeWeight = {
      name: 'Type/Weight', kind: 'number', collection: 'theme', values: { Light: 600, Dark: 700 },
    }
    system.variables.typeColor = {
      name: 'Type/Color', kind: 'color', collection: 'theme',
      values: { Light: 'color(display-p3 0.25 0.5 0.75 / 0.8)', Dark: '#111111' },
    }
    system.styles.body = {
      name: 'Type/Body', kind: 'text',
      value: {
        ...defaultTextStyle(),
        fontId: 'Inter', fallbacks: ['PingFang SC'], weight: 600, italic: true,
        fontSize: 16, lineHeight: 1.5, lineHeightPixels: 24, lineHeightAuto: false, letterSpacing: 0.5,
        paragraphSpacing: 8, paragraphIndent: 4, align: 'center', verticalAlign: 'center',
        wrap: true, wrapStyle: 'pretty', textCase: 'upper', features: ['kern'],
        variations: [{ tag: 'wdth', value: 90 }],
        color: 'color(display-p3 0.25 0.5 0.75 / 0.8)', underline: true, strikethrough: false,
        includeColor: true, includeAlignment: false,
      },
      bindings: { fontSize: 'typeSize', 'textStyle.weight': 'typeWeight' },
    }
    const file = exportLibraryTokens(doc, 'theme')
    const root = JSON.parse(file.json) as Record<string, any>
    const token = root.styles.text.Type.Body
    expect(token.$type).toBe('typography')
    expect(token.$value).toEqual({
      fontFamily: ['Inter', 'PingFang SC'],
      fontSize: { value: 16, unit: 'px' },
      fontWeight: 600,
      letterSpacing: { value: 0.5, unit: 'px' },
      lineHeight: 1.5,
      paragraphSpacing: { value: 8, unit: 'px' },
      paragraphIndent: { value: 4, unit: 'px' },
    })
    const extras = token.$extensions['com.futureox.typography']
    expect(extras).toMatchObject({
      lineHeightPixels: { value: 24, unit: 'px' },
      lineHeightAuto: false,
      lineHeightMode: 'pixel',
      color: { colorSpace: 'display-p3', components: [0.25, 0.5, 0.75], alpha: 0.8 },
      underline: true,
      strikethrough: false,
      includeColor: true,
      includeAlignment: false,
      verticalAlign: 'center',
      textCase: 'upper',
      align: 'center',
      wrap: true,
      wrapStyle: 'pretty',
      italic: true,
      features: ['kern'],
      variations: [{ tag: 'wdth', value: 90 }],
    })
    expect(token.$extensions['com.futureox.styleId']).toBe('body')
    expect(token.$extensions['com.futureox.variableBindings']).toEqual({
      fontSize: {
        variableId: 'typeSize', collectionId: 'theme', name: 'Type/Size',
        references: {
          Light: '{variables.Light.Type.Size}',
          Dark: '{variables.Dark.Type.Size}',
        },
      },
      'textStyle.weight': {
        variableId: 'typeWeight', collectionId: 'theme', name: 'Type/Weight',
        references: {
          Light: '{variables.Light.Type.Weight}',
          Dark: '{variables.Dark.Type.Weight}',
        },
      },
    })
    expect(root.$extensions['com.futureox.libraryTokens'].styles).toEqual({
      source: 'document', count: 1, counts: { text: 1, paint: 0, effect: 0, grid: 0 },
    })
  })

  test('paint, shadow, effect and grid styles use structured composites and never collide with variables', () => {
    const { doc, system } = baseSystem()
    doc.schemaVersion = 42
    doc.colorManagement = { documentSpace: 'display-p3', referenceWhiteNits: 203, peakLuminanceNits: 1000 }
    system.variables.brand = {
      name: 'Brand/Primary', kind: 'color', collection: 'theme',
      values: { Light: '#112233', Dark: '#445566' },
    }
    const shadow = {
      ...effect('shadow'), color: '#223344', opacity: 0.4, radius: 12, x: 1, y: 2, spread: 3,
      shadowKnockout: true, showShadowBehindNode: false,
    }
    const inner = { ...effect('inner-shadow'), color: '#ffffff', opacity: 0.25, radius: 4, x: 0, y: -1, spread: 1 }
    const blur = { ...effect('blur'), radius: 10, opacity: 0.5 }
    system.styles.surface = {
      name: 'Brand/Primary', kind: 'paint',
      value: [
        paint('#ffffff'),
        {
          ...paint('#000000', 'linear'), angle: 45,
          stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: 'color(display-p3 0 1 0 / 0.5)' }],
        },
        {
          ...paint('#ffffff', 'image'), image: 'data:image/png;base64,AAAA', fit: 'contain',
          adjust: { ...defaultImageAdjust(), exposure: 0.1 },
        },
      ],
      strokes: [{
        ...stroke('#334455', 2), dash: '4 2', dashOffset: 1, sideWeights: [1, 2, 3, 4],
        startMarker: 'arrow', widthProfile: [{ position: 0, left: 1, right: 1 }, { position: 1, left: 0, right: 0 }],
      }],
      effects: [shadow],
      sketchCorners: { enabled: true, radii: [4, 4, 4, 4], style: 1, smoothing: 0.6, prefersConcentric: true },
      bindings: { 'fills.0.color': 'brand' },
    }
    system.styles['shadow-card'] = { name: 'Effects/Card', kind: 'effect', value: [shadow, inner] }
    system.styles['blur-soft'] = { name: 'Effects/Soft', kind: 'effect', value: [blur] }
    system.styles['grid-page'] = {
      name: 'Grid/Page', kind: 'grid',
      value: [{
        ...defaultLayoutGrid(), axis: 'column', count: 12, gutter: 20, margin: 24, alignment: 'stretch', sectionSize: 8,
      }],
    }
    system.sketchContainers = {
      sharedStyleFades: {
        surface: {
          enabled: true, radial: false, from: [0.5, 0], to: [0.5, 1], ellipse: 0,
          stops: [{ position: 0, alpha: 1 }, { position: 1, alpha: 0 }],
        },
      },
    }
    const file = exportLibraryTokens(doc, 'theme')
    const root = JSON.parse(file.json) as Record<string, any>
    expect(root.variables.Light.Brand.Primary.$type).toBe('color')
    const paintToken = root.styles.paint.Brand.Primary
    expect(paintToken.$type).toBe('com.futureox.paintStyle')
    expect(paintToken.$value.fills[0]).toMatchObject({
      kind: 'solid', color: { colorSpace: 'srgb', components: [1, 1, 1], alpha: 1 },
    })
    expect(paintToken.$value.fills[1]).toMatchObject({
      kind: 'linear', angle: 45,
      stops: [
        { offset: 0, color: { colorSpace: 'srgb', components: [1, 0, 0], alpha: 1 } },
        { offset: 1, color: { colorSpace: 'display-p3', components: [0, 1, 0], alpha: 0.5 } },
      ],
    })
    expect(paintToken.$value.fills[2]).toMatchObject({
      kind: 'image', image: 'data:image/png;base64,AAAA', fit: 'contain',
      adjust: { exposure: 0.1 },
    })
    expect(paintToken.$value.strokes[0]).toMatchObject({
      width: { value: 2, unit: 'px' },
      align: 'center', lineCap: 'round', lineJoin: 'round',
      dashArray: [{ value: 4, unit: 'px' }, { value: 2, unit: 'px' }],
      dashOffset: { value: 1, unit: 'px' },
      sideWeights: [
        { value: 1, unit: 'px' }, { value: 2, unit: 'px' }, { value: 3, unit: 'px' }, { value: 4, unit: 'px' },
      ],
      startMarker: 'arrow',
      widthProfile: [{ position: 0, left: 1, right: 1 }, { position: 1, left: 0, right: 0 }],
    })
    expect(paintToken.$value.effects[0]).toMatchObject({
      kind: 'shadow', color: { colorSpace: 'srgb', components: [0.133333, 0.2, 0.266667], alpha: 1 },
      opacity: 0.4, blur: { value: 12, unit: 'px' },
      offsetX: { value: 1, unit: 'px' }, offsetY: { value: 2, unit: 'px' },
      spread: { value: 3, unit: 'px' }, shadowKnockout: true, showShadowBehindNode: false,
    })
    expect(paintToken.$value.corners).toEqual({
      enabled: true, radii: [4, 4, 4, 4], style: 1, smoothing: 0.6, prefersConcentric: true,
    })
    expect(paintToken.$value.fade).toEqual({
      enabled: true, radial: false, from: [0.5, 0], to: [0.5, 1], ellipse: 0,
      stops: [{ position: 0, alpha: 1 }, { position: 1, alpha: 0 }],
    })
    expect(paintToken.$extensions['com.futureox.variableBindings']).toEqual({
      'fills.0.color': {
        variableId: 'brand', collectionId: 'theme', name: 'Brand/Primary',
        references: {
          Light: '{variables.Light.Brand.Primary}',
          Dark: '{variables.Dark.Brand.Primary}',
        },
      },
    })

    const shadowToken = root.styles.effect.Effects.Card
    expect(shadowToken.$type).toBe('shadow')
    expect(shadowToken.$value).toHaveLength(2)
    expect(shadowToken.$value[0]).toMatchObject({
      kind: 'shadow', opacity: 0.4, blur: { value: 12, unit: 'px' },
      offsetX: { value: 1, unit: 'px' }, offsetY: { value: 2, unit: 'px' }, spread: { value: 3, unit: 'px' },
    })
    expect(shadowToken.$value[1]).toMatchObject({ kind: 'inner-shadow', inset: true, offsetY: { value: -1, unit: 'px' } })

    const blurToken = root.styles.effect.Effects.Soft
    expect(blurToken.$type).toBe('com.futureox.effectStyle')
    expect(blurToken.$value.effects[0]).toMatchObject({
      kind: 'blur', blur: { value: 10, unit: 'px' },
    })

    const gridToken = root.styles.grid.Grid.Page
    expect(gridToken.$type).toBe('com.futureox.gridStyle')
    expect(gridToken.$value.grids[0]).toMatchObject({
      axis: 'column', count: 12, gutter: { value: 20, unit: 'px' }, margin: { value: 24, unit: 'px' },
      color: { colorSpace: 'srgb', components: [1, 0, 0], alpha: 1 },
      visible: true, opacity: 0.1, alignment: 'stretch', sectionSize: { value: 8, unit: 'px' },
    })
    expect(root.styles.paint.Brand.Primary).toBeDefined()
    expect(root.variables.Light.Brand.Primary).toBeDefined()
  })
})

describe('library version filtering and ownership', () => {
  const libA = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
  const libB = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'

  function libraryFixture() {
    const doc = blank('Library consumer')
    doc.schemaVersion = 42
    doc.designSystem = emptySystem()
    const system = doc.designSystem
    system.libraries[libA] = {
      name: 'Acme UI', version: 3, digest: 'digest-a', componentIds: [], nodeMap: {},
    }
    system.libraries[libB] = {
      name: 'Other Kit', version: 7, digest: 'digest-b', componentIds: [], nodeMap: {},
    }
    system.collections[`${libA}/theme`] = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    system.activeModes[`${libA}/theme`] = 'Light'
    system.variables[`${libA}/brand`] = {
      name: 'colors/primary', kind: 'color', collection: `${libA}/theme`,
      values: { Light: '#112233', Dark: '#445566' },
    }
    system.collections['doc-theme'] = { name: 'Doc Theme', modes: ['Light'], defaultMode: 'Light' }
    system.activeModes['doc-theme'] = 'Light'
    system.variables.docColor = {
      name: 'colors/doc', kind: 'color', collection: 'doc-theme', values: { Light: '#abcdef' },
    }
    const textValue = { ...defaultTextStyle(), fontId: 'Inter', fontSize: 16 }
    system.styles[`${libA}/text-body`] = { name: 'Type/Body', kind: 'text', value: textValue }
    system.styles[`${libA}/paint-card`] = {
      name: 'Surface/Card', kind: 'paint', value: [paint('#ffffff')],
      bindings: { 'fills.0.color': `${libA}/brand` },
    }
    system.styles[`${libA}/effect-shadow`] = { name: 'Effect/Shadow', kind: 'effect', value: [effect('shadow')] }
    system.styles[`${libA}/grid-page`] = { name: 'Grid/Page', kind: 'grid', value: [defaultLayoutGrid()] }
    system.styles[`${libB}/text-other`] = { name: 'Other/Text', kind: 'text', value: textValue }
    system.styles[`${libB}/paint-other`] = { name: 'Other/Paint', kind: 'paint', value: [paint('#000000')] }
    system.styles['legacy-local'] = { name: 'Legacy/Text', kind: 'text', value: textValue }
    system.styles['doc-local'] = { name: 'Doc/Text', kind: 'text', value: textValue }
    system.styles['doc-foreign'] = { name: 'Foreign/Paint', kind: 'paint', value: [paint('#123456')] }
    system.sketchContainers = {
      sketchInstalledStyles: {
        [`${libA}/text-body`]: libA,
        [`${libA}/paint-card`]: libA,
        [`${libB}/text-other`]: libB,
        'legacy-local': libA,
      },
      foreignLayerStyles: [{ localSharedStyle: { do_objectID: 'doc-foreign' } }],
    }
    return { doc, system }
  }

  test('library exports include only that library version styles; document exports include only unowned local styles', () => {
    const { doc } = libraryFixture()
    const libraryFile = exportLibraryTokens(doc, `${libA}/theme`)
    expect(libraryFile.fileName).toBe('Acme UI-v3-Theme.tokens.json')
    const libraryRoot = JSON.parse(libraryFile.json) as Record<string, any>
    const manifest = libraryRoot.$extensions['com.futureox.libraryTokens']
    expect(manifest).toMatchObject({
      source: 'library',
      library: { id: libA, name: 'Acme UI', version: 3, digest: 'digest-a' },
      document: null,
      collection: { id: `${libA}/theme`, name: 'Theme' },
      styles: { source: 'library', count: 5, counts: { text: 2, paint: 1, effect: 1, grid: 1 } },
    })
    expect(tokenPaths(libraryRoot.styles.text as Record<string, unknown>)).toEqual(['Legacy/Text', 'Type/Body'])
    expect(tokenPaths(libraryRoot.styles.paint as Record<string, unknown>)).toEqual(['Surface/Card'])
    expect(tokenPaths(libraryRoot.styles.effect as Record<string, unknown>)).toEqual(['Effect/Shadow'])
    expect(tokenPaths(libraryRoot.styles.grid as Record<string, unknown>)).toEqual(['Grid/Page'])
    expect(libraryRoot.styles.paint.Surface.Card.$extensions['com.futureox.variableBindings']).toEqual({
      'fills.0.color': {
        variableId: `${libA}/brand`, collectionId: `${libA}/theme`, name: 'colors/primary',
        references: {
          Light: '{variables.Light.colors.primary}',
          Dark: '{variables.Dark.colors.primary}',
        },
      },
    })
    expect(libraryRoot.variables.Light.colors.primary.$extensions['com.figma.variableId']).toBe(`${libA}/brand`)
    expect(libraryFile.json).toBe(exportLibraryTokens(doc, `${libA}/theme`).json)

    const documentFile = exportLibraryTokens(doc, 'doc-theme')
    expect(documentFile.fileName).toBe('Doc Theme.document.tokens.json')
    const documentRoot = JSON.parse(documentFile.json) as Record<string, any>
    expect(documentRoot.$extensions['com.futureox.libraryTokens']).toMatchObject({
      source: 'document',
      library: null,
      document: { id: doc.id, name: 'Library consumer', schemaVersion: 42 },
      styles: { source: 'document', count: 1, counts: { text: 1, paint: 0, effect: 0, grid: 0 } },
    })
    expect(tokenPaths(documentRoot.styles.text as Record<string, unknown>)).toEqual(['Doc/Text'])
    expect(documentRoot.styles.paint).toBeUndefined()
    expect(documentRoot.variables.Light.colors.doc.$value).toMatchObject({ colorSpace: 'srgb', components: [0.670588, 0.803922, 0.937255], alpha: 1 })
  })

  test('unresolved library versions, missing libraries, conflicting and malformed ownership fail closed', () => {
    const { doc, system } = libraryFixture()
    expectCode(() => exportLibraryTokens(doc, `${libA}/missing`), 'collection-missing')

    const ambiguous = blank('Ambiguous')
    ambiguous.designSystem = emptySystem()
    ambiguous.designSystem.libraries.lib = { name: 'Lib', version: 1, digest: 'd1', componentIds: [], nodeMap: {} }
    ambiguous.designSystem.libraries['lib/x'] = { name: 'Lib X', version: 1, digest: 'd2', componentIds: [], nodeMap: {} }
    ambiguous.designSystem.collections['lib/x/theme'] = { name: 'Theme', modes: ['Light'], defaultMode: 'Light' }
    expectCode(() => exportLibraryTokens(ambiguous, 'lib/x/theme'), 'library-ambiguous')
    expect(libraryTokenExportErrorMessage(new LibraryTokenExportError('library-ambiguous'), 'en'))
      .toBe('The library version for the selected collection is ambiguous.')
    const version = system.libraries[libA].version
    system.libraries[libA].version = 0
    expectCode(() => exportLibraryTokens(doc, `${libA}/theme`), 'library-version-invalid')
    expect(libraryTokenExportErrorMessage(new LibraryTokenExportError('library-version-invalid'), 'en'))
      .toBe('The library version or digest could not be resolved.')
    expect(libraryTokenExportErrorMessage(new LibraryTokenExportError('library-version-invalid'), 'zh-CN'))
      .toBe('组件库版本或摘要无效')
    system.libraries[libA].version = version
    system.libraries[libA].digest = ''
    expectCode(() => exportLibraryTokens(doc, `${libA}/theme`), 'library-version-invalid')
    system.libraries[libA].digest = 'digest-a'

    delete system.libraries[libA]
    expectCode(() => exportLibraryTokens(doc, `${libA}/theme`), 'library-missing')
    system.libraries[libA] = { name: 'Acme UI', version: 3, digest: 'digest-a', componentIds: [], nodeMap: {} }

    system.styles[`${libA}/conflict`] = { name: 'Conflict', kind: 'text', value: { ...defaultTextStyle(), fontSize: 12 } }
    system.sketchContainers!.sketchInstalledStyles = {
      ...(system.sketchContainers!.sketchInstalledStyles as Record<string, string>),
      [`${libA}/conflict`]: libB,
    }
    expectCode(() => exportLibraryTokens(doc, `${libA}/theme`), 'style-owner-invalid')

    system.sketchContainers!.sketchInstalledStyles = [] as unknown as Record<string, string>
    expectCode(() => exportLibraryTokens(doc, `${libA}/theme`), 'style-owner-invalid')
  })
})

describe('library token export fail-closed validation', () => {
  test('malformed variables, names, aliases and paths fail cleanly without mutating the document', () => {
    const { doc, system } = baseSystem(['Light'])
    system.variables.badName = { name: 'Bad/$token', kind: 'number', collection: 'theme', values: { Light: 1 } }
    const before = JSON.stringify(doc)
    expectCode(() => exportLibraryTokens(doc, 'theme'), 'variable-name-invalid')
    expect(JSON.stringify(doc)).toBe(before)

    system.variables.badName.name = 'Good'
    system.variables.alias = { name: 'Alias', kind: 'number', collection: 'theme', values: { Light: { alias: 'missing' } } }
    expectCode(() => exportLibraryTokens(doc, 'theme'), 'variable-alias-missing')
    delete system.variables.alias
    system.variables.alias = { name: 'Alias', kind: 'string', collection: 'theme', values: { Light: { alias: 'badName' } } }
    expectCode(() => exportLibraryTokens(doc, 'theme'), 'variable-alias-kind-mismatch')
    delete system.variables.alias
    delete system.variables.badName

    system.variables.p3 = { name: 'P3', kind: 'color', collection: 'theme', values: { Light: 'color(display-p3 1 0 0)' } }
    expectCode(() => exportLibraryTokens(doc, 'theme'), 'variable-value-invalid')
    delete system.variables.p3

    system.variables.duration = { name: 'Duration', kind: 'timing', collection: 'theme', values: { Light: -1 } }
    expectCode(() => exportLibraryTokens(doc, 'theme'), 'variable-value-invalid')
    delete system.variables.duration

    system.variables.a = { name: 'A', kind: 'number', collection: 'theme', values: { Light: 1 } }
    system.variables.ab = { name: 'A/B', kind: 'number', collection: 'theme', values: { Light: 2 } }
    expectCode(() => exportLibraryTokens(doc, 'theme'), 'token-path-conflict')
    delete system.variables.a
    delete system.variables.ab

    system.variables.missingMode = { name: 'Missing', kind: 'number', collection: 'theme', values: {} }
    expectCode(() => exportLibraryTokens(doc, 'theme'), 'variable-mode-missing')
    delete system.variables.missingMode

    system.collections.badMode = { name: 'Bad Mode', modes: ['A/B'], defaultMode: 'A/B' }
    expectCode(() => exportLibraryTokens(doc, 'badMode'), 'mode-name-invalid')
    system.collections.badDefault = { name: 'Bad Default', modes: ['Light'], defaultMode: 'Dark' }
    expectCode(() => exportLibraryTokens(doc, 'badDefault'), 'collection-invalid')
  })

  test('malformed styles, unsupported values, collisions and dangling bindings fail cleanly', () => {
    const { doc, system } = baseSystem(['Light'])
    system.styles.badPaint = { name: 'Paint/Bad', kind: 'paint', value: 'not-an-array' }
    expectCode(() => exportLibraryTokens(doc, 'theme'), 'style-value-invalid')
    system.styles.badPaint.value = [{ ...paint('#ffffff'), kind: 'unknown' }]
    expectCode(() => exportLibraryTokens(doc, 'theme'), 'style-value-invalid')
    system.styles.badPaint.value = [{ ...paint('#ffffff'), extra: true }]
    expectCode(() => exportLibraryTokens(doc, 'theme'), 'style-value-invalid')
    system.styles.badPaint.value = [{ ...paint('#ffffff'), stops: [{ offset: 2, color: '#ff0000' }] }]
    expectCode(() => exportLibraryTokens(doc, 'theme'), 'style-value-invalid')
    delete system.styles.badPaint

    system.styles.dupA = { name: 'Duplicate/Name', kind: 'paint', value: [paint('#ffffff')] }
    system.styles.dupB = { name: 'Duplicate/Name', kind: 'paint', value: [paint('#000000')] }
    expectCode(() => exportLibraryTokens(doc, 'theme'), 'style-collision')
    delete system.styles.dupA
    delete system.styles.dupB

    system.styles.badName = { name: 'Bad/$token', kind: 'paint', value: [paint('#ffffff')] }
    expectCode(() => exportLibraryTokens(doc, 'theme'), 'style-name-invalid')
    delete system.styles.badName

    system.styles.badColor = { name: 'Color', kind: 'paint', value: [paint('not-a-color')] }
    expectCode(() => exportLibraryTokens(doc, 'theme'), 'style-value-invalid')
    delete system.styles.badColor

    system.styles.badText = { name: 'Text', kind: 'text', value: { ...defaultTextStyle(), fontSize: 0 } }
    expectCode(() => exportLibraryTokens(doc, 'theme'), 'style-value-invalid')
    delete system.styles.badText

    system.styles.badGrid = { name: 'Grid', kind: 'grid', value: [{ ...defaultLayoutGrid(), color: '#zzzzzz' }] }
    expectCode(() => exportLibraryTokens(doc, 'theme'), 'style-value-invalid')
    delete system.styles.badGrid

    system.styles.binding = {
      name: 'Binding', kind: 'paint', value: [paint('#ffffff')], bindings: { 'fills.0.color': 'missing' },
    }
    expectCode(() => exportLibraryTokens(doc, 'theme'), 'style-binding-invalid')
    delete system.styles.binding

    expectCode(() => exportLibraryTokens(doc, 'missing'), 'collection-missing')
  })
})
