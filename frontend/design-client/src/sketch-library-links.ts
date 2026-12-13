import type { Editor } from './engine'
import { uid, type DesignDocument } from './model'
import type { SketchComponentCategory as Category } from './SketchComponentsView'
import { interfacePreference } from './interface-preference'
import { readSketchNodeBinding, deleteSketchNodeBinding } from './sketch-node-bindings'
import { variantOwner } from './sketch-variants'
import { allParents } from './geometry'
import { placeAsset, assetTree } from './sketch-asset-actions'
import { cloneValue } from './draft'
import { captureLayerStyle } from './sketch-layer-style'
import { createSketchSwatch } from './sketch-swatch'
import { variableValue } from './design-system'

export type LinkedAsset = { library: string; category: Category; id: string; remote?: string }
type ForeignStyle = { libraryID: string; remoteStyleID?: string; localSharedStyle?: { do_objectID: string } }
type ForeignSwatch = { libraryID: string; remoteSwatchID?: string; localSwatch?: { do_objectID: string } }

// The actual source file is supplied by the user, never by file paths embedded
// in Sketch or FD metadata. The digest ties it to a particular installed release.
type Source = { file: File; workingId?: string }
const sources = new WeakMap<Editor, Map<string, Source>>()
const address = (doc: DesignDocument, lib: string) =>
  doc.id + '/' + lib + '/' + doc.designSystem?.libraries[lib]?.digest
export function registerLibrarySource(editor: Editor, lib: string, file: File, workingId?: string) {
  const doc = editor.authoredDocument
  if (!doc.designSystem?.libraries[lib]) return
  const files = sources.get(editor) ?? new Map<string, Source>()
  const key = address(doc, lib)
  files.delete(key)
  files.set(key, { file, workingId })
  let retained = Array.from(files.values()).reduce((n, value) => n + value.file.size, 0)
  while (files.size > 1 && (files.size > 32 || retained > 64 * 1024 * 1024)) {
    const first = files.keys().next().value!
    retained -= files.get(first)!.file.size
    files.delete(first)
  }
  sources.set(editor, files)
}
export const librarySource = (editor: Editor, lib: string) =>
  sources.get(editor)?.get(address(editor.authoredDocument, lib))

export function assetLink(doc: DesignDocument, category: Category, id: string): LinkedAsset | undefined {
  const system = doc.designSystem
  if (!system) return
  const ref = (library: string, remote?: string) => ({ library, category, id, remote })
  if (category === 'layer' || category === 'text' || category === 'color') {
    const i = id.indexOf('/')
    if (i > 0) return ref(id.slice(0, i), id.slice(i + 1))
    if (category === 'color') {
      const swatches = system.sketchContainers?.foreignSwatches as ForeignSwatch[] | undefined
      const wireMap = system.sketchContainers?.sketchSwatchVariables as Record<string, string> | undefined
      const targetUpper = (wireMap?.[id] ?? id).toUpperCase()
      const source = Array.isArray(swatches)
        ? swatches.find(row => {
            const localId = row.localSwatch?.do_objectID?.toUpperCase()
            return localId === id.toUpperCase() || localId === targetUpper
          })
        : undefined
      if (source?.libraryID) return ref(source.libraryID.toLowerCase(), source.remoteSwatchID)
      return
    }
    const styles = system.sketchContainers?.[category === 'text' ? 'foreignTextStyles' : 'foreignLayerStyles'] as
      ForeignStyle[] | undefined
    const source = Array.isArray(styles) ? styles.find(row => row.localSharedStyle?.do_objectID === id) : undefined
    if (source?.libraryID) return ref(source.libraryID.toLowerCase(), source.remoteStyleID)
    return
  }
  for (const [library, record] of Object.entries(system.libraries)) {
    const entry = Object.entries(record.nodeMap).find(([, local]) => local === id)
    if (entry) return ref(library, entry[0])
  }
  const node = doc.nodes[id]
  if (!node) return
  const library = readSketchNodeBinding(doc, node, 'sketchForeignLibraryID')
  if (library) return ref(library.toLowerCase())
}

export type LibraryActions = {
  edit: (link: LinkedAsset) => void
  visit: (source: string, instance: string) => void
}
const actions = new WeakMap<Editor, LibraryActions>()
export function bindLibraryActions(editor: Editor, next: LibraryActions) {
  actions.set(editor, next)
  return () => {
    if (actions.get(editor) === next) actions.delete(editor)
  }
}

export function editLibrary(editor: Editor, link: LinkedAsset) {
  if (interfacePreference.getSnapshot().uiMode === 'sketch') actions.get(editor)?.edit(link)
}

export function visitSketchSource(editor: Editor, source: string, instance: string) {
  if (interfacePreference.getSnapshot().uiMode !== 'sketch') return false
  const linked = assetLink(editor.authoredDocument, 'symbols', source)
  if (linked) {
    if (librarySource(editor, linked.library)) editLibrary(editor, linked)
    else
      editor.notify(
        interfacePreference.getSnapshot().locale === 'en'
          ? 'The source library cannot be edited.'
          : '无法编辑来源组件库。',
      )
    return true
  }
  const handler = actions.get(editor)
  handler?.visit(source, instance)
  return !!handler
}

/** Keep the exact local IDs, component keys and nested override paths. Moving
 * the whole family also keeps every instance of every variant linked. */
function unlinkSymbol(draft: DesignDocument, link: LinkedAsset, en: boolean) {
  const system = draft.designSystem!
  const node = draft.nodes[link.id]
  if (!node.component) throw Error('请选择组件实例')
  const family = variantOwner(draft, node.id)
  if (family && !family.componentSet) throw Error('请先修复变体集')
  const root = family ?? node
  const parent = allParents(draft).get(root.id)
  const current = draft.pages.find(p => p.id === parent)
  if (!current) throw Error('组件库来源不完整')
  const members = assetTree(draft, root.id)
  const lib = system.libraries[link.library]
  const reserved = new Set(Object.values(system.libraries).map(l => l.pageId))
  let destination = draft.pages.find(
    p => ['Components', '组件'].includes(p.name) && !reserved.has(p.id) && p.id !== current.id,
  )
  if (!destination) {
    destination = { id: uid(), name: en ? 'Components' : '组件', background: '#ffffff', children: [] }
    draft.pages.push(destination)
  }
  if (lib) {
    lib.componentIds = lib.componentIds.filter(id => !members[id])
    for (const [remote, local] of Object.entries(lib.nodeMap)) if (members[local]) delete lib.nodeMap[remote]
  }
  for (const n of Object.values(members)) {
    for (const field of [
      'sketchForeignLibraryID',
      'sketchForeignSymbolRaw',
      'sketchForeignVariantSetRaw',
      'sketchInstalledWireID',
      'sketchLibrarySource',
    ])
      deleteSketchNodeBinding(draft, n, field)
  }
  current.children = current.children.filter(id => id !== root.id)
  placeAsset(draft, destination.children, root, false)
  destination.children.push(root.id)
  return node.id
}

export function unlinkAsset(editor: Editor, base: DesignDocument, link: LinkedAsset, updateFrom?: string) {
  if (
    editor.authoredDocument !== base ||
    interfacePreference.getSnapshot().uiMode !== 'sketch' ||
    editor.interactionActive ||
    editor.state.busy ||
    assetLink(base, link.category, link.id)?.library !== link.library
  )
    return
  const en = interfacePreference.getSnapshot().locale === 'en'
  const original = updateFrom && base.nodes[updateFrom]
  if (
    updateFrom &&
    (!original ||
      original.locked ||
      original.instance ||
      original.instanceOrigin ||
      link.category !== 'layer' ||
      !original.sketchLayerStyleOverridden ||
      original.styleRefs?.fills !== link.id ||
      original.styleRefs.strokes ||
      original.styleRefs.effects)
  )
    return
  let resultId = ''
  const result = editor.change('与组件库取消关联', draft => {
    if (link.category === 'symbols') {
      resultId = unlinkSymbol(draft, link, en)
      return
    }
    const s = draft.designSystem!
    const fields = (s.sketchContainers ??= {})
    const key = link.id
    if (link.category === 'color') {
      const v = s.variables[key]
      const collection = v ? s.collections[v.collection] : undefined
      const raw = v && collection ? v.values[collection.defaultMode] : undefined
      let color = typeof raw === 'string' ? raw : undefined
      if (!color && v?.kind === 'color' && raw && typeof raw === 'object') {
        try {
          const resolved = variableValue(s, key)
          if (typeof resolved === 'string') color = resolved
        } catch {}
      }
      if (
        v?.kind !== 'color' ||
        !collection ||
        collection.modes.length !== 1 ||
        typeof color !== 'string'
      )
        throw Error('无法转换此颜色变量')
      resultId = createSketchSwatch(draft, v.name, color)
      if (v.description) s.variables[resultId].description = v.description
    } else if (link.category === 'text' || link.category === 'layer') {
      resultId = uid().toUpperCase()
      s.styles[resultId] = original ? captureLayerStyle(original, s.styles[key].name) : cloneValue(s.styles[key])
      if (original) delete draft.nodes[original.id].sketchLayerStyleOverridden
      const fidelity = fields.sharedStyleFidelity as Record<string, unknown> | undefined
      if (fidelity?.[key]) fidelity[resultId] = cloneValue(fidelity[key])
    } else throw Error('不支持此资源')
    // Installed definitions remain available to other components belonging
    // to the library. Relink consumers only, including authored overrides.
    const installed = new Set(Object.values(s.libraries).flatMap(l => Object.values(l.nodeMap)))
    for (const n of Object.values(draft.nodes)) {
      if (installed.has(n.id) || n.instanceOrigin) continue
      const field = link.category === 'color' ? 'bindings' : 'styleRefs'
      for (const target of [n, ...Object.values(n.instance?.overrides ?? {})]) {
        const refs = target[field] as Record<string, string> | undefined
        for (const path of Object.keys(refs ?? {})) if (refs![path] === key) refs![path] = resultId
      }
    }
  })
  return result.status === 'committed' ? resultId : undefined
}
