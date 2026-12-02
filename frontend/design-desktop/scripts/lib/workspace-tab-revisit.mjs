import assert from 'node:assert/strict'

/** Imports and a tab leave may still be persisting when the editor adopts the
 * new model. Return the successful read itself so a separate probe cannot race. */
export async function readWorkspaceRow(page, expect, id, expected = {}) {
  let opened
  await expect.poll(async () => {
    const reply = await page.evaluate(async id => {
      const row = await window.coreDesktop.workspace.open({ id })
      if (row.status !== 'ok') return { status: row.status, code: row.code }
      return { status: 'ok', name: row.name, revision: row.revision, hash: row.hash,
        nodes: Object.keys(JSON.parse(row.documentJson).nodes).length }
    }, id)
    if (reply.status === 'ok') {
      opened = reply
      return Object.entries(expected).every(([key, value]) => opened[key] === value)
    }
    assert.ok(['BUSY', 'WORKSPACE_BUSY', 'WORKSPACE_NOT_FOUND'].includes(reply.code), JSON.stringify(reply))
    return false
  }, { timeout: 45000 }).toBe(true)
  return opened
}

/** Only this isolated Electron test process wraps the actual IPC handlers.
 * Sender validation and the production sidecar replies run unchanged. */
export async function measureWorkspaceRevisits({ app, page, tab, authored, ready, shot, documents }) {
  await app.evaluate(({ ipcMain }) => {
    const samples = globalThis.__futureoxWorkspaceRevisitSamples = []
    for (const operation of ['workspace-open', 'workspace-open-current']) {
      const name = `design-desktop:${operation}`
      const handle = ipcMain._invokeHandlers.get(name)
      if (!handle) throw Error(`Missing workspace handler ${name}`)
      ipcMain._invokeHandlers.set(name, async (event, payload) => {
        const started = performance.now()
        const reply = await handle(event, payload)
        samples.push({ operation, id: reply.id, status: reply.status, revision: reply.revision,
          documentBytes: typeof reply.documentJson === 'string' ? Buffer.byteLength(reply.documentJson) : 0,
          nativeMs: performance.now() - started })
        return reply
      })
    }
  })
  const resetSamples = () => app.evaluate(() => globalThis.__futureoxWorkspaceRevisitSamples.splice(0))
  const visits = []
  for (const { id, name, nodes, revision } of documents) {
    await page.waitForFunction(() => document.querySelector('.app-shell')?.getAttribute('aria-busy') !== 'true')
    await resetSamples()
    const started = performance.now()
    await tab(name).click()
    await page.waitForFunction(name => document.querySelector('input[aria-label="文档名称"]')?.value === name, name,
      { timeout: 90000 })
    const modelMs = performance.now() - started
    await page.waitForFunction(id => [...document.querySelectorAll('.kernel-presentation')].some(surface =>
      surface.dataset.displayedDocument === id && surface.dataset.requestedDocument === id), id, { timeout: 90000 })
    await ready()
    const nativeFrameMs = performance.now() - started
    const active = await authored()
    assert.equal(active.documentId, id)
    assert.equal(active.nodeCount, nodes)
    const reads = await resetSamples()
    assert.ok(reads.some(read => read.id === id && read.revision === revision && read.status === 'ok'))
    await page.mouse.move(2, 2)
    const pixelHash = await shot(`workspace-measured-${visits.length + 1}`)
    visits.push({ id, nodes, revision, modelMs, nativeFrameMs, reads, camera: active.view, pixelHash })
  }
  return visits
}
