import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { APP_URL, isAppResource, resourcePath } from '../src/security.mjs'
import { permitsAutomationMethod, validAutomationGrants } from '../src/workspace-automation.mjs'
import {
  DIAGNOSTIC_BYTES,
  DIAGNOSTIC_LIMIT,
  classifyDiagnostic,
  createDiagnosticStore,
  parseDiagnostics,
  sanitizeDiagnostic,
} from '../src/diagnostic-store.mjs'
import {
  createRenderDiagnostics,
  renderRequestCategories,
  sanitizeBatch,
  sanitizeFields,
  sanitizeRecord,
} from '../src/render-terminal-diagnostics.mjs'
import { parseGpuWorkingBudgetMiB, selectGpuWorkingBudgetMiB } from '../src/gpu-working-budget.mjs'
import { OperationBackend } from '../../design-mcp/src/operation-backend.mjs'

class SplitMix32 {
  constructor(seed) {
    this.state = seed >>> 0
  }
  nextU32() {
    this.state = (this.state + 0x9e3779b9) >>> 0
    let z = this.state
    z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0
    z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0
    return (z ^ (z >>> 16)) >>> 0
  }
  int(lo, hi) {
    return lo + (this.nextU32() % (hi - lo + 1))
  }
  pick(list) {
    return list[this.int(0, list.length - 1)]
  }
}

test('formal proof: exhaustive host permission-narrowing lattice across workspace-automation and MCP OperationBackend', async () => {
  const scopes = ['read', 'write']
  const grantLevels = [undefined, 'read', 'write']
  const sampleMethods = [
    { name: 'document.get', description: 'Read doc', mutates: false, inputSchema: { type: 'object' } },
    { name: 'node.update', description: 'Write node', mutates: true, inputSchema: { type: 'object', required: ['ids'] } },
    { name: 'clipboard.export', description: 'Export clipboard', mutates: false, inputSchema: { type: 'object' } },
    { name: 'workspace.list', description: 'List workspace', mutates: false, grant: 'workspace', inputSchema: { type: 'object' } },
    { name: 'workspace.delete', description: 'Delete workspace doc', mutates: true, grant: 'workspace', inputSchema: { type: 'object', required: ['id'] } },
    { name: 'settings.get', description: 'Read settings', mutates: false, grant: 'settings', inputSchema: { type: 'object' } },
    { name: 'settings.update', description: 'Write settings', mutates: true, grant: 'settings', inputSchema: { type: 'object', required: ['patch'] } },
  ]

  // Exhaustively prove all 2 * 3 * 3 = 18 policy combinations against all 7 method classes = 126 obligations.
  for (const scope of scopes) {
    for (const wsGrant of grantLevels) {
      for (const settingsGrant of grantLevels) {
        const grants = {
          ...(wsGrant !== undefined ? { workspace: wsGrant } : {}),
          ...(settingsGrant !== undefined ? { settings: settingsGrant } : {}),
        }
        assert.equal(validAutomationGrants(grants), true)

        const backend = new OperationBackend({
          capabilities: { version: 1, methods: sampleMethods },
          execute: async req => ({ ok: true, result: req }),
          scope,
          grants,
        })
        const listedNames = new Set(backend.listTools().map(t => t.name))

        for (const method of sampleMethods) {
          const effective = method.grant ? grants[method.grant] : scope
          const expectedAllowed =
            (effective === 'read' && !method.mutates) || effective === 'write'

          // 1. Desktop bridge narrowing predicate matches exact lattice specification
          assert.equal(
            permitsAutomationMethod(method, scope, grants),
            expectedAllowed,
            `permitsAutomationMethod mismatch for scope=${scope} grants=${JSON.stringify(grants)} method=${method.name}`,
          )

          // 2. MCP OperationBackend tool exposure matches exact same lattice predicate!
          const toolName = `design_${method.name.replaceAll('.', '_')}`
          assert.equal(
            listedNames.has(toolName),
            expectedAllowed,
            `OperationBackend exposure mismatch for ${toolName}`,
          )

          if (!expectedAllowed) {
            await assert.rejects(
              () => backend.callTool(toolName, { params: {} }),
              { code: 'unsupported_method' },
            )
          } else if (method.mutates || method.name === 'clipboard.export') {
            // 3. Every mutating tool (and clipboard.export) must fail closed without fences
            const unfenced = await backend.callTool(toolName, { params: {} })
            assert.equal(unfenced.ok, false)
            assert.equal(unfenced.error.code, 'invalid_params')
          }
        }
      }
    }
  }

  // Wildcards and unknown grant domains must ALWAYS fail closed
  for (const invalidGrants of [
    { '*': 'write' },
    { workspace: '*' },
    { workspace: 'admin' },
    { filesystem: 'read' },
    ['read'],
    null,
  ]) {
    assert.equal(validAutomationGrants(invalidGrants), false)
    assert.throws(
      () =>
        new OperationBackend({
          capabilities: { version: 1, methods: [] },
          execute: async () => ({ ok: true }),
          grants: invalidGrants ?? { '*': 'read' },
        }),
    )
  }
})

test('generative property: resourcePath normalizes root URLs, rejects directories/symlinks/traversals, and stays inside bundle (#1855, CE-12a)', async () => {
  const scratch = await mkdtemp(path.join(tmpdir(), 'futureox-security-prop-'))
  try {
    const bundleRoot = path.join(scratch, 'renderer')
    const outsideRoot = path.join(scratch, 'outside')
    await mkdir(path.join(bundleRoot, 'assets', 'nested'), { recursive: true })
    await mkdir(outsideRoot, { recursive: true })

    const indexFile = path.join(bundleRoot, 'index.html')
    const nestedFile = path.join(bundleRoot, 'assets', 'nested', 'app.js')
    const secretFile = path.join(outsideRoot, 'secret.txt')
    await writeFile(indexFile, '<!doctype html>')
    await writeFile(nestedFile, 'export default 1')
    await writeFile(secretFile, 'TOP_SECRET')
    await symlink(secretFile, path.join(bundleRoot, 'assets', 'escape-link.txt'))

    // Root URL normalization (#1855 / CE-12a)
    assert.equal(isAppResource(APP_URL), true)
    const resolvedIndex1 = await resourcePath(bundleRoot, 'design-app://app/')
    const resolvedIndex2 = await resourcePath(bundleRoot, 'design-app://app')
    const resolvedIndex3 = await resourcePath(bundleRoot, APP_URL)
    assert.equal(resolvedIndex1, resolvedIndex3)
    assert.equal(resolvedIndex2, resolvedIndex3)

    const resolvedNested = await resourcePath(bundleRoot, 'design-app://app/assets/nested/app.js?cache=1#hash')
    assert.ok(resolvedNested.endsWith(path.join('assets', 'nested', 'app.js')))

    // Directories inside bundle must reject (CE-12a: stat.isFile() invariant)
    await assert.rejects(() => resourcePath(bundleRoot, 'design-app://app/assets'))
    await assert.rejects(() => resourcePath(bundleRoot, 'design-app://app/assets/nested'))

    // Symlink escaping outside bundle root must reject
    await assert.rejects(() => resourcePath(bundleRoot, 'design-app://app/assets/escape-link.txt'))

    // Generative adversarial URL fuzzing (200 cases)
    const rng = new SplitMix32(0x1855_ce12)
    const attacks = [
      () => `https://app/index.html`,
      () => `file://${indexFile}`,
      () => `design-app://evil/index.html`,
      () => `design-app://app:8080/index.html`,
      () => `design-app://user:pass@app/index.html`,
      () => `design-app://app/../outside/secret.txt`,
      () => `design-app://app/%2e%2e/outside/secret.txt`,
      () => `design-app://app/assets/%2e%2e/%2e%2e/outside/secret.txt`,
      () => `design-app://app/assets%5c..%5c..%5coutside%5csecret.txt`,
      () => `design-app://app/index.html%00.png`,
      () => `design-app://app/%E0%A4%A`, // malformed UTF-8 percent encoding
      () => `design-app://app/assets/escape-link.txt?x=${rng.nextU32()}`,
      () => `design-app://app/assets/nested/`,
    ]
    for (let i = 0; i < 200; i++) {
      const candidateUrl = rng.pick(attacks)()
      await assert.rejects(
        () => resourcePath(bundleRoot, candidateUrl),
        `Adversarial URL #${i} (${candidateUrl}) must fail closed`,
      )
    }
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
})

test('generative property: content-free bounded diagnostics leak zero document/node/path/error canaries and default off', async () => {
  // 1. Default-off invariant: createRenderDiagnostics() emits zero records unless explicitly enabled.
  const defaultLines = []
  const disabledDiag = createRenderDiagnostics({ sink: line => defaultLines.push(line) })
  assert.equal(disabledDiag.enabled, false)
  disabledDiag.record('error', { failureCode: 1, secret: 'CANARY_DISABLED' })
  assert.equal(defaultLines.length, 0)

  // 2. Generative canary-injection fuzzing across render-terminal-diagnostics & diagnostic-store
  const rng = new SplitMix32(0xd1a9_0000)
  const emittedLines = []
  const enabledDiag = createRenderDiagnostics({
    enabled: true,
    detail: true,
    session: 7,
    source: 'renderer',
    sink: line => emittedLines.push(line),
  })

  const store = createDiagnosticStore({
    now: () => 1_700_000_000_000,
    random: () => new Uint32Array([0x12345678, 0x9abcdef0]),
    delay: 60_000,
  })
  await store.ready

  const canaries = []
  const eventNames = ['tile', 'error', 'cpu-stage', 'frame-window', 'evil-custom-event', '__proto__']
  for (let i = 0; i < 320; i++) {
    const docCanary = `CANARY_DOC_${i}_a8f5f167`
    const pathCanary = `/Users/secret_project_${i}/private_client_deck.sketch`
    const stackCanary = `Error: Failed reading node fig-${i}:99 at ${pathCanary}:42:13`
    canaries.push(docCanary, pathCanary, stackCanary)

    const noisyPayload = {
      event: rng.pick(eventNames),
      documentId: docCanary,
      nodeId: `node-${docCanary}`,
      filePath: pathCanary,
      message: stackCanary,
      stack: stackCanary,
      url: `file://${pathCanary}`,
      rawPayload: { text: docCanary },
      // Mix valid scalar telemetry fields with poisoned string/NaN/out-of-bound values
      drawCalls: rng.int(0, 1) ? rng.int(0, 500) : docCanary,
      compileMs: rng.int(0, 1) ? rng.int(0, 200) : -999,
      cpuStageCode: rng.pick([1, 10, 38, 39, 999, docCanary]),
      tileCacheDecision: rng.pick([0, 2, 3, 5, 99]),
      failureCode: rng.int(-5, 300),
      width: rng.int(1, 4096),
      height: rng.int(1, 4096),
    }

    const cleanFields = sanitizeFields(noisyPayload)
    const cleanRecord = sanitizeRecord(noisyPayload)
    const cleanCategories = renderRequestCategories({
      document: docCanary,
      options: { pageId: docCanary, preview: true, width: 100, height: 100 },
    })
    enabledDiag.record(noisyPayload.event, noisyPayload)

    const errObj = Object.assign(new Error(stackCanary), {
      code: rng.pick(['WORKSPACE_NOT_FOUND', 'BACKEND_TIMEOUT', docCanary]),
      path: pathCanary,
      documentId: docCanary,
    })
    store.record({
      component: rng.pick(['render', 'workspace', docCanary]),
      code: classifyDiagnostic(errObj),
      severity: rng.pick(['error', 'warning', docCanary]),
      message: stackCanary,
      path: pathCanary,
      documentId: docCanary,
    })

    const serializedCheck = JSON.stringify({ cleanFields, cleanRecord, cleanCategories })
    assert.equal(serializedCheck.includes('CANARY_'), false)
    assert.equal(serializedCheck.includes('private_client_deck'), false)
  }

  // Batch oversize (> 64) fails closed to empty array
  const oversizedBatch = Array.from({ length: 65 }, () => ({ event: 'tile', drawCalls: 1 }))
  assert.deepEqual(sanitizeBatch(oversizedBatch), [])

  // Verify bounded memory & zero canary leakage across ALL emitted diagnostic lines & exported store JSON!
  await store.flush()
  const exported = store.exportJSON()
  const parsed = parseDiagnostics(JSON.stringify({ schema: 1, dropped: store.snapshot().dropped, records: store.snapshot().records }))
  assert.equal(store.snapshot().records.length, DIAGNOSTIC_LIMIT)
  assert.equal(store.snapshot().dropped, 320 - DIAGNOSTIC_LIMIT)
  assert.ok(Buffer.byteLength(exported, 'utf8') <= DIAGNOSTIC_BYTES)
  assert.equal(parsed.records.length, DIAGNOSTIC_LIMIT)

  const combinedOutput = emittedLines.join('\n') + '\n' + exported
  for (const canary of canaries) {
    assert.equal(combinedOutput.includes(canary), false, `Diagnostic output leaked canary: ${canary}`)
  }
  assert.equal(combinedOutput.includes('CANARY_'), false)
  assert.equal(combinedOutput.includes('private_client_deck'), false)

  // Host-owned GPU budget clamping & fail-closed parsing invariants
  assert.equal(parseGpuWorkingBudgetMiB(undefined), undefined)
  assert.equal(parseGpuWorkingBudgetMiB('auto'), undefined)
  for (const bad of ['-128', '0', '64', '128', '999999', 'NaN', '512MiB;rm -rf', {}, null]) {
    assert.throws(() => parseGpuWorkingBudgetMiB(bad), TypeError)
  }
  for (let mib = 256; mib <= 4096; mib += 256) {
    assert.equal(parseGpuWorkingBudgetMiB(String(mib)), mib)
    const selected = selectGpuWorkingBudgetMiB(String(mib), {
      platform: 'darwin',
      arch: 'arm64',
      total: 16 * 1024 * 1024 * 1024,
      available: 8 * 1024 * 1024 * 1024,
      constrained: 0,
    })
    assert.ok(selected >= 256 && selected <= 4096)
  }
})
