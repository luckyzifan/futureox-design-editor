import { defaultLayout, defaultSizing, type AutoLayout, type DesignNode, type Sizing } from './model'

export function safeAlignment<T extends string>(value: T) {
  return value === 'unsafe-center' ? 'center' : value === 'unsafe-end' ? 'end' : value
}

export function sketchAlignment<T extends string>(value: T) {
  return value === 'center' ? 'unsafe-center' : value === 'end' ? 'unsafe-end' : value
}

export function setLayoutProperties(node: DesignNode, patch: Partial<AutoLayout>, sketch: boolean) {
  const layout = { ...defaultLayout(), ...node.layout }
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) delete (layout as unknown as Record<string, unknown>)[key]
    else (layout as unknown as Record<string, unknown>)[key] = value
  }
  if (layout.mode !== 'horizontal' && layout.align === 'baseline') layout.align = 'start'
  if (sketch) {
    // Official Sketch 2026.4.2 uses signed overflow for Center and End (#4616).
    layout.justify = sketchAlignment(layout.justify) as AutoLayout['justify']
    layout.align = sketchAlignment(layout.align) as AutoLayout['align']
    if (layout.mode === 'horizontal' || layout.mode === 'vertical') {
      node.bindings = { ...node.bindings, sketchStack: 'true' }
    }
  }
  node.layout = layout
}

export function setAbsolutePositioning(node: DesignNode, absolute: boolean) {
  const current = { ...defaultSizing(), ...node.sizing }
  const keepAxis = (mode: Sizing['width']): Sizing['width'] =>
    absolute && (mode === 'fill' || mode === 'relative') ? 'fixed' : mode
  const width = keepAxis(current.width)
  const height = keepAxis(current.height)
  const next: Sizing = { ...current, absolute, width, height }
  if (width !== 'relative') delete next.widthRatio
  if (height !== 'relative') delete next.heightRatio
  node.sizing = next
}
