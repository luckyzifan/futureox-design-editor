// node test/packaged-local-mcp.mjs /absolute/path/to/packaged/executable [--clients] [--client-sessions=claude,codex,kimi-cli,kimi-code,dsh] [--installed-session=.../session.json]
// Uses an isolated profile, accepts native dialogs inside that test process only,
// and intercepts clipboard writes in memory. Never put the connection JSON in a log.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { hashReadonlyFile } from '../scripts/release-package-resources.mjs'
import { closeTestElectron } from '../../../scripts/lib/test-scratch.mjs'
import { stdioClient } from './runtime/packaged-mcp-transport.mjs'
import { observePackagedFigmaHttp, observeRevokedFigmaHttp } from './runtime/packaged-http-facade.mjs'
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
    dialog.showMessageBox = async (...args) => ({ response: ['Local design automation', '本机设计自动化'].includes(args.at(-1).title) ? 1 : 0 })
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
  const figmaStdioButton = /复制 Figma 兼容 stdio 配置|Copy Figma-compatible stdio config/
  const pngDims = bytes => (bytes.length >= 24 && bytes.subarray(1, 4).toString() === 'PNG')
    ? { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), bytes: bytes.length }
    : null
  const guiEditorDoc = () => page.evaluate(() => {
    const canvas = document.querySelector('[data-testid="canvas"]')
    if (!canvas) return null
    let fiber = canvas[Object.keys(canvas).find(key => key.startsWith('__reactFiber$'))]
    while (fiber && !fiber.memoizedProps?.editor) fiber = fiber.return
    const doc = fiber?.memoizedProps?.editor?.state?.doc
    if (!doc) return null
    return {
      id: doc.id,
      name: doc.name,
      nodes: Object.fromEntries(Object.entries(doc.nodes || {}).map(([nodeId, node]) => [nodeId, {
        name: node.name,
        kind: node.kind,
        x: node.x ?? node.transform?.[4] ?? 0,
        y: node.y ?? node.transform?.[5] ?? 0,
        width: node.width,
        height: node.height,
      }])),
    }
  })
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
  let figmaStdioConfig = null
  if (await dialog.getByRole('button', { name: figmaStdioButton }).count()) {
    figmaStdioConfig = JSON.parse(await copy(figmaStdioButton)).mcpServers.futureox_design_figma
    assert.equal(await realpath(figmaStdioConfig.command), executablePath)
  }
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
  await expect.poll(async () => (await guiEditorDoc())?.nodes?.[id]?.name ?? null, { timeout: 10000 }).toBe('External MCP card')
  let figmaStdioReport = null
  let figmaClient = null
  let figmaCropUri = null
  if (figmaStdioConfig) {
    figmaClient = await start(figmaStdioConfig)
    const figmaTools = (await figmaClient.rpc('tools/list')).result.tools.map(t => t.name)
    for (const required of ['get_metadata', 'get_selection', 'get_design_context', 'get_screenshot', 'use_figma', 'download_assets']) {
      assert.ok(figmaTools.includes(required), `figma-cli.mjs missing tool ${required}`)
    }
    const fk = fileKeyForDocument((await invoke('design_document_get')).structuredContent.documentId)
    const metaPages = await figmaClient.rpc('tools/call', { name: 'get_metadata', arguments: { fileKey: fk } })
    assert.equal(metaPages.result?.isError, false)
    const pageId = metaPages.result.structuredContent.result.pages[0].id
    const metaNodes = await figmaClient.rpc('tools/call', { name: 'get_metadata', arguments: { fileKey: fk, nodeId: pageId } })
    assert.equal(metaNodes.result?.isError, false)
    const spokenCard = metaNodes.result.structuredContent.result.nodes.find(node => node.name === 'External MCP card')
    assert.ok(spokenCard?.id, 'figma-cli.mjs metadata missing External MCP card')
    const useFigmaRes = await figmaClient.rpc('tools/call', {
      name: 'use_figma',
      arguments: {
        fileKey: fk,
        description: 'Move card via figma-cli.mjs stdio',
        code: `const n = figma.getNodeById(${JSON.stringify(id)}); n.x = 60; n.y = 90; figma.closePlugin('moved-stdio')`,
      },
    })
    assert.equal(useFigmaRes.result?.isError, false)
    await expect.poll(async () => {
      const node = (await guiEditorDoc())?.nodes?.[id]
      return node ? `${node.x},${node.y}` : null
    }, { timeout: 10000 }).toBe('60,90')
    // Default canvas crop: get_screenshot defaults contentsOnly=false (canvas crop including page content) for both pageId and nodeId.
    const cropShot = await figmaClient.rpc('tools/call', {
      name: 'get_screenshot',
      arguments: { fileKey: fk, nodeId: pageId, enableBase64Response: true },
    })
    assert.equal(cropShot.result?.isError, false)
    assert.equal(cropShot.result.structuredContent?.result?.contentsOnly, false)
    const cropImg = cropShot.result.content.find(item => item.type === 'image')
    assert.ok(cropImg, 'figma-cli.mjs default canvas crop returned no image block')
    const cropDims = pngDims(Buffer.from(cropImg.data, 'base64'))
    assert.ok(cropDims && cropDims.width > 0 && cropDims.height > 0, 'figma-cli.mjs default canvas crop PNG is invalid')
    figmaCropUri = cropShot.result.content.find(item => item.type === 'resource_link')?.uri ?? null
    assert.ok(figmaCropUri)
    const cropRead = await figmaClient.rpc('resources/read', { uri: figmaCropUri })
    assert.equal(cropRead.result?.contents?.[0]?.blob, cropImg.data)
    const nodeCropShot = await figmaClient.rpc('tools/call', {
      name: 'get_screenshot',
      arguments: { fileKey: fk, nodeId: spokenCard.id, enableBase64Response: true },
    })
    assert.equal(nodeCropShot.result?.isError, false)
    assert.equal(nodeCropShot.result.structuredContent?.result?.contentsOnly, false)
    // Undo the figma-cli.mjs move so the pre-HTTP baseline stays at (0, 0).
    await invoke('design_history_undo', {}, await fence())
    await expect.poll(async () => {
      const node = (await guiEditorDoc())?.nodes?.[id]
      return node ? `${node.x},${node.y}` : null
    }, { timeout: 10000 }).toBe('0,0')
    figmaStdioReport = {
      handshake: 'passed',
      toolCount: figmaTools.length,
      readMetadata: 'passed',
      useFigmaGuiReflected: true,
      defaultCanvasCropScreenshot: { ...cropDims, contentsOnly: false, pageId, nodeCropVerified: true },
      undoRestoredGuiState: true,
      revokedRejected: false,
    }
  }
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
    assert.equal(http.report.sessionEnforcement.missingSessionStatus, 400)
    assert.equal(http.report.sessionEnforcement.unknownSessionStatus, 404)
    assert.equal(http.report.sessionEnforcement.reinitializeStatus, 400)
    assert.equal(http.report.sessionEnforcement.distinctSessionIssued, true)
    assert.equal(http.report.sessionEnforcement.deletedSessionStatus, 204)
    assert.equal(http.report.sessionEnforcement.afterDeleteStatus, 404)
    assert.equal(http.report.initialized.status, 202)
    assert.equal(http.report.getDesignContext.format, 'react-tailwind')
    assert.equal(http.report.getDesignContext.mentionsCard, true)
    assert.equal(http.report.getScreenshot.isError, false)
    assert.equal(http.report.getScreenshot.mcpResourcePng, true)
    assert.equal(http.report.getScreenshot.unauthenticatedAssetStatus, 401)
    assert.equal(http.report.getScreenshot.authorizedAssetStatus, 200)
    assert.equal(http.report.getScreenshot.authorizedAssetPng, true)
    assert.equal(http.report.getScreenshot.bytesMatchResource, true)
    assert.equal(http.report.useFigma.isError, false)
    assert.deepEqual((await invoke('design_node_get', { id })).structuredContent.result.node.transform.slice(4), [100, 200])
    await expect.poll(async () => {
      const node = (await guiEditorDoc())?.nodes?.[id]
      return node ? `${node.x},${node.y}` : null
    }, { timeout: 10000 }).toBe('100,200')
    // Also verify default canvas crop (pageId + default contentsOnly=false) over Streamable HTTP.
    const httpCropRes = await fetch(details.figmaMcp.url, {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + details.token,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-session-id': http.mcpSessionId,
        'mcp-protocol-version': '2025-11-25',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 99,
        method: 'tools/call',
        params: { name: 'get_screenshot', arguments: { fileKey, nodeId: http.report.getMetadata.pageId, enableBase64Response: true } },
      }),
      signal: AbortSignal.timeout(30000),
    })
    assert.equal(httpCropRes.status, 200)
    const httpCropBody = await httpCropRes.json()
    assert.equal(httpCropBody.result?.isError, false)
    assert.equal(httpCropBody.result?.structuredContent?.result?.contentsOnly, false)
    const httpCropImg = httpCropBody.result.content.find(item => item.type === 'image')
    const httpCropDims = httpCropImg ? pngDims(Buffer.from(httpCropImg.data, 'base64')) : null
    assert.ok(httpCropDims && httpCropDims.width > 0 && httpCropDims.height > 0, 'Streamable HTTP default canvas crop PNG is invalid')
    http.report.getScreenshotCanvasCrop = { status: 200, isError: false, contentsOnly: false, ...httpCropDims }
    figmaMoved = true
  }
  const defaultPageShot = await invoke('design_preview_capture', { format: 'png' }, await fence())
  const defaultPageImg = defaultPageShot.content.find(x => x.type === 'image')
  assert.ok(defaultPageImg && Buffer.from(defaultPageImg.data, 'base64').subarray(1,4).toString() === 'PNG')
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
  await expect.poll(async () => id in ((await guiEditorDoc())?.nodes ?? {}), { timeout: 10000 }).toBe(false)
  await dialog.getByRole('button', { name: /^(停用|Turn off)$/ }).click()
  await expect.poll(async () => (await client.rpc('resources/read', { uri })).error?.code).toBe(-32000)
  const cliCallAfterRevoke = await client.rpc('tools/call', { name: 'design_document_get', arguments: { params: {} } })
  assert.ok(cliCallAfterRevoke.error || cliCallAfterRevoke.result?.isError === true)
  if (figmaClient && figmaCropUri) {
    await expect.poll(async () => (await figmaClient.rpc('resources/read', { uri: figmaCropUri })).error?.code).toBe(-32000)
    const figmaCallAfterRevoke = await figmaClient.rpc('tools/call', { name: 'get_selection', arguments: {} })
    assert.ok(figmaCallAfterRevoke.error || figmaCallAfterRevoke.result?.isError === true)
    figmaStdioReport.revokedRejected = true
  }
  const httpAfterRevoke = await observeRevokedFigmaHttp({
    url: details.figmaMcp.url,
    token: details.token,
    mcpSessionId: http.mcpSessionId,
    resourceUri: http.resourceUri,
    assetUrl: http.assetUrl,
  })
  assert.equal(httpAfterRevoke.sessionRejected, true)
  assert.equal(httpAfterRevoke.initializeRejected, true)
  if (http.assetUrl) assert.equal(httpAfterRevoke.assetRejected, true)
  http.report.afterRevoke = httpAfterRevoke
  let revokedConfig = null
  let revokedCodex = null
  if (liveClients) {
    const { verifyCodexAfterRevokeAsync, verifyOldConfigAfterRevokeAsync } = await import('./runtime/external-mcp-live.mjs')
    revokedConfig = await verifyOldConfigAfterRevokeAsync(config, { tempDir: temp })
    revokedCodex = await verifyCodexAfterRevokeAsync(config, { tempDir: temp })
    if (revokedConfig.status === 'accepted' || revokedCodex.status === 'accepted') throw new Error('A revoked external client config still reached the packaged editor')
    if (revokedCodex.status === 'failed') throw new Error('Codex revoke check did not return a result')
  }
  const clientSessions = []
  const requested = process.argv.find(argument => argument.startsWith('--client-sessions='))
  const releaseRecord = process.argv.find(argument => argument.startsWith('--installed-session='))
  const resourcesPath = await app.evaluate(() => process.resourcesPath)
  const packageIdentity = { platform: process.platform, arch: process.arch, executableSha256: hashReadonlyFile(executablePath).sha256,
    appAsarSha256: hashReadonlyFile(path.join(resourcesPath, 'app.asar')).sha256 }
  if (releaseRecord) {
    const session = JSON.parse(await readFile(releaseRecord.slice('--installed-session='.length), 'utf8'))
    assert.equal(session.platform, process.platform)
    assert.equal(session.arch, process.arch)
    assert.equal(await realpath(session.observation.install.executable), executablePath)
    assert.equal(session.observation.install.executableWithinInstall, true)
    assert.equal(session.observation.install.resourcesWithinInstall, true)
    assert.equal(session.observation.install.launchedFromInstall, true)
    assert.ok(
      session.observation.verification.status === 'matched_release_verification' ||
      (session.observation.verification.status === 'passed' && session.observation.verification.profile === 'release'),
      `unexpected session verification status: ${JSON.stringify(session.observation.verification)}`,
    )
    assert.equal(packageIdentity.appAsarSha256, session.observation.verification.appAsar)
    assert.match(session.package.sha256, /^[a-f0-9]{64}$/)
    packageIdentity.releaseArtifactSha256 = session.package.sha256
    let verification = null
    if (typeof session.observation.verification.path === 'string') {
      try { verification = JSON.parse(await readFile(session.observation.verification.path, 'utf8')) } catch { verification = null }
    }
    packageIdentity.releaseVerification = {
      status: session.observation.verification.status,
      profile: session.observation.verification.profile ?? verification?.build?.profile ?? null,
      sourceCommit: typeof verification?.sourceCommit === 'string' ? verification.sourceCommit : null,
      buildInputSha256: typeof verification?.buildInputSha256 === 'string' ? verification.buildInputSha256 : null,
      electron: typeof verification?.build?.electron === 'string' ? verification.build.electron : null,
      packager: typeof verification?.build?.packager === 'string' ? verification.build.packager : null,
    }
  }
  if (requested) {
    const { runExternalClientSession } = await import('./runtime/installed-client-session.mjs')
    for (const id of requested.slice('--client-sessions='.length).split(',')) {
      assert.ok(['claude', 'kimi-code', 'kimi-cli', 'dsh', 'codex'].includes(id), 'unknown acceptance client')
      await dialog.getByRole('button', { name: /^(启用读写|Enable read and write)$/ }).click()
      const fresh = JSON.parse(await copy(stdioButton)).mcpServers.futureox_design
      assert.equal(await realpath(fresh.command), executablePath)
      const watching = await start(fresh)
      const read = async () => {
        const reply = await watching.rpc('tools/call', { name: 'design_document_get', arguments: { params: {} } })
        assert.equal(reply.result?.isError, false)
        return reply.result.structuredContent
      }
      let revoked = false, observedArtifact
      const revoke = async () => {
        if (revoked) return
        await dialog.getByRole('button', { name: /^(停用|Turn off)$/ }).click()
        revoked = true
        if (observedArtifact) await expect.poll(async () => (await watching.rpc('resources/read', { uri: observedArtifact })).error?.code).toBe(-32000)
      }
      try {
        const result = await runExternalClientSession(id, { config: fresh, temp, revoke, observer: {
          read,
          fence: async () => { const d = await read(); return { documentId: d.documentId, session: d.session, expectedRevision: d.revision } },
          capture: async nodeId => {
            const d = await read()
            const reply = await watching.rpc('tools/call', { name: 'design_preview_capture',
              arguments: { params: { nodeIds: [nodeId], format: 'png' }, documentId: d.documentId, session: d.session, expectedRevision: d.revision } })
            const image = reply.result?.content?.find(block => block.type === 'image')
            assert.ok(image && image.mimeType === 'image/png')
            observedArtifact = reply.result.content.find(block => block.type === 'resource_link')?.uri
            assert.ok(observedArtifact)
            const readable = await watching.rpc('resources/read', { uri: observedArtifact })
            assert.ok(readable.result?.contents?.[0]?.blob === image.data, 'observer captured resource did not return its original PNG')
            return Buffer.from(image.data, 'base64')
          },
          hasNode: async (nodeId, name) => {
            const reply = await watching.rpc('tools/call', { name: 'design_node_get', arguments: { params: { id: nodeId } } })
            assert.ok(!reply.error && reply.result, 'observer transport could not inspect the test node')
            if (name) return reply.result?.structuredContent?.result?.node?.name === name
            if (!reply.result.isError) return true
            const error = reply.result.structuredContent?.error
            assert.ok(/not.found|missing|不存在|找不到/i.test([error?.code, error?.message, reply.result.content?.[0]?.text].join(' ')),
              'node lookup failed for a reason other than the completed undo')
            return false
          },
        } })
        clientSessions.push(result)
        console.log(JSON.stringify({ clientSession: result }))
      } finally { await revoke(); await watching.close(); clients.pop() }
    }
  }
  let renderer = null
  let runtime = null
  try {
    renderer = await page.evaluate(() => document.querySelector('canvas.kernel-surface')?.getAttribute('data-renderer') ?? null)
    runtime = await app.evaluate(() => ({ electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node }))
  } catch { renderer = null }
  const summary = {
    packageIdentity,
    ...(requested ? { clientSessions } : {}),
    packagedGui: true,
    externalClientAcceptance: ['claude', 'codex', 'kimi-cli', 'kimi-code', 'dsh'].every(id => {
      const measured = clientSessions.find(row => row.id === id)
      return measured?.resourceBeforeRevoke && measured.revokeKind === 'captured-resource' &&
        Object.values(measured.steps).every(status => status === 'passed')
    }),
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
    figmaStdio: figmaStdioReport,
    httpSessionAccepted: http.report.sessionStatus === 'passed',
    httpFacade: http.report,
  }
  const printed = JSON.stringify(summary)
  assert.equal(printed.includes(details.token), false)
  if (http.mcpSessionId) assert.equal(printed.includes(http.mcpSessionId), false)
  if (http.resourceUri) assert.equal(printed.includes(http.resourceUri), false)
  if (http.assetUrl) assert.equal(printed.includes(http.assetUrl), false)
  console.log(printed)
  if (requested && clientSessions.some(result => result.reason || Object.values(result.steps).some(status => status !== 'passed'))) process.exitCode = 1
} finally {
  await Promise.allSettled(clients.map(c => c.close()))
  await closeTestElectron(scratch, app, child)
}
