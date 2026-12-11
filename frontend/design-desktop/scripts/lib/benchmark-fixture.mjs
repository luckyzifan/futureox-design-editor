// Derive the same deterministic drag target for both builds. Never select an
// arbitrary layer after an import has changed the expected source hierarchy.
export function benchmarkFixture(document, targetId) {
  const nodes = document?.nodes
  const roots = document?.pages?.[0]?.children
  if (!nodes || Array.isArray(nodes) || !Array.isArray(roots)) throw Error('Expected a design fixture with a first page')
  const count = Object.keys(nodes).length
  const pageRoots = new Set(roots)
  const stack = [...roots].reverse()
  const seen = new Set()
  let fallback, rootLeaf
  while (stack.length) {
    const id = stack.pop()
    if (!Object.hasOwn(nodes, id) || seen.has(id)) throw Error('Invalid benchmark fixture hierarchy')
    seen.add(id)
    const layer = nodes[id]
    if (layer.visible === false || layer.locked) continue
    if (layer.id === id && typeof layer.name === 'string' && layer.name.trim() &&
        Number.isFinite(layer.width) && layer.width > 0 && Number.isFinite(layer.height) && layer.height > 0) {
      const candidate = { id, name: layer.name, count }
      if (targetId ? id === targetId : layer.kind === 'group') return candidate
      // A frame's interior can legitimately drag a child. Prefer an
      // independent page leaf if this fixture has no editable group.
      if (pageRoots.has(id) && !(layer.children?.length) && layer.kind !== 'frame') rootLeaf ??= candidate
      fallback ??= candidate
    }
    const children = layer.children ?? []
    if (!Array.isArray(children)) throw Error('Invalid benchmark fixture children')
    for (let i = children.length - 1; i >= 0; --i) stack.push(children[i])
  }
  if (!targetId && fallback) return rootLeaf ?? fallback
  throw Error('No visible, editable benchmark layer on the first page')
}

// A 25×26 rectangle at 100% can put all four hover handles over its
// interior. Use the same authored dimensions for both sides of a paired run.
export function benchmarkDragPercent({ width, height }) {
  if (![width, height].every(value => Number.isFinite(value) && value > 0)) {
    throw Error('Invalid benchmark drag dimensions')
  }
  const minimumSidePx = 64
  return Math.max(100, Math.min(6400, Math.ceil(100 * minimumSidePx / Math.min(width, height))))
}

/** The tree is virtualized. Figma's Find button replaces it with a listbox. */
export async function selectBenchmarkLayer(page, layer) {
  const row = page.getByTestId(`layer-${layer.id}`)
  if (await row.isVisible()) {
    await row.click()
    return
  }
  const toggle = page.getByRole('button', { name: '搜索图层', exact: true })
  await toggle.click()
  const input = page.getByRole('textbox', { name: '搜索图层', exact: true })
  await input.fill(layer.name)
  const id = await page.evaluate(value => CSS.escape(value), layer.id)
  await page.locator(`[role="option"][data-find-id="${id}"]`).first().click()
  if (await input.isVisible()) await toggle.click()
}
