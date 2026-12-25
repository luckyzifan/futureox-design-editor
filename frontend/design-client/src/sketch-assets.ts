import { validVariableDescription } from './variable-editing'
import { readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'
import { allParents, type ParentMap } from './geometry'
import { applyNotationChannel, type ColorNotation } from './color-field'
import { validColor } from './color'
import type { Editor } from './engine'
import type { DesignDocument } from './model'
import type { SketchComponentCategory } from './SketchComponentsView'
import { variantOwner } from './sketch-variants'
import { utf8ByteLength } from './shared/encoding'
import { hasControlCharacters } from './shared/text'
import { syncSketchSwatchTables } from './sketch-swatch'

export type Asset = { id: string; name: string; detail?: string; keywords?: string; color?: string }
export const directory = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')))
export const leaf = (path: string) => path.slice(path.lastIndexOf('/') + 1)
export const joined = (parent: string, name: string) => (parent ? parent + '/' + name : name)
export const within = (path: string, parent: string) => !parent || path.startsWith(parent + '/')
export const collator = new Intl.Collator(undefined, { numeric: true })

export function directories(items: Asset[]) {
  const folders = new Set<string>()
  for (const item of items) {
    let path = directory(item.name)
    while (path && !folders.has(path)) {
      folders.add(path)
      path = directory(path)
    }
  }
  return [...folders].sort(collator.compare)
}

export function groupPath(items: Asset[], folders: string[], name: string) {
  let common = directory(items[0].name)
  while (common && !items.every(item => within(item.name, common))) common = directory(common)
  const base = joined(common, name)
  let path = base
  for (let i = 2; folders.includes(path); i++) path = base + ' ' + i
  return path
}

// The UI uses a representative variant ID for insertion. The name is owned
// by its set. A library's resources and foreign definitions stay read-only.
export function editableAsset(doc: DesignDocument, category: SketchComponentCategory, id: string) {
  const system = doc.designSystem
  if (category === 'color' || category === 'layer' || category === 'text') {
    if (!system || id.includes('/')) return
    if (category === 'color') return system.variables[id]
    const foreign = system.sketchContainers?.[category === 'text' ? 'foreignTextStyles' : 'foreignLayerStyles']
    if (Array.isArray(foreign) && foreign.some(row => row.localSharedStyle?.do_objectID === id)) return
    return system.styles[id]
  }
  const parents = allParents(doc)
  const family = category === 'symbols' ? variantOwner(doc, id, parents) : undefined
  const node = family?.componentSet ? family : doc.nodes[id]
  if (!node) return
  let current = node
  while (current) {
    if (current.locked || current.instanceOrigin || readSketchNodeBinding(doc,current,'sketchForeignLibraryID') ||
        Object.values(system?.libraries ?? {}).some(lib=>lib.componentIds.includes(current.id))) return
    current = doc.nodes[parents.get(current.id)!]
  }
  return node
}

export function renameAssets(
  editor: Editor,
  snapshot: DesignDocument,
  category: SketchComponentCategory,
  items: Asset[],
  name: (a: Asset) => string,
) {
  if (!items.length || editor.readOnly || editor.authoredDocument !== snapshot || editor.interactionActive || editor.state.busy)
    return false
  const rows = items.map(a => ({ ...a, next: name(a).trim() }))
  if (
    rows.some(
      a =>
        !a.next ||
        hasControlCharacters(a.next) ||
        a.next.split('/').some(part => !part.trim()) ||
        utf8ByteLength(a.next) > 512 ||
        editableAsset(snapshot, category, a.id)?.name !== a.name,
    )
  )
    return false
  return (
    editor.change('重命名资源', draft => {
      for (const a of rows) editableAsset(draft, category, a.id)!.name = a.next
      if (category === 'color') syncSketchSwatchTables(draft)
    }).status === 'committed'
  )
}

export function colorFields(value: string, documentSpace = 'srgb') {
  const explicit = value.startsWith('color(')
  const parts = value.slice(6, -1).replace('/', ' ').trim().split(/\s+/)
  const space = explicit ? parts[0] : documentSpace
  const channels = explicit
    ? parts.slice(1, 4).map(Number)
    : [1, 3, 5].map(i => parseInt(value.slice(i, i + 2), 16) / 255)
  if (!['srgb', 'display-p3'].includes(space) || channels.some(n => !(n >= 0 && n <= 1))) return
  const alpha = explicit ? Number(parts[4] ?? 1) : 1
  const bytes = channels.map(n => Math.round(n * 255))
  const hex = bytes
    .map(n => n.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase()
  const percent = +(alpha * 100).toFixed(4)
  return { space, channels, bytes, hex, percent, alpha }
}

// Preserve high precision and color space in every untouched channel.
export function changedColor(
  value: string,
  space: string,
  field: number,
  raw: string,
  mode: ColorNotation = 'RGB',
) {
  const c = colorFields(value, space)
  if (!c) return
  if (field < 3 && (mode === 'HSB' || mode === 'HSL')) {
    const v = raw.replace(/[°%]$/, '')
    if (!/^\d+(\.\d+)?$/.test(v) || Number(v) > (field ? 100 : 360)) return
    raw = applyNotationChannel('#' + c.hex, mode, field, Number(v))
    field = 3
  }
  if (field === 3) {
    const hex = raw.replace(/^#/, '')
    if (!/^[0-9a-f]{6}$/i.test(hex)) return
    c.channels = [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
  } else if (field === 4) {
    const v = raw.replace(/%$/, '')
    if (!/^\d+(\.\d+)?$/.test(v) || Number(v) > 100) return
    c.alpha = Number(v) / 100
  } else {
    if (!/^\d+$/.test(raw) || Number(raw) > 255) return
    c.channels[field] = Number(raw) / 255
  }
  if (c.alpha === 1 && c.space === space && c.channels.every(n => Math.round(n * 255) / 255 === n))
    return (
      '#' +
      c.channels
        .map(n =>
          Math.round(n * 255)
            .toString(16)
            .padStart(2, '0'),
        )
        .join('')
    )
  return 'color(' + c.space + ' ' + c.channels.join(' ') + ' / ' + c.alpha + ')'
}

export function swatchMode(doc: DesignDocument, id: string) {
  const system = doc.designSystem
  const v = system?.variables[id]
  if (!system || !v || v.kind !== 'color' || !editableAsset(doc, 'color', id)) return
  const mode = system.activeModes[v.collection] ?? system.collections[v.collection].defaultMode
  return typeof v.values[mode] === 'string' ? mode : undefined
}

export function editSwatches(
  editor: Editor,
  snapshot: DesignDocument,
  items: Asset[],
  field: number,
  value: string,
  mode?: ColorNotation,
) {
  if (editor.authoredDocument !== snapshot || editor.interactionActive || editor.state.busy) return false
  const space = snapshot.colorManagement?.documentSpace ?? 'srgb'
  const rows = items.map(item => ({
    id: item.id,
    mode: swatchMode(snapshot, item.id),
    color: item.color && changedColor(item.color, space, field, value, mode),
  }))
  if (rows.some(r => !r.mode || !validColor(r.color, !!snapshot.colorManagement))) return false
  return (
    editor.change('编辑颜色变量', draft => {
      for (const row of rows) draft.designSystem!.variables[row.id].values[row.mode!] = row.color!
      syncSketchSwatchTables(draft)
    }).status === 'committed'
  )
}

type StyleMetadata = Record<string, { userDescription?: string }>

export function assetDescription(doc: DesignDocument, category: SketchComponentCategory, id: string, parents?: ParentMap) {
  if (category === 'color') return doc.designSystem?.variables[id]?.description
  if (category === 'layer' || category === 'text') {
    const styles = doc.designSystem?.sketchContainers?.sharedStyleFidelity as StyleMetadata | undefined
    return styles?.[id]?.userDescription
  }
  const family = category === 'symbols' ? variantOwner(doc, id, parents) : undefined
  const node = family?.componentSet ? family : doc.nodes[id]
  return node && readSketchNodeBinding(doc, node, 'sketchUserDescription')
}

export function describeAssets(
  editor: Editor,
  snapshot: DesignDocument,
  category: SketchComponentCategory,
  items: Asset[],
  description: string,
) {
  if (
    !validVariableDescription(description) ||
    editor.authoredDocument !== snapshot ||
    editor.interactionActive ||
    editor.state.busy ||
    !items.length ||
    items.some(a => !editableAsset(snapshot, category, a.id))
  )
    return false
  return (
    editor.change('编辑资源关键词', doc => {
      for (const { id } of items) {
        if (category === 'color') {
          const system = doc.designSystem!
          system.variables[id].description = description
          if (!description) {
            const raw = system.sketchContainers?.sharedSwatches as {
              objects?: { do_objectID: string; userDescription?: string }[]
            }
            const entry = raw?.objects?.find(s => s.do_objectID === id)
            if (entry) delete entry.userDescription
          }
        } else if (category === 'text' || category === 'layer') {
          const metadata = (doc.designSystem!.sketchContainers ??= {})
          const styles = (metadata.sharedStyleFidelity ??= {}) as StyleMetadata
          styles[id] = { ...styles[id], userDescription: description }
        } else {
          const node = editableAsset(doc, category, id)!
          if ('id' in node) setSketchNodeBinding(doc, node, 'sketchUserDescription', description)
        }
      }
      if (category === 'color') syncSketchSwatchTables(doc)
    }).status === 'committed'
  )
}
