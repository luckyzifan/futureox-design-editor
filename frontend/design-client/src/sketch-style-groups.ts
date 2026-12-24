import type { DesignDocument } from './model'
import { assetLink } from './sketch-library-links'
import { sketchLibraryName } from './sketch-library-external'

/** Shared-style picker grouping: local styles live under *This Document*;
 * library-owned styles use their library name. */
export function sketchStyleGroup(doc: DesignDocument, kind: 'paint' | 'text' | 'effect', id: string): string {
  const installed = doc.designSystem?.sketchContainers?.sketchInstalledStyles as Record<string, string> | undefined
  for (const [libId, library] of Object.entries(doc.designSystem?.libraries ?? {})) {
    if (id.startsWith(`${libId}/`) || installed?.[id] === libId) return library.name || libId
  }
  const link = assetLink(doc, kind === 'text' ? 'text' : 'layer', id)
  if (link) return sketchLibraryName(doc, link.library)
  const slash = id.indexOf('/')
  if (slash > 0 && /^[0-9a-f-]{36}$/i.test(id.slice(0, slash))) return sketchLibraryName(doc, id.slice(0, slash))
  return '*This Document*'
}

/** Order groups with the local document first, then libraries by name. */
export function sketchStyleGroupRank(group: string): number {
  return group === '*This Document*' ? 0 : 1
}
