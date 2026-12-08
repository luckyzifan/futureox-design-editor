import { detach } from './components'
import { cloneValue } from './draft'
import { detachMissing } from './components'
import type { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import type { ComponentInstance, DesignDocument, DesignNode } from './model'
import { deleteSketchNodeBinding, readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'

export type SketchDetachMode = 'instance' | 'contents'

function selectedRoots(editor: Editor, ids: readonly string[]) {
  const {doc,busy} = editor.state
  if (busy || editor.interactionActive || !ids.length) return
  const parents = editor.parentMap()
  const roots = new Set<string>()
  for (const id of ids) {
    const selected = doc.nodes[id]
    if (!selected?.instance && !selected?.component) return
    const root = doc.nodes[selected.instanceOrigin?.owner ?? id]
    if (root.component && (doc.nodes[parents.get(id) ?? '']?.componentSet ||
        readSketchNodeBinding(doc,root,'sketchForeignLibraryID') ||
        Object.values(doc.designSystem?.libraries ?? {}).some(lib => lib.componentIds.includes(id)))) return
    for (let at: string | undefined = id; at && doc.nodes[at]; at = parents.get(at))
      if (doc.nodes[at].locked) return
    roots.add(root.id)
  }
  return [...roots]
}

export function canDetachSketchSymbols(editor: Editor, ids = editor.state.selection) {
  return !!selectedRoots(editor,ids)
}

function clearSymbol(doc: DesignDocument, layer: DesignNode) {
  delete layer.component
  delete layer.instance
  for (const key of ['symbolID','instanceOf','sketchResponsiveSymbolMaster','sketchResponsiveSymbolInstance','sketchOverrideProperties'])
    deleteSketchNodeBinding(doc,layer,key)
}

/** Generated layers use source metadata during layout. Once promoted, the
 * placement needs its own receipts, particularly for resizing and scale. */
function copyLayout(doc: DesignDocument, before: DesignDocument, layer: DesignNode, source: DesignNode, instance: boolean) {
  const keys = ['sketchFixedUnpinnedAxes','sketchLegacyConstraints','sketchModernLayout','sketchModernLayoutModeled',
    'sketchLayerFlags','sketchContainerCorners','sketchSourceRoundedFill','sketchSmartLayout']
  if (instance) keys.push('instanceOf','sketchResponsiveSymbolInstance')
  for (const key of keys) {
    const value = readSketchNodeBinding(before,source,key)
    if (value !== undefined) setSketchNodeBinding(doc,layer,key,value)
  }
}

/** A resolved nested instance already knows its effective symbol and
 * properties. Layer overrides on its former owner still use full paths. */
function promote(before: DesignDocument, owner: ComponentInstance, child: DesignNode) {
  const result = cloneValue(child.instance!)
  const prefix = child.instanceOrigin!.key
  const merge = (path: string, fields: Record<string,unknown>) => {
    if (path !== prefix && !path.startsWith(prefix+'/')) return
    const local = path === prefix ? '$root' : path.slice(prefix.length+1)
    const values = cloneValue(fields)
    if (local === '$root') {
      // These are represented by the new instance's own symbol and values.
      delete values.swapComponent
      delete values.propertyValues
    }
    if (Object.keys(values).length)
      result.overrides[local] = {...result.overrides[local],...values}
  }
  for (const [id,p] of Object.entries(before.nodes[owner.componentId].component!.properties)) {
    if (p.unbound) continue
    const field = p.kind === 'text' ? 'text' : p.kind === 'boolean' ? 'visible' : 'swapComponent'
    const value = owner.propertyValues[id] ?? p.defaultValue
    for (const key of [p.targetKey,...p.alsoTargets ?? []]) merge(key,{[field]:value})
  }
  for (const [key,fields] of Object.entries(owner.overrides)) merge(key,fields)
  return result
}

function detachPlacement(doc: DesignDocument, before: DesignDocument, id: string, all: boolean, sources: Set<string>) {
  const root = doc.nodes[id]
  const owner = before.nodes[id]?.instance
  if (!root.instance || !owner) return
  detach(doc,id,before)
  clearSymbol(doc,root)
  // Restore just the first surviving instance on each branch. The kernel
  // regenerates its descendants, with paths relative to their new owner.
  const reveal = (child: string, retained?: DesignNode) => {
    const old = before.nodes[child], layer = doc.nodes[child]
    const origin = old.instanceOrigin
    if (origin?.owner !== id) {
      if (all && layer.instance && !layer.instanceOrigin) detachPlacement(doc,before,child,true,sources)
      return
    }
    if (retained) {
      layer.instanceOrigin = {...origin,owner:retained.id,key:origin.key.slice(retained.instanceOrigin!.key.length+1)}
      delete layer.componentKey
      if (old.instance) layer.instance = cloneValue(old.instance)
    } else {
      const keep = !all && !!old.instance && !sources.has(old.instance.componentId)
      const template = before.nodes[origin.source]
      if (template) copyLayout(doc,before,layer,template,keep)
      if (keep) {
        layer.instance = promote(before,owner,old)
        retained = old
      } else if (old.instance) clearSymbol(doc,layer)
    }
    for (const key of old.children) reveal(key,retained)
  }
  for (const child of before.nodes[id].children) reveal(child)
}

export type SketchDetachPrompt = { title:string; body:string; remove: () => void }
const prompts = new WeakMap<Editor, (prompt:SketchDetachPrompt)=>void>()
export function bindSketchDetachPrompt(editor:Editor, show:(prompt:SketchDetachPrompt)=>void) {
  prompts.set(editor,show)
  return () => { if (prompts.get(editor) === show) prompts.delete(editor) }
}

/** One history entry for the entire selection, including every placement
 * of a selected local source. Detaching a source keeps the frame in place. */
export function detachSketchSymbols(editor: Editor, mode: SketchDetachMode, ids = editor.state.selection) {
  if (interfacePreference.getSnapshot().uiMode !== 'sketch') return
  const roots = selectedRoots(editor,ids)
  if (!roots) return
  const before = editor.state.doc
  const all = mode === 'contents'
  const sources = new Set(roots.filter(id => before.nodes[id].component))
  const placements = new Set(roots.filter(id => before.nodes[id].instance))
  const addNested = (id: string) => {
    const n = before.nodes[id]
    if (n.instance && !n.instanceOrigin) placements.add(id)
    else for (const child of n.children) addNested(child)
  }
  if (sources.size) {
    for (const n of Object.values(before.nodes))
      if (n.instance && !n.instanceOrigin && sources.has(n.instance.componentId)) placements.add(n.id)
    if (all) for (const id of sources) addNested(id)
  }
  const label = all ? '分离全部内容' : sources.size ? '分离组件' : '分离实例'
  const apply = () => editor.change(label,doc => {
    for (const id of placements) detachPlacement(doc,before,id,all,sources)
    // A selected source can also occur inside another master. Its
    // generated copies remain owned by that other instance; they must
    // drop the obsolete reference before the kernel rebuilds the tree.
    if (sources.size) {
      for (const n of Object.values(doc.nodes))
        if (n.instanceOrigin && n.instance && sources.has(n.instance.componentId)) delete n.instance
      for (const id of sources) clearSymbol(doc,doc.nodes[id])
      detachMissing(doc, before)
    }
  },roots)
  if (!sources.size) return apply()
  const {version,page,selection} = editor.state
  const session = editor.sessionGeneration
  const en = interfacePreference.getSnapshot().locale === 'en'
  const single = sources.size === 1
  prompts.get(editor)?.({
    title: single
      ? (en ? 'Are you sure you want to remove this component source?' : '您确定要移除这个组件来源吗？')
      : (en ? 'Are you sure you want to remove these component sources?' : '您确定要移除这些组件来源吗？'),
    body: single
      ? (en ? 'The component source will be converted to a frame and all its instances will be detached.'
        : '该组件来源将转换为画框，其所有实例将被分离。')
      : (en ? 'The component sources will become frames and all their instances will be detached.'
        : '这些组件来源将转换为画框，其所有实例将被分离。'),
    remove() {
      const now = editor.state
      if (editor.sessionGeneration !== session || now.version !== version || now.doc !== before ||
          now.page !== page || now.selection.length !== selection.length ||
          now.selection.some((id,i)=>id!==selection[i]) || !selectedRoots(editor,roots) ||
          interfacePreference.getSnapshot().uiMode !== 'sketch') {
        editor.notify(en ? 'The selection changed. Select the source again.' : '选区已变化，请重新选择组件来源。')
        return
      }
      apply()
    },
  })
}
