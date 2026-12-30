import { figReceipt } from './fig-document'
import type { DesignDocument } from './model'

/** Restore automatic PNG sampling and local Auto line boxes only for our own archives. */
export function applyRetainedLocalAuto(doc: DesignDocument, ids: Map<string, string>, futureoxMeta: Record<string, unknown> | undefined, futureoxArchive: boolean) {
  if (!futureoxArchive) return
  const receipt = figReceipt(doc)
  if (futureoxMeta?.futureox_sketch_analytic_png === true && receipt?.source === 'figma') {
    receipt.sketchAnalyticPng = true
  }
  const retainedLocalAuto = new Map<string, number>()
  const localAuto = futureoxMeta?.futureox_local_auto_line_heights
  if (localAuto && typeof localAuto === 'object' && !Array.isArray(localAuto)) {
    for (const [key, ratio] of Object.entries(localAuto as Record<string, unknown>).slice(0, 512)) {
      if (key.length <= 40 && /^\d+:\d+$/.test(key) && typeof ratio === 'number' && Number.isFinite(ratio) && ratio >= 0.1 && ratio <= 10) retainedLocalAuto.set(key, ratio)
    }
  }
  for (const [key, ratio] of retainedLocalAuto) {
    const id = ids.get(key)
    const node = id ? doc.nodes[id] : undefined
    const style = node?.textStyle
    if (node?.kind === 'text' && style?.lineHeightAuto && (!style.lineBoxBaseline || style.lineBoxBaseline === 'figma-font-metrics')) {
      style.lineHeight = ratio
      delete style.lineBoxBaseline
    }
  }
}
