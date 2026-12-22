export const LAYER_TREE_SELECTOR = '.layer-list[role="tree"]'

// Desktop review helpers locate rows by scrolling the real virtual layer tree.
// Snapshot returns only the currently mounted virtual window; scrollTo moves
// the actual container and waits until React has committed the matching window.
export function layerTreeIO(page) {
  return {
    snapshot: () => page.evaluate(selector => {
      const tree = document.querySelector(selector)
      if (!tree) throw Error('LAYER_TREE_UNAVAILABLE')
      const rows = [...tree.querySelectorAll('[role="treeitem"][data-layer-id]')]
      if (!rows.length) {
        return { scrollTop: tree.scrollTop, clientHeight: tree.clientHeight, scrollHeight: tree.scrollHeight,
          rowHeight: 0, rows: [] }
      }
      let rowHeight = 0
      const data = rows.map(row => {
        const height = Number.parseFloat(row.style.height) || row.getBoundingClientRect().height
        if (!(rowHeight > 0) && height > 0) rowHeight = height
        const match = /translate3d\(\s*0(?:px)?\s*,\s*([-+0-9.eE]+)px\s*,\s*0(?:px)?\s*\)/.exec(row.style.transform)
        const top = match ? Number(match[1]) :
          row.getBoundingClientRect().top - tree.getBoundingClientRect().top + tree.scrollTop
        return {
          id: row.getAttribute('data-layer-id'),
          label: row.getAttribute('aria-label'),
          level: Number(row.getAttribute('aria-level')),
          expanded: row.getAttribute('aria-expanded'),
          selected: row.getAttribute('aria-selected') === 'true',
          index: height > 0 ? Math.round(top / height) : NaN,
          top,
          height,
        }
      })
      return { scrollTop: tree.scrollTop, clientHeight: tree.clientHeight, scrollHeight: tree.scrollHeight,
        rowHeight, rows: data }
    }, LAYER_TREE_SELECTOR),
    scrollTo: top => page.evaluate(async ({ selector, top }) => {
      const tree = document.querySelector(selector)
      if (!tree) throw Error('LAYER_TREE_UNAVAILABLE')
      tree.scrollTop = top
      // A clamped layout change can leave scrollTop at its old value; notify
      // the list so its controlled virtual window adopts the real offset.
      tree.dispatchEvent(new Event('scroll'))
      const actual = tree.scrollTop
      // The list coalesces scroll events into an animation-frame state update.
      // Wait until the mounted slice matches the committed scroll offset instead
      // of assuming a fixed frame budget.
      const committed = () => {
        const rows = tree.querySelectorAll('[role="treeitem"][data-layer-id]')
        const first = rows[0]
        if (!first) return false
        const rowHeight = Number.parseFloat(first.style.height) || first.getBoundingClientRect().height
        if (!(rowHeight > 0)) return false
        const expectedStart = Math.max(0, Math.floor(actual / rowHeight) - 6)
        let min = Infinity
        for (const row of rows) {
          const match = /translate3d\(\s*0(?:px)?\s*,\s*([-+0-9.eE]+)px\s*,\s*0(?:px)?\s*\)/.exec(row.style.transform)
          if (!match) return false
          min = Math.min(min, Math.round(Number(match[1]) / rowHeight))
        }
        return min === expectedStart
      }
      const deadline = performance.now() + 5000
      while (!committed()) {
        if (performance.now() > deadline) throw Error('LAYER_TREE_SCROLL_STALE')
        await new Promise(resolve => requestAnimationFrame(resolve))
      }
    }, { selector: LAYER_TREE_SELECTOR, top }),
  }
}

// Scan every virtual window from the top, preserving flattened tree order.
// `after` is the previously resolved ancestor row; its subtree must remain
// open and the requested row must be its direct child at the next aria-level.
export async function resolveVirtualLayer(io, name, { nth = 0, level, after } = {}) {
  if (!Number.isInteger(nth) || nth < 0) throw Error('LAYER_OCCURRENCE_INVALID')
  if (level !== undefined && (!Number.isInteger(level) || level < 1)) throw Error('LAYER_LEVEL_INVALID')
  const expectedLevel = level ?? (after ? after.level + 1 : undefined)
  await io.scrollTo(0)
  const seen = new Map()
  const matches = new Map()
  let snapshot
  let target
  let otherBranch = false
  for (let steps = 0; steps < 10_000; steps++) {
    snapshot = await io.snapshot()
    if (!snapshot.rows.length) throw Error('LAYER_TREE_EMPTY')
    if (!(snapshot.rowHeight > 0)) throw Error('LAYER_ROW_HEIGHT_UNAVAILABLE')
    for (const row of snapshot.rows) {
      if (!Number.isInteger(row.index) || row.index < 0 || row.id === null || row.id === undefined)
        throw Error('LAYER_ROW_ORDER_UNAVAILABLE')
      const previous = seen.get(row.index)
      if (previous && previous.id !== row.id) throw Error('LAYER_ROW_ORDER_CHANGED')
      seen.set(row.index, row)
      if (row.label === name) {
        // A same-named row from an earlier branch must not shadow a
        // direct child. Still validate the parent and intervening rows below.
        if ((after && row.index <= after.index) || (expectedLevel !== undefined && row.level !== expectedLevel)) {
          otherBranch = true
          continue
        }
        const existing = matches.get(row.id)
        if (existing && (existing.index !== row.index || existing.level !== row.level))
          throw Error('LAYER_ROW_ORDER_CHANGED')
        matches.set(row.id, row)
      }
    }
    const ordered = [...matches.values()].sort((a, b) => a.index - b.index)
    if (ordered.length > nth) {
      target = ordered[nth]
      break
    }
    const maxScroll = Math.max(0, snapshot.scrollHeight - snapshot.clientHeight)
    if (snapshot.scrollTop >= maxScroll - 1) break
    // Step less than the viewport so the 6/12-row overscan always overlaps;
    // the 500px cap keeps coverage even before ResizeObserver adopts a height.
    const stride = Math.max(snapshot.rowHeight, Math.min(snapshot.clientHeight, 500))
    const next = Math.min(maxScroll, snapshot.scrollTop + stride)
    if (!(next > snapshot.scrollTop)) throw Error('LAYER_TREE_SCROLL_STALLED')
    await io.scrollTo(next)
  }
  if (!target) throw Error(otherBranch && !matches.size ? 'LAYER_HIERARCHY_MISMATCH' : 'LAYER_ROW_NOT_FOUND')
  if (!Number.isInteger(target.level) || target.level < 1) throw Error('LAYER_ROW_LEVEL_UNAVAILABLE')
  if (expectedLevel !== undefined && target.level !== expectedLevel) throw Error('LAYER_HIERARCHY_MISMATCH')
  if (after) {
    if (!Number.isInteger(after.index) || !Number.isInteger(after.level))
      throw Error('LAYER_PARENT_REFERENCE_INVALID')
    if (after.index >= target.index || target.level !== after.level + 1) throw Error('LAYER_HIERARCHY_MISMATCH')
    const parent = seen.get(after.index)
    if (!parent || parent.id !== after.id || parent.level !== after.level) throw Error('LAYER_HIERARCHY_MISMATCH')
    for (let index = after.index + 1; index < target.index; index++) {
      const row = seen.get(index)
      if (!row) throw Error('LAYER_ROW_ORDER_GAP')
      if (row.level <= after.level) throw Error('LAYER_HIERARCHY_MISMATCH')
    }
  }
  const maxScroll = Math.max(0, snapshot.scrollHeight - snapshot.clientHeight)
  const margin = Math.floor(snapshot.clientHeight * 0.35)
  const desired = Math.max(0, Math.min(maxScroll, target.top - margin))
  if (Math.abs(desired - snapshot.scrollTop) >= 1) await io.scrollTo(desired)
  const finalSnapshot = await io.snapshot()
  const current = finalSnapshot.rows.find(row => row.id === target.id && row.index === target.index)
  if (!current) throw Error('LAYER_ROW_UNMOUNTED_AFTER_SCROLL')
  return current
}
