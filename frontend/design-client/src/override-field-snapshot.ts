import type { DesignNode } from './model'

const OVERRIDE_TEXT_STYLE_FIELDS = [
  'fontSize', 'fontFamily', 'fontWeight', 'fontStyle', 'textStyle',
  'textCase', 'textDecoration', 'textAlignHorizontal', 'textAlignVertical', 'textPath',
] as const

function stable(value: unknown) {
  return JSON.stringify(value ?? null)
}

/** Paint fills participate in both color and layer-style override controls;
 * replacing an image blob is tracked separately by `images`. */
function fillStyleSnapshot(node: DesignNode) {
  return stable(node.fills.map(fill => {
    const { image: _image, ...rest } = fill as unknown as Record<string, unknown>
    return rest
  }))
}

function paintBindingSnapshot(node: DesignNode, prefix: 'fills.' | 'strokes.' | 'effects.') {
  return stable(Object.fromEntries(Object.entries(node.bindings ?? {}).filter(([key]) => key.startsWith(prefix))))
}

export function overrideFieldSnapshot(node: DesignNode) {
  const record = node as unknown as Record<string, unknown>
  return {
    text: node.text ?? '',
    textRuns: stable(node.textRuns),
    textStyle: stable(OVERRIDE_TEXT_STYLE_FIELDS.map(field => record[field])),
    fillStyle: fillStyleSnapshot(node),
    fillBindings: paintBindingSnapshot(node, 'fills.'),
    strokeBindings: paintBindingSnapshot(node, 'strokes.'),
    effectBindings: paintBindingSnapshot(node, 'effects.'),
    strokes: stable(node.strokes),
    effects: stable(node.effects),
    styleFills: stable(node.styleRefs?.fills),
    styleText: stable(node.styleRefs?.textStyle),
    images: node.fills.map(fill => fill.kind === 'image' ? `${fill.id}\u0000${fill.image ?? ''}` : fill.id),
    visible: node.visible,
    instance: node.instance ? `${node.instance.componentId}\u0000${stable(node.instance.propertyValues)}` : '',
  }
}

export function changedOverrideFields(node: DesignNode, before: ReturnType<typeof overrideFieldSnapshot>) {
  const after = overrideFieldSnapshot(node)
  const changed = new Set<string>()
  if (after.text !== before.text) changed.add('stringValue')
  if (after.textRuns !== before.textRuns) {
    changed.add('textStyle')
    if (after.text === before.text) changed.add('stringValue')
  }
  if (after.textStyle !== before.textStyle) changed.add('textStyle')
  if (after.images.length !== before.images.length || after.images.some((value, index) => value !== before.images[index]))
    changed.add('image')
  if (after.fillStyle !== before.fillStyle || after.fillBindings !== before.fillBindings) {
    changed.add('fillColor')
    changed.add('tintColor')
    changed.add('fills')
    changed.add('layerStyle')
  }
  if (after.strokes !== before.strokes || after.strokeBindings !== before.strokeBindings) {
    changed.add('strokes')
    changed.add('layerStyle')
  }
  if (after.effects !== before.effects || after.effectBindings !== before.effectBindings) {
    changed.add('effects')
    changed.add('layerStyle')
  }
  if (after.styleFills !== before.styleFills) changed.add('layerStyle')
  if (after.styleText !== before.styleText) changed.add('textStyle')
  if (after.visible !== before.visible) changed.add('isVisible')
  if (after.instance !== before.instance) changed.add('symbolID')
  return changed
}
