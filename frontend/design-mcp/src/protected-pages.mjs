import { isRecord } from './framing.mjs'

const validId = value => typeof value === 'string' && value.length > 0 && value.length <= 512

/** Extract protected page IDs (external read-only library pages, Figma internal
 * pages, Sketch auxiliary pages, and internalOnly pages) from a document snapshot.
 * With `strict: true`, malformed metadata fails closed with an `error` message. */
export function protectedPageIds(doc, { strict = true } = {}) {
  const hidden = new Set()
  if (!isRecord(doc)) return { hidden }
  if (Array.isArray(doc.pages)) {
    for (const page of doc.pages) {
      if (isRecord(page) && validId(page.id) && page.internalOnly === true) hidden.add(page.id)
    }
  }
  const system = doc.designSystem
  if (system === undefined || system === null) {
    if (isRecord(doc.libraries)) {
      for (const library of Object.values(doc.libraries)) {
        if (isRecord(library) && validId(library.pageId)) hidden.add(library.pageId)
      }
    }
    return { hidden }
  }
  if (!isRecord(system)) {
    return strict ? { error: 'The native document design-system metadata is invalid.' } : { hidden }
  }
  const libraries = system.libraries
  if (libraries !== undefined && libraries !== null) {
    if (!isRecord(libraries)) {
      return strict ? { error: 'The native document library metadata is invalid.' } : { hidden }
    }
    for (const library of Object.values(libraries)) {
      if (!isRecord(library)) {
        if (strict) return { error: 'A linked library record is incomplete or malformed.' }
        continue
      }
      if (library.pageId !== undefined && library.pageId !== null) {
        if (!validId(library.pageId)) {
          if (strict) return { error: 'A linked library page identifier is invalid.' }
          continue
        }
        hidden.add(library.pageId)
      }
    }
  }
  const containers = system.sketchContainers
  if (containers !== undefined && containers !== null) {
    if (!isRecord(containers)) {
      return strict ? { error: 'The native document container metadata is invalid.' } : { hidden }
    }
    const figDocument = containers.figDocument
    if (figDocument !== undefined && figDocument !== null) {
      if (!isRecord(figDocument)) {
        return strict ? { error: 'The native Figma document metadata is invalid.' } : { hidden }
      }
      const internalPages = figDocument.internalPages
      if (internalPages !== undefined && internalPages !== null) {
        if (!Array.isArray(internalPages) || internalPages.some(id => !validId(id))) {
          if (strict) return { error: 'The native internal page list is invalid.' }
        } else {
          for (const id of internalPages) hidden.add(id)
        }
      }
    }
    const auxiliary = containers.sketchAuxiliaryPages
    if (auxiliary !== undefined && auxiliary !== null) {
      if (!isRecord(auxiliary)) {
        return strict ? { error: 'The native auxiliary page metadata is invalid.' } : { hidden }
      }
      for (const id of Object.keys(auxiliary)) hidden.add(id)
    }
  }
  return { hidden }
}

/** Figma/Futureox page divider rule: empty page whose name consists solely of
 * divider characters (such as `---`). Mirrors `pageDivider` in `fig-document.ts`. */
export function isDividerPage(page) {
  return isRecord(page) &&
    Array.isArray(page.children) && page.children.length === 0 &&
    typeof page.name === 'string' && /^[\s\-–—_*=~·•]+$/.test(page.name)
}
