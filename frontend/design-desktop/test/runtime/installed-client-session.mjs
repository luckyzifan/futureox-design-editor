// Run a real client binary against an installed package. The only scripted
// component is its loopback Messages provider. The editor independently checks
// the authored node, capture and undo while the client keeps its own connection.
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import path from 'node:path'
import { commandPath, interpreterFromLauncher, resolveKimiCli1Command } from './external-mcp-clients.mjs'
import { codexConfigToml } from './external-mcp-live.mjs'
import { exerciseCodex } from './codex-mcp-session.mjs'
import { checkLiveResource, imageSize, inlinePngMatches, previewUri, refused, sendModelResponse, toolResult, unfetchedResourceUrlBlock } from './scripted-model-wire.mjs'

const binaries = { claude: 'claude', 'kimi-cli': 'kimi-cli', 'kimi-code': 'kimi', dsh: 'dsh', codex: 'codex' }
const stepsInOrder = ['read', 'edit', 'screenshot', 'undo', 'readResource', 'revoke']
const toolNames = { read: 'design_document_get', edit: 'design_batch_apply', screenshot: 'design_preview_capture', undo: 'design_history_undo' }
const prompt = 'Follow the local Futureox acceptance requests for the synthetic test rectangle.'
const privateFile = { mode: 0o600 }

async function clientCommand(id, config, directory, baseUrl, credential) {
  const work = path.join(directory, 'work')
  await mkdir(work, { mode: 0o700 })
  const file = path.join(directory, 'mcp.json')
  const entry = id === 'kimi-cli' ? { ...config, keep_alive: false } : config
  await writeFile(file, JSON.stringify({ mcpServers: { futureox_design: entry } }), privateFile)
  const env = {
    PATH: process.env.PATH, LANG: 'en_US.UTF-8', HOME: directory, TMPDIR: directory,
    XDG_CONFIG_HOME: directory, XDG_DATA_HOME: directory, XDG_CACHE_HOME: directory, XDG_STATE_HOME: directory,
    CLAUDE_CONFIG_DIR: directory, KIMI_CODE_HOME: directory, KIMI_SHARE_DIR: directory, DSH_HOME: path.join(directory, 'dsh'),
    ANTHROPIC_BASE_URL: baseUrl, ANTHROPIC_API_KEY: credential, DEEPSEEK_API_KEY: credential, DEEPSEEK_BASE_URL: baseUrl,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1',
    ENABLE_TOOL_SEARCH: 'false', NO_PROXY: '127.0.0.1,localhost', DO_NOT_TRACK: '1',
  }
  // Windows children need their system DLL and shell lookup environment.
  for (const name of ['SystemRoot', 'WINDIR', 'ComSpec', 'PATHEXT']) if (process.env[name]) env[name] = process.env[name]
  if (id === 'claude') {
    const permitted = [...Object.values(toolNames).map(tool => 'mcp__futureox_design__' + tool), 'ReadMcpResourceTool']
    return { env, work, args: ['--print', '--no-session-persistence', '--strict-mcp-config', '--mcp-config', file,
      '--setting-sources', '', '--model', 'claude-haiku-4-5', '--tools', 'ReadMcpResourceTool', '--allowedTools', permitted.join(','),
      '--permission-mode', 'dontAsk', '--output-format', 'json', prompt] }
  }
  if (id === 'dsh') {
    const patch = path.join(directory, 'profile.yml')
    await writeFile(patch, JSON.stringify([
      { id: 'llm-deepseek', config: { baseURL: baseUrl, reasoningEffort: 'off' } },
      { insert: [{ id: 'futureox-acceptance', name: '@deepseek-ai/dsh-mcp-client',
        config: { serverName: 'futureox_design', transport: 'stdio', command: config.command, args: config.args, env: config.env } }] },
    ]), privateFile)
    return { env, work, args: ['--profile', 'headless', '--patch', patch, '--json', '--permission-mode', 'workspace-write', prompt] }
  }
  const settings = path.join(directory, 'config.toml')
  const model = [
    'default_model = "acceptance"', '[providers.local]', 'type = "anthropic"', 'base_url = ' + JSON.stringify(baseUrl),
    'api_key = ' + JSON.stringify(credential), '[models.acceptance]', 'provider = "local"', 'model = "claude-haiku-4-5"',
    'max_context_size = 200000',
  ]
  if (id === 'kimi-cli') {
    model.push('capabilities = ["image_in"]')
    await writeFile(settings, model.join('\n'), privateFile)
    return { env, work, args: ['--config-file', settings, '--model', 'acceptance', '--print', '--output-format', 'stream-json', '--prompt', prompt] }
  }
  const project = path.join(work, '.kimi-code')
  await mkdir(project, { mode: 0o700 })
  await writeFile(path.join(project, 'mcp.json'), JSON.stringify({ mcpServers: { futureox_design: { ...config, deferred: false } } }), privateFile)
  env.KIMI_CODE_TRUST_WORKSPACE = '1'
  for (const tool of Object.values(toolNames)) model.push('[[permission.rules]]', 'decision = "allow"', 'pattern = ' + JSON.stringify('mcp__futureox_design__' + tool))
  await writeFile(settings, model.join('\n'), privateFile)
  return { env, work, args: ['--model', 'acceptance', '--prompt', prompt, '--output-format', 'stream-json'] }
}

async function runClient(command, { args, env, work }) {
  const child = spawn(command, args, { cwd: work, env, stdio: 'ignore', windowsHide: true })
  return new Promise(resolve => {
    const timeout = setTimeout(() => child.kill('SIGTERM'), 60000)
    const force = setTimeout(() => child.kill('SIGKILL'), 65000)
    const done = code => { clearTimeout(timeout); clearTimeout(force); resolve(code) }
    child.once('error', () => done(-1))
    child.once('close', done)
  })
}

async function uploadedFile(request, bytes, response, uploads) {
  const form = await new Response(bytes, { headers: { 'content-type': request.headers['content-type'] } }).formData()
  const file = form.get('file')
  const data = Buffer.from(await file.arrayBuffer())
  const image = imageSize(data)
  if (!image?.width || !image.height) throw new Error('Unrecognized client image attachment')
  const id = 'file_' + randomUUID()
  uploads.set(id, image)
  response.end(JSON.stringify({ id, type: 'file', mime_type: image.type, filename: image.type === 'image/webp' ? 'preview.webp' : 'preview.png',
    size_bytes: data.length, created_at: new Date().toISOString() }))
}

export function resolveInstalledClientCommand(id, { env = process.env, lookup = commandPath } = {}) {
  if (!Object.hasOwn(binaries, id)) throw new Error('Unknown model-driven acceptance client')
  if (id === 'kimi-cli') return resolveKimiCli1Command(lookup, env)
  if (id === 'kimi-code') {
    const command = lookup('kimi', env)
    return command && !interpreterFromLauncher(command) ? command : null
  }
  return lookup(binaries[id], env)
}

export async function runExternalClientSession(id, { config, temp, observer, revoke, env = process.env, lookup = commandPath } = {}) {
  if (!Object.hasOwn(binaries, id)) throw new Error('Unknown model-driven acceptance client')
  const steps = Object.fromEntries(['handshake', 'read', 'edit', 'screenshot', 'undo', 'revoke'].map(step => [step, 'not_run']))
  const command = resolveInstalledClientCommand(id, { env, lookup })
  if (!command) {
    let reason = 'client unavailable'
    if (id === 'kimi-code') {
      const kimi = lookup('kimi', env)
      if (kimi && interpreterFromLauncher(kimi)) reason = 'kimi on PATH is a Python launcher (Kimi CLI 1.x), not Kimi Code CLI 2.x'
    }
    return { id, status: 'missing_environment', command: binaries[id], steps, reason }
  }
  const directory = await mkdtemp(path.join(temp, 'chat-'))
  if (id === 'codex') {
    await writeFile(path.join(directory, 'config.toml'), codexConfigToml(config), privateFile)
    let observed = {}
    await exerciseCodex({ home: directory, codex: command, revokeLive: revoke, send: result => { observed = result } })
    const fields = { handshake: 'connected', read: 'read', edit: 'edit', screenshot: 'screenshot', undo: 'undo', revoke: 'resourceRejected' }
    for (const [step, field] of Object.entries(fields)) steps[step] = observed[field] ? 'passed' : 'failed'
    const passed = Object.values(steps).every(status => status === 'passed')
    return { id, status: passed ? 'passed' : 'failed', command: binaries[id], steps, driver: 'codex app-server', model: 'no model turn', resourceBeforeRevoke: !!observed.resourceBeforeRevoke,
      revokeKind: 'captured-resource', ...(passed ? {} : { reason: 'Codex did not complete the resource lifecycle' }) }
  }
  const initial = await observer.read(), nodeId = randomUUID(), label = 'Release acceptance ' + id
  const uploads = new Map(), requests = []
  let position = 0, pending, reason, toolCount = 0, warmups = 0
  let uri, png, modelImage, reader, resourceBeforeRevoke, resourceUrlForwarded = false, revoked = false
  const credential = randomUUID()

  async function verify(step, value, messages) {
    switch (step) {
      case 'read': return JSON.stringify(value).includes(initial.documentId) && !value.is_error
      case 'edit': return !value.is_error && await observer.hasNode(nodeId, label)
      case 'screenshot': {
        png = await observer.capture(nodeId)
        uri = previewUri(value)
        if (uri && (unfetchedResourceUrlBlock(value, uri) || unfetchedResourceUrlBlock(messages.at(-1), uri))) {
          resourceUrlForwarded = true
        }
        if (inlinePngMatches(value, png)) { modelImage = 'PNG bytes'; return true }
        const expected = imageSize(png), last = JSON.stringify(messages.at(-1))
        for (const [file, image] of uploads) {
          if (last.includes(file) && image.width === expected.width && image.height === expected.height) {
            modelImage = image.type + ' client attachment'
            return true
          }
        }
        return false
      }
      case 'undo': return !value.is_error && !await observer.hasNode(nodeId)
      case 'readResource':
        resourceBeforeRevoke = await checkLiveResource(value, uri, png, directory)
        return resourceBeforeRevoke
      case 'revoke': return refused(value)
    }
  }

  async function next(body) {
    const names = (body.tools ?? []).map(tool => tool.name).filter(Boolean)
    if (!names.some(name => name.endsWith('design_document_get'))) {
      // Kimi Code can start its first model call while the local MCP process is
      // still connecting. Its own read-only task listing allows that launch to settle.
      if (!pending && id === 'kimi-code' && names.includes('TaskList') && warmups++ < 5) {
        await new Promise(resolve => setTimeout(resolve, 500))
        return { id: 'toolu_' + randomUUID(), name: 'TaskList', args: {} }
      }
      return null
    }
    if (!toolCount) {
      toolCount = names.filter(name => name.includes('futureox_design') || /^design_/.test(name)).length
      steps.handshake = 'passed'
    }
    if (pending) {
      const value = toolResult(body.messages, pending)
      if (!value) return null
      const completed = stepsInOrder[position]
      const ok = await verify(completed, value, body.messages)
      if (completed !== 'readResource') steps[completed] = ok ? 'passed' : 'failed'
      if (!ok) { reason = completed + ' did not return the required evidence'; return null }
      position++
    }
    if (position >= stepsInOrder.length) return null
    if (stepsInOrder[position] === 'readResource') {
      reader = names.find(name => /^(?:ReadMcpResourceTool|read_mcp_resource|ReadMcpResource)$/i.test(name))
      if (!reader || !uri) position++
    }
    const step = stepsInOrder[position]
    let name = names.find(item => item.endsWith(toolNames[step] || toolNames.read)), args = { params: {} }
    if (step === 'edit') args = { ...await observer.fence(), params: { operations: [
      { method: 'node.create', params: { id: nodeId, kind: 'rectangle', x: 0, y: 0, width: 12, height: 12, patch: { name: label } } },
    ] } }
    if (step === 'screenshot') args = { ...await observer.fence(), params: { nodeIds: [nodeId], format: 'png' } }
    if (step === 'undo') args = { ...await observer.fence(), params: {} }
    if (step === 'revoke') { await revoke(); revoked = true }
    if (step === 'readResource' || (step === 'revoke' && resourceBeforeRevoke)) { name = reader; args = { server: 'futureox_design', uri } }
    if (!name) { reason = 'missing tool for ' + step; return null }
    pending = 'toolu_' + randomUUID().replaceAll('-', '')
    return { id: pending, name, args }
  }

  const server = createServer(async (request, response) => {
    try {
      if (request.socket.remoteAddress !== '127.0.0.1' ||
          (request.headers['x-api-key'] !== credential && request.headers.authorization !== 'Bearer ' + credential)) {
        response.writeHead(403); return response.end()
      }
      const route = new URL(request.url, 'http://127.0.0.1').pathname
      const chunks = []
      let size = 0
      for await (const chunk of request) {
        size += chunk.length
        if (size > 16 * 1024 * 1024) throw new Error('Model request exceeds acceptance bound')
        chunks.push(chunk)
      }
      response.setHeader('content-type', 'application/json')
      const bytes = Buffer.concat(chunks)
      if (route.endsWith('/files') && request.method === 'POST') return await uploadedFile(request, bytes, response, uploads)
      if (route.endsWith('/count_tokens')) return response.end('{"input_tokens":10}')
      if (route.endsWith('/models')) return response.end('{"data":[]}')
      if (!route.endsWith('/messages')) { response.writeHead(404); return response.end('{}') }
      requests.push('messages')
      const body = JSON.parse(bytes.toString())
      sendModelResponse(response, body, await next(body))
    } catch {
      reason ??= 'local acceptance endpoint failed at ' + (stepsInOrder[position] ?? 'completion')
      if (!response.headersSent) response.writeHead(500)
      response.end('{"error":"local acceptance request failed"}')
    }
  })
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  try {
    const launch = await clientCommand(id, config, directory, 'http://127.0.0.1:' + server.address().port, credential)
    const exitCode = await runClient(command, launch)
    if (!revoked) await revoke()
    if (steps.handshake === 'not_run') steps.handshake = 'failed'
    if (position !== stepsInOrder.length || exitCode !== 0) reason ??= 'client stopped before successful completion'
    const resourceDelivery = resourceBeforeRevoke === true
      ? 'mcp-resource-tool'
      : resourceBeforeRevoke === false
        ? 'mcp-resource-tool-failed'
        : resourceUrlForwarded
          ? 'client-unfetched-url-block'
          : uri
            ? 'uri-text-only'
            : 'none'
    const passed = position === stepsInOrder.length && exitCode === 0 && !reason &&
      Object.values(steps).every(status => status === 'passed')
    return { id, status: passed ? 'passed' : 'failed', command: binaries[id], steps, discoveredDesignTools: toolCount, model: 'local scripted Messages endpoint', modelCalls: requests.length, modelImage,
      resourceDelivery, revokeKind: resourceBeforeRevoke ? 'captured-resource' : 'old-config-read', resourceBeforeRevoke: resourceBeforeRevoke ?? null,
      sourcePngSha256: png && createHash('sha256').update(png).digest('hex'), exitCode, reason }
  } finally {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  }
}
