import { isRecord } from './framing.mjs'

const validId = value => typeof value === 'string' && value.length > 0 && value.length <= 512

/** Extract protected page IDs (external read-only library pages, Figma internal
 * pages, Sketch auxiliary pages, and internalOnly pages) from a document snapshot.
 * With `strict: true`, malformed metadata fails closed with an `error` message. */
export function protectedPageIds(doc, { strict = true } = {}) {
  const hidden = new Set()
  if (!isRecord(doc)) return strict ? { error: 'Invalid native document.' } : { hidden }
  if (strict && doc.pages !== undefined && !Array.isArray(doc.pages)) return { error: 'Invalid native pages.' }
  if (Array.isArray(doc.pages)) {
    for (const page of doc.pages) {
      if (!isRecord(page) || !validId(page.id)) {
        if (strict) return { error: 'Invalid native page.' }
        continue
      }
      if (page.internalOnly !== undefined && typeof page.internalOnly !== 'boolean') {
        if (strict) return { error: 'Invalid internal page marker.' }
        hidden.add(page.id)
      } else if (page.internalOnly) hidden.add(page.id)
    }
  }
  if (doc.libraries != null) {
    if (!isRecord(doc.libraries) && strict) return { error:'Invalid linked library catalogue.' }
    if (isRecord(doc.libraries)) for (const library of Object.values(doc.libraries)) {
      if (!isRecord(library) || (library.pageId != null && !validId(library.pageId))) {
        if (strict) return { error:'Invalid linked library page.' }
        continue
      }
      if (library.pageId) hidden.add(library.pageId)
    }
  }
  const system = doc.designSystem
  if (system === undefined || system === null) return { hidden }
  if (!isRecord(system)) {
    return strict ? { error: 'The native document design-system metadata is invalid.' } : { hidden }
  }
  const libraries = system.libraries
  if (libraries !== undefined && libraries !== null) {
    if (!isRecord(libraries) && strict) return { error: 'The native document library metadata is invalid.' }
    if (isRecord(libraries)) for (const library of Object.values(libraries)) {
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
      if (!isRecord(figDocument) && strict) return { error: 'The native Figma document metadata is invalid.' }
      const internalPages = isRecord(figDocument) ? figDocument.internalPages : undefined
      if (internalPages !== undefined && internalPages !== null) {
        if (!Array.isArray(internalPages) && strict) return { error: 'The native internal page list is invalid.' }
        if (Array.isArray(internalPages)) for (const id of internalPages) {
          if (validId(id)) hidden.add(id)
          else if (strict) return { error: 'The native internal page list is invalid.' }
        }
      }
    }
    const auxiliary = containers.sketchAuxiliaryPages
    if (auxiliary !== undefined && auxiliary !== null) {
      if (!isRecord(auxiliary)) {
        return strict ? { error: 'The native auxiliary page metadata is invalid.' } : { hidden }
      }
      for (const id of Object.keys(auxiliary)) {
        if (validId(id)) hidden.add(id)
        else if (strict) return { error: 'Invalid auxiliary page identifier.' }
      }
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

export function validArchivedComponents(doc, all) {
  // Validate legitimate unattached archived main components (and their subtrees)
  // that live in `doc.nodes` without being mounted under `pages[].children`.
  if (!isRecord(doc) || !isRecord(doc.nodes) || !(all instanceof Set)) return false
  const unmounted = []
  for (const key of Object.keys(doc.nodes)) {
    if (all.has(key)) continue
    const node = doc.nodes[key]
    if (!validId(key) || !isRecord(node) || node.id !== key || !validId(node.kind) || !Array.isArray(node.children)) {
      return false
    }
    unmounted.push(key)
  }
  const archivedNodes = new Set()
  if (unmounted.length) {
    const unmountedChildIds = new Set()
    for (const id of unmounted) {
      for (const childId of doc.nodes[id].children) {
        if (!validId(childId) || all.has(childId) || !Object.hasOwn(doc.nodes, childId)) {
          return false
        }
        unmountedChildIds.add(childId)
      }
    }
    const archivedRoots = unmounted.filter(id => !unmountedChildIds.has(id))
    for (const rootId of archivedRoots) {
      const rootNode = doc.nodes[rootId]
      const hasComponent = isRecord(rootNode.component)
      const isComponentSet = rootNode.componentSet === true
      if (rootNode.instanceOrigin != null || rootNode.instance != null ||
          (rootNode.component !== undefined && !hasComponent) ||
          (rootNode.componentSet !== undefined && typeof rootNode.componentSet !== 'boolean') ||
          (!hasComponent && !isComponentSet)) {
        return false
      }
      const stack = [rootId]
      while (stack.length) {
        const id = stack.pop()
        if (archivedNodes.has(id) || all.has(id) || !Object.hasOwn(doc.nodes, id)) {
          return false
        }
        archivedNodes.add(id)
        for (const childId of doc.nodes[id].children) stack.push(childId)
      }
    }
    if (archivedNodes.size !== unmounted.length) {
      return false
    }
  }
  if (all.size + archivedNodes.size !== doc.nodeCount) {
    return false
  }
  return true
}
