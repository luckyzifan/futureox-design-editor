import { afterEach, expect, it, vi } from 'vitest'
import { Editor } from '../engine'
import { blank } from '../model'
import { registerPendingEdit } from '../pending-edits'
import { installTestGlobals } from '../test-dom'
import { runUseFigmaCode } from './use-figma'

const editors: Editor[] = []
afterEach(() => { for (const editor of editors.splice(0)) editor.dispose() })

function editor() {
  const value = new Editor(blank('use_figma'))
  editors.push(value)
  return value
}

const fileKey = 'a'.repeat(32)

it('runs Plugin API code on the open document and rejects the use_figma unsupported calls', async () => {
  const current = editor()
  const revision = current.state.version
  const created = await runUseFigmaCode(current, {
    expectedRevision: revision,
    params: {
      fileKey, description: 'Place a card',
      code: `
        const rect = figma.createRectangle()
        rect.name = 'MCP card'
        rect.resize(120, 40)
        rect.x = 100
        rect.y = 200
        if (figma.fileKey !== ${JSON.stringify(fileKey)}) throw new Error('file key ' + figma.fileKey)
        figma.currentPage.selection = [rect]
        figma.closePlugin('placed')
      `,
    },
  })
  expect(created.ok).toBe(true)
  if (!created.ok) return
  expect(created.result.closeMessage).toBe('placed')
  const card = Object.values(current.state.doc.nodes).find(node => node.name === 'MCP card')
  expect(card).toBeTruthy()
  expect(card?.transform[4]).toBe(100)
  expect(card?.transform[5]).toBe(200)
  expect(current.state.version).toBeGreaterThan(revision)

  const blocked = await runUseFigmaCode(current, {
    expectedRevision: current.state.version,
    params: { fileKey, description: 'Blocked calls', code: 'figma.loadAllPagesAsync()' },
  })
  expect(blocked.ok).toBe(false)
  if (blocked.ok) return
  expect(blocked.error.code).toBe('unsupported_api')

  const data = await runUseFigmaCode(current, {
    expectedRevision: current.state.version,
    params: { fileKey, description: 'Plugin data', code: 'figma.createRectangle().setPluginData("k", "v")' },
  })
  expect(data.ok).toBe(false)
  if (data.ok) return
  expect(data.error.code).toBe('unsupported_api')

  // #2678: sharedPluginDataSet and relaunchDataSet are also blocked
  const sharedData = await runUseFigmaCode(current, {
    expectedRevision: current.state.version,
    params: { fileKey, description: 'Shared plugin data', code: 'figma.createRectangle().setSharedPluginData("ns", "k", "v")' },
  })
  expect(sharedData.ok).toBe(false)
  if (sharedData.ok) return
  expect(sharedData.error.code).toBe('unsupported_api')

  const relaunchData = await runUseFigmaCode(current, {
    expectedRevision: current.state.version,
    params: { fileKey, description: 'Relaunch data', code: 'figma.createRectangle().setRelaunchData({ open: "desc" })' },
  })
  expect(relaunchData.ok).toBe(false)
  if (relaunchData.ok) return
  expect(relaunchData.error.code).toBe('unsupported_api')

  const image = await runUseFigmaCode(current, {
    expectedRevision: current.state.version,
    params: { fileKey, description: 'Image', code: 'figma.createImageAsync("https://example.com/a.png")' },
  })
  expect(image.ok).toBe(false)
  if (image.ok) return
  expect(image.error.message).toMatch(/createImageAsync/)
})

it('#5978 fences active gestures and pending input, and keeps use_figma clientStorage ephemeral', async () => {
  const current = editor()
  const params = (code: string, description = 'Fence') => ({ fileKey, description, code })
  current.begin('Active drag')
  expect(await runUseFigmaCode(current, { expectedRevision: current.state.version, params: params('figma.createRectangle()') }))
    .toMatchObject({ ok: false, error: { code: 'interaction_active' } })
  current.cancel()
  const stop = registerPendingEdit(current, { dirty: () => true, commit: () => true })
  expect(await runUseFigmaCode(current, { expectedRevision: current.state.version, params: params('figma.createRectangle()') }))
    .toMatchObject({ ok: false, error: { code: 'pending_edits' } })
  stop()
  current.set({ busy: true })
  expect(await runUseFigmaCode(current, { expectedRevision: current.state.version, params: params('figma.createRectangle()') }))
    .toMatchObject({ ok: false, error: { code: 'busy' } })
  current.set({ busy: false })

  const writes = vi.fn()
  installTestGlobals({ localStorage: { setItem: writes, getItem: () => null, removeItem: () => {} } })
  try {
    const stored = await runUseFigmaCode(current, { expectedRevision: current.state.version, params: params(`
      ;(async () => {
        await figma.clientStorage.setAsync('token', 'secret')
        const value = await figma.clientStorage.getAsync('token')
        if (value !== 'secret') throw new Error('missing in-run value')
        figma.closePlugin('stored')
      })()
    `, 'Client storage') })
    expect(stored).toMatchObject({ ok: true })
    expect(writes).not.toHaveBeenCalled()
    const fresh = await runUseFigmaCode(current, { expectedRevision: current.state.version, params: params(`
      ;(async () => {
        const value = await figma.clientStorage.getAsync('token')
        if (value !== undefined) throw new Error('persisted value leaked')
        figma.closePlugin('fresh')
      })()
    `, 'Client storage') })
    expect(fresh).toMatchObject({ ok: true, result: { closeMessage: 'fresh' } })
  } finally {
    vi.unstubAllGlobals()
  }
})
