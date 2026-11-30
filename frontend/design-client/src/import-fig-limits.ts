import { documentCapacity } from './document-capacity'

/** Raw `nodeChanges` length, including groups, pages and containers.
 * The session node allowance is the limit. 20,000 is not a separate product quota. */
export function assertFigSourceLayerCount(count: number, limit = documentCapacity().nodeCount) {
  if (!Number.isSafeInteger(count) || count < 0 || !Number.isSafeInteger(limit) || limit < 1)
    throw new Error('FIG 图层数量无效')
  if (count > limit) throw new Error(`FIG 图层超过本次会话可容纳的 ${limit} 个`)
}
