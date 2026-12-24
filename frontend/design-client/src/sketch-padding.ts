import type { AutoLayout, DesignDocument, DesignNode } from './model'
import { readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'

/** Sketch 2026.4.2 paddingSelection: 0 = uniform (all four equal), 1 = paired
 * top/bottom and left/right, 2 = individual side fields. */
export type SketchPaddingSelection = 0 | 1 | 2

export function inferSketchPaddingSelection(padding: readonly [number, number, number, number]): SketchPaddingSelection {
  const [top, right, bottom, left] = padding
  if (top !== bottom || left !== right) return 2
  return top === left ? 0 : 1
}

function readSketchPaddingSelection(doc: DesignDocument, node: DesignNode): SketchPaddingSelection | undefined {
  const raw = readSketchNodeBinding(doc, node, 'sketchLayerFlags')
  if (!raw) return undefined
  try {
    const flags: unknown = JSON.parse(raw)
    if (!flags || typeof flags !== 'object' || Array.isArray(flags)) return undefined
    const value = (flags as Record<string, unknown>).paddingSelection
    return value === 0 || value === 1 || value === 2 ? value : undefined
  } catch {
    return undefined
  }
}

export function sketchPaddingSelection(
  doc: DesignDocument,
  node: DesignNode,
  layout: Pick<AutoLayout, 'padding'>,
): SketchPaddingSelection {
  const stored = readSketchPaddingSelection(doc, node)
  const inferred = inferSketchPaddingSelection(layout.padding)
  if (inferred === 2) return 2
  if (stored === 2) return 2
  if (stored === 1) return 1
  if (stored === 0) return inferred === 0 ? 0 : inferred
  return inferred
}

export function setSketchPaddingSelection(doc: DesignDocument, node: DesignNode, selection: SketchPaddingSelection) {
  let flags: Record<string, unknown> = {}
  const raw = readSketchNodeBinding(doc, node, 'sketchLayerFlags')
  if (raw) {
    try {
      const parsed: unknown = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) flags = parsed as Record<string, unknown>
      else if (parsed !== undefined && raw !== '{}') return
    } catch {
      // An invalid source binding cannot be rewritten losslessly.
      return
    }
  }
  flags.paddingSelection = selection
  setSketchNodeBinding(doc, node, 'sketchLayerFlags', JSON.stringify(flags))
}
