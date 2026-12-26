import assert from 'node:assert/strict'
import { stat } from 'node:fs/promises'
import path from 'node:path'
import { dismissImportNotice } from './gestures.mjs'
import { certifiedPixels, exactFrame, importLocal } from './window.mjs'

// Exercise the production menu and serializer. Only the Save dialog's path
// is supplied by the harness, inside this window's disposable profile.
async function saveCopy({ app, expect, scratch }, iteration) {
  const file = path.join(scratch.root, 'copy-' + iteration + '.fd')
  await app.evaluate(({ Menu, dialog }, file) => {
    function find(menu) {
      for (const item of menu.items) {
        if (['导出设计副本 (.fd)…', 'Export design copy (.fd)…'].includes(item.label)) return item
        if (item.submenu) {
          const match = find(item.submenu)
          if (match) return match
        }
      }
    }
    const save = find(Menu.getApplicationMenu())
    if (!save?.enabled) throw Error('FD_MENU_UNAVAILABLE')
    const original = dialog.showSaveDialog
    dialog.showSaveDialog = async () => {
      dialog.showSaveDialog = original
      return { canceled: false, filePath: file }
    }
    save.click()
  }, file)
  await expect.poll(() => stat(file).then(s => s.size, () => 0), { timeout: 60_000 }).toBeGreaterThan(16)
  return file
}

// Keep the original graph and all user content in the page. Never print
// names, paths, text, overrides, identifiers or geometry on a mismatch.
async function observer(canvas) {
  return canvas.evaluateHandle(element => {
    function editorFor(target) {
      let fiber = target[Object.keys(target).find(key => key.startsWith('__reactFiber$'))]
      while (fiber && !fiber.memoizedProps?.editor) fiber = fiber.return
      return fiber?.memoizedProps.editor
    }
    const first = editorFor(element)?.authoredDocument
    if (!first) throw Error('FD_EDITOR_MISSING')
    const ids = Object.keys(first.nodes)
    let lastId = first.id
    const equivalent = (a, b) => {
      if (a === b) return true
      if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false
      const keys = Object.keys(a)
      return keys.length === Object.keys(b).length && keys.every(k => Object.hasOwn(b, k) && equivalent(a[k], b[k]))
    }
    return (target, verify) => {
      const doc = editorFor(target)?.authoredDocument
      if (!doc || doc.id === lastId) return false
      if (!verify) return true
      if (doc.pages.length !== first.pages.length || Object.keys(doc.nodes).length !== ids.length ||
          doc.pages.some((page, i) => page.id !== first.pages[i].id || !equivalent(page.children, first.pages[i].children)))
        throw Error('FD_TOPOLOGY_DRIFT')
      for (const id of ids) {
        const before = first.nodes[id], after = doc.nodes[id]
        if (!after || before.kind !== after.kind || !equivalent(before.children, after.children)) throw Error('FD_LAYER_DRIFT')
        for (const key of ['name', 'width', 'height', 'transform', 'network', 'vectorGeometry', 'text', 'textRuns', 'instance']) {
          if (!equivalent(before[key], after[key])) throw Error('FD_FIELD_DRIFT_' + key.toUpperCase())
        }
      }
      lastId = doc.id
      return true
    }
  })
}

export async function fdReopen(window, fixture, mode) {
  const { page, expect } = window
  const { canvas } = await importLocal(window, fixture, mode === 'Sketch' ? 'review.sketch' : 'review.fig', mode)
  async function settle() {
    await page.locator('.layer-list [data-layer-id]').first().waitFor({ timeout: 60_000 })
    // Import fits around the notice before the final toolbar is mounted.
    // Compare only the explicit fit issued after that first presentation.
    await exactFrame(page, { timeoutMs: 90_000 })
    await dismissImportNotice(page)
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    await canvas.focus()
    await page.keyboard.press('Shift+1')
    await exactFrame(page, { timeoutMs: 90_000 })
  }
  await settle()
  const read = await observer(canvas)
  try {
    const initial = await certifiedPixels(canvas, page)
    for (let iteration = 1; iteration <= 3; iteration++) {
      const copy = await saveCopy(window, iteration)
      const fresh = await window.staged(copy, 'open-' + iteration + '.fd')
      await page.locator('input[type=file][accept*=".fd"]').first().setInputFiles(fresh)
      await expect.poll(async () => read.evaluate((check, el) => check(el, false), await canvas.elementHandle()), { timeout: 70_000 }).toBe(true)
      await settle()
      assert.equal(await read.evaluate((check, el) => check(el, true), await canvas.elementHandle()), true)
      const current = await certifiedPixels(canvas, page)
      assert.ok(current.camera.every((v, i) => Object.is(v, initial.camera[i])), 'FD_REOPEN_CAMERA_DIFFER')
      assert.ok(current.width === initial.width && current.height === initial.height && current.dpr === initial.dpr &&
        current.hash === initial.hash, 'FD_REOPEN_PIXELS_DIFFER')
    }
    return { observations: { reopens: 3 } }
  } finally { await read.dispose() }
}
