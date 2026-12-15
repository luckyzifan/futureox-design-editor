/** The pose transport accepts at most 64 transforms in one batch. */
export const MAX_LIVE_SELECTION = 64

/** Larger rotations still accept every selected layer. Publish the full
 * preview document instead of letting a retained pose own the last frame.
 * Its asynchronous capture can otherwise lag behind the release position.
 * Translation keeps the wider batch and its original commit path. */
export function needsDocumentRotation(gesture: string | undefined, count: number): boolean {
  return gesture === 'rotate' && count > 16
}
