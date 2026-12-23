// Explicit layer-tree helpers for packaged Electron checks. They inspect the
// persisted hierarchy and drive the real disclosure button instead of assuming
// a child row is mounted while its parent frame is collapsed (#5330).
import assert from 'node:assert/strict'

/** Resolve the unique persisted parent of a layer, failing closed on an invalid hierarchy. */
export function findLayerParent(document, childId) {
  assert.ok(document && typeof document === 'object' && document.nodes && typeof document.nodes === 'object',
    'Layer parent lookup requires a persisted document')
  assert.ok(typeof childId === 'string' && childId.length > 0, 'Layer parent lookup requires a child id')
  const parents = Object.values(document.nodes)
    .filter(node => node && Array.isArray(node.children) && node.children.includes(childId))
  assert.equal(parents.length, 1,
    `Layer ${childId} must have exactly one persisted parent, found ${parents.length}`)
  return parents[0]
}

/**
 * Ensure a layer row is expanded through its real disclosure button and verify
 * the row's aria-expanded state. Fails closed when the row tree lacks the
 * disclosure contract instead of clicking a hidden or guessed child locator.
 */
export async function expandLayerRow(page, expect, click, { id, name } = {}) {
  assert.ok(typeof id === 'string' && id.length > 0, 'Layer disclosure requires a layer id')
  assert.ok(typeof name === 'string' && name.length > 0, 'Layer disclosure requires the localized layer name')
  assert.equal(typeof click, 'function', 'Layer disclosure requires the real click helper')
  const row = page.getByTestId(`layer-${id}`)
  await expect(row).toBeVisible()
  const initial = await row.getAttribute('aria-expanded')
  assert.ok(initial === 'true' || initial === 'false',
    `Layer row "${name}" must expose aria-expanded before disclosure, got ${JSON.stringify(initial)}`)
  if (initial === 'false') {
    const disclosure = row.locator('button.disclosure')
    await expect(disclosure).toBeVisible()
    await expect(disclosure).toHaveAttribute('aria-label', `展开 ${name}`)
    await click(`expand layer ${name}`, disclosure)
  }
  await expect(row).toHaveAttribute('aria-expanded', 'true')
  return row
}
