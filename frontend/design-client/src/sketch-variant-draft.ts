import type { Editor } from './engine'
import { uid, type DesignDocument, type DesignNode } from './model'
import { interfacePreference } from './interface-preference'
import { interactivePath } from './selection-hierarchy'
import { allParents } from './geometry'
import { isEffectivelyHidden, isEffectivelyLocked } from './layer-lock'
import { commitPendingEdits } from './pending-edits'
import { isNodeOnProtectedPage } from './protected-page-guard'
import { localizedRuntimeError } from './runtime-error-i18n'
import { deleteSketchNodeBinding, readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'
import { newSketchVariantValue, SKETCH_INACTIVE_SPECS, SKETCH_VARIANT_PROPERTIES, setVariantAxisOrder, toggleVariantValues, variantAxisOrder, variantMembers } from './sketch-variants'
import { removeVariantAxisBindingPaths, renameVariantAxisBindingPaths } from './variant-binding-paths'
import { formatVariantName, validVariantAxisName, validVariantValue } from './variant-names'

const VARIANT_DRAFT_LABELS = {
  'zh-CN': { editProperties: '编辑变体属性' },
  en: { editProperties: 'Edit Variant Properties' },
} as const

type NamedId = { do_objectID: string; name: string; _class?: string }
type Property = NamedId & { values: NamedId[] }
export type VariantDraft = {
  needsProperty?:boolean
  properties: Property[]
  rows: { id: string; values: string[] }[]
}

const label = (name: unknown): name is string => validVariantValue(name)
const axis = (name: string) => validVariantAxisName(name)
export const newProperty = (name: string): Property => ({
  _class: 'variantProperty', do_objectID: uid().toUpperCase(), name, values: [],
})
export const newValue: (name: string) => NamedId = newSketchVariantValue
const addValue = (property: Property, name: string) => {
  if (!property.values.some(value => value.name === name)) property.values.push(newValue(name))
}

/** Interpret the inert Sketch catalog in a draft only. Ambiguous identities
 * and foreign children must never be silently relabelled or dropped. */
export function readVariantDraft(doc: DesignDocument, set: DesignNode): VariantDraft | undefined {
  try {
    const ids = variantMembers(doc,set)
    if (!ids.length || ids.some(id => !doc.nodes[id]?.component)) return
    const original = readSketchNodeBinding(doc,set,SKETCH_VARIANT_PROPERTIES)
    const catalog:Property[] = original ? JSON.parse(original) : []
    if (!Array.isArray(catalog) || catalog.length>16) return
    const identities = new Set<string>()
    const unique = (item:NamedId) => {
      if (!item || typeof item.do_objectID !== 'string' || !item.do_objectID ||
          identities.has(item.do_objectID) || !label(item.name)) return false
      identities.add(item.do_objectID)
      return true
    }
    if (new Set(catalog.map(p => p.name)).size !== catalog.length ||
        catalog.some(p => !unique(p) || !axis(p.name) || !Array.isArray(p.values) ||
          p.values.some(v => !unique(v)) || new Set(p.values.map(v => v.name)).size !== p.values.length)) return
    if (set.componentSet) {
      const first = doc.nodes[ids[0]].component!.variants
      const properties = catalog.filter(p => Object.hasOwn(first,p.name))
      for (const key of Object.keys(first))
        if (!properties.some(p => p.name === key)) properties.push(newProperty(key))
      const rows = ids.map(id => ({id,values: properties.map(p => {
        const value = doc.nodes[id].component!.variants[p.name]
        addValue(p,value)
        return value
      })}))
      return {properties,rows}
    }
    const raw = readSketchNodeBinding(doc,set,SKETCH_INACTIVE_SPECS)
    if (!raw) return
    const specs:Record<string,Record<string,string> | null> = JSON.parse(raw)
    if (!specs || Array.isArray(specs) || Object.keys(specs).length !== ids.length ||
        ids.some(id => !Object.hasOwn(specs,id))) return
    const keys = new Set(catalog.map(p => p.do_objectID))
    if (Object.values(specs).some(spec => spec != null &&
        (typeof spec !== 'object' || Array.isArray(spec) || Object.keys(spec).some(key => !keys.has(key))))) return
    const properties = catalog.length ? catalog : [newProperty('Property 1')]
    const rows = ids.map(id => ({id,values:properties.map(p => {
      const value = specs[id]?.[p.do_objectID]
      return p.values.find(v => v.do_objectID === value)?.name ?? ''
    })}))
    return {properties, rows, needsProperty:!catalog.length}
  } catch {
    return undefined
  }
}

export function variantIssues(draft: VariantDraft) {
  const counts = new Map<string, number>()
  for (const row of draft.rows) {
    const key = JSON.stringify(row.values)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return draft.rows.map(({values}) => {
    if (values.length !== draft.properties.length || values.some(value => !label(value))) return 'incomplete'
    if (counts.get(JSON.stringify(values))! > 1) return 'duplicate'
    return undefined
  })
}

/** Sketch keeps the same combination when copying a multi-property or
 * toggle variant. Store that temporary conflict exactly like a conflicting
 * native import. Every master remains addressable by its component ID. */
export function retainSketchVariantCopy(doc:DesignDocument,set:DesignNode,source:string,copy:string,page:string,english:boolean) {
  const draft = readVariantDraft(doc,set)
  if (!draft) throw Error(english ? 'Cannot read this variant catalog safely.' : '无法安全读取此变体集的属性。')
  if (draft.properties.length<=1 && !toggleVariantValues(draft.properties[0]?.values.map(v=>v.name) ?? [])) return false
  const parents = allParents(doc)
  const selected = draft.rows.find(row=>row.id===source)
  if (set.kind!=='section' || !set.componentSet || !selected || variantIssues(draft).some(Boolean) ||
      draft.rows.some(row=>!interactivePath(doc,page,row.id,false,parents).length))
    throw Error(english ? 'Make the complete variant set editable before adding a copy.' : '请确保整个变体集可编辑后再添加副本。')
  const rows = [...draft.rows,{id:copy,values:selected.values}]
  const values = draft.properties.map(p=>new Map(p.values.map(v=>[v.name,v.do_objectID])))
  const specs = Object.fromEntries(rows.map(row=>[row.id,Object.fromEntries(draft.properties.map((p,i)=>
    [p.do_objectID,values[i].get(row.values[i])!]))]))
  setSketchNodeBinding(doc,set,SKETCH_VARIANT_PROPERTIES,JSON.stringify(draft.properties))
  setSketchNodeBinding(doc,set,SKETCH_INACTIVE_SPECS,JSON.stringify(specs))
  set.componentSet = false
  for (const row of rows) doc.nodes[row.id].component!.variants = {}
  return true
}

/** Match values by their native identity. Swapping or renaming two labels
 * together must never switch the instances or change their variantSpecs. */
export function editVariantProperty(draft: VariantDraft, property: Property): VariantDraft | undefined {
  const index = draft.properties.findIndex(p => p.do_objectID === property.do_objectID)
  const values = new Map(property.values.map(v => [v.do_objectID, v.name]))
  if (!axis(property.name) || draft.properties.some((p,i) => i !== index && p.name === property.name) ||
      !values.size || values.size !== property.values.length || property.values.some(v => !label(v.name)) ||
      new Set(values.values()).size !== values.size) return
  if (index < 0) {
    if (draft.properties.length >= 16) return
    return {
      properties: [...draft.properties, property],
      rows: draft.rows.map(row => ({...row, values: [...row.values, property.values[0].name]})),
    }
  }
  const renamed = new Map(draft.properties[index].values.map(v => [v.name, values.get(v.do_objectID)]))
  if (draft.rows.some(row => {
    const current = row.values[index]
    return current !== '' && (!renamed.has(current) || !renamed.get(current))
  })) return
  return {
    properties: draft.properties.map((p,i) => i === index ? property : p),
    rows: draft.rows.map(row => ({
      ...row,
      values: row.values.map((name,i) => i === index ? (name === '' ? '' : (renamed.get(name) ?? '')) : name),
    })),
  }
}

/** A removed axis cannot make two previously unique sources ambiguous. */
export function removeVariantProperty(draft: VariantDraft, index: number): VariantDraft | undefined {
  if (!draft.properties[index] || draft.properties.length === 1) return
  const next = {
    properties: draft.properties.filter((_,i) => i !== index),
    rows: draft.rows.map(row => ({...row, values: row.values.filter((_,i) => i !== index)})),
  }
  if (!variantIssues(next).some(Boolean)) return next
}

export function canEditVariantSet(editor: Editor, setId: string) {
  const doc = editor.authoredDocument
  if (editor.readOnly || !doc.nodes[setId]) return false
  const parents = editor.parentMap(doc)
  return !isEffectivelyLocked(doc, setId, parents) &&
    !isEffectivelyHidden(doc, setId, parents) &&
    !isNodeOnProtectedPage(doc, setId, parents)
}

/** The editor re-validates this single transaction in Rust. A partially
 * resolved combination never becomes an executable component set. */
export function commitVariantDraft(editor: Editor, setId: string, base: DesignDocument, changes: VariantDraft) {
  if (!changes.properties.length || changes.properties.some(p=>!axis(p.name)) ||
      new Set(changes.properties.map(p=>p.name)).size!==changes.properties.length ||
      editor.authoredDocument !== base || editor.state.busy || editor.interactionActive ||
      !canEditVariantSet(editor, setId) || variantIssues(changes).some(Boolean)) return false
  if (!commitPendingEdits(editor)) return false
  if (editor.authoredDocument !== base || editor.state.busy || editor.interactionActive ||
      !canEditVariantSet(editor, setId)) return false
  const members = variantMembers(base, base.nodes[setId])
  const parents = editor.parentMap(base)
  if (members.length !== changes.rows.length || members.some((id,i) =>
      changes.rows[i].id !== id || !interactivePath(base,editor.state.page,id,false,parents).length)) return false
  const { uiMode, locale } = interfacePreference.getSnapshot()
  const sketchMode = uiMode === 'sketch'
  const { properties, rows } = structuredClone(changes)
  const previousProperties = readVariantDraft(base, base.nodes[setId])?.properties.map(property => ({
    id: property.do_objectID, name: property.name,
  })) ?? [...new Set(members.flatMap(id => Object.keys(base.nodes[id]?.component?.variants ?? {})))]
    .map(name => ({ id: undefined as string | undefined, name }))
  const result = editor.change(VARIANT_DRAFT_LABELS[locale].editProperties, doc => {
    const owner = doc.nodes[setId]
    for (const row of rows) {
      const member = doc.nodes[row.id]
      const component = member.component
      if (!component) continue
      const previous = component.variants
      const next: [string, string][] = properties.map((p,i) => {
        addValue(p,row.values[i])
        return [p.name,row.values[i]]
      })
      const nextVariants = Object.fromEntries(next)
      if (next.length !== Object.keys(previous).length || next.some(([name,value]) => value !== previous[name])) {
        const formatted = sketchMode ? row.values.join('/') : formatVariantName(nextVariants)
        if (formatted) member.name = formatted
      }
      component.variants = nextVariants
    }
    owner.componentSet = true
    const nextNames = new Set(properties.map(property => property.name))
    const previousNames = new Set(previousProperties.map(property => property.name))
    previousProperties.forEach((old, index) => {
      const byId = old.id !== undefined
        ? properties.find(property => property.do_objectID === old.id)
        : undefined
      if (byId) {
        if (byId.name !== old.name) renameVariantAxisBindingPaths(doc, setId, old.name, byId.name)
        return
      }
      if (nextNames.has(old.name)) return
      const candidate = properties[index]
      if (candidate && !previousNames.has(candidate.name)) {
        renameVariantAxisBindingPaths(doc, setId, old.name, candidate.name)
      } else {
        removeVariantAxisBindingPaths(doc, setId, old.name)
      }
    })
    setSketchNodeBinding(doc, owner, SKETCH_VARIANT_PROPERTIES, JSON.stringify(properties))
    if (!sketchMode) setVariantAxisOrder(doc, owner, properties.map(property => property.name))
    deleteSketchNodeBinding(doc,owner,SKETCH_INACTIVE_SPECS)
  })
  return result.status === 'committed' || result.status === 'unchanged'
}

/** Unused choices stay in the catalog until an explicit cleanup. */
export function unusedVariantEntries({properties,rows}:VariantDraft) {
  const unusedProperties:number[] = []
  const unusedValues:string[] = []
  properties.forEach((axis,i)=>{
    const live = new Set(rows.map(row=>row.values[i]).filter(Boolean))
    if (!live.size) unusedProperties.push(i)
    else for (const value of axis.values) if (!live.has(value.name)) unusedValues.push(value.do_objectID)
  })
  return {unusedProperties,unusedValues}
}


/** Sketch's live catalog owns property/value order and unused choices. These
 * helpers edit that binding transactionally without changing member variant
 * identities, instance links or native property/value UUIDs. */
function writeCatalog(doc: DesignDocument, setId: string, properties: Property[]) {
  setSketchNodeBinding(doc, doc.nodes[setId], SKETCH_VARIANT_PROPERTIES, JSON.stringify(properties))
}

export function reorderVariantPropertyInDoc(doc: DesignDocument, setId: string, axis: string, delta: -1 | 1) {
  const set = doc.nodes[setId]
  if (!set) return false
  const draft = readVariantDraft(doc, set)
  if (!draft) return false
  const at = draft.properties.findIndex(p => p.name === axis)
  const to = at + delta
  if (at < 0 || to < 0 || to >= draft.properties.length) return false
  const properties = [...draft.properties]
  const [moved] = properties.splice(at, 1)
  properties.splice(to, 0, moved)
  writeCatalog(doc, setId, properties)
  return true
}

export function removeVariantPropertyInDoc(doc: DesignDocument, setId: string, axis: string) {
  const set = doc.nodes[setId]
  if (!set) return false
  const draft = readVariantDraft(doc, set)
  if (!draft) return false
  const at = draft.properties.findIndex(p => p.name === axis)
  if (at < 0) return false
  writeCatalog(doc, setId, draft.properties.filter((_, index) => index !== at))
  return true
}

export function reorderVariantValueInDoc(doc: DesignDocument, setId: string, axis: string, value: string, delta: -1 | 1) {
  const set = doc.nodes[setId]
  if (!set) return false
  const draft = readVariantDraft(doc, set)
  if (!draft) return false
  const property = draft.properties.find(p => p.name === axis)
  if (!property) return false
  const at = property.values.findIndex(v => v.name === value)
  const to = at + delta
  if (at < 0 || to < 0 || to >= property.values.length) return false
  const values = [...property.values]
  const [moved] = values.splice(at, 1)
  values.splice(to, 0, moved)
  writeCatalog(doc, setId, draft.properties.map(p => p === property ? { ...p, values } : p))
  return true
}

export function canRemoveVariantValueInDoc(doc: DesignDocument, setId: string, axis: string, value: string) {
  const set = doc.nodes[setId]
  if (!set) return false
  const draft = readVariantDraft(doc, set)
  if (!draft) return false
  const index = draft.properties.findIndex(p => p.name === axis)
  if (index < 0) return false
  const property = draft.properties[index]
  if (property.values.length <= 1 || !property.values.some(v => v.name === value)) return false
  return !draft.rows.some(row => row.values[index] === value)
}

export function removeVariantValueInDoc(doc: DesignDocument, setId: string, axis: string, value: string) {
  if (!canRemoveVariantValueInDoc(doc, setId, axis, value)) return false
  const set = doc.nodes[setId]
  if (!set) return false
  const draft = readVariantDraft(doc, set)
  if (!draft) return false
  const properties = draft.properties.map(p => p.name === axis
    ? { ...p, values: p.values.filter(v => v.name !== value) } : p)
  writeCatalog(doc, setId, properties)
  return true
}


export function removeVariantAxisInDoc(doc: DesignDocument, setId: string, axis: string, sketch: boolean) {
  const set = doc.nodes[setId]
  if (!set?.componentSet) throw localizedRuntimeError('请选择组件集')
  const members = variantMembers(doc, set)
  const first = members.length ? doc.nodes[members[0]]?.component?.variants : undefined
  if (!first || !Object.hasOwn(first, axis)) return
  const order = variantAxisOrder(doc, set, first).filter(name => name !== axis)
  if (!order.length) throw localizedRuntimeError('组件集至少需要保留一个变体属性')
  const seen = new Set<string>()
  for (const id of members) {
    const comp = doc.nodes[id]?.component
    if (!comp) continue
    const combination = JSON.stringify(order.map(key => comp.variants[key]))
    if (seen.has(combination)) throw localizedRuntimeError('删除该变体属性会导致多个变体组合冲突')
    seen.add(combination)
  }
  if (sketch) removeVariantPropertyInDoc(doc, setId, axis)
  for (const id of members) {
    const member = doc.nodes[id]
    const comp = member?.component
    if (!comp || !Object.hasOwn(comp.variants, axis)) continue
    delete comp.variants[axis]
    const orderedKeys = order.filter(key => Object.hasOwn(comp.variants, key))
    comp.variants = Object.fromEntries(orderedKeys.map(key => [key, comp.variants[key]]))
    const formatted = sketch
      ? orderedKeys.map(key => comp.variants[key]).join('/')
      : formatVariantName(comp.variants)
    if (formatted) member.name = formatted
  }
  removeVariantAxisBindingPaths(doc, setId, axis)
  if (!sketch) setVariantAxisOrder(doc, set, order)
}

export function reorderVariantAxisInDoc(doc: DesignDocument, setId: string, axis: string, delta: -1 | 1, sketch: boolean) {
  const set = doc.nodes[setId]
  if (!set?.componentSet) throw localizedRuntimeError('请选择组件集')
  if (sketch) {
    if (!reorderVariantPropertyInDoc(doc, setId, axis, delta)) return
    const members = variantMembers(doc, set)
    const first = members.length ? doc.nodes[members[0]]?.component?.variants : undefined
    const order = first ? variantAxisOrder(doc, set, first) : []
    for (const id of members) {
      const member = doc.nodes[id]
      const comp = member?.component
      if (!comp) continue
      const orderedKeys = order.filter(key => Object.hasOwn(comp.variants, key))
      comp.variants = Object.fromEntries(orderedKeys.map(key => [key, comp.variants[key]]))
      member.name = orderedKeys.map(key => comp.variants[key]).join('/')
    }
    return
  }
  const members = variantMembers(doc, set)
  const first = members.length ? doc.nodes[members[0]]?.component?.variants : undefined
  const order = first ? variantAxisOrder(doc, set, first) : []
  const at = order.indexOf(axis), to = at + delta
  if (at < 0 || to < 0 || to >= order.length) return
  const [moved] = order.splice(at, 1)
  order.splice(to, 0, moved)
  setVariantAxisOrder(doc, set, order)
  for (const id of members) {
    const member = doc.nodes[id]
    const comp = member?.component
    if (!comp) continue
    const orderedKeys = order.filter(key => Object.hasOwn(comp.variants, key))
    comp.variants = Object.fromEntries(orderedKeys.map(key => [key, comp.variants[key]]))
    const formatted = formatVariantName(comp.variants)
    if (formatted) member.name = formatted
  }
}
