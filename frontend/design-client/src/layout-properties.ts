import { defaultLayout, defaultSizing, type AutoLayout, type DesignNode } from './model'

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
  node.sizing = { ...defaultSizing(), ...node.sizing, absolute, width: 'fixed', height: 'fixed' }
}
