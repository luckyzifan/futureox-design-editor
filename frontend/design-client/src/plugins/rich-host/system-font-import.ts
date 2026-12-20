import { PluginApiError } from './errors'
import { planFontImport } from '../../automation/design-system'
import type { DesignDocument } from '../../model'

type FontTable = NonNullable<DesignDocument['fonts']>
type FaceRequest = { family: string; style: string }
const slug = (text: string) => text.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'font'

/** Reopening a catalog alias can resolve to a different authored family label.
 * Revalidate the original bytes and face before restoring only the alias. */
export function planSystemFont(
  saved: DesignDocument['fonts'], pending: Iterable<{ id: string; resource: FontTable[string] }>,
  job: FaceRequest, data: string, faceIndex: number,
) {
  const id = `font:sys:${slug(job.family)}-${slug(job.style)}`
  const params = { id, data, faceIndex, embeddingAllowed: true }
  const fonts: FontTable = { ...saved }
  for (const font of pending) fonts[font.id] = font.resource
  const existing = fonts[id]
  if (existing) {
    if (existing.data !== data || (existing.index ?? 0) !== faceIndex)
      throw new PluginApiError('font_conflict', 'System font conflicts with an existing document font')
    // The admission pass charges this same resource once. Only a private copy changes.
    delete fonts[id]
  }
  const plan = planFontImport(fonts, params)
  if (existing && (existing.family !== plan.resource.family || existing.style !== plan.resource.style ||
      existing.postscript !== plan.resource.postscript))
    throw new PluginApiError('font_conflict', 'System font metadata conflicts with the saved document face')
  return { id, pending: existing ? undefined : { id, family: plan.result.family, resource: plan.resource, params } }
}
