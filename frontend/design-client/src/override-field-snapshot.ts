import type { DesignNode } from './model'

const OVERRIDE_TEXT_FIELDS = [
  'text', 'textRuns', 'fontSize', 'fontFamily', 'fontWeight', 'fontStyle', 'textStyle',
  'textCase', 'textDecoration', 'textAlignHorizontal', 'textAlignVertical', 'textPath',
] as const

export function overrideFieldSnapshot(node: DesignNode) {
  const record = node as unknown as Record<string, unknown>
  return {
    text: OVERRIDE_TEXT_FIELDS.map(field => record[field]),
    images: node.fills.map(fill => fill.kind === 'image' ? `${fill.id}\u0000${fill.image ?? ''}` : fill.id),
    visible: node.visible,
    instance: node.instance ? `${node.instance.componentId}\u0000${JSON.stringify(node.instance.propertyValues)}` : '',
  }
}

export function changedOverrideFields(node: DesignNode, before: ReturnType<typeof overrideFieldSnapshot>) {
  const after = overrideFieldSnapshot(node)
  const changed = new Set<string>()
  if (after.text.some((value, index) => value !== before.text[index])) changed.add('stringValue')
  if (after.images.length !== before.images.length || after.images.some((value, index) => value !== before.images[index]))
    changed.add('image')
  if (after.visible !== before.visible) changed.add('isVisible')
  if (after.instance !== before.instance) changed.add('symbolID')
  return changed
}
