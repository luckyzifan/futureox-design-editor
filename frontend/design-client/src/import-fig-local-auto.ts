import type { DesignDocument } from './model'

/** Own-archive-only local automatic line box retention; foreign metrics remain untouched. */
export function applyRetainedLocalAuto(doc: DesignDocument, ids: Map<string, string>, futureoxMeta: Record<string, unknown> | undefined, futureoxArchive: boolean) {
  const retainedLocalAuto = new Map<string, number>()
  const localAuto = futureoxArchive ? futureoxMeta?.futureox_local_auto_line_heights : undefined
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
