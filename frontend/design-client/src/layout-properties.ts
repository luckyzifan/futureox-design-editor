import { defaultLayout, defaultSizing, type AutoLayout, type DesignNode, type Sizing } from './model'

export function safeAlignment<T extends string>(value: T) {
  return value === 'unsafe-center' ? 'center' : value === 'unsafe-end' ? 'end' : value
}

export function setLayoutProperties(node: DesignNode, patch: Partial<AutoLayout>, sketch: boolean) {
  const layout = { ...defaultLayout(), ...node.layout, ...patch }
  if (layout.mode !== 'horizontal' && layout.align === 'baseline') layout.align = 'start'
  if (sketch) {
    layout.justify = safeAlignment(layout.justify)
    layout.align = safeAlignment(layout.align)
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
