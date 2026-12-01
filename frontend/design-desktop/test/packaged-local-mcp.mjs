// node test/packaged-local-mcp.mjs /absolute/path/to/packaged/executable [--clients]
// Uses an isolated profile, accepts native dialogs inside that test process only,
// and intercepts clipboard writes in memory. Never put the connection JSON in a log.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { closeTestElectron } from '../../../scripts/lib/test-scratch.mjs'
import { stdioClient } from './runtime/packaged-mcp-transport.mjs'
import { observePackagedFigmaHttp } from './runtime/packaged-http-facade.mjs'
import { fileKeyForDocument } from '../../design-mcp/src/figma-ids.mjs'
const require = createRequire(new URL('../../design-client/package.json', import.meta.url))
const { _electron, expect } = require('@playwright/test')
const executablePath = await realpath(process.argv[2])
// Darwin's /private/var/folders/... TMPDIR (~56 bytes) plus v0.0.0.1's
// design-automation-XXXXXX/bridge.sock reaches the 104-byte sun_path limit.
const tempBase = await realpath(process.platform === 'darwin' ? '/tmp' : tmpdir())
const temp = await mkdtemp(path.join(tempBase, 'fxm-'))
const scratch = { remove: () => rm(temp, { recursive: true, force: true, maxRetries: 3 }) }
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ELECTRON_RUN_AS_NODE|NODE_OPTIONS|LD_PRELOAD|DYLD_)/.test(k)))
const clients = []
let app, child
try {
  app = await _electron.launch({ executablePath, args: ['--desktop-gui-test', '--core-cpu-only'], env: { ...env, TMPDIR: temp, TMP: temp, TEMP: temp }, chromiumSandbox: true })
  child = app.process()
  const page = await app.firstWindow()
  await expect(page.locator('.app-shell')).toHaveAttribute('data-desktop-ready', 'true', { timeout: 45000 })
  const profile = await app.evaluate(({ app }) => app.getPath('userData'))
  assert.ok((await realpath(profile)).startsWith(temp + path.sep))
  await app.evaluate(({ dialog, clipboard }) => {
    dialog.showMessageBox = async (...args) => ({ response: args.at(-1).title === 'Local design automation' ? 1 : 0 })
    clipboard.writeText = s => { globalThis.mcpTestCopy = s }
  })
  if (await page.locator('.local-home').isVisible()) await page.getByRole('button', { name: /继续编辑|Continue editing/i }).click()
  await app.evaluate(({ Menu }) => {
    const item = Menu.getApplicationMenu().items.flatMap(i => i.submenu?.items ?? []).find(i => /MCP connection and permissions|MCP 连接与权限/.test(i.label))
    if (!item) throw Error('No native MCP menu'); item.click()
  })
  const dialog = page.locator('.automation-dialog')
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: /^(启用只读|Enable read-only)$/ }).click()
  async function copy(format) {
    await app.evaluate(() => { globalThis.mcpTestCopy = undefined })
    await dialog.getByRole('button', { name: format }).click()
    const raw = await app.evaluate(() => { const s = globalThis.mcpTestCopy; delete globalThis.mcpTestCopy; return s })
    assert.ok(typeof raw === 'string', 'Config must be explicitly copied')
    return raw
  }
  const stdioButton = /复制 stdio 客户端配置|Copy stdio client config/
  const start = async config => {
    const c = stdioClient(config.command, config.args, config.env); clients.push(c); await c.init(); return c
  }
  const readConfig = JSON.parse(await copy(stdioButton)).mcpServers.futureox_design
  assert.equal(await realpath(readConfig.command), executablePath)
  const ro = await start(readConfig)
  const rtools = (await ro.rpc('tools/list')).result.tools
  assert.ok(rtools.some(t => t.name === 'design_document_get'))
  assert.ok(!rtools.some(t => t.name === 'design_node_create' || t.name === 'design_workspace_list'))
  await ro.close(); clients.pop()
  const selects = dialog.locator('select')
  await selects.nth(0).selectOption('write'); await selects.nth(1).selectOption('write')
  await dialog.getByRole('button', { name: /^(启用读写|Enable read and write)$/ }).click()
  const config = JSON.parse(await copy(stdioButton)).mcpServers.futureox_design
  const toml = await copy(/复制 Codex TOML|Copy Codex TOML/)
  assert.ok(toml.includes('[mcp_servers.futureox_design.env]') && toml.includes(config.env.FUTUREOX_DESIGN_BRIDGE_TOKEN))
  const details = JSON.parse(await copy(/复制连接详情|Copy connection details/))
  assert.notEqual(config.env.FUTUREOX_DESIGN_SESSION, readConfig.env.FUTUREOX_DESIGN_SESSION)
  const client = await start(config)
  const tools = (await client.rpc('tools/list')).result.tools
  for (const name of ['design_node_create', 'design_preview_capture', 'design_workspace_save', 'design_settings_update']) assert.ok(tools.some(t => t.name === name))
  // Run the live clients before the native HTTP facade checks so a facade
  // regression cannot hide the packaged stdio client result.
  let liveClients = null
  if (process.argv.includes('--live-clients')) {
    const { runLiveExternalClientsAsync } = await import('./runtime/external-mcp-live.mjs')
    liveClients = await runLiveExternalClientsAsync(config, { tempDir: temp })
    console.log(JSON.stringify({
      liveClients: liveClients.clients.map(client => ({
        id: client.id,
        status: client.status,
        evidence: client.evidence,
        steps: client.steps.map(item => ({ id: item.id, status: item.status, evidence: item.evidence ?? null })),
      })),
    }))
  }
  const invoke = async (name, params = {}, fence = {}) => {
    const r = await client.rpc('tools/call', { name, arguments: { params, ...fence } })
    assert.ok(!r.error && r.result?.isError === false, name + ': ' + (r.result?.structuredContent?.error?.code || r.error?.code || 'failure'))
    return r.result
  }
  const fence = async () => { const d = (await invoke('design_document_get')).structuredContent; return { documentId: d.documentId, session: d.session, expectedRevision: d.revision } }
  const id = randomUUID()
  await invoke('design_batch_apply', { operations: [{ method: 'node.create', params: { id, kind: 'rectangle', width: 130, height: 45, patch: { name: 'External MCP card' } } }] }, await fence())
  assert.equal((await invoke('design_node_get', { id })).structuredContent.result.node.name, 'External MCP card')
  // The published package can answer initialize without Mcp-Session-Id. Record that
  // as the package's failure and keep probing the facade. A package that does
  // return a session still has to pass the current facade checks below.
  const fileKey = fileKeyForDocument((await invoke('design_document_get')).structuredContent.documentId)
  const http = await observePackagedFigmaHttp({ url: details.figmaMcp.url, token: details.token, fileKey, designNodeId: id })
  assert.equal(http.report.unauthenticated.status, 401)
  let figmaMoved = false
  if (http.mcpSessionId) {
    assert.equal(http.report.initialize.status, 200)
    assert.equal(http.report.initialize.protocolVersion, '2025-11-25')
    assert.equal(http.report.initialized.status, 202)
    assert.equal(http.report.getDesignContext.format, 'react-tailwind')
    assert.equal(http.report.getDesignContext.mentionsCard, true)
    assert.equal(http.report.useFigma.isError, false)
    assert.deepEqual((await invoke('design_node_get', { id })).structuredContent.result.node.transform.slice(4), [100, 200])
    figmaMoved = true
  }
  const shot = await invoke('design_preview_capture', { nodeIds: [id], format: 'png' }, await fence())
  const image = shot.content.find(x => x.type === 'image')
  assert.ok(image && Buffer.from(image.data, 'base64').subarray(1,4).toString() === 'PNG')
  const uri = shot.content.find(x => x.type === 'resource_link').uri
  await invoke('design_history_undo', {}, await fence())
  if (figmaMoved) assert.deepEqual((await invoke('design_node_get', { id })).structuredContent.result.node.transform.slice(4), [0, 0])
  let externalClients = null
  if (process.argv.includes('--clients')) {
    const { verifyExternalClients } = await import('./runtime/external-mcp-clients.mjs')
    externalClients = await verifyExternalClients(config, temp, {
      packagedExecutable: executablePath,
      packagedGuiToolsList: true,
    })
  }
  if (figmaMoved) await invoke('design_history_undo', {}, await fence())
  await dialog.getByRole('button', { name: /^(停用|Turn off)$/ }).click()
  await expect.poll(async () => (await client.rpc('resources/read', { uri })).error?.code).toBe(-32000)
  let revokedConfig = null
  let revokedCodex = null
  if (liveClients) {
    const { verifyCodexAfterRevokeAsync, verifyOldConfigAfterRevokeAsync } = await import('./runtime/external-mcp-live.mjs')
    revokedConfig = await verifyOldConfigAfterRevokeAsync(config, { tempDir: temp })
    revokedCodex = await verifyCodexAfterRevokeAsync(config, { tempDir: temp })
    if (revokedConfig.status === 'accepted' || revokedCodex.status === 'accepted') throw new Error('A revoked external client config still reached the packaged editor')
    if (revokedCodex.status === 'failed') throw new Error('Codex revoke check did not return a result')
  }
  let renderer = null
  let runtime = null
  try {
    renderer = await page.evaluate(() => document.querySelector('canvas.kernel-surface')?.getAttribute('data-renderer') ?? null)
    runtime = await app.evaluate(() => ({ electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node }))
  } catch { renderer = null }
  const summary = {
    packagedGui: true,
    externalClientAcceptance: false,
    externalClients: externalClients?.clients.map(client => ({ id: client.id, status: client.status })) ?? 'not_requested',
    liveClients: liveClients?.clients.map(client => ({
      id: client.id,
      status: client.status,
      steps: client.steps.map(item => ({ id: item.id, status: item.status })),
    })) ?? 'not_requested',
    revokedExternalConfig: revokedConfig,
    revokedCodex,
    readTools: rtools.length,
    fullGrantTools: tools.length,
    nativeMenu: true,
    htmlCss: http.report.getDesignContext?.format === 'react-tailwind' && http.report.getDesignContext?.mentionsCard === true,
    sameBatchXY: figmaMoved,
    png: true,
    undo: true,
    revoked: true,
    renderer,
    runtime,
    httpSessionAccepted: http.report.sessionStatus === 'passed',
    httpFacade: http.report,
  }
  const printed = JSON.stringify(summary)
  assert.equal(printed.includes(details.token), false)
  if (http.mcpSessionId) assert.equal(printed.includes(http.mcpSessionId), false)
  console.log(printed)
} finally {
  await Promise.allSettled(clients.map(c => c.close()))
  await closeTestElectron(scratch, app, child)
}
