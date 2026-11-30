import type { DesignDocument, DesignNode } from './model'

export const INDIVIDUAL_STROKE_SCHEMA = 38 as const

export function supportsIndividualStrokes(n: Pick<DesignNode, 'kind' | 'network'> | undefined): boolean {
  return !!n && (n.kind === 'rectangle' || n.kind === 'frame' || n.kind === 'section') && !n.network
}

/** Authored schema admission shared by edits and previews; not a renderer downgrade. */
export function hasSchema15Features(d: DesignDocument): boolean {
  for (const n of Object.values(d.nodes)) {
    if (n.repeat !== undefined || n.vectorBrush !== undefined || n.dynamicStroke !== undefined ||
      Object.keys(n.component?.slots || {}).length || Object.keys(n.instance?.slotContents || {}).length ||
      (n.textStyle?.textCase !== undefined && n.textStyle.textCase !== 'original') ||
      n.textRuns?.some(r => r.textCase !== undefined)) return true
  }
  return Object.values(d.prototype?.interactions || {}).some(events =>
    events.some(event => event.actions.some(a => a.kind === 'if' || a.expression !== undefined)))
}

export function hasSchema38Features(d: DesignDocument): boolean {
  const hasBinding = (bindings: unknown) =>
    !!bindings && typeof bindings === 'object' && Object.keys(bindings as Record<string, unknown>).some(k => k.startsWith('strokeWeights.'))
  for (const n of Object.values(d.nodes)) {
    if (n.strokeWeights !== undefined || hasBinding(n.bindings)) return true
    if (n.instance?.overrides) {
      for (const ov of Object.values(n.instance.overrides)) {
        if (ov && typeof ov === 'object' && (Object.hasOwn(ov, 'strokeWeights') || hasBinding((ov as { bindings?: unknown }).bindings))) return true
      }
    }
  }
  return false
}
