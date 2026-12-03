import { defaultSizing, type DesignDocument, type DesignNode } from './model'
import { deleteSketchNodeBinding, readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'

const axes = [['width', 'horizontalSizing'], ['height', 'verticalSizing']] as const

function readSizingFields(doc: DesignDocument, node: DesignNode) {
  const modern = readSketchNodeBinding(doc, node, 'sketchModernLayout')
  const modeled = readSketchNodeBinding(doc, node, 'sketchModernLayoutModeled')
  const fields: unknown = modern ? JSON.parse(modern) : {}
  const owned: unknown = modeled ? JSON.parse(modeled) : []
  if (!fields || typeof fields !== 'object' || Array.isArray(fields) || !Array.isArray(owned) || owned.some(s => typeof s !== 'string'))
    throw new Error('Invalid Sketch sizing source fields')
  return { fields: fields as Record<string, unknown>, owned: new Set<string>(owned) }
}

function spelling(fields: Record<string, unknown>, axis: string) {
  return ['__' + axis, '_' + axis, axis].find(key => Object.hasOwn(fields, key)) ?? axis
}

function writeOwnership(doc: DesignDocument, node: DesignNode, owned: Set<string>) {
  if (owned.size) setSketchNodeBinding(doc, node, 'sketchModernLayoutModeled', JSON.stringify([...owned]))
  else deleteSketchNodeBinding(doc, node, 'sketchModernLayoutModeled')
}

/** A freeform Group or Graphic can retain Sketch's Fit code, but cannot run Hug layout. */
export function suspendSketchContainerFit(doc: DesignDocument, node: DesignNode, source: DesignNode) {
  if (source.sizing?.width !== 'hug' && source.sizing?.height !== 'hug') return
  const { fields, owned } = readSizingFields(doc, node)
  for (const [dimension, nativeField] of axes) {
    if (source.sizing?.[dimension] !== 'hug') continue
    const key = spelling(fields, nativeField)
    fields[key] = 1
    owned.delete(key)
  }
  setSketchNodeBinding(doc, node, 'sketchModernLayout', JSON.stringify(fields))
  writeOwnership(doc, node, owned)
}

/** Returning to a stack restores only the Fit axes retained by its source layer. */
export function restoreSketchContainerFit(doc: DesignDocument, node: DesignNode) {
  if (!readSketchNodeBinding(doc, node, 'sketchModernLayout')) return
  const { fields, owned } = readSizingFields(doc, node)
  let changed = false
  for (const [dimension, nativeField] of axes) {
    const key = spelling(fields, nativeField)
    if (fields[key] !== 1 || owned.has(key)) continue
    const current = node.sizing?.[dimension]
    if (!current || current === 'fixed' || current === 'hug') node.sizing = { ...defaultSizing(), ...node.sizing, [dimension]: 'hug' }
    owned.add(key)
    changed = true
  }
  if (changed) writeOwnership(doc, node, owned)
}

export function sketchReservesSpace(doc: DesignDocument, node: DesignNode): boolean {
  try {
    const { fields } = readSizingFields(doc, node)
    const item = fields[spelling(fields, 'flexItem')] as {preserveSpaceWhenHidden?: unknown} | undefined
    return item?.preserveSpaceWhenHidden === true
  } catch { return false }
}

export function setSketchReservesSpace(doc: DesignDocument, node: DesignNode, preserveSpaceWhenHidden: boolean) {
  const { fields, owned } = readSizingFields(doc, node)
  const key = spelling(fields, 'flexItem')
  const item = fields[key]
  if (item !== undefined && (!item || typeof item !== 'object' || Array.isArray(item)))
    throw new Error('Invalid Sketch stack item')
  fields[key] = { _class: 'MSImmutableFlexItem', alignSelf: 5, ...item, ignoreLayout: !!node.sizing?.absolute, preserveSpaceWhenHidden }
  setSketchNodeBinding(doc, node, 'sketchModernLayout', JSON.stringify(fields))
  writeOwnership(doc, node, owned.add(key))
}
