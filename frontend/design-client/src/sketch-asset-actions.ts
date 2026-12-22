import { apply, bounds, boxPoints } from './commands/affine'
import { cloneValue } from './draft'
import { duplicateGraph } from './duplicate-graph'
import type { Editor } from './engine'
import { allParents } from './geometry'
import { interfacePreference } from './interface-preference'
import { uid, type DesignDocument, type DesignNode } from './model'
import { editableAsset, type Asset } from './sketch-assets'
import { readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'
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
  category === 'color' ? localSwatches(doc, rows) : !!sources(doc, category, rows)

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
  !editor.state.busy &&
  !editor.interactionActive &&
  editor.authoredDocument === doc

export function copyAssets(editor: Editor, doc: DesignDocument, category: Category, items: Asset[]) {
  if (!current(editor, doc)) return false
  if (category === 'color') return duplicateSwatches(editor, doc, items)
  const ids = sources(doc, category, items)
  if (!ids) return false
  const style = category === 'layer' || category === 'text'
  const names = new Set(
    style
      ? Object.values(doc.designSystem!.styles)
          .filter(s => (s.kind === 'text') === (category === 'text'))
          .map(s => s.name)
      : Object.values(doc.nodes)
          .filter(n => (category === 'symbols' ? n.component || n.componentSet : n.sketchTemplate))
          .map(n => n.name),
  )
  const parents = allParents(doc)
  return (
    editor.change('创建资源副本', draft => {
      ids.forEach((id, index) => {
        let suffix = 2
        const base = items[index].name
        while (names.has(base + ' ' + suffix)) suffix++
        const name = base + ' ' + suffix
        names.add(name)
        if (style) {
          const system = draft.designSystem!
          const key = uid().toUpperCase()
          system.styles[key] = { ...cloneValue(system.styles[id]), name }
          const fields = system.sketchContainers?.sharedStyleFidelity as Record<string, unknown> | undefined
          if (fields && Object.hasOwn(fields, id)) fields[key] = cloneValue(fields[id])
          cloneSharedStyleFade(draft, id, key)
        } else {
          const nodes = assetTree(doc, id)
          const parent = parents.get(id)!
          const created = duplicateGraph(draft, { document: doc, nodes, roots: [id] }, { page: parent })
          cloneAssetMetadata(draft, created.ids)
          const copy = draft.nodes[created.roots[0]]
          copy.name = name
          const siblings = draft.nodes[parent]?.children ?? draft.pages.find(p => p.id === parent)!.children
          placeAsset(draft, siblings, copy, true)
        }
      })
    }).status === 'committed'
  )
}

export function removeAssets(editor: Editor, doc: DesignDocument, category: Category, items: Asset[]) {
  if (!current(editor, doc)) return false
  if (category === 'color') return removeSwatches(editor, doc, items)
  const ids = sources(doc, category, items)
  if (!ids) return false
  if (category !== 'layer' && category !== 'text') {
    // removeNodes reconciles dependents against the materialized pre-edit tree.
    // detachMissing preserves instance position and the resolved override values.
    editor.removeNodes(ids, '删除资源')
    return ids.every(id => !editor.authoredDocument.nodes[id])
  }
  const removing = new Set(ids)
  return (
    editor.change('删除共享样式', draft => {
      const system = draft.designSystem!
      const metadata = system.sketchContainers?.nodeMetadata as
        Record<string, { styleRefs?: Record<string, string> }> | undefined
      for (const n of Object.values(draft.nodes)) {
        for (const fields of Object.values(n.instance?.overrides ?? {})) {
          if (Object.values(fields.styleRefs ?? {}).some(id => removing.has(String(id))))
            throw Error('组件覆盖仍使用该样式')
        }
        // The document already contains resolved paints, typography and manual
        // overrides. Remove both the active link and the native fallback receipt.
        for (const refs of [n.styleRefs, metadata?.[n.id]?.styleRefs]) {
          if (!refs) continue
          for (const [path, id] of Object.entries(refs))
            if (removing.has(id)) {
              delete refs[path]
              if (path === 'fills') delete n.sketchLayerStyleOverridden
              if (path === 'textStyle') delete n.sketchTextStyleOverridden
            }
        }
      }
      for (const id of ids) {
        delete system.styles[id]
        const table = system.sketchContainers?.sharedStyleFidelity as Record<string, unknown> | undefined
        if (table) delete table[id]
        deleteSharedStyleFade(draft, id)
      }
    }).status === 'committed'
  )
}
