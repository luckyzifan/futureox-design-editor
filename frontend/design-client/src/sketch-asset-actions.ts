import { apply, bounds, boxPoints } from './commands/affine'
import { cloneValue } from './draft'
import { duplicateGraph } from './duplicate-graph'
import type { Editor } from './engine'
import { allParents } from './geometry'
import { interfacePreference, type InterfaceLocale } from './interface-preference'
import { isEffectivelyLocked } from './layer-lock'
import { uid, type DesignDocument, type DesignNode } from './model'
import { createProtectedNodeScope, protectedNodeReason } from './protected-node'
import { deleteSharedStyleInDraft } from './shared-style-apply'
import { editableAsset, type Asset } from './sketch-assets'
import { readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'
import { cloneSharedStyleContext, deleteSharedStyleContext } from './sketch-shared-context'
import { cloneSharedStyleFade, deleteSharedStyleFade } from './sketch-shared-fade'
import { SKETCH_VARIANT_PROPERTIES } from './sketch-variants'
import type { SketchComponentCategory as Category } from './SketchComponentsView'
import { duplicateSwatches, localSwatches, removeSwatches } from './SketchSwatchActions'

function sources(doc: DesignDocument, category: Category, items: Asset[]) {
  const targets: string[] = []
  for (const item of items) {
    const asset = editableAsset(doc, category, item.id)
    if (!asset || asset.name !== item.name) return
    if ('id' in asset) {
      if (
        category === 'symbols'
          ? !(asset.componentSet || asset.component)
          : !asset.sketchTemplate || !!asset.graphic !== (category === 'graphics')
      )
        return
      targets.push(asset.id)
    } else {
      if (category === 'text' ? asset.kind !== 'text' : !['paint', 'effect'].includes(asset.kind)) return
      targets.push(item.id)
    }
  }
  if (targets.length && new Set(targets).size === targets.length) return targets
}

export const canManageAssets = (doc: DesignDocument, category: Category, rows: Asset[]) =>
  category === 'color'
    ? rows.every(item => !!editableAsset(doc, 'color', item.id)) && localSwatches(doc, rows)
    : !!sources(doc, category, rows)

export function assetTree(doc: DesignDocument, root: string) {
  const nodes: Record<string, DesignNode> = Object.create(null)
  const visit = (id: string) => {
    nodes[id] = doc.nodes[id]
    doc.nodes[id].children.forEach(visit)
  }
  visit(root)
  return nodes
}

const box = (n: DesignNode) =>
  bounds(boxPoints({ x: 0, y: 0, width: n.width, height: n.height }).map(pt => apply(n.transform, pt)))

/** An asset duplicate is another definition, spaced to the right of existing
 * content in the same row. The canvas's ordinary duplicate creates an instance. */
export function placeAsset(doc: DesignDocument, siblings: string[], copy: DesignNode, beside: boolean) {
  const orig = box(copy)
  let x = beside ? orig.x + orig.width + 50 : 0
  const y = beside ? orig.y : 0
  const others = siblings
    .filter(id => id !== copy.id)
    .map(id => box(doc.nodes[id]))
    .filter(b => b.y < y + orig.height && b.y + b.height > y)
    .sort((a, b) => a.x - b.x)
  for (const b of others) if (b.x < x + orig.width + 50 && b.x + b.width + 50 > x) x = b.x + b.width + 50
  copy.transform[4] += x - orig.x
  copy.transform[5] += y - orig.y
}

export function cloneAssetMetadata(doc: DesignDocument, ids: Map<string, string>) {
  const system = doc.designSystem
  if (!system) return
  // These tables carry per-layer fidelity data. Never alias the original
  // symbol identity, variant property UUIDs or a library's wire IDs.
  for (const [original, local] of ids) {
    const copy = doc.nodes[local]
    for (const table of [
      system.fontSources,
      system.sketchContainers?.nodeMetadata,
      system.sketchContainers?.textSourceLayouts,
    ]) {
      const map = table as Record<string, unknown> | undefined
      if (map && Object.hasOwn(map, original)) map[local] = cloneValue(map[original])
    }
    if (copy.component) setSketchNodeBinding(doc, copy, 'symbolID', uid().toUpperCase())
    const raw = copy.componentSet && readSketchNodeBinding(doc, copy, SKETCH_VARIANT_PROPERTIES)
    if (raw) {
      const properties = JSON.parse(raw)
      for (const p of properties) {
        p.do_objectID = uid().toUpperCase()
        for (const v of p.values) v.do_objectID = uid().toUpperCase()
      }
      setSketchNodeBinding(doc, copy, SKETCH_VARIANT_PROPERTIES, JSON.stringify(properties))
    }
  }
}

const current = (editor: Editor, doc: DesignDocument) =>
  interfacePreference.getSnapshot().uiMode === 'sketch' &&
  !editor.readOnly &&
  !editor.state.busy &&
  !editor.interactionActive &&
  editor.authoredDocument === doc

function hasProtectedAssetConsumer(
  doc: DesignDocument,
  removing: ReadonlySet<string>,
  field: 'styleRefs' | 'bindings',
): boolean {
  const parents = allParents(doc)
  const scope = createProtectedNodeScope(doc, parents)
  for (const candidate of Object.values(doc.nodes)) {
    const direct = candidate[field]
    let references = !!direct && Object.values(direct).some(ref => removing.has(ref))
    if (!references && candidate.instance?.overrides) {
      for (const fieldsValue of Object.values(candidate.instance.overrides)) {
        const map = fieldsValue && typeof fieldsValue === 'object'
          ? (fieldsValue as Record<string, unknown>)[field]
          : undefined
        if (map && typeof map === 'object' && !Array.isArray(map) &&
            Object.values(map as Record<string, string>).some(ref => removing.has(ref))) {
          references = true
          break
        }
      }
    }
    if (!references) continue
    if (isEffectivelyLocked(doc, candidate.id, parents) || protectedNodeReason(doc, candidate.id, scope)) {
      return true
    }
  }
  return false
}

const SKETCH_ASSET_LABELS: Record<InterfaceLocale, {
  duplicateAsset: string
  deleteAsset: string
  deleteSharedStyle: string
}> = {
  'zh-CN': {
    duplicateAsset: '创建资源副本',
    deleteAsset: '删除资源',
    deleteSharedStyle: '删除共享样式',
  },
  en: {
    duplicateAsset: 'Duplicate Asset',
    deleteAsset: 'Delete Asset',
    deleteSharedStyle: 'Delete Shared Style',
  },
}

const assetActionLabels = () => SKETCH_ASSET_LABELS[interfacePreference.getSnapshot().locale]

export function copyAssets(editor: Editor, doc: DesignDocument, category: Category, items: Asset[]) {
  if (!current(editor, doc)) return false
  if (category === 'color') {
    if (!items.length || items.some(item => !editableAsset(doc, 'color', item.id))) return false
    return duplicateSwatches(editor, doc, items)
  }
  const ids = sources(doc, category, items)
  if (!ids) return false
  const style = category === 'layer' || category === 'text'
  const systemStyles = doc.designSystem?.styles ?? {}
  const names = new Set(
    style
      ? Object.values(systemStyles)
          .filter(s => (s.kind === 'text') === (category === 'text'))
          .map(s => s.name)
      : Object.values(doc.nodes)
          .filter(n => (category === 'symbols' ? n.component || n.componentSet : n.sketchTemplate))
          .map(n => n.name),
  )
  const parents = allParents(doc)
  return (
    editor.change(assetActionLabels().duplicateAsset, draft => {
      ids.forEach((id, index) => {
        let suffix = 2
        const base = items[index].name
        while (names.has(base + ' ' + suffix)) suffix++
        const name = base + ' ' + suffix
        names.add(name)
        if (style) {
          const system = draft.designSystem
          if (!system) return
          const key = uid().toUpperCase()
          system.styles[key] = { ...cloneValue(system.styles[id]), name }
          const fields = system.sketchContainers?.sharedStyleFidelity as Record<string, unknown> | undefined
          if (fields && Object.hasOwn(fields, id)) fields[key] = cloneValue(fields[id])
          cloneSharedStyleFade(draft, id, key)
          cloneSharedStyleContext(draft, id, key)
        } else {
          const nodes = assetTree(doc, id)
          const parent = parents.get(id)
          if (!parent) return
          const created = duplicateGraph(draft, { document: doc, nodes, roots: [id] }, { page: parent })
          cloneAssetMetadata(draft, created.ids)
          const copy = draft.nodes[created.roots[0]]
          copy.name = name
          const siblings = draft.nodes[parent]?.children ?? draft.pages.find(p => p.id === parent)?.children ?? []
          placeAsset(draft, siblings, copy, true)
        }
      })
    }).status === 'committed'
  )
}

export function removeAssets(editor: Editor, doc: DesignDocument, category: Category, items: Asset[]) {
  if (!current(editor, doc)) return false
  if (category === 'color') {
    if (!items.length || items.some(item => !editableAsset(doc, 'color', item.id))) return false
    if (hasProtectedAssetConsumer(doc, new Set(items.map(item => item.id)), 'bindings')) return false
    return removeSwatches(editor, doc, items)
  }
  const ids = sources(doc, category, items)
  if (!ids) return false
  const labels = assetActionLabels()
  if (category !== 'layer' && category !== 'text') {
    // removeNodes reconciles dependents against the materialized pre-edit tree.
    // detachMissing preserves instance position and the resolved override values.
    editor.removeNodes(ids, labels.deleteAsset)
    return ids.every(id => !editor.authoredDocument.nodes[id])
  }
  const removing = new Set(ids)
  if (hasProtectedAssetConsumer(doc, removing, 'styleRefs')) return false
  return (
    editor.change(labels.deleteSharedStyle, draft => {
      const system = draft.designSystem
      if (!system) return
      for (const id of ids) {
        deleteSharedStyleInDraft(draft, id)
        const table = system.sketchContainers?.sharedStyleFidelity as Record<string, unknown> | undefined
        if (table) delete table[id]
        deleteSharedStyleFade(draft, id)
        deleteSharedStyleContext(draft, id)
      }
      const metadata = system.sketchContainers?.nodeMetadata as
        Record<string, { styleRefs?: Record<string, string> }> | undefined
      if (metadata) {
        for (const [nodeId, entry] of Object.entries(metadata)) {
          const refs = entry?.styleRefs
          if (!refs) continue
          for (const [path, refId] of Object.entries(refs)) {
            if (removing.has(refId)) delete refs[path]
          }
          if (!Object.keys(refs).length) delete entry.styleRefs
          if (!Object.keys(entry).length) delete metadata[nodeId]
        }
      }
    }).status === 'committed'
  )
}
