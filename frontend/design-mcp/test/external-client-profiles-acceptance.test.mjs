import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, rm, symlink } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { fileKeyForDocument } from '../src/figma-ids.mjs'
import { LocalAutomationBridge } from '../../design-desktop/src/automation-bridge.mjs'
import {
  codexMcpToml,
  desktopMcpClientConfig,
  desktopMcpPaths,
  externalMcpClientProfiles,
  packagedElectronLaunchEnv,
  parseCodexMcpToml,
  startDesktopFigmaMcp,
} from '../../design-desktop/src/figma-mcp-host.mjs'
import { stageMcp, verifyMcp } from '../../design-desktop/scripts/mcp-bundle.mjs'
import { stdioClient } from '../../design-desktop/test/runtime/packaged-mcp-transport.mjs'
import { probeExternalClients } from '../../design-desktop/test/runtime/external-mcp-clients.mjs'

const testDir = path.dirname(fileURLToPath(import.meta.url))
const mcpRoot = path.resolve(testDir, '..')
const repoRoot = path.resolve(mcpRoot, '../..')
const desktopRoot = path.join(repoRoot, 'frontend/design-desktop')
const requireDesktop = createRequire(path.join(desktopRoot, 'package.json'))

// Real 2x2 RGBA PNG bytes (valid PNG signature + IHDR + IDAT + IEND)
const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAADklEQVR4nGP4z8DAwMAAABYAAf61p8cAAAAASUVORK5CYII='
const SVG_MARKUP = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 48"><rect width="120" height="48" fill="#2B74FF"/></svg>'

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function resolveElectronRuntime() {
  try {
    const candidate = requireDesktop('electron')
    if (typeof candidate === 'string' && existsSync(candidate)) {
      return { executable: candidate, kind: 'unpacked_electron_runtime' }
    }
  } catch {
    // Fall back to current Node binary only if unpacked Electron is absent.
  }
  return { executable: process.execPath, kind: 'node_fallback' }
}

function createAcceptanceSession(documentId) {
  let revision = 0
  let nodes = new Map()
  const undoStack = []
  const method = (name, mutates, inputSchema = { type: 'object' }) => ({
    name,
    description: `Acceptance ${name}`,
    inputSchema,
    mutates,
  })
  const methods = [
    method('document.get', false),
    method('page.list', false),
    method('node.find', false),
    method('node.get', false, { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }),
    method('selection.get', false),
    method('batch.apply', true, { type: 'object', properties: { operations: { type: 'array' } }, required: ['operations'] }),
    method('history.undo', true),
    method('preview.capture', false),
    method('vector.export', false),
    method('plugin.run', true),
  ]
  const cloneNodes = src => new Map([...src].map(([id, node]) => [id, { ...node, transform: [...node.transform] }]))
  const identity = () => ({ documentId, session: 1, revision })
  const ok = (name, result) => ({ ok: true, method: name, ...identity(), result })
  const fail = (name, code, message) => ({ ok: false, method: name, ...identity(), error: { code, message } })

  return {
    methods,
    async dispatch(packet) {
      if (packet.kind === 'capabilities') return { ...identity(), capabilities: { version: 1, methods } }
      const request = packet.request ?? {}
      const name = request.method
      if ((name === 'batch.apply' || name === 'history.undo' || name === 'plugin.run') && request.expectedRevision !== revision) {
        return fail(name, 'conflict', 'stale revision')
      }
      if (name === 'document.get') return ok(name, { name: 'External Client Closure Document', revision })
      if (name === 'page.list') return ok(name, { pages: [{ id: 'page-1', name: 'Page 1' }] })
      if (name === 'selection.get') return ok(name, { pageId: 'page-1', ids: [...nodes.keys()] })
      if (name === 'node.find') {
        return ok(name, {
          nodes: [...nodes.values()].map(node => ({
            id: node.id,
            name: node.name,
            kind: node.kind,
            width: node.width,
            height: node.height,
            transform: [...node.transform],
            parentId: 'page-1',
          })),
        })
      }
      if (name === 'node.get') {
        const node = nodes.get(request.params?.id)
        if (!node) return fail(name, 'not_found', 'missing node')
        return ok(name, { ...node, transform: [...node.transform], node: { ...node, transform: [...node.transform] } })
      }
      if (name === 'batch.apply') {
        const snapshot = cloneNodes(nodes)
        for (const op of request.params?.operations ?? []) {
          if (op?.method === 'node.create') {
            const p = op.params ?? {}
            if (typeof p.id !== 'string' || !p.id) {
              nodes = snapshot
              return fail(name, 'invalid_operation', 'node.create requires id')
            }
            nodes.set(p.id, {
              id: p.id,
              name: p.patch?.name ?? p.kind ?? 'node',
              kind: p.kind ?? 'rectangle',
              width: p.width ?? 100,
              height: p.height ?? 40,
              transform: [1, 0, 0, 1, p.x ?? 0, p.y ?? 0],
            })
          } else if (op?.method === 'node.update' || op?.method === 'node.patch') {
            const p = op.params ?? {}
            for (const id of p.ids ?? []) {
              const node = nodes.get(id)
              if (!node) {
                nodes = snapshot
                return fail(name, 'not_found', 'missing node')
              }
              if (typeof p.patch?.name === 'string') node.name = p.patch.name
              if (Array.isArray(p.patch?.transform) && p.patch.transform.length === 6) {
                node.transform = p.patch.transform.slice()
              }
            }
          } else {
            nodes = snapshot
            return fail(name, 'invalid_operation', `unsupported ${op?.method}`)
          }
        }
        undoStack.push(snapshot)
        revision += 1
        return ok(name, { applied: request.params?.operations?.length ?? 0 })
      }
      if (name === 'plugin.run') {
        const code = String(request.params?.code ?? '')
        const idMatch = /getNodeById\("([^"]+)"\)/.exec(code)
        const xMatch = /\.x\s*=\s*(-?\d+(?:\.\d+)?)/.exec(code)
        const yMatch = /\.y\s*=\s*(-?\d+(?:\.\d+)?)/.exec(code)
        const node = idMatch ? nodes.get(idMatch[1]) : undefined
        if (!node || !xMatch || !yMatch) return fail(name, 'plugin_failed', 'invalid move script')
        undoStack.push(cloneNodes(nodes))
        node.transform[4] = Number(xMatch[1])
        node.transform[5] = Number(yMatch[1])
        revision += 1
        return ok(name, { closeMessage: 'updated', revision })
      }
      if (name === 'history.undo') {
        if (!undoStack.length) return fail(name, 'nothing_to_undo', 'nothing to undo')
        nodes = undoStack.pop()
        revision += 1
        return ok(name, { undone: true })
      }
      if (name === 'preview.capture') {
        return ok(name, {
          format: 'futureox.design-preview.v1',
          mimeType: 'image/png',
          width: 2,
          height: 2,
          naturalWidth: 120,
          naturalHeight: 48,
          renderer: 'product-cpu-export',
          dataUrl: `data:image/png;base64,${PNG_BASE64}`,
        })
      }
      if (name === 'vector.export') {
        return ok(name, {
          format: 'futureox.design-vector.v1',
          mimeType: 'image/svg+xml',
          filename: 'closure.svg',
          encoding: 'text',
          content: SVG_MARKUP,
        })
      }
      return fail(name, 'unsupported_method', `unsupported ${name}`)
    },
  }
}

function assertValidPngContent(toolResult) {
  const image = toolResult.content?.find(item => item.type === 'image')
  assert.ok(image, 'expected inline PNG image in screenshot response')
  const bytes = Buffer.from(image.data, 'base64')
  assert.deepEqual([...bytes.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  assert.equal(image.data, PNG_BASE64)
  const link = toolResult.content?.find(item => item.type === 'resource_link')
  assert.equal(typeof link?.uri, 'string')
  return link.uri
}

async function waitForRevokedResource(client, uri) {
  const deadline = Date.now() + 5_000
  let last
  while (Date.now() < deadline) {
    last = await client.rpc('resources/read', { uri })
    if (last.error?.code === -32000) return
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  assert.equal(last?.error?.code, -32000)
}

async function exercisePersistentDesignProfile(bridge, profileId, { resourcesPath, executable, cwd }) {
  const grant = await bridge.enable('write')
  const token = grant.token
  const profiles = externalMcpClientProfiles(grant, { resourcesPath, executable })
  const profile = profiles[profileId]
  assert.ok(profile, `missing profile ${profileId}`)
  if (profileId === 'kimi-code') {
    assert.equal('environment_id' in profile.config.mcpServers.futureox_design, false)
  }
  if (profileId === 'codex') {
    const reparsed = parseCodexMcpToml(profile.toml)
    assert.deepEqual(reparsed.mcp_servers.futureox_design, profiles['claude-code'].launch)
  }

  const client = stdioClient(profile.launch.command, profile.launch.args, profile.launch.env, { cwd })
  try {
    await client.init()
    const listed = await client.rpc('tools/list')
    const toolNames = listed.result.tools.map(tool => tool.name)
    for (const required of ['design_document_get', 'design_node_get', 'design_batch_apply', 'design_preview_capture', 'design_history_undo']) {
      assert.ok(toolNames.includes(required), `${profile.id} missing ${required}`)
    }

    const callTool = async (name, args) => {
      const res = await client.rpc('tools/call', { name, arguments: args })
      assert.equal(res.error, undefined, `${profile.id}:${name}`)
      assert.equal(res.result?.isError, false, `${profile.id}:${name} ${JSON.stringify(res.result)}`)
      return res.result
    }
    const fence = async () => {
      const doc = (await callTool('design_document_get', {})).structuredContent
      assert.equal(doc.result.name, 'External Client Closure Document')
      return { documentId: doc.documentId, session: doc.session, expectedRevision: doc.revision }
    }

    const nodeId = `node-${profile.id}`
    await callTool('design_batch_apply', {
      params: {
        operations: [{
          method: 'node.create',
          params: { id: nodeId, kind: 'rectangle', width: 120, height: 48, x: 10, y: 20, patch: { name: `Card ${profile.id}` } },
        }],
      },
      ...(await fence()),
    })
    await callTool('design_batch_apply', {
      params: {
        operations: [{
          method: 'node.update',
          params: { ids: [nodeId], patch: { transform: [1, 0, 0, 1, 64, 96] } },
        }],
      },
      ...(await fence()),
    })
    assert.deepEqual((await callTool('design_node_get', { params: { id: nodeId } })).structuredContent.result.node.transform.slice(4), [64, 96])

    const shot = await callTool('design_preview_capture', { params: { nodeIds: [nodeId], format: 'png' } })
    const shotUri = assertValidPngContent(shot)
    const resourceRead = await client.rpc('resources/read', { uri: shotUri })
    assert.equal(resourceRead.result?.contents?.[0]?.blob, PNG_BASE64)

    await callTool('design_history_undo', { params: {}, ...(await fence()) })
    assert.deepEqual((await callTool('design_node_get', { params: { id: nodeId } })).structuredContent.result.node.transform.slice(4), [10, 20])

    // Revoke session and verify fail-closed rejection on both cached resource and tool call
    await bridge.close()
    await waitForRevokedResource(client, shotUri)
    const postRevokeCall = await client.rpc('tools/call', { name: 'design_document_get', arguments: {} })
    assert.equal(Boolean(postRevokeCall.error || postRevokeCall.result?.isError === true), true, `${profile.id} must reject tool calls after revoke`)
    assert.notEqual(postRevokeCall.result?.structuredContent?.ok, true)
    assert.equal(JSON.stringify(postRevokeCall).includes(token), false)
  } finally {
    await client.close()
    await bridge.close()
  }
}

async function exerciseKimiKeepAliveFalseProfile(bridge, { resourcesPath, executable, cwd }) {
  const grant = await bridge.enable('write')
  const token = grant.token
  const profile = externalMcpClientProfiles(grant, { resourcesPath, executable })['kimi-cli-1']
  assert.equal(profile.keepAlive, false)
  assert.equal(profile.config.mcpServers.futureox_design.keep_alive, false)

  // Kimi CLI 1.x (`keep_alive: false`) opens a brand-new stdio session per discovery/tool operation.
  const oneShotRpc = async (method, params = {}) => {
    const client = stdioClient(profile.launch.command, profile.launch.args, profile.launch.env, { cwd })
    try {
      await client.init()
      return await client.rpc(method, params)
    } finally {
      await client.close()
    }
  }

  try {
    const tools = (await oneShotRpc('tools/list')).result.tools.map(item => item.name)
    assert.ok(tools.includes('design_document_get'))
    assert.ok(tools.includes('design_preview_capture'))

    const callOneShotTool = async (name, args) => {
      const res = await oneShotRpc('tools/call', { name, arguments: args })
      assert.equal(res.error, undefined, `kimi-cli-1:${name}`)
      assert.equal(res.result?.isError, false, `kimi-cli-1:${name}`)
      return res.result
    }
    const readFence = async () => {
      const doc = (await callOneShotTool('design_document_get', {})).structuredContent
      return { documentId: doc.documentId, session: doc.session, expectedRevision: doc.revision }
    }

    const nodeId = 'node-kimi-cli-1'
    await callOneShotTool('design_batch_apply', {
      params: {
        operations: [{
          method: 'node.create',
          params: { id: nodeId, kind: 'rectangle', width: 88, height: 36, x: 5, y: 15, patch: { name: 'Kimi 1.x Card' } },
        }],
      },
      ...(await readFence()),
    })
    await callOneShotTool('design_batch_apply', {
      params: {
        operations: [{
          method: 'node.update',
          params: { ids: [nodeId], patch: { transform: [1, 0, 0, 1, 42, 84] } },
        }],
      },
      ...(await readFence()),
    })
    assert.deepEqual((await callOneShotTool('design_node_get', { params: { id: nodeId } })).structuredContent.result.node.transform.slice(4), [42, 84])

    const shot = await callOneShotTool('design_preview_capture', { params: { nodeIds: [nodeId], format: 'png' } })
    assertValidPngContent(shot)

    await callOneShotTool('design_history_undo', { params: {}, ...(await readFence()) })
    assert.deepEqual((await callOneShotTool('design_node_get', { params: { id: nodeId } })).structuredContent.result.node.transform.slice(4), [5, 15])

    // Revoke and verify a newly spawned `keep_alive: false` process fails closed without leaking the bridge token
    await bridge.close()
    const revokedKimiCall = await oneShotRpc('tools/call', { name: 'design_document_get', arguments: {} })
    assert.equal(Boolean(revokedKimiCall.error || revokedKimiCall.result?.isError === true), true)
    assert.notEqual(revokedKimiCall.result?.structuredContent?.ok, true)
    assert.equal(JSON.stringify(revokedKimiCall).includes(token), false)
  } finally {
    await bridge.close()
  }
}

test('staged design-mcp closes external AI client config profiles (Claude Code, Codex TOML, Kimi 1.x keep_alive:false, Kimi Code 2.x, DSH, Sketch stdio, Figma stdio & loopback HTTP) and fails closed on revoke', async t => {
  const tempRoot = await mkdtemp(path.join(tmpdir(), 'fx-mcp-profiles-'))
  t.after(() => rm(tempRoot, { recursive: true, force: true }))

  // Stage into a path containing spaces to prove zero shell-quoting bugs across JSON & Codex TOML configs.
  const resourcesDir = path.join(tempRoot, 'Packaged App Resources')
  const stagedMcpDir = path.join(resourcesDir, 'design-mcp')
  await mkdir(resourcesDir, { recursive: true })
  await stageMcp(repoRoot, stagedMcpDir)
  await verifyMcp(repoRoot, stagedMcpDir)

  // Verify symlink traversal and distinct realpath from source tree
  const symlinkedResources = path.join(tempRoot, 'Linked Resources')
  await symlink(resourcesDir, symlinkedResources, process.platform === 'win32' ? 'junction' : 'dir')
  const stagedPaths = desktopMcpPaths(symlinkedResources)
  const sourcePaths = desktopMcpPaths()
  assert.notEqual(await realpath(stagedPaths.cli), await realpath(sourcePaths.cli))
  assert.notEqual(await realpath(stagedPaths.figmaCli), await realpath(sourcePaths.figmaCli))
  assert.equal(sha256(await readFile(stagedPaths.cli)), sha256(await readFile(sourcePaths.cli)))
  assert.equal(sha256(await readFile(stagedPaths.figmaCli)), sha256(await readFile(sourcePaths.figmaCli)))

  const runtime = resolveElectronRuntime()
  if (runtime.kind === 'unpacked_electron_runtime') {
    const probe = spawnSync(runtime.executable, ['-e', 'process.stdout.write(process.versions.electron||"")'], {
      env: packagedElectronLaunchEnv(),
      encoding: 'utf8',
      timeout: 20_000,
      cwd: tempRoot,
      windowsHide: true,
    })
    assert.match(probe.stdout.trim(), /^\d+\.\d+\.\d+$/)
  }

  const documentId = 'doc-external-client-closure'
  const session = createAcceptanceSession(documentId)
  const bridge = new LocalAutomationBridge({ dispatch: session.dispatch })
  bridge.setEditor({ documentId, session: 1, name: 'External Client Closure Document', methods: session.methods })

  // 1. Exercise isolated per-client sessions for Claude Code, Codex (parsed from TOML), Kimi Code 2.x, and DeepSeek Harness
  for (const id of ['claude-code', 'codex', 'kimi-code', 'dsh']) {
    await exercisePersistentDesignProfile(bridge, id, {
      resourcesPath: symlinkedResources,
      executable: runtime.executable,
      cwd: tempRoot,
    })
  }

  // 2. Exercise Kimi CLI 1.x (`keep_alive: false`) ephemeral per-call stdio sessions
  await exerciseKimiKeepAliveFalseProfile(bridge, {
    resourcesPath: symlinkedResources,
    executable: runtime.executable,
    cwd: tempRoot,
  })

  // 3. Exercise Figma-compatible stdio (`figma-cli.mjs`) + Loopback HTTP (`figma-http`) + undo via `cli.mjs` + revoke
  const openClients = []
  let httpHost
  try {
    const rawGrant = await bridge.enable('write')
    httpHost = await startDesktopFigmaMcp(rawGrant, symlinkedResources)
    const grant = { ...rawGrant, figmaMcp: { url: httpHost.url, transport: 'http', protocol: '2025-11-25' } }
    const token = grant.token
    const profiles = externalMcpClientProfiles(grant, {
      resourcesPath: symlinkedResources,
      executable: runtime.executable,
    })
    assert.deepEqual(
      Object.keys(profiles).sort(),
      ['claude-code', 'codex', 'dsh', 'figma-http', 'figma-stdio', 'kimi-cli-1', 'kimi-code', 'sketch-stdio'],
    )

    const designProfile = profiles['claude-code']
    const designClient = stdioClient(designProfile.launch.command, designProfile.launch.args, designProfile.launch.env, { cwd: tempRoot })
    openClients.push(designClient)
    await designClient.init()

    const sketchProfile = profiles['sketch-stdio']
    assert.deepEqual(parseCodexMcpToml(sketchProfile.toml).mcp_servers.futureox_design_sketch, sketchProfile.launch)
    assert.deepEqual(sketchProfile.launch.args.slice(1), ['--catalog', 'sketch'])
    const sketchClient = stdioClient(sketchProfile.launch.command, sketchProfile.launch.args, sketchProfile.launch.env, { cwd: tempRoot })
    openClients.push(sketchClient)
    await sketchClient.init()
    const sketchTools = (await sketchClient.rpc('tools/list')).result.tools.map(tool => tool.name)
    for (const name of ['get_guide', 'get_document_info', 'get_layer_tree_summary', 'run_code']) {
      assert.ok(sketchTools.includes(name), `sketch-stdio missing ${name}`)
    }

    const figmaProfile = profiles['figma-stdio']
    const reparsedFigmaToml = parseCodexMcpToml(figmaProfile.toml)
    assert.deepEqual(reparsedFigmaToml.mcp_servers.futureox_design_figma, figmaProfile.launch)
    const figmaClient = stdioClient(figmaProfile.launch.command, figmaProfile.launch.args, figmaProfile.launch.env, { cwd: tempRoot })
    openClients.push(figmaClient)
    await figmaClient.init()

    const figmaTools = (await figmaClient.rpc('tools/list')).result.tools.map(item => item.name)
    for (const name of ['get_metadata', 'get_selection', 'use_figma', 'get_screenshot', 'download_assets']) {
      assert.ok(figmaTools.includes(name), `figma-stdio missing ${name}`)
    }
    const fileKey = fileKeyForDocument(documentId)
    const outline = await figmaClient.rpc('tools/call', { name: 'get_metadata', arguments: { fileKey, nodeId: '0:1' } })
    assert.equal(outline.result?.isError, false)
    const targetCard = outline.result.structuredContent.result.nodes.find(n => n.name === 'Card claude-code')
    assert.ok(targetCard)

    const figmaEdit = await figmaClient.rpc('tools/call', {
      name: 'use_figma',
      arguments: {
        fileKey,
        description: 'Move Claude card from Figma facade',
        code: 'const node = figma.getNodeById("node-claude-code")\nnode.x = 144\nnode.y = 233\n',
      },
    })
    assert.equal(figmaEdit.result?.isError, false)

    const figmaShot = await figmaClient.rpc('tools/call', {
      name: 'get_screenshot',
      arguments: {
        fileKey,
        nodeId: targetCard.id,
        sessionId: figmaProfile.launch.env.FUTUREOX_DESIGN_SESSION,
        enableBase64Response: true,
      },
    })
    assert.equal(figmaShot.result?.isError, false)
    const figmaShotUri = assertValidPngContent(figmaShot.result)
    const figmaAsset = await figmaClient.rpc('tools/call', {
      name: 'download_assets',
      arguments: { fileKey, nodeId: targetCard.id, defaultFormat: 'svg' },
    })
    const figmaAssetUrl = figmaAsset.result.structuredContent.result.exports[0].url
    assert.equal((await fetch(figmaAssetUrl)).status, 401)
    const authedAsset = await fetch(figmaAssetUrl, { headers: { authorization: `Bearer ${token}` } })
    assert.equal(authedAsset.status, 200)
    assert.equal(await authedAsset.text(), SVG_MARKUP)

    // Undo the Figma edit via `cli.mjs` and verify restoration
    const docNow = (await designClient.rpc('tools/call', { name: 'design_document_get', arguments: {} })).result.structuredContent
    const undoneFigma = await designClient.rpc('tools/call', {
      name: 'design_history_undo',
      arguments: { params: {}, documentId: docNow.documentId, session: docNow.session, expectedRevision: docNow.revision },
    })
    assert.equal(undoneFigma.result?.isError, false)
    const restoredNode = (await designClient.rpc('tools/call', {
      name: 'design_node_get',
      arguments: { params: { id: 'node-claude-code' } },
    })).result.structuredContent.result.node
    assert.deepEqual(restoredNode.transform.slice(4), [10, 20])

    // Loopback HTTP profile (`figma-http`)
    const httpConfig = profiles['figma-http'].launch
    const httpHeaders = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: httpConfig.headers.Authorization,
    }
    const postHttp = (body, headers = httpHeaders) => fetch(httpConfig.url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', ...body }),
      signal: AbortSignal.timeout(8_000),
    })
    assert.equal((await postHttp({ id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'http-client', version: '1' } } }, { ...httpHeaders, authorization: 'Bearer wrong-token' })).status, 401)
    const httpInitRes = await postHttp({
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'http-client', version: '1' } },
    })
    assert.equal(httpInitRes.status, 200)
    const mcpSessionId = httpInitRes.headers.get('mcp-session-id')
    assert.ok(mcpSessionId)
    await httpInitRes.json()
    const activeHttpHeaders = { ...httpHeaders, 'mcp-session-id': mcpSessionId, 'mcp-protocol-version': '2025-11-25' }
    assert.equal((await postHttp({ method: 'notifications/initialized' }, activeHttpHeaders)).status, 202)
    const httpTools = await (await postHttp({ id: 2, method: 'tools/list' }, activeHttpHeaders)).json()
    assert.ok(httpTools.result.tools.some(tool => tool.name === 'get_screenshot'))
    const httpShot = await (await postHttp({
      id: 3,
      method: 'tools/call',
      params: { name: 'get_screenshot', arguments: { fileKey, nodeId: targetCard.id, enableBase64Response: true } },
    }, activeHttpHeaders)).json()
    const httpShotUri = assertValidPngContent(httpShot.result)
    const httpShotUrl = httpShot.result.structuredContent.result.url
    assert.equal((await fetch(httpShotUrl, { headers: { authorization: `Bearer ${token}` } })).status, 200)

    // Revoke / disable session and verify fail-closed rejection across figma-stdio, figma-http, and fresh process spawn
    await bridge.close()
    await waitForRevokedResource(figmaClient, figmaShotUri)
    const revokedSketch = await sketchClient.rpc('tools/call', { name: 'get_document_info', arguments: {} })
    assert.ok(revokedSketch.error || revokedSketch.result?.isError, 'sketch-stdio must reject calls after revoke')
    const revokedAssetStatus = await fetch(figmaAssetUrl, { headers: { authorization: `Bearer ${token}` } }).then(res => res.status, () => 404)
    assert.equal(revokedAssetStatus, 404)

    const revokedHttpResource = await (await postHttp({ id: 4, method: 'resources/read', params: { uri: httpShotUri } }, activeHttpHeaders)).json()
    assert.equal(revokedHttpResource.error?.code, -32000)
    assert.equal((await fetch(httpShotUrl, { headers: { authorization: `Bearer ${token}` } })).status, 404)

    const postRevokeFigma = spawnSync(figmaProfile.launch.command, figmaProfile.launch.args, {
      env: figmaProfile.launch.env,
      encoding: 'utf8',
      timeout: 10_000,
      cwd: tempRoot,
      windowsHide: true,
    })
    assert.notEqual(postRevokeFigma.status, 0)
    assert.equal((postRevokeFigma.stdout + postRevokeFigma.stderr).includes(token), false)

    // Honest AGENTS.md Rule 5 diagnostic scope
    const summary = {
      issue: 84,
      evidenceKind: 'staged_mcp_bundle_protocol_simulation_not_live_external_llm',
      runtimeKind: runtime.kind,
      profilesVerified: Object.keys(profiles).sort(),
      externalClientBinaries: probeExternalClients(),
      externalClientAcceptance: false,
      formalSignedInstaller: 'not_supplied',
    }
    assert.equal(JSON.stringify(summary).includes(token), false)
    t.diagnostic(JSON.stringify(summary))
  } finally {
    await Promise.allSettled(openClients.map(client => client.close()))
    await httpHost?.close()
    await bridge.close()
  }
})

test('cli.mjs and figma-cli.mjs redact FUTUREOX_DESIGN_BRIDGE_TOKEN on fatal startup errors and codexMcpToml rejects control-character injection', async () => {
  const secret = 'secret-bridge-token-9876543210abcdef'
  const paths = desktopMcpPaths()
  for (const entry of [paths.cli, paths.figmaCli]) {
    const child = spawn(process.execPath, [entry, `--unknown-${secret}`], {
      env: {
        PATH: process.env.PATH ?? '',
        FUTUREOX_DESIGN_SOCKET: `/tmp/nonexistent-${secret}.sock`,
        FUTUREOX_DESIGN_SESSION: 'session-1',
        FUTUREOX_DESIGN_BRIDGE_TOKEN: secret,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let output = ''
    child.stdout.on('data', chunk => { output += chunk })
    child.stderr.on('data', chunk => { output += chunk })
    const code = await new Promise(resolve => child.on('close', resolve))
    assert.equal(code, 1)
    assert.equal(output.includes(secret), false, `token leaked in fatal output of ${path.basename(entry)}`)
  }

  assert.throws(() => codexMcpToml({}), /Expected at least one MCP server entry/)
  assert.throws(() => codexMcpToml({
    mcpServers: {
      futureox_design: { command: '/bin/electron\ninjected = true', args: ['/app/cli.mjs'], env: {} },
    },
  }), /Invalid Codex MCP TOML/)
  const figmaCfg = desktopMcpClientConfig(
    { endpoint: '/tmp/fx.sock', sessionId: 's1', token: secret },
    { format: 'figma-stdio', executable: '/Applications/Futureox Design.app/Contents/MacOS/futureox-desgin', env: {} },
  )
  const figmaToml = codexMcpToml(figmaCfg)
  assert.match(figmaToml, /^\[mcp_servers\.futureox_design_figma\]/)
  assert.deepEqual(parseCodexMcpToml(figmaToml).mcp_servers.futureox_design_figma, figmaCfg.mcpServers.futureox_design_figma)
})
