import type { AnimationSample } from './animation'
import type { DesignDocument } from './model'

export type AnimationPreviewOwner = {
  document: DesignDocument
  documentId: string
  page: string
  session: number
  revision: number
  clipId: string
}

/** A live preview sample is only valid for an existing clip hosted by the current page. */
export function animationSampleIsValid(
  doc: DesignDocument,
  pageId: string,
  sample: AnimationSample | null | undefined,
): sample is AnimationSample {
  if (!sample || typeof sample.clipId !== 'string' || !Number.isFinite(sample.timeMs)) return false
  const clip = doc.animations?.find((candidate) => candidate.id === sample.clipId)
  return !!clip && clip.pageId === pageId
}

/** Returns the sample only when its clip, page and document revision still match the authored canvas. */
export function liveAnimationSampleForState(
  doc: DesignDocument,
  pageId: string,
  session: number,
  revision: number,
  sample: AnimationSample | null,
  owner: AnimationPreviewOwner | null,
): AnimationSample | null {
  if (!sample || !owner) return null
  if (
    owner.document !== doc ||
    owner.documentId !== doc.id ||
    owner.page !== pageId ||
    owner.session !== session ||
    owner.revision !== revision ||
    owner.clipId !== sample.clipId
  ) {
    return null
  }
  return animationSampleIsValid(doc, pageId, sample) ? sample : null
}

export function animationPreviewOwner(
  doc: DesignDocument,
  pageId: string,
  session: number,
  revision: number,
  clipId: string,
): AnimationPreviewOwner {
  return { document: doc, documentId: doc.id, page: pageId, session, revision, clipId }
}
