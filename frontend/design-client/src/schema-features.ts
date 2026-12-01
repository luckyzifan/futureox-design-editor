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
    if (
      n.strokeWeights !== undefined ||
      n.layout?.alignContent !== undefined ||
      (n.layout?.gridColumns?.length ?? 0) > 0 ||
      (n.layout?.gridRows?.length ?? 0) > 0 ||
      n.sizing?.columnStart !== undefined ||
      n.sizing?.rowStart !== undefined ||
      hasBinding(n.bindings)
    ) return true
    if (n.instance?.overrides) {
      for (const ov of Object.values(n.instance.overrides)) {
        if (ov && typeof ov === 'object') {
          const ovLayout = (ov as { layout?: { alignContent?: unknown; gridColumns?: unknown[]; gridRows?: unknown[] } }).layout
          const ovSizing = (ov as { sizing?: { columnStart?: unknown; rowStart?: unknown } }).sizing
          if (
            Object.hasOwn(ov, 'strokeWeights') ||
            ovLayout?.alignContent !== undefined ||
            (ovLayout?.gridColumns?.length ?? 0) > 0 ||
            (ovLayout?.gridRows?.length ?? 0) > 0 ||
            ovSizing?.columnStart !== undefined ||
            ovSizing?.rowStart !== undefined ||
            hasBinding((ov as { bindings?: unknown }).bindings)
          ) return true
        }
      }
    }
  }
  const hasAction38 = (actions: unknown): boolean =>
    Array.isArray(actions) && actions.some(a =>
      !!a && typeof a === 'object' && (
        (a as { kind?: unknown }).kind === 'media' ||
        (a as { kind?: unknown }).kind === 'set-visibility' ||
        hasAction38((a as { thenActions?: unknown }).thenActions) ||
        hasAction38((a as { elseActions?: unknown }).elseActions)
      ))
  return Object.values(d.prototype?.interactions || {}).some(events =>
    events.some(ev => hasAction38(ev.actions) || hasAction38(ev.endActions)))
}
