import type { DesignDocument } from './model'
import { BUNDLED_NOTO_SANS_SC } from './font-catalog'

/** Built-in default face shared by the design inspector, Dev Mode and CSS handoff. */
export const DEFAULT_FONT_FAMILY = BUNDLED_NOTO_SANS_SC.family

/** Resolve one authored font id to the family the design inspector displays.
 * `default` is the bundled Noto Sans SC face, never the Inter fallback of the
 * old Dev Mode table. Missing resources keep the same built-in default. */
export function resolveDocumentFontFamily(
  document: Pick<DesignDocument, 'fonts'>,
  fontId: string | undefined,
): string {
  const id = fontId || 'default'
  if (id === 'default') return DEFAULT_FONT_FAMILY
  return document.fonts?.[id]?.family || DEFAULT_FONT_FAMILY
}
