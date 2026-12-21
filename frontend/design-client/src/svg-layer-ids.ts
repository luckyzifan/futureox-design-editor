/** Sanitize a layer name into a portable SVG id. The result is ASCII-only and
 * starts with a letter or underscore so it works in CSS selectors and XML ids. */
export function sanitizeSvgLayerId(name: string): string {
  const cleaned = name
    .normalize('NFC')
    .trim()
    .replace(/[^A-Za-z0-9_.-]+/g, '_')
    .replace(/^[^A-Za-z_]/, '_$&')
  return cleaned || 'layer'
}

/** Assign unique layer-name ids to exported layer instances.
 *
 * `Scene` marks every layer instance `<use>` with `data-export-node`. Existing
 * definition ids (`visual-*`, gradients, clips, masks, fonts) are reserved
 * before any layer name is allocated, so a layer named like an internal id is
 * suffixed instead of corrupting definitions. Only single-selection exports
 * place the selected layer's id on the root `<svg>` element; all targets emit
 * ids for child layers. */
export function applySvgLayerIds(
  source: string,
  nameOf: (nodeId: string) => string | undefined,
  rootNodeId?: string,
): string {
  const marked = /\sdata-export-node="([^"]*)"/;
  const used = new Set<string>()
  for (const tag of source.matchAll(/<[^>]+>/g)) {
    if (marked.test(tag[0])) continue
    const existing = /\sid="([^"]*)"/.exec(tag[0])?.[1]
    if (existing) used.add(existing)
  }
  const allocate = (base: string) => {
    let candidate = base
    for (let suffix = 2; used.has(candidate); suffix += 1) candidate = `${base}_${suffix}`
    used.add(candidate)
    return candidate
  }
  let rootId: string | undefined
  const rootName = rootNodeId ? nameOf(rootNodeId) : undefined
  if (rootName) rootId = allocate(sanitizeSvgLayerId(rootName))
  let updated = source.replace(/<[^>]+>/g, tag => {
    const marker = marked.exec(tag)
    if (!marker) return tag
    const nodeId = marker[1]
    const cleaned = tag.replace(/\sdata-export-node="[^"]*"/, '')
    if (rootId && nodeId === rootNodeId) return cleaned
    const name = nameOf(nodeId)
    if (!name) return cleaned
    const id = allocate(sanitizeSvgLayerId(name))
    return cleaned.replace(/^<([A-Za-z][\w:-]*)/, `<$1 id="${id}"`)
  })
  if (rootId) updated = updated.replace(/<svg\b/, `<svg id="${rootId}"`)
  return updated
}
