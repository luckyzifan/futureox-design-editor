import { figReceipt } from '../../fig-document'
import type { DesignDocument } from '../../model'
import type { FigmaColorSpace } from './colors'

export type FigmaDocumentColorProfile = 'LEGACY' | 'SRGB' | 'DISPLAY_P3'

/**
 * Resolve the read-only Figma `DocumentNode.documentColorProfile` from the host
 * document. Managed color spaces map to their Figma profile; an unmanaged
 * document is LEGACY unless an imported FIG receipt preserved a modern SRGB
 * source. Color spaces outside Figma's enum return null so the guest getter
 * fails closed instead of inventing a profile.
 */
export function figmaDocumentColorProfile(doc: DesignDocument): FigmaDocumentColorProfile | null {
  if (doc.colorManagement) {
    if (doc.colorManagement.documentSpace === 'srgb') return 'SRGB'
    if (doc.colorManagement.documentSpace === 'display-p3') return 'DISPLAY_P3'
    return null
  }
  const received = figReceipt(doc)?.colorProfile
  if (received === undefined || received === 'LEGACY') return 'LEGACY'
  if (received === 'SRGB') return 'SRGB'
  return null
}

/** Active encoded color space for Figma RGB/RGBA channels returned to plugins. */
export function figmaDocumentColorSpace(doc: DesignDocument): FigmaColorSpace {
  return figmaDocumentColorProfile(doc) === 'DISPLAY_P3' ? 'display-p3' : 'srgb'
}
