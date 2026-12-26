import assert from 'node:assert/strict'
import { setTimeout as pause } from 'node:timers/promises'

/** An isolated benchmark page only. Observe existing messages without
 * serializing payloads, touching their transfer lists or reading any design.
 * Wall times here overlap. No identifiers leave the page. */
export async function observeOpen(page) {
  await page.evaluate(() => {
    const start = performance.now(), elapsed = () => performance.now() - start
    const result = { frames: [], stalls: [] }
    const workers = new WeakMap(), post = Worker.prototype.postMessage
    const events = new PerformanceObserver(list => {
      for (const e of list.getEntries())
        if (e.startTime >= start && result.stalls.length < 96)
          result.stalls.push({ at: e.startTime - start, ms: e.duration })
    })
    events.observe({ type: 'longtask' })
    Worker.prototype.postMessage = function (message, ...rest) {
      if (!workers.has(this)) {
        const pending = new Map()
        workers.set(this, pending)
        this.addEventListener('message', event => {
          const data = event.data
          if (data?.kind === 'prepared-rows' || data?.prepared) result.importReady ??= elapsed()
          const frame = pending.get(data?.id)
          if (!frame) return
          if (data.documentSynchronized) frame.syncAt = elapsed()
          if (data.tile) frame.firstTileAt ??= elapsed()
          if (data.error || data.milliseconds !== undefined || frame.type === 'warm' && !data.gpuBuild) {
            frame.done = elapsed()
            frame.failed = !!data.error
            for (const k of ['loadMs', 'milliseconds', 'compileMs', 'graphMs', 'finishMs', 'drawCalls'])
              if (Number.isFinite(data[k])) frame[k] = data[k]
            pending.delete(data.id)
          }
        })
      }
      if (message && Number.isSafeInteger(message.id) && result.frames.length < 32 &&
          (message.command === 'warm-canvas-preparation' || message.command === 'stage-canvas-document' || message.options?.renderIntent === 'canvas')) {
        const type = message.command === 'stage-canvas-document' ? 'stage' :
          message.command ? 'warm' : message.options.synchronizeCanvasOnly ? 'load' :
          message.options.wholeViewportCommit ? 'viewport' : 'tiles'
        const frame = { at: elapsed(), type }
        result.frames.push(frame)
        workers.get(this).set(message.id, frame)
      }
      return post.call(this, message, ...rest)
    }
    window.finishOpenTrace = () => {
      Worker.prototype.postMessage = post
      events.disconnect()
      delete window.finishOpenTrace
      return result
    }
  })
  return () => page.evaluate(() => window.finishOpenTrace())
}

export async function exerciseSubtree({ canvas, page, mark, read, ready, pixels, group, mapped = false }) {
  // Select through the running editor and use its real zoom, history and
  // keyboard handlers. Selection is deterministic in page order, not by ID.
  const target = await canvas.evaluate((el, { group, mapped }) => {
    let f = el[Object.keys(el).find(k => k.startsWith('__reactFiber$'))]
    while (f && !f.memoizedProps?.editor) f = f.return
    const e = f.memoizedProps.editor, doc = e.state.doc
    const candidates = []
    function visit(id, depth, interactive, component) {
      const n = doc.nodes[id]
      const live = interactive && n.visible && !n.locked && n.opacity > 0
      const children = n.children.map(child => visit(child, depth + 1, live, component || !!n.instance || !!n.component))
      const count = 1 + children.reduce((a, b) => a + b, 0)
      if (live && depth > 0 && !component && !n.instanceOrigin && !n.component && n.width > 3 && n.height > 3 &&
          (group ? !n.instance && (n.kind === 'group' || n.kind === 'frame') : !!n.instance) &&
          count > 1 && count < 4096) candidates.push({ id, count, depth })
      return count
    }
    for (const id of doc.pages.find(p => p.id === e.state.page).children) visit(id, 0, true, false)
    // A small subtree change can still replace large imported metadata
    // dictionaries. Require actual membership rather than guessing by ID.
    const tables = doc.designSystem?.sketchContainers
    const containsImportedRow = id => !!tables?.nodeMetadata?.[id] ||
      !!tables?.textSourceLayouts?.[id] || doc.nodes[id].children.some(containsImportedRow)
    const choice = candidates.sort((a,b) => b.count - a.count)
      .find(item => !mapped || item.count < 512 && containsImportedRow(item.id))
    if (!choice) throw Error('No eligible nested selection on the current page')
    e.set({ selection: [choice.id] })
    return { count: choice.count, depth: choice.depth }
  }, { group, mapped })
  await pause(150)
  await canvas.focus()
  await page.keyboard.press('Shift+2')
  await pause(450)
  const focused = await read()
  assert.equal(focused.selected, 1)
  const onScreen = await ready({zoom:focused.view.zoom, zoomTolerance:1e-6})
  await pause(200)
  const initial = await pixels()
  await mark({ name: 'focus', ...focused, ...onScreen, ...target, hash: initial })
  const modifier = process.platform === 'darwin' ? 'Meta' : 'Control'
  const change = () => canvas.evaluate(el => {
    let f = el[Object.keys(el).find(k => k.startsWith('__reactFiber$'))]
    while (f && !f.memoizedProps?.editor) f = f.return
    const e = f.memoizedProps.editor
    const rev = e.state.version, selection = e.state.selection
    const result = e.updateProperties(selection, {opacity: 0.37})
    if (e.state.version <= rev || result?.status === 'rejected') throw Error('Property edit did not commit')
  })
  const key = chord => () => page.keyboard.press(chord)
  let version = onScreen.revision, modified, removed
  for (const [name, action] of [
    ['property', change], ['propertyUndo', key(modifier + '+z')],
    ['delete', key('Backspace')], ['undo', key(modifier + '+z')], ['redo', key(modifier + '+Shift+z')],
  ]) {
    const at = performance.now()
    await action()
    const inputMs = performance.now() - at
    const frame = await ready({afterRevision:version})
    const settle = performance.now() - at
    const actual = await read(), hash = await pixels()
    await mark({ name, settle, inputMs, ...frame, ...actual, hash })
    version = frame.revision
    if (name === 'property') { modified = hash; assert.notEqual(modified, initial) }
    if (name === 'propertyUndo' || name === 'undo') assert.equal(initial, hash)
    if (name === 'delete') { removed = hash; assert.notEqual(removed, initial) }
    if (name === 'redo') assert.equal(removed, hash)
    if (name === 'delete' || name === 'redo') assert.equal(actual.nodes, focused.nodes - target.count)
    else assert.equal(actual.nodes, focused.nodes)
  }
}
