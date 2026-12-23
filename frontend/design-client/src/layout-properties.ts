import { defaultLayout, defaultSizing, type AutoLayout, type DesignNode, type Sizing } from './model'

export function safeAlignment<T extends string>(value: T) {
  return value === 'unsafe-center' ? 'center' : value === 'unsafe-end' ? 'end' : value
}

export function sketchAlignment<T extends string>(value: T) {
  return value === 'center' ? 'unsafe-center' : value === 'end' ? 'unsafe-end' : value
}

/** Figma resets Grid columns when switching from a flow layout so the default
 * three columns do not add an empty column and gap to a hug-width grid.
 * Horizontal flow maps to one column per visible flow child; vertical flow
 * keeps its single-column arrangement. An empty flow retains its columns. */
export function switchToGridLayout(
  layout: AutoLayout,
  previousMode: AutoLayout['mode'] | undefined,
  children: readonly DesignNode[],
) {
  if (previousMode === 'horizontal' || previousMode === 'vertical') {
    const visible = children.filter(child => child.visible && !child.sizing?.absolute &&
      child.kind !== 'slice' && !(child.mask && child.maskType !== 'shape')).length
    if (visible > 0) {
      const columns = previousMode === 'vertical' ? 1 : Math.min(64, visible)
      layout.columns = columns
      const existing = layout.gridColumns
      if (existing?.length) {
        const flex: NonNullable<AutoLayout['gridColumns']>[number] = { mode: 'flex', value: 1 }
        layout.gridColumns = Array.from({ length: columns }, (_, index) => existing[index] ?? flex)
      }
    }
  }
  layout.mode = 'grid'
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
