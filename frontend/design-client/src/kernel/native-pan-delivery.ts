import type { PresentedFrame } from './Surface'
import type { ResidentAcknowledgement } from './resident-presentation'
import type { KernelClient } from './client'
import type { ViewportPreviewDevice } from './viewport-preview-cache'

export type PanReceipt = {
  client: KernelClient
  frame: ResidentAcknowledgement
  source: PresentedFrame
  device?: ViewportPreviewDevice
  projectedOnly: boolean
}

export type PanDelivery = PanReceipt & { handle: number; projection?: PanReceipt }

/** Bound a burst to one worker handoff and one later visual pose. The latter
 * cannot replace the worker's texture IDs, display device or content proof. */
export function queuePanReceipt(batch: PanDelivery, next: PanReceipt) {
  if (!batch.projectedOnly && next.projectedOnly && batch.client === next.client &&
      batch.source.document === next.source.document && batch.source.pageId === next.source.pageId &&
      batch.source.epoch === next.source.epoch) {
    batch.projection = next
  } else {
    batch.projection = undefined
    Object.assign(batch, next)
  }
}
