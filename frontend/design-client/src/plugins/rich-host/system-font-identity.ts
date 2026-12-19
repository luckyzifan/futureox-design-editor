import { matchesImportedFont } from '../../automation/design-system'
import type { DesignDocument } from '../../model'
import type { PluginFontJob, PluginSystemFontFace } from './session'

const slug = (text: string) => text.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'font'

export function catalogFontIdentity(job: PluginFontJob, face: PluginSystemFontFace) {
  return { id: `font:sys:${slug(job.family)}-${slug(job.style)}`, index: face.index ?? 0 }
}

/** A cold FD preserves the imported face's name, not its session catalog alias.
 * Reassociation is read-only and cannot give an existing ID to a different face. */
export function canReassociateCatalogFont(
  existing: NonNullable<DesignDocument['fonts']>[string] | undefined,
  data: string, job: PluginFontJob, face: PluginSystemFontFace, index: number,
) {
  return Boolean(existing && face.family.trim().toLowerCase() === job.family.trim().toLowerCase()
    && matchesImportedFont(existing, data, index))
}
