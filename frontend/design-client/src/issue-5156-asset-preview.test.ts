import { afterEach, describe, expect, test, vi } from 'vitest'
import { createShellSnapshotStore } from './canvas-types'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { allParents } from './geometry'
import { blank, node, paint } from './model'
import {
  ASSET_PREVIEW_CACHE_LIMIT, assetPage, assetPreviewKey, cachedAssetPreview,
  clearAssetPreviewCache, rememberAssetPreview, stylePreviewKey,
} from './SketchAssetPreview'
import {
  sketchSourceDisabledFieldIndex, sketchSourceDisabledFields,
} from './sketch-source-overrides'
import { setSketchNodeBinding } from './sketch-node-bindings'

afterEach(() => {
  clearAssetPreviewCache()
  vi.restoreAllMocks()
})

function previewDoc() {
  const doc = blank('Preview cache 5156')
  const frame = node('frame', 0, 0, 120, 80)
  const label = node('text', 10, 10, 80, 20)
  label.text = 'Hello'
  frame.children = [label.id]
  doc.nodes = { [frame.id]: frame, [label.id]: label }
  doc.pages[0].children = [frame.id]
  doc.schemaVersion = 12
  doc.designSystem = emptySystem()
  doc.designSystem.collections.brand = { name: 'Brand', modes: ['Light', 'Dark'], defaultMode: 'Light' }
  doc.designSystem.collections.other = { name: 'Other', modes: ['Light'], defaultMode: 'Light' }
  doc.designSystem.variables.brandColor = { name: 'Brand/Color', collection: 'brand', kind: 'color', values: { Light: '#112233', Dark: '#445566' } }
  doc.designSystem.variables.otherColor = { name: 'Other/Color', collection: 'other', kind: 'color', values: { Light: '#abcdef' } }
  doc.designSystem.styles.used = { name: 'Used', kind: 'paint', value: [paint('#123456')], bindings: { 'fills.0.color': 'brandColor' } }
  doc.designSystem.styles.unused = { name: 'Unused', kind: 'paint', value: [paint('#654321')] }
  frame.styleRefs = { fills: 'used' }
  doc.designSystem.activeModes = { brand: 'Light' }
  return { doc, frame, label }
}

describe('Sketch asset preview performance contracts', () => {
  test('preview keys are scoped to referenced styles and variables instead of the whole design system', () => {
    const { doc, frame } = previewDoc()
    const parents = allParents(doc)
    const key = assetPreviewKey(doc, frame.id, parents)
    expect(key).toContain('used')
    expect(key).not.toContain('unused')
    expect(key).not.toContain('otherColor')

    const unusedStyleChanged = {
      ...doc,
      designSystem: {
        ...doc.designSystem!,
        styles: {
          ...doc.designSystem!.styles,
          unused: { name: 'Unused', kind: 'paint' as const, value: [paint('#ffffff')] },
        },
      },
    }
    expect(assetPreviewKey(unusedStyleChanged, frame.id, parents)).toBe(key)

    const unrelatedVariableChanged = {
      ...doc,
      designSystem: {
        ...doc.designSystem!,
        variables: {
          ...doc.designSystem!.variables,
          otherColor: { ...doc.designSystem!.variables.otherColor, values: { Light: '#000000' } },
        },
      },
    }
    expect(assetPreviewKey(unrelatedVariableChanged, frame.id, parents)).toBe(key)

    const referencedStyleChanged = {
      ...doc,
      designSystem: {
        ...doc.designSystem!,
        styles: {
          ...doc.designSystem!.styles,
          used: { ...doc.designSystem!.styles.used, value: [paint('#ffffff')] },
        },
      },
    }
    expect(assetPreviewKey(referencedStyleChanged, frame.id, parents)).not.toBe(key)

    const referencedVariableChanged = {
      ...doc,
      designSystem: {
        ...doc.designSystem!,
        variables: {
          ...doc.designSystem!.variables,
          brandColor: { ...doc.designSystem!.variables.brandColor, values: { Light: '#ff0000', Dark: '#445566' } },
        },
      },
    }
    expect(assetPreviewKey(referencedVariableChanged, frame.id, parents)).not.toBe(key)

    const style = doc.designSystem!.styles.used
    const styleKey = stylePreviewKey(doc, 'used')
    const unusedStyleKey = {
      ...doc,
      designSystem: {
        ...doc.designSystem!,
        styles: { ...doc.designSystem!.styles, unused: { name: 'Unused', kind: 'paint' as const, value: [paint('#000000')] } },
      },
    }
    expect(stylePreviewKey(unusedStyleKey, 'used')).toBe(styleKey)
    expect(stylePreviewKey({ ...doc, designSystem: { ...doc.designSystem!, styles: { ...doc.designSystem!.styles, used: { ...style, value: [paint('#ffffff')] } } } }, 'used')).not.toBe(styleKey)
  })

  test('asset preview cache is a bounded LRU that revokes only evicted URLs', () => {
    const created: string[] = [], revoked: string[] = []
    const create = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
      const url = `blob:asset-preview-${created.length + 1}`
      created.push(url)
      return url
    })
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(url => { revoked.push(url) })
    try {
      clearAssetPreviewCache()
      const blob = new Blob(['preview'])
      const first = rememberAssetPreview('key-0', blob)
      expect(first).toBe('blob:asset-preview-1')
      for (let index = 1; index < ASSET_PREVIEW_CACHE_LIMIT; index++)
        expect(rememberAssetPreview(`key-${index}`, blob)).toBe(`blob:asset-preview-${index + 1}`)
      expect(cachedAssetPreview('key-0')).toBe(first)
      rememberAssetPreview(`key-${ASSET_PREVIEW_CACHE_LIMIT}`, blob)
      expect(cachedAssetPreview('key-0')).toBe(first)
      expect(cachedAssetPreview('key-1')).toBeUndefined()
      expect(revoked).toEqual(['blob:asset-preview-2'])
      expect(rememberAssetPreview('key-0', blob)).toBe(first)
      expect(created).toHaveLength(ASSET_PREVIEW_CACHE_LIMIT + 1)
    } finally {
      create.mockRestore()
      revoke.mockRestore()
    }
  })

  test('assetPage and parents reuse avoid rescanning the document', () => {
    const { doc, frame } = previewDoc()
    const parents = new Map([[frame.id, 'custom-page']])
    expect(assetPage(doc, frame.id, parents)).toBe('custom-page')
  })

  test('canvas shell snapshot ignores hover publications but publishes selection and camera writes', () => {
    const { doc, frame } = previewDoc()
    const editor = new Editor(doc)
    try {
      const store = createShellSnapshotStore(editor)
      const initial = store.getSnapshot()
      editor.set({ hover: frame.id, hoverSource: 'canvas' })
      expect(store.getSnapshot()).toBe(initial)
      editor.set({ hover: null, hoverSource: null })
      expect(store.getSnapshot()).toBe(initial)
      editor.select([frame.id])
      const selected = store.getSnapshot()
      expect(selected).not.toBe(initial)
      expect(selected.state.selection).toEqual([frame.id])
      editor.set({ view: { x: 24, y: 10, zoom: 1 } })
      const moved = store.getSnapshot()
      expect(moved).not.toBe(selected)
      store.active.current = true
      const active = store.getSnapshot()
      editor.set({ hover: frame.id, hoverSource: 'canvas' })
      expect(store.getSnapshot()).toBe(active)
    } finally {
      editor.dispose()
    }
  })

  test('Sketch source override inspector indexes once with exact fields and fails closed for malformed metadata', () => {
    const doc = blank('Override index 5156')
    const source = node('frame', 0, 0, 100, 60)
    source.component = { variants: {}, properties: {} }
    const label = node('text', 10, 10, 80, 20)
    label.name = 'Label'
    label.text = 'Hello'
    source.children = [label.id]
    doc.nodes = { [source.id]: source, [label.id]: label }
    doc.pages[0].children = [source.id]
    setSketchNodeBinding(doc, source, 'sketchOverrideProperties', JSON.stringify([
      { _class: 'overrideProperty', overrideName: `${label.id}_stringValue`, canOverride: false },
    ]))
    const parse = vi.spyOn(JSON, 'parse')
    const index = sketchSourceDisabledFieldIndex(doc, source)
    expect(parse).toHaveBeenCalledTimes(1)
    expect(index.inventory?.rows).toHaveLength(1)
    expect(index.bySourceNode.get(label.id)?.has('stringValue')).toBe(true)
    expect(sketchSourceDisabledFields(doc, source, label.id).has('stringValue')).toBe(true)
    expect(sketchSourceDisabledFields(doc, source, 'other').size).toBe(0)

    const malformed = blank('Malformed override metadata 5156')
    const malformedSource = node('frame', 0, 0, 100, 60)
    malformedSource.component = { variants: {}, properties: {} }
    malformed.nodes[malformedSource.id] = malformedSource
    malformed.pages[0].children = [malformedSource.id]
    setSketchNodeBinding(malformed, malformedSource, 'sketchOverrideProperties', '{not-json')
    const malformedIndex = sketchSourceDisabledFieldIndex(malformed, malformedSource)
    expect(malformedIndex.inventory).toBeUndefined()
    const allFields = ['effects', 'fillColor', 'fills', 'flowDestination', 'image', 'isVisible', 'layerStyle',
      'stringValue', 'strokes', 'symbolID', 'textStyle', 'tintColor']
    expect([...(malformedIndex.all ?? [])].sort()).toEqual(allFields)
    expect([...sketchSourceDisabledFields(malformed, malformedSource, 'any-layer')].sort()).toEqual(allFields)
    expect(index.all).toBeUndefined()
    expect([...(index.bySourceNode.get(label.id) ?? [])]).toEqual(['stringValue'])
  })
})
