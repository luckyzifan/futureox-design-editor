import type { DesktopFontData } from '../../desktop'
import type { PluginSystemFontFace, PluginSystemFontRead } from './session-jobs'

/** Validate a desktop `fonts.read` response without confusing the returned
 * buffer index (0 for an extracted face) with the source collection index. */
export function desktopSystemFontRead(read: DesktopFontData): PluginSystemFontRead | null {
  if (!read || typeof read !== 'object') return null
  const face = read.font
  if (!face || typeof face !== 'object' || typeof face.id !== 'string' || !face.id) return null
  if (typeof read.data !== 'string' || !read.data) return null
  if (!Number.isSafeInteger(read.index) || read.index < 0 || read.index >= 256) return null
  if (read.extracted === true && read.index !== 0) return null
  const sourceIndex = Number.isSafeInteger(read.sourceIndex) && read.sourceIndex >= 0 ? read.sourceIndex : undefined
  return {
    face,
    data: read.data,
    index: read.index,
    ...(sourceIndex === undefined ? {} : { sourceIndex }),
    ...(typeof read.extracted === 'boolean' ? { extracted: read.extracted } : {}),
  }
}

/** Bind a catalog read to its original source face and the byte buffer's face index. */
export function resolvePluginSystemFontRead(
  sourceFace: PluginSystemFontFace,
  read: PluginSystemFontRead,
): { face: PluginSystemFontFace; index: number } | { error: string } {
  if (!read || typeof read.data !== 'string' || !read.data) return { error: 'System font data is unavailable' }
  if (read.face && read.face.id !== sourceFace.id) return { error: 'System font identity does not match the catalog face' }
  const index = read.index ?? read.face?.index ?? sourceFace.index ?? 0
  if (!Number.isSafeInteger(index) || index < 0 || index >= 256) return { error: 'System font face index is invalid' }
  if (read.extracted === true && index !== 0) return { error: 'Extracted system font face index must be 0' }
  const expectedSource = sourceFace.sourceIndex ?? sourceFace.index
  if (read.sourceIndex !== undefined && Number.isSafeInteger(expectedSource) && read.sourceIndex !== expectedSource)
    return { error: 'System font source identity does not match the catalog face' }
  return { face: sourceFace, index }
}
