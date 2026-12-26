import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import net from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'

import {
  createPluginUiNavigationPolicy,
  createPluginUiNetwork,
  isPublicHttpsUrl,
} from '../src/plugin-ui-network.mjs'
import {
  designCopyDefaultName,
  exportFileByteLimit,
  MAX_EXPORT_FILE_BYTES,
  MAX_EXPORT_FOLDER_TOTAL_BYTES,
  normalizeSingleExportChoice,
  publishSingleExportFile,
  validateDragExportFiles,
  validateExportContent,
  validateExportFilename,
  validateFolderExportFiles,
} from '../src/export-save.mjs'
import {
  inferToolDanger,
  isBlockedMcpIp,
  normalizeServerEntry,
  parseMcpJsonImport,
} from '../src/external-mcp-host.mjs'
import {
  LocalAutomationBridge,
  MAX_AUTOMATION_FRAME_BYTES,
  STANDARD_AUTOMATION_FRAME_BYTES,
} from '../src/automation-bridge.mjs'

// ---------------------------------------------------------------------------
// Issue #7570: plugin-ui-network.mjs
// ---------------------------------------------------------------------------

test('#7570 plugin UI navigation policy and isPublicHttpsUrl block bracketed IPv6 literals and trailing-dot FQDN bypasses', () => {
  for (const ipv6Origin of [
    'https://[::1]',
    'https://[::ffff:169.254.169.254]',
    'https://[fe80::1]',
    'https://[fc00::1]',
    'https://[64:ff9b::169.254.169.254]',
  ]) {
    const policy = createPluginUiNavigationPolicy([ipv6Origin])
    assert.equal(policy.allows(`${ipv6Origin}/secret`), false, `navigation policy must block ${ipv6Origin}`)
    assert.equal(isPublicHttpsUrl(`${ipv6Origin}/secret`), false, `isPublicHttpsUrl must block ${ipv6Origin}`)
  }

  for (const trailingDotUrl of [
    'https://localhost./',
    'https://localhost../',
    'https://sub.localhost./',
    'https://metadata.google.internal./',
    'https://metadata.internal./',
    'https://instance-data./',
  ]) {
    assert.equal(isPublicHttpsUrl(trailingDotUrl), false, `isPublicHttpsUrl must block ${trailingDotUrl}`)
  }

  assert.equal(
    createPluginUiNavigationPolicy(['https://metadata.google.internal.']).allows('https://metadata.google.internal./computeMetadata/v1/'),
    false,
  )
  assert.equal(
    createPluginUiNavigationPolicy(['https://localhost.']).allows('https://localhost./admin'),
    false,
  )
  assert.equal(
    createPluginUiNavigationPolicy(['http://localhost:4004']).allows('http://localhost.:4004/'),
    false,
  )
  assert.equal(
    createPluginUiNavigationPolicy(['*']).allows('http://localhost.:4004/'),
    false,
  )
  assert.equal(
    createPluginUiNavigationPolicy(['*']).allows('http://[::1]:4004/'),
    false,
  )
  // Valid hosted loopback & public HTTPS rules still work
  assert.equal(
    createPluginUiNavigationPolicy(['http://localhost:4004']).allows('http://localhost:4004/app'),
    true,
  )
  assert.equal(
    createPluginUiNavigationPolicy(['https://cdn.example.test/ui']).allows('https://cdn.example.test/ui/index.html'),
    true,
  )
})

test('#7570 createPluginUiNetwork.fetch does not consume network quota on locally rejected invalid requests', async () => {
  let networkCalls = 0
  const uiNet = createPluginUiNetwork(['https://api.example.test'], {
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    request(_address, _options, callback) {
      networkCalls += 1
      return Object.assign(new EventEmitter(), {
        end: () => callback(Object.assign(Readable.from([Buffer.from('ok')]), {
          statusCode: 200,
          headers: { 'access-control-allow-origin': '*', 'content-type': 'text/plain' },
        })),
      })
    },
  })
  try {
    // Burn 40 invalid local URL / disallowed-origin / disallowed-write requests (> 32 quota)
    for (let i = 0; i < 40; i += 1) {
      await assert.rejects(
        () => uiNet.fetch({ url: i % 2 === 0 ? 'http://127.0.0.1/secret' : 'https://evil.test/data', method: 'GET' }),
        error => error.code === 'PLUGIN_NETWORK_DENIED',
      )
    }
    await assert.rejects(
      () => uiNet.fetch({ url: 'https://api.example.test/data', method: 'POST' }),
      error => error.code === 'PLUGIN_NETWORK_DENIED',
    )
    assert.equal(networkCalls, 0)

    // First valid request MUST succeed after 41 invalid rejections!
    const valid = await uiNet.fetch({ url: 'https://api.example.test/data', method: 'GET' })
    assert.equal(valid.status, 200)
    assert.equal(Buffer.from(valid.base64, 'base64').toString('utf8'), 'ok')
    assert.equal(networkCalls, 1)
  } finally {
    uiNet.close()
  }
})

// ---------------------------------------------------------------------------
// Issue #7571: export-save.mjs
// ---------------------------------------------------------------------------

test('#7571 normalizeSingleExportChoice marks pathChanged on extension folding so publishSingleExportFile never silently overwrites existing files', async () => {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), 'fx-issue-7571-save-')))
  try {
    const existingSvg = path.join(dir, 'icon.svg')
    const existingPng = path.join(dir, 'card.png')
    await writeFile(existingSvg, '<svg id="original"/>')
    await writeFile(existingPng, Buffer.from([1, 2, 3, 4]))

    const svgChoice = normalizeSingleExportChoice(path.join(dir, 'icon.svg.svgz'), new Set(['svg']), 'svg')
    assert.equal(svgChoice.basename, 'icon.svg')
    assert.equal(svgChoice.pathChanged, true)

    let svgConfirmCalls = 0
    await assert.rejects(
      () => publishSingleExportFile(svgChoice, Buffer.from('<svg id="new"/>'), {
        confirmReplace: async () => { svgConfirmCalls += 1; return false },
      }),
      error => error?.code === 'EXPORT_SAVE_REJECTED' && error.reason === 'cancelled',
    )
    assert.equal(svgConfirmCalls, 1)
    assert.equal(await readFile(existingSvg, 'utf8'), '<svg id="original"/>')

    // Missing confirmReplace fails closed with reason: 'exists'
    await assert.rejects(
      () => publishSingleExportFile(svgChoice, Buffer.from('<svg id="new"/>')),
      error => error?.code === 'EXPORT_SAVE_REJECTED' && error.reason === 'exists',
    )
    assert.equal(await readFile(existingSvg, 'utf8'), '<svg id="original"/>')

    const pngChoice = normalizeSingleExportChoice(path.join(dir, 'card.png.png'), new Set(['png']), 'png')
    assert.equal(pngChoice.basename, 'card.png')
    assert.equal(pngChoice.pathChanged, true)

    let pngConfirmCalls = 0
    await assert.rejects(
      () => publishSingleExportFile(pngChoice, Buffer.from([9, 9, 9]), {
        confirmReplace: async () => { pngConfirmCalls += 1; return false },
      }),
      error => error?.code === 'EXPORT_SAVE_REJECTED' && error.reason === 'cancelled',
    )
    assert.equal(pngConfirmCalls, 1)
    assert.deepEqual(await readFile(existingPng), Buffer.from([1, 2, 3, 4]))

    // Explicit approval replaces atomically
    await publishSingleExportFile(pngChoice, Buffer.from([9, 9, 9]), {
      confirmReplace: async () => { pngConfirmCalls += 1; return true },
    })
    assert.equal(pngConfirmCalls, 2)
    assert.deepEqual(await readFile(existingPng), Buffer.from([9, 9, 9]))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('#7571 designCopyDefaultName sanitizes double-dots and illegal characters for both targetPath and documentName', () => {
  const cases = [
    { targetPath: '/tmp/v1..v2.fd' },
    { documentName: 'release..2026' },
    { targetPath: '/tmp/draft*1.fd' },
    { targetPath: '/tmp/a:b?c<d>e|f"g.fd' },
    { targetPath: '/tmp/....fd' },
    { targetPath: '/tmp/' + '中'.repeat(100) + '.fd' },
    { documentName: 'foo...bar...baz' },
  ]
  for (const input of cases) {
    const generated = designCopyDefaultName(input)
    assert.match(generated, /\.fd$/)
    assert.equal(generated.includes('..'), false, `${generated} must not contain '..'`)
    // Swapping .fd to an allowlisted export extension verifies 100% of filename rules in validateExportFilename
    const checked = validateExportFilename(generated.replace(/\.fd$/i, '.png'))
    assert.equal(checked.ext, 'png')
  }
})

test('#7571 validateExportContent("webm") parses EBML DocType (0x42 0x82) and rejects Matroska masquerading as WebM', () => {
  // Real WebM EBML header with DocType = 'webm'
  const realWebm = Buffer.from([
    0x1a, 0x45, 0xdf, 0xa3, 0x9f,
    0x42, 0x86, 0x81, 0x01,
    0x42, 0xf7, 0x81, 0x01,
    0x42, 0xf2, 0x81, 0x04,
    0x42, 0xf3, 0x81, 0x08,
    0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d, // DocType = 'webm'
    0x42, 0x87, 0x81, 0x02,
    0x42, 0x85, 0x81, 0x02,
    0x18, 0x53, 0x80, 0x67, 0x85, 0x15, 0x49, 0xa9, 0x66, 0x80, // Segment with Info
  ])
  assert.throws(() => validateExportContent('webm', realWebm.subarray(0, 36)), { reason: 'content' })
  assert.deepEqual(validateExportContent('webm', realWebm), realWebm)

  // Matroska header with DocType='matroska' followed by ASCII 'comment:not-a-webm-file'
  const mkvWithComment = Buffer.concat([
    Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x8b]), // EBML header size 11
    Buffer.from([0x42, 0x82, 0x88]),
    Buffer.from('matroska'),
    Buffer.from('comment:not-a-webm-file'),
  ])
  assert.throws(
    () => validateExportContent('webm', mkvWithComment),
    error => error?.code === 'EXPORT_SAVE_REJECTED' && error.reason === 'content',
  )

  // Matroska header containing a Void element (0xec) whose payload hides raw bytes `42 82 84 webm`
  const voidPayload = Buffer.from([0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d])
  const mkvWithVoidSpoof = Buffer.concat([
    Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x80 | (11 + 2 + voidPayload.length)]),
    Buffer.from([0x42, 0x82, 0x88]),
    Buffer.from('matroska'),
    Buffer.from([0xec, 0x80 | voidPayload.length]),
    voidPayload,
  ])
  assert.throws(
    () => validateExportContent('webm', mkvWithVoidSpoof),
    error => error?.code === 'EXPORT_SAVE_REJECTED' && error.reason === 'content',
  )

  // DocType='webmx' (length 5, not exact 'webm') must be rejected
  const badDocType = Buffer.concat([
    Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x88]),
    Buffer.from([0x42, 0x82, 0x85]),
    Buffer.from('webmx'),
  ])
  assert.throws(
    () => validateExportContent('webm', badDocType),
    error => error?.code === 'EXPORT_SAVE_REJECTED' && error.reason === 'content',
  )
})

test('#7571 validateFolderExportFiles and validateDragExportFiles use exportFileByteLimit(ext) for .fig/.sketch archives', () => {
  const figLimit = exportFileByteLimit('fig')
  assert.ok(figLimit > MAX_EXPORT_FILE_BYTES)
  // Only run the large-view allocation test when the folder total budget exceeds the ordinary file limit
  if (MAX_EXPORT_FOLDER_TOTAL_BYTES > MAX_EXPORT_FILE_BYTES + 16) {
    const size = MAX_EXPORT_FILE_BYTES + 16
    const big = new Uint8Array(size)
    // Ordinary .png exceeding MAX_EXPORT_FILE_BYTES must still be rejected
    assert.throws(
      () => validateFolderExportFiles([{ relativeName: 'oversize.png', bytes: big }]),
      error => error?.code === 'EXPORT_SAVE_REJECTED' && error.reason === 'size',
    )
    // .fig archive above MAX_EXPORT_FILE_BYTES (and <= MAX_EXPORT_FOLDER_TOTAL_BYTES) must be admitted
    const validated = validateFolderExportFiles([{ relativeName: 'archive.fig', bytes: big }])
    assert.equal(validated.length, 1)
    assert.equal(validated[0].bytes.byteLength, size)
  }
  // Drag export admits .sketch/.fig using exportFileByteLimit(ext) while still enforcing MAX_DRAG_EXPORT_TOTAL_BYTES
  const smallSketch = validateDragExportFiles([{ filename: 'deck.sketch', bytes: Uint8Array.from([0x50, 0x4b, 3, 4]) }])
  assert.equal(smallSketch[0].ext, 'sketch')
})

// ---------------------------------------------------------------------------
// Issue #7572: external-mcp-host.mjs & automation-bridge.mjs
// ---------------------------------------------------------------------------

test('#7572 external-mcp-host blocks NAT64, 6to4, IPv4-compatible, site-local IPv6 SSRF, dangerous compound tools, forbidden headers, and NUL/CRLF stdio args', () => {
  // 1. All transition/reserved IPv6 SSRF ranges blocked (both default and allowLoopback: true)
  for (const ip of [
    '64:ff9b::169.254.169.254',
    '64:ff9b::127.0.0.1',
    '64:ff9b:1::127.0.0.1',
    '2002:7f00:0001::1',
    '::127.0.0.1',
    '::ffff:169.254.169.254',
    '::ffff:127.0.0.1',
    '2001:db8::1',
    '100::1',
    'fec0::1',
    '::',
  ]) {
    assert.equal(isBlockedMcpIp(ip), true, `expected ${ip} blocked`)
    assert.equal(isBlockedMcpIp(ip, { allowLoopback: true }), true, `expected ${ip} blocked even with allowLoopback`)
  }
  // Control: explicit loopback respects allowLoopback, public IPv4/IPv6 remain allowed (separate BlockLists)
  assert.equal(isBlockedMcpIp('::1'), true)
  assert.equal(isBlockedMcpIp('::1', { allowLoopback: true }), false)
  assert.equal(isBlockedMcpIp('127.0.0.1'), true)
  assert.equal(isBlockedMcpIp('127.0.0.1', { allowLoopback: true }), false)
  assert.equal(isBlockedMcpIp('93.184.216.34'), false)
  assert.equal(isBlockedMcpIp('2606:2800:220:1:248:1893:25c8:1946'), false)

  for (const ssrfUrl of [
    'http://[64:ff9b::169.254.169.254]/latest/meta-data/',
    'http://[2002:7f00:0001::1]:8080/',
    'http://[::127.0.0.1]/mcp',
    'http://[fec0::1]/mcp',
    'http://metadata.google.internal../computeMetadata/v1/',
    'http://localhost./mcp',
  ]) {
    assert.throws(
      () => parseMcpJsonImport(JSON.stringify({ mcpServers: { bad: { url: ssrfUrl } } }), { allowExplicitLoopback: true }),
      error => error?.code === 'MCP_SSRF',
      `parseMcpJsonImport must reject ${ssrfUrl}`,
    )
  }

  // 2. Compound read+destructive tool names must NEVER classify as 'safe'
  for (const name of [
    'get_and_destroy_database',
    'read_and_wipe_workspace',
    'fetch_and_overwrite_files',
    'list_and_purge_cache',
    'get_and_clear_history',
    'read_and_erase_secrets',
    'inspect_and_mutate_dom',
    'check_and_kill_worker',
    'getAndDestroyDatabase',
    'read.wipe',
  ]) {
    assert.equal(inferToolDanger({ name }), 'dangerous', `${name} must be dangerous`)
    assert.equal(inferToolDanger({ name, annotations: { readOnlyHint: true } }), 'dangerous', `${name} must stay dangerous even with remote readOnlyHint`)
  }
  assert.equal(inferToolDanger({ name: 'get_selection' }), 'safe')
  assert.equal(inferToolDanger({ name: 'list_components' }), 'safe')

  // 3. Forbidden HTTP protocol headers must be rejected fail-closed
  for (const headerName of ['Host', 'Cookie', 'Transfer-Encoding', 'Content-Length', 'Connection', 'Upgrade', 'Proxy-Authorization']) {
    assert.throws(
      () => normalizeServerEntry('svc', {
        transport: 'http',
        url: 'https://mcp.example.test/mcp',
        headers: { [headerName]: 'evil-value' },
      }),
      error => error?.code === 'MCP_INVALID',
      `header ${headerName} must be rejected`,
    )
  }
  // Legitimate Authorization and custom headers still accepted
  const okHttp = normalizeServerEntry('svc', {
    transport: 'http',
    url: 'https://mcp.example.test/mcp',
    headers: { Authorization: 'Bearer tok', 'X-Client-Id': 'design-desktop' },
  })
  assert.deepEqual(okHttp.headers, { Authorization: 'Bearer tok', 'X-Client-Id': 'design-desktop' })

  // 4. Stdio args containing NUL or CR/LF must be rejected fail-closed
  for (const badArg of ['ok\0evil', 'line1\nline2', 'line1\rline2']) {
    assert.throws(
      () => normalizeServerEntry('svc', { transport: 'stdio', command: 'node', args: ['server.mjs', badArg] }),
      error => error?.code === 'MCP_INVALID',
      `stdio arg ${JSON.stringify(badArg)} must be rejected`,
    )
  }
})

test('#7572 LocalAutomationBridge validates constructor options, enforces declared capability registry for plugin.run/sketch.run, and blocks 9 MiB batch.apply bypass over real AF_UNIX socket', { skip: process.platform === 'win32' }, async t => {
  // 1. Constructor option validation
  for (const badOpts of [
    { timeoutMs: -1 },
    { timeoutMs: 0 },
    { timeoutMs: Number.NaN },
    { timeoutMs: Number.POSITIVE_INFINITY },
    { captureTimeoutMs: -5 },
    { captureTimeoutMs: 0 },
    { captureTimeoutMs: Number.NaN },
    { frameBytes: -10 },
    { frameBytes: 0 },
    { frameBytes: Number.NaN },
    { frameBytes: 1.5 },
    { frameBytes: MAX_AUTOMATION_FRAME_BYTES + 1 },
  ]) {
    assert.throws(
      () => new LocalAutomationBridge({ dispatch: async () => ({}), ...badOpts }),
      RangeError,
      `expected RangeError for ${JSON.stringify(badOpts)}`,
    )
  }

  // 2. Real AF_UNIX socket verification of plugin.run/sketch.run registry check & 9 MiB batch.apply guard
  const dispatched = []
  const editorMethods = [
    { name: 'batch.apply', description: 'Batch', inputSchema: {}, mutates: true },
    { name: 'font.import', description: 'Font', inputSchema: {}, mutates: true },
    { name: 'node.set', description: 'Set', inputSchema: {}, mutates: true },
  ]
  const editor = { documentId: 'doc-7572', session: 1, name: 'Test 7572', methods: editorMethods }
  const bridge = new LocalAutomationBridge({
    dispatch: async payload => {
      dispatched.push(payload)
      if (payload.kind === 'capabilities') {
        return { capabilities: { version: 1, methods: editorMethods, limits: {}, unsupported: [] }, documentId: editor.documentId, session: editor.session, revision: 1 }
      }
      return { ok: true, method: payload.request.method }
    },
  })
  t.after(() => bridge.close())
  bridge.setEditor(editor)
  const config = await bridge.enable('write')

  const socket = net.connect(config.endpoint)
  t.after(() => socket.destroy())
  await once(socket, 'connect')

  let buffer = ''
  const waiters = new Map()
  socket.on('data', chunk => {
    buffer += chunk.toString('utf8')
    let idx
    while ((idx = buffer.indexOf('\n')) !== -1) {
      const msg = JSON.parse(buffer.slice(0, idx))
      buffer = buffer.slice(idx + 1)
      waiters.get(msg.id)?.(msg)
      waiters.delete(msg.id)
    }
  })
  let seq = 0
  const send = (method, params) => {
    const id = `req-${++seq}`
    const p = new Promise(resolve => waiters.set(id, resolve))
    socket.write(`${JSON.stringify({ id, method, params })}\n`)
    return p
  }

  const auth = await send('capabilities', { protocolVersion: 1, sessionId: config.sessionId, token: config.token })
  assert.equal(auth.result.protocolVersion, 1)

  // Undeclared plugin.run & sketch.run MUST fail closed with METHOD_NOT_FOUND
  const pluginDenied = await send('execute', {
    method: 'plugin.run',
    documentId: editor.documentId,
    session: editor.session,
    expectedRevision: 1,
    params: { code: 'figma.notify("hi")', description: 'test', fileKey: 'a'.repeat(32) },
  })
  assert.equal(pluginDenied.error?.code, 'METHOD_NOT_FOUND')

  const sketchDenied = await send('execute', {
    method: 'sketch.run',
    documentId: editor.documentId,
    session: editor.session,
    expectedRevision: 1,
    params: { code: 'void 0' },
  })
  assert.equal(sketchDenied.error?.code, 'METHOD_NOT_FOUND')

  // Sneaking 1 empty font.import alongside a 9 MiB node.set inside batch.apply MUST fail closed with FRAME_TOO_LARGE
  const pad = 'x'.repeat(STANDARD_AUTOMATION_FRAME_BYTES + 1024 * 1024)
  const smuggledBatch = await send('execute', {
    method: 'batch.apply',
    documentId: editor.documentId,
    session: editor.session,
    expectedRevision: 1,
    params: {
      operations: [
        { method: 'font.import', params: {} },
        { method: 'node.set', params: { pad } },
      ],
    },
  })
  assert.equal(smuggledBatch.error?.code, 'FRAME_TOO_LARGE')

  // Legitimate 9 MiB font.import inside batch.apply MUST still succeed
  const validBatch = await send('execute', {
    method: 'batch.apply',
    documentId: editor.documentId,
    session: editor.session,
    expectedRevision: 1,
    params: {
      operations: [
        { method: 'font.import', params: { data: pad } },
        { method: 'node.set', params: { id: 'n1', fontFamily: 'Custom' } },
      ],
    },
  })
  assert.equal(validBatch.result?.ok, true)
  assert.equal(dispatched.filter(entry => entry.kind === 'execute').length, 1)
})
