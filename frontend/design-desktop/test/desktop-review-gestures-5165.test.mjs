import assert from 'node:assert/strict'
import test from 'node:test'
import { expand, findLayer } from './desktop-review/gestures.mjs'

/**
 * Virtualized layer tree harness matching Layers.tsx DOM attributes:
 * [role="tree"] containing only the viewport window of [role="treeitem"][data-layer-id]
 * rows positioned via translate3d(0, y px, 0) with aria-level, aria-label, aria-expanded.
 */
function createVirtualTreePage(treeSpec, viewportHeight = 140, rowHeight = 28) {
  const expanded = new Set(treeSpec.initiallyExpanded ?? [])
  const clicked = []
  let scrollTop = 0

  function flattenVisible() {
    const out = []
    function walk(nodes, depth) {
      for (const item of nodes) {
        const hasChildren = Array.isArray(item.children) && item.children.length > 0
        out.push({
          id: item.id,
          name: item.name,
          level: depth + 1,
          hasChildren,
          expanded: hasChildren ? expanded.has(item.id) : null,
        })
        if (hasChildren && expanded.has(item.id)) {
          walk(item.children, depth + 1)
        }
      }
    }
    walk(treeSpec.roots, 0)
    return out
  }

  function mountedRows() {
    const all = flattenVisible()
    const totalHeight = all.length * rowHeight
    const maxScroll = Math.max(0, totalHeight - viewportHeight)
    const clampedScroll = Math.max(0, Math.min(maxScroll, scrollTop))
    const start = Math.max(0, Math.floor(clampedScroll / rowHeight) - 2)
    const end = Math.min(all.length, start + Math.ceil(viewportHeight / rowHeight) + 5)
    return {
      all,
      scrollTop: clampedScroll,
      scrollHeight: totalHeight,
      clientHeight: viewportHeight,
      mounted: all.slice(start, end).map((row, offset) => ({
        ...row,
        y: (start + offset) * rowHeight,
      })),
    }
  }

  function makeRowElement(row) {
    return {
      getAttribute(attr) {
        if (attr === 'data-layer-id') return row.id
        if (attr === 'aria-label') return row.name
        if (attr === 'aria-level') return String(row.level)
        if (attr === 'aria-expanded') return row.expanded === null ? null : String(row.expanded)
        return null
      },
      querySelector() { return { textContent: row.name } },
      style: { transform: `translate3d(0, ${row.y}px, 0)` },
      getBoundingClientRect() { return { top: row.y - scrollTop, height: rowHeight } },
    }
  }

  const treeElement = {
    get scrollTop() { return scrollTop },
    set scrollTop(value) {
      const state = mountedRows()
      scrollTop = Math.max(0, Math.min(Math.max(0, state.scrollHeight - state.clientHeight), Number(value) || 0))
    },
    get scrollHeight() { return mountedRows().scrollHeight },
    get clientHeight() { return viewportHeight },
    getBoundingClientRect() { return { top: 0, height: viewportHeight } },
    dispatchEvent() { return true },
    querySelectorAll(selector) {
      if (!selector.includes('data-layer-id')) return []
      return mountedRows().mounted.map(makeRowElement)
    },
  }

  const treeLocator = {
    first() { return treeLocator },
    async waitFor() {},
    async evaluate(fn, arg) { return fn(treeElement, arg) },
  }

  function makeLayerLocator(id) {
    const findMounted = () => mountedRows().mounted.find(row => row.id === id)
    const self = {
      first() { return self },
      async waitFor() {
        if (!findMounted()) throw new Error(`ROW_NOT_MOUNTED:${id}`)
      },
      async getAttribute(attr) {
        const row = findMounted()
        if (!row) throw new Error(`ROW_NOT_MOUNTED:${id}`)
        if (attr === 'aria-expanded') return row.expanded === null ? null : String(row.expanded)
        if (attr === 'aria-level') return String(row.level)
        if (attr === 'aria-label') return row.name
        return null
      },
      async click() {
        const row = findMounted()
        if (!row) throw new Error(`ROW_NOT_MOUNTED:${id}`)
        clicked.push(id)
      },
      locator(sub) {
        assert.equal(sub, '.disclosure')
        return {
          async click() {
            const row = findMounted()
            if (!row) throw new Error(`ROW_NOT_MOUNTED:${id}`)
            if (expanded.has(id)) expanded.delete(id)
            else expanded.add(id)
          },
        }
      },
    }
    return self
  }

  const page = {
    getByRole(role) {
      assert.equal(role, 'tree')
      return treeLocator
    },
    locator(selector) {
      const match = /^\[data-layer-id="([^"]+)"\]$/.exec(selector)
      assert.ok(match, `unexpected selector: ${selector}`)
      return makeLayerLocator(match[1])
    },
    async waitForTimeout() {},
  }

  return { page, clicked, getScrollTop: () => scrollTop, expanded }
}

test('expand and findLayer scroll the real virtualized tree to unmounted deep descendants (#5165)', async () => {
  const fillersBeforeGroup36 = Array.from({ length: 80 }, (_, index) => ({
    id: `filler-a-${index}`,
    name: `图层 ${index}`,
  }))
  // Decoy with same names inside an earlier expanded sibling (wrong depth/branch)
  const decoyBranch = {
    id: 'decoy-group',
    name: '组合 1',
    children: [
      {
        id: 'decoy-36',
        name: '组合 36',
        children: [{ id: 'decoy-18', name: '组合 18', children: [{ id: 'decoy-leaf', name: '椭圆 39' }] }],
      },
    ],
  }
  const fillersInside36 = Array.from({ length: 45 }, (_, index) => ({
    id: `filler-b-${index}`,
    name: `项 ${index}`,
  }))
  const fillersInside18 = Array.from({ length: 30 }, (_, index) => ({
    id: `filler-c-${index}`,
    name: `子项 ${index}`,
  }))
  const realBranch = {
    id: 'real-36',
    name: '组合 36',
    children: [
      ...fillersInside36,
      {
        id: 'real-18',
        name: '组合 18',
        children: [
          ...fillersInside18,
          { id: 'real-leaf-0', name: '椭圆 39' },
          { id: 'real-leaf-1', name: '椭圆 39' },
        ],
      },
    ],
  }

  const harness = createVirtualTreePage({
    initiallyExpanded: ['artboard-117', 'decoy-group', 'decoy-36', 'decoy-18'],
    roots: [
      {
        id: 'artboard-117',
        name: '117',
        children: [decoyBranch, ...fillersBeforeGroup36, realBranch],
      },
      {
        id: 'artboard-other',
        name: '999',
        children: [{ id: 'other-36', name: '组合 36' }],
      },
    ],
  })

  // Artboard 117 is already expanded, while real-36 / real-18 / real-leaf are far below viewport.
  const branch = await expand(harness.page, '117', '组合 36', '组合 18')
  assert.equal(branch.id, 'real-18')
  assert.equal(branch.level, 3)
  assert.ok(harness.expanded.has('real-36'))
  assert.ok(harness.expanded.has('real-18'))
  assert.ok(harness.getScrollTop() > 0)

  const leaf0 = await findLayer(harness.page, '椭圆 39', branch, 0)
  await leaf0.click()
  const leaf1 = await findLayer(harness.page, '椭圆 39', branch, 1)
  await leaf1.click()
  assert.deepEqual(harness.clicked, ['real-leaf-0', 'real-leaf-1'])
})

test('findLayer stops at subtree boundary and never leaks into a sibling branch (#5165)', async () => {
  const harness = createVirtualTreePage({
    initiallyExpanded: ['artboard-1', 'artboard-2'],
    roots: [
      {
        id: 'artboard-1',
        name: '画板 1',
        children: [{ id: 'only-child', name: '其他' }],
      },
      {
        id: 'artboard-2',
        name: '画板 2',
        children: [{ id: 'target-in-other-artboard', name: '组合 36' }],
      },
    ],
  })

  const branch = await expand(harness.page, '画板 1')
  assert.equal(branch.id, 'artboard-1')
  await assert.rejects(
    () => findLayer(harness.page, '组合 36', branch, 0, 120),
    /LAYER_TREE_ROW_NOT_FOUND/,
  )
})
