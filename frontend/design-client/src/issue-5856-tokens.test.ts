import { describe, expect, test } from 'vitest'
import { blank, defaultTextStyle, effect, paint, stroke } from './model'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { decodeDocumentBinary, encodeDocumentBinary } from './kernel/binfmt'
import { exportDocumentTokens, exportDocumentTokensCss, exportLibraryTokensCss } from './library-token-export'
import { exportVariableModeTokens, importVariableModeTokens } from './variable-tokens'

function baseDoc() {
  const doc = blank('Token Delivery')
  doc.schemaVersion = 42
  doc.colorManagement = { documentSpace: 'display-p3', referenceWhiteNits: 203, peakLuminanceNits: 1000 }
  const system = doc.designSystem = emptySystem()
  system.collections.theme = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
  system.activeModes.theme = 'Light'
  system.collections.icons = { name: 'Icons', modes: ['Small', 'Large'], defaultMode: 'Small' }
  system.activeModes.icons = 'Large'
  system.variables.brand = {
    name: 'Color/Brand', kind: 'color', collection: 'theme',
    values: { Light: '#ff0000', Dark: 'color(display-p3 1 0 0 / 0.8)' },
    description: 'Brand color',
  }
  system.variables.brandAlias = {
    name: 'Color/Alias', kind: 'color', collection: 'theme',
    values: { Light: { alias: 'brand' }, Dark: { alias: 'brand' } },
  }
  system.variables.size = {
    name: 'Size/Gap', kind: 'number', collection: 'icons', values: { Small: 8, Large: 12 },
  }
  system.styles.body = {
    name: 'Type/Body', kind: 'text',
    value: { ...defaultTextStyle(), fontId: 'Inter', fontSize: 16, weight: 600, lineHeight: 1.5 },
  }
  system.styles.card = {
    name: 'Layer/Card', kind: 'paint', value: [paint('#ffffff')],
    strokes: [stroke('#111111', 1)],
    effects: [effect('shadow')],
  }
  return { doc, system }
}

describe('#5856 unified multi-collection/mode token delivery', () => {
  test('document bundle exports every local collection mode plus text and layer styles deterministically', () => {
    const { doc } = baseDoc()
    const before = JSON.stringify(doc)
    const first = exportDocumentTokens(doc)
    const second = exportDocumentTokens(doc)
    expect(first).toEqual(second)
    expect(JSON.stringify(doc)).toBe(before)
    expect(first.fileName).toBe('Token Delivery.document.tokens.json')
    const root = JSON.parse(first.json) as Record<string, any>
    const manifest = root.$extensions['com.futureox.libraryTokens']
    expect(manifest).toMatchObject({
      format: 'forma-library-tokens',
      schemaVersion: 2,
      scope: 'document',
      source: 'document',
      colorSpace: 'display-p3',
      variables: { count: 3, collections: 2 },
      styles: { source: 'document', count: 2, counts: { text: 1, paint: 1, effect: 0, grid: 0 } },
    })
    expect(manifest.collections).toEqual([
      expect.objectContaining({ id: 'icons', name: 'Icons', modes: ['Small', 'Large'], variables: { count: 1, modes: ['Small', 'Large'] } }),
      expect.objectContaining({ id: 'theme', name: 'Theme', modes: ['Light', 'Dark'], variables: { count: 2, modes: ['Light', 'Dark'] } }),
    ])
    expect(root.collections).toHaveLength(2)
    const theme = root.collections.find((entry: Record<string, unknown>) => entry.id === 'theme')
    expect(theme.variables.Light.Color.Brand.$value).toEqual({ colorSpace: 'srgb', components: [1, 0, 0], alpha: 1 })
    expect(theme.variables.Dark.Color.Brand.$value).toEqual({ colorSpace: 'display-p3', components: [1, 0, 0], alpha: 0.8 })
    expect(theme.variables.Light.Color.Alias.$value).toBe('{variables.Light.Color.Brand}')
    const icons = root.collections.find((entry: Record<string, unknown>) => entry.id === 'icons')
    expect(icons.variables.Small.Size.Gap.$value).toBe(8)
    expect(icons.variables.Large.Size.Gap.$value).toBe(12)
    expect(root.styles.text.Type.Body.$type).toBe('typography')
    expect(root.styles.text.Type.Body.$value.fontFamily).toEqual(['Inter'])
    expect(root.styles.paint.Layer.Card.$type).toBe('com.futureox.paintStyle')
    expect(root.styles.paint.Layer.Card.$value.strokes[0].width).toEqual({ value: 1, unit: 'px' })
    expect(root.styles.paint.Layer.Card.$value.effects[0].kind).toBe('shadow')
  })

  test('library version scope exports all collections of that version and excludes other document collections', () => {
    const { doc, system } = baseDoc()
    const lib = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
    const other = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'
    system.libraries[lib] = { name: 'Kit', version: 4, digest: 'digest-kit', componentIds: [], nodeMap: {} }
    system.libraries[other] = { name: 'Other', version: 1, digest: 'digest-other', componentIds: [], nodeMap: {} }
    system.collections[`${lib}/colors`] = { name: 'Kit Colors', modes: ['Day', 'Night'], defaultMode: 'Day' }
    system.collections[`${lib}/size`] = { name: 'Kit Size', modes: ['Day', 'Night'], defaultMode: 'Day' }
    system.collections[`${other}/colors`] = { name: 'Other Colors', modes: ['Day'], defaultMode: 'Day' }
    system.variables[`${lib}/accent`] = { name: 'Accent', kind: 'color', collection: `${lib}/colors`, values: { Day: '#112233', Night: '#445566' } }
    system.variables[`${lib}/space`] = { name: 'Space', kind: 'number', collection: `${lib}/size`, values: { Day: 4, Night: 8 } }
    system.variables[`${other}/x`] = { name: 'X', kind: 'color', collection: `${other}/colors`, values: { Day: '#000000' } }
    system.styles[`${lib}/body`] = { name: 'Body', kind: 'text', value: { ...defaultTextStyle(), fontSize: 14 } }
    system.sketchContainers = { sketchInstalledStyles: { [`${lib}/body`]: lib } }
    const file = exportDocumentTokens(doc, { libraryId: lib })
    expect(file.fileName).toBe('Kit-v4.tokens.json')
    const root = JSON.parse(file.json) as Record<string, any>
    const manifest = root.$extensions['com.futureox.libraryTokens']
    expect(manifest).toMatchObject({
      schemaVersion: 2,
      scope: 'library',
      source: 'library',
      library: { id: lib, name: 'Kit', version: 4, digest: 'digest-kit' },
      document: null,
      styles: { source: 'library', count: 1 },
    })
    expect(manifest.collections.map((entry: Record<string, unknown>) => entry.id)).toEqual([`${lib}/colors`, `${lib}/size`])
    expect(root.collections.map((entry: Record<string, unknown>) => entry.id)).toEqual([`${lib}/colors`, `${lib}/size`])
    expect(root.collections[0].variables.Night.Accent.$value).toEqual({ colorSpace: 'srgb', components: [0.266667, 0.333333, 0.4], alpha: 1 })
    expect(root.collections[1].variables.Night.Space.$value).toBe(8)
    expect(file.json).not.toContain('Other Colors')
    expect(file.json).not.toContain('Color/Brand')
  })

  test('multi-mode CSS includes default and non-default selectors plus alias references', () => {
    const { doc } = baseDoc()
    const single = exportLibraryTokensCss(doc, 'theme')
    expect(single.fileName).toBe('Theme.document.tokens.css')
    expect(single.css).toContain(':root {')
    expect(single.css).toContain('[data-mode="Dark"] {')
    expect(single.css).toContain('--Color-Brand: #ff0000;')
    expect(single.css).toContain('--Color-Brand: color(display-p3 1 0 0 / 0.8);')
    expect(single.css).toContain('--Color-Alias: var(--Color-Brand);')
    const multi = exportDocumentTokensCss(doc)
    expect(multi.fileName).toBe('Token Delivery.document.tokens.css')
    expect(multi.css).toContain('[data-collection="Theme"][data-mode="Light"]')
    expect(multi.css).toContain('[data-collection="Icons"][data-mode="Large"]')
    expect(multi.css).toContain('--Icons-Size-Gap: 12;')
  })
})

describe('#5856 DTCG composite import and Display P3 handling', () => {
  test('imports typography/shadow/border/dimension structurally and round-trips their DTCG types', () => {
    const doc = blank('DTCG import')
    doc.schemaVersion = 42
    const system = doc.designSystem = emptySystem()
    system.collections.c = { name: 'Tokens', modes: ['Light'], defaultMode: 'Light' }
    system.activeModes.c = 'Light'
    const payload = {
      $extensions: { 'com.figma.modeName': 'Light' },
      typography: {
        heading: {
          $type: 'typography',
          $description: 'Hero heading',
          $value: {
            fontFamily: ['Inter', 'PingFang SC'],
            fontSize: { value: 32, unit: 'px' },
            fontWeight: 700,
            letterSpacing: { value: 0.5, unit: 'px' },
            lineHeight: { value: 40, unit: 'px' },
            paragraphSpacing: { value: 8, unit: 'px' },
          },
        },
      },
      shadow: {
        card: {
          $type: 'shadow',
          $value: {
            color: { colorSpace: 'srgb', components: [0, 0, 0], alpha: 0.25 },
            offsetX: { value: 0, unit: 'px' },
            offsetY: { value: 2, unit: 'px' },
            blur: { value: 8, unit: 'px' },
            spread: { value: 0, unit: 'px' },
          },
        },
        inset: {
          $type: 'shadow',
          $value: {
            color: { colorSpace: 'srgb', components: [1, 1, 1], alpha: 1 },
            offsetX: { value: 1, unit: 'px' },
            offsetY: { value: -1, unit: 'px' },
            blur: { value: 2, unit: 'px' },
            inset: true,
          },
        },
      },
      border: {
        control: {
          $type: 'border',
          $value: {
            color: { colorSpace: 'srgb', components: [0.2, 0.4, 0.6], alpha: 1 },
            width: { value: 2, unit: 'px' },
            style: 'dashed',
          },
        },
      },
      dimension: {
        gap: { $type: 'dimension', $value: { value: 16, unit: 'px' } },
        root: { $type: 'dimension', $value: { value: 2, unit: 'rem' } },
      },
      strokeStyle: {
        dashed: { $type: 'strokeStyle', $value: { dashArray: [{ value: 4, unit: 'px' }, { value: 2, unit: 'px' }], lineCap: 'round' } },
      },
      transition: {
        fast: {
          $type: 'transition',
          $value: {
            duration: { value: 200, unit: 'ms' },
            delay: { value: 0, unit: 'ms' },
            timingFunction: [0.2, 0, 0, 1],
          },
        },
      },
    }
    importVariableModeTokens(doc, 'c', JSON.stringify(payload))
    const byName = new Map(Object.values(system.variables).map(variable => [variable.name, variable]))
    expect(byName.get('dimension/gap')?.kind).toBe('number')
    expect(byName.get('dimension/gap')?.values.Light).toBe(16)
    expect(byName.get('dimension/root')?.values.Light).toBe(32)
    expect(byName.get('typography/heading')?.kind).toBe('string')
    expect(JSON.parse(String(byName.get('typography/heading')?.values.Light))).toMatchObject({
      fontFamily: ['Inter', 'PingFang SC'], fontSize: { value: 32, unit: 'px' },
    })
    expect(byName.get('shadow/card')?.kind).toBe('string')
    expect(byName.get('border/control')?.kind).toBe('string')
    expect(byName.get('strokeStyle/dashed')?.kind).toBe('string')
    expect(byName.get('transition/fast')?.kind).toBe('string')

    const styleEntries = Object.entries(system.styles)
    const styles = styleEntries.map(([, style]) => style)
    const headingEntry = styleEntries.find(([, style]) => style.name === 'typography/heading')
    const heading = headingEntry?.[1]
    expect(heading).toMatchObject({
      kind: 'text',
      value: {
        fontId: 'default',
        fallbacks: [],
        weight: 700,
        fontSize: 32,
        lineHeightPixels: 40,
        lineHeight: 1.25,
        letterSpacing: 0.5,
        paragraphSpacing: 8,
      },
    })
    expect(system.fontSources?.[headingEntry?.[0] ?? '']?.style).toBe('Inter')
    const shadow = styles.find(style => style.name === 'shadow/card')
    expect(shadow?.kind).toBe('effect')
    expect((shadow?.value as any[])[0]).toMatchObject({
      kind: 'shadow', color: '#000000', opacity: 0.25, radius: 8, x: 0, y: 2, spread: 0,
    })
    const inset = styles.find(style => style.name === 'shadow/inset')
    expect((inset?.value as any[])[0]).toMatchObject({ kind: 'inner-shadow', opacity: 1, y: -1 })
    const border = styles.find(style => style.name === 'border/control')
    expect(border?.kind).toBe('paint')
    expect((border?.strokes as any[])[0]).toMatchObject({
      width: 2, align: 'inside', visible: true,
      paint: { color: '#336699' },
    })
    expect((border?.strokes as any[])[0].dash).toBe('6 4')
    expect(doc.schemaVersion).toBeGreaterThanOrEqual(12)

    const exported = JSON.parse(exportVariableModeTokens(doc, 'c', 'Light').json) as Record<string, any>
    expect(exported.dimension.gap).toMatchObject({
      $type: 'dimension', $value: { value: 16, unit: 'px' },
    })
    expect(exported.dimension.root).toMatchObject({
      $type: 'dimension', $value: { value: 2, unit: 'rem' },
    })
    expect(exported.typography.heading).toMatchObject({
      $type: 'typography',
      $value: expect.objectContaining({ fontFamily: ['Inter', 'PingFang SC'] }),
      $description: 'Hero heading',
    })
    expect(exported.shadow.card.$type).toBe('shadow')
    expect(exported.shadow.card.$value).toMatchObject({ color: { colorSpace: 'srgb', components: [0, 0, 0], alpha: 0.25 } })
    expect(exported.border.control.$type).toBe('border')
    expect(exported.border.control.$value).toMatchObject({ width: { value: 2, unit: 'px' }, style: 'dashed' })
    expect(exported.strokeStyle.dashed.$value).toEqual({
      dashArray: [{ value: 4, unit: 'px' }, { value: 2, unit: 'px' }], lineCap: 'round',
    })
    expect(exported.transition.fast.$value).toMatchObject({ duration: { value: 200, unit: 'ms' } })

    const bundle = exportDocumentTokens(doc)
    const bundleRoot = JSON.parse(bundle.json) as Record<string, any>
    expect(bundleRoot.styles.text.typography.heading.$type).toBe('typography')
    expect(bundleRoot.styles.effect.shadow.card.$type).toBe('shadow')
    expect(bundleRoot.styles.paint.border.control.$value.strokes[0].width).toEqual({ value: 2, unit: 'px' })
    expect(bundleRoot.collections[0].variables.Light.dimension.gap.$value).toEqual({ value: 16, unit: 'px' })
  })

  test('inherited group $type works for typography and dimension tokens', () => {
    const doc = blank('Grouped DTCG')
    doc.schemaVersion = 42
    const system = doc.designSystem = emptySystem()
    system.collections.c = { name: 'Tokens', modes: ['Default'], defaultMode: 'Default' }
    system.activeModes.c = 'Default'
    importVariableModeTokens(doc, 'c', JSON.stringify({
      type: {
        $type: 'typography',
        body: {
          $value: {
            fontFamily: 'Inter', fontSize: { value: 16, unit: 'px' }, fontWeight: 400,
            letterSpacing: { value: 0, unit: 'px' }, lineHeight: 1.5,
          },
        },
      },
      spacing: {
        $type: 'dimension',
        small: { $value: { value: 4, unit: 'px' } },
      },
    }))
    const bodyEntry = Object.entries(system.styles).find(([, style]) => style.name === 'type/body')
    expect(bodyEntry?.[1]?.kind).toBe('text')
    expect((bodyEntry?.[1]?.value as { fontId?: string } | undefined)?.fontId).toBe('default')
    expect(system.fontSources?.[bodyEntry?.[0] ?? '']?.style).toBe('Inter')
    const small = [...Object.values(system.variables)].find(variable => variable.name === 'spacing/small')
    expect(small).toMatchObject({ kind: 'number', values: { Default: 4 } })
    const exported = JSON.parse(exportVariableModeTokens(doc, 'c', 'Default').json)
    expect(exported.spacing.small.$type).toBe('dimension')
  })

  test('Display P3 in default sRGB document fails with an explicit gamut hint and no mutation', () => {
    const doc = blank('Unmanaged sRGB')
    doc.schemaVersion = 6
    const system = doc.designSystem = emptySystem()
    system.collections.c = { name: 'Tokens', modes: ['Default'], defaultMode: 'Default' }
    system.activeModes.c = 'Default'
    const payload = JSON.stringify({
      p3: { $type: 'color', $value: { colorSpace: 'display-p3', components: [1, 0.2, 0.1], alpha: 0.8 } },
    })
    const before = JSON.stringify(doc)
    expect(() => importVariableModeTokens(doc, 'c', payload)).toThrow(/Display P3/)
    expect(() => importVariableModeTokens(doc, 'c', payload)).toThrow(/色彩管理/)
    expect(JSON.stringify(doc)).toBe(before)

    const enabled = JSON.parse(JSON.stringify(doc)) as typeof doc
    importVariableModeTokens(enabled, 'c', payload, { displayP3: 'enable-document' })
    expect(enabled.colorManagement?.documentSpace).toBe('display-p3')
    expect(enabled.schemaVersion).toBeGreaterThanOrEqual(3)
    const enabledVar = Object.values(enabled.designSystem?.variables ?? {}).find(variable => variable.name === 'p3')
    expect(enabledVar?.values.Default).toBe('color(display-p3 1 0.2 0.1 / 0.8)')

    const converted = JSON.parse(JSON.stringify(doc)) as typeof doc
    importVariableModeTokens(converted, 'c', payload, { displayP3: 'convert-to-srgb' })
    expect(converted.colorManagement).toBeUndefined()
    const convertedVar = Object.values(converted.designSystem?.variables ?? {}).find(variable => variable.name === 'p3')
    expect(String(convertedVar?.values.Default)).toMatch(/^#|^color\(srgb /)
  })

  test('shadow/border styles with Display P3 also fail clearly in sRGB documents', () => {
    const doc = blank('P3 styles')
    doc.schemaVersion = 42
    const system = doc.designSystem = emptySystem()
    system.collections.c = { name: 'Tokens', modes: ['Default'], defaultMode: 'Default' }
    system.activeModes.c = 'Default'
    const payload = JSON.stringify({
      card: {
        $type: 'shadow',
        $value: {
          color: { colorSpace: 'display-p3', components: [1, 0, 0], alpha: 0.5 },
          offsetX: { value: 0, unit: 'px' }, offsetY: { value: 1, unit: 'px' }, blur: { value: 2, unit: 'px' },
        },
      },
    })
    expect(() => importVariableModeTokens(doc, 'c', payload)).toThrow(/Display P3/)
    expect(doc.designSystem?.variables).toEqual({})
    expect(doc.designSystem?.styles).toEqual({})
  })

  test('imported composite tokens and metadata survive editor undo/redo and binary reopen', () => {
    const doc = blank('Persisted DTCG')
    doc.schemaVersion = 42
    const system = doc.designSystem = emptySystem()
    system.collections.c = { name: 'Tokens', modes: ['Default'], defaultMode: 'Default' }
    system.activeModes.c = 'Default'
    const payload = JSON.stringify({
      gap: { $type: 'dimension', $value: { value: 12, unit: 'px' } },
      card: {
        $type: 'shadow',
        $value: {
          color: { colorSpace: 'srgb', components: [0, 0, 0], alpha: 0.2 },
          offsetX: { value: 0, unit: 'px' }, offsetY: { value: 2, unit: 'px' }, blur: { value: 4, unit: 'px' },
        },
      },
      heading: {
        $type: 'typography',
        $value: {
          fontFamily: ['Inter'], fontSize: { value: 20, unit: 'px' }, fontWeight: 600,
          letterSpacing: { value: 0, unit: 'px' }, lineHeight: 1.4,
        },
      },
    })
    const editor = new Editor(doc)
    try {
      editor.change('导入 DTCG', draft => importVariableModeTokens(draft, 'c', payload))
      expect(Object.values(editor.state.doc.designSystem?.variables ?? {}).find(v => v.name === 'gap')?.values.Default).toBe(12)
      expect(Object.values(editor.state.doc.designSystem?.styles ?? {}).some(s => s.name === 'card' && s.kind === 'effect')).toBe(true)
      expect(Object.values(editor.state.doc.designSystem?.styles ?? {}).some(s => s.name === 'heading' && s.kind === 'text')).toBe(true)
      const saved = decodeDocumentBinary(encodeDocumentBinary(editor.state.doc)) as typeof editor.state.doc
      const reopened = new Editor(saved)
      try {
        const exported = JSON.parse(exportVariableModeTokens(reopened.state.doc, 'c', 'Default').json) as Record<string, any>
        expect(exported.gap).toMatchObject({ $type: 'dimension', $value: { value: 12, unit: 'px' } })
        expect(exported.card.$type).toBe('shadow')
        expect(exported.heading.$type).toBe('typography')
        expect(Object.values(reopened.state.doc.designSystem?.styles ?? {}).some(s => s.name === 'heading' && s.kind === 'text')).toBe(true)
      } finally {
        reopened.dispose()
      }
      editor.undo()
      expect(Object.values(editor.state.doc.designSystem?.variables ?? {})).toEqual([])
      expect(Object.values(editor.state.doc.designSystem?.styles ?? {})).toEqual([])
      editor.redo()
      expect(Object.values(editor.state.doc.designSystem?.variables ?? {}).find(v => v.name === 'gap')?.values.Default).toBe(12)
    } finally {
      editor.dispose()
    }
  })
})
