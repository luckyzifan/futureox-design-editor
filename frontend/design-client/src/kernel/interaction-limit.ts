import { resourceLimits } from '../resource-budget'

/** The pose transport accepts at most the host-derived live selection budget in one batch. */
export const MAX_LIVE_SELECTION = resourceLimits().maxLiveSelection

/** Larger rotations still accept every selected layer. Publish the full
 * preview document instead of letting a retained pose own the last frame.
 * Its asynchronous capture can otherwise lag behind the release position.
 * Translation keeps the wider batch and its original commit path. */
export function needsDocumentRotation(gesture: string | undefined, count: number): boolean {
  return gesture === 'rotate' && count > Math.min(16, resourceLimits().maxLiveSelection)
}
