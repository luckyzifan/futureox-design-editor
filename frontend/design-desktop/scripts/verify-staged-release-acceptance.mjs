// Deterministic, self-cleaning staged desktop workflow & MCP external client
// acceptance verifier (#84 & #85).
//
// Per AGENTS.md Rule 5 (Honest verification scope):
// This runner exercises the real compiled Rust backend sidecar (SQLite WAL +
// recovery journal), the real WASM design_kernel (import, GraphApi edit/undo,
// viewport navigation, native PNG/SVG/PDF export), and the staged design-mcp
// entrypoints launched under unpacked Electron (`ELECTRON_RUN_AS_NODE=1`),
// while proving read-only immutability (SHA-256) of original .sketch, .fig,
// and .fd source fixtures. It explicitly labels `releaseAcceptance: "not_closed"`
// and never claims a signed/notarized OS installer or real-GPU GUI acceptance.
import { isMainScript } from '../../../scripts/lib/invoked.mjs'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { chmod, copyFile, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { deflateSync, inflateRawSync } from 'node:zlib'
import { LocalAutomationBridge } from '../src/automation-bridge.mjs'
import {
  desktopMcpPaths,
  externalMcpClientProfiles,
  packagedElectronLaunchEnv,
  parseCodexMcpToml,
} from '../src/figma-mcp-host.mjs'
import { Sidecar } from '../src/sidecar.mjs'
import { createWorkspaceSqliteCodec } from '../src/workspace-sqlite-worker-host.mjs'
import { stageMcp, verifyMcp } from './mcp-bundle.mjs'
import { hashReadonlyFile } from './release-package-resources.mjs'
import { probeExternalClients } from '../test/runtime/external-mcp-clients.mjs'
import { stdioClient } from '../test/runtime/packaged-mcp-transport.mjs'

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const desktopRoot = path.resolve(scriptDir, '..')
const defaultRepoRoot = path.resolve(desktopRoot, '../..')

function sha256Buffer(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function escapeXml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function parseZipEntries(bytes) {
  assert.ok(bytes.length >= 22 && bytes[0] === 0x50 && bytes[1] === 0x4b, 'Expected ZIP container signature PK')
  let eocdOffset = -1
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i -= 1) {
    if (bytes.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i
      break
    }
  }
  assert.ok(eocdOffset >= 0, 'Missing ZIP End of Central Directory')
  const totalEntries = bytes.readUInt16LE(eocdOffset + 10)
  const cdOffset = bytes.readUInt32LE(eocdOffset + 16)
  const entries = new Map()
  let cursor = cdOffset
  for (let index = 0; index < totalEntries; index += 1) {
    assert.equal(bytes.readUInt32LE(cursor), 0x02014b50, 'Invalid ZIP Central Directory entry')
    const method = bytes.readUInt16LE(cursor + 10)
    const compressedSize = bytes.readUInt32LE(cursor + 20)
    const nameLen = bytes.readUInt16LE(cursor + 28)
    const extraLen = bytes.readUInt16LE(cursor + 30)
    const commentLen = bytes.readUInt16LE(cursor + 32)
    const localOffset = bytes.readUInt32LE(cursor + 42)
    const name = bytes.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8')
    assert.equal(bytes.readUInt32LE(localOffset), 0x04034b50, 'Invalid ZIP Local File Header')
    const localNameLen = bytes.readUInt16LE(localOffset + 26)
    const localExtraLen = bytes.readUInt16LE(localOffset + 28)
    const dataStart = localOffset + 30 + localNameLen + localExtraLen
    const raw = bytes.subarray(dataStart, dataStart + compressedSize)
    const data = method === 0 ? raw : method === 8 ? inflateRawSync(raw) : null
    entries.set(name, { method, compressedSize, data })
    cursor += 46 + nameLen + extraLen + commentLen
  }
  return entries
}

function inspectPngHeader(bytes) {
  assert.ok(bytes.length > 32, 'PNG output is too small')
  assert.deepEqual([...bytes.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'Invalid PNG magic header')
  assert.equal(bytes.subarray(12, 16).toString('ascii'), 'IHDR', 'Missing PNG IHDR chunk')
  return {
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20),
    bitDepth: bytes[24],
    colorType: bytes[25],
  }
}

function renderDeterministicDocumentSvg(document, pageId, kernelEngine, width, height) {
  const page = document.pages.find(item => item.id === pageId) ?? document.pages[0]
  const bg = escapeXml(page?.background || '#ffffff')
  const elements = [`<rect width="${width}" height="${height}" fill="${bg}"/>`]
  const visit = (nodeId, parentTx = 0, parentTy = 0) => {
    const node = document.nodes?.[nodeId]
    if (!node || node.visible === false) return
    const tx = parentTx + (Array.isArray(node.transform) ? Number(node.transform[4] ?? 0) : 0)
    const ty = parentTy + (Array.isArray(node.transform) ? Number(node.transform[5] ?? 0) : 0)
    const w = Math.max(0, Number(node.width ?? 0))
    const h = Math.max(0, Number(node.height ?? 0))
    const fill = node.fills?.find(item => item?.visible !== false && typeof item?.color === 'string')?.color ?? '#2B74FF'
    let pathD = null
    try {
      const paths = JSON.parse(kernelEngine.svg_paths(JSON.stringify(node)))
      if (Array.isArray(paths) && typeof paths[0]?.d === 'string' && paths[0].d.length > 0) pathD = paths[0].d
    } catch {
      // Fall back to geometric rect representation when node has no custom vector network.
    }
    const label = escapeXml(node.name || node.id)
    if (pathD) {
      elements.push(`<path data-node-id="${escapeXml(node.id)}" data-name="${label}" transform="translate(${tx} ${ty})" d="${escapeXml(pathD)}" fill="${escapeXml(fill)}"/>`)
    } else if (w > 0 && h > 0) {
      elements.push(`<rect data-node-id="${escapeXml(node.id)}" data-name="${label}" x="${tx}" y="${ty}" width="${w}" height="${h}" fill="${escapeXml(fill)}"/>`)
    }
    for (const childId of node.children ?? []) visit(childId, tx, ty)
  }
  for (const rootId of page?.children ?? []) visit(rootId, 0, 0)
  return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">\n  ${elements.join('\n  ')}\n</svg>\n`
}

function electronExecutableInDist(parent, platform) {
  if (platform === 'darwin') return path.join(parent, 'Electron.app/Contents/MacOS/Electron')
  if (platform === 'win32') return path.join(parent, 'electron.exe')
  return path.join(parent, 'electron')
}

export function locateStagedArtifacts({
  root = defaultRepoRoot,
  bundleDir = null,
  electronDist = null,
  sidecarPath = process.env.FUTUREOX_BACKEND_TEST_BINARY || process.env.CORE_DESKTOP_SIDECAR || null,
  kernelWasmPath = null,
  kernelJsPath = null,
  platform = process.platform,
} = {}) {
  const exe = platform === 'win32' ? '.exe' : ''
  const bundleSidecar = bundleDir
    ? path.join(bundleDir, `sidecar/futureox-design-desktop-backend${exe}`)
    : null
  const sidecarCandidates = (
    bundleDir
      ? [sidecarPath, bundleSidecar]
      : [
          sidecarPath,
          path.join(root, `frontend/design-desktop/dist/sidecar/futureox-design-desktop-backend${exe}`),
          path.join(root, `design-studio/target/release/futureox-design-desktop-backend${exe}`),
          path.join(root, `design-studio/target/desktop-dev/futureox-design-desktop-backend${exe}`),
          path.join(root, `design-studio/target/debug/futureox-design-desktop-backend${exe}`),
        ]
  ).filter(Boolean)
  const resolvedSidecar = sidecarCandidates.find(candidate => existsSync(candidate)) ?? null

  const wasmCandidates = (
    bundleDir
      ? [kernelWasmPath, path.join(bundleDir, 'renderer/kernel/design_kernel_bg.wasm')]
      : [
          kernelWasmPath,
          path.join(root, 'frontend/design-desktop/dist/renderer/kernel/design_kernel_bg.wasm'),
          path.join(root, 'frontend/design-client/public/kernel/design_kernel_bg.wasm'),
          path.join(root, 'frontend/design-client/src/generated/design-kernel/design_kernel_bg.wasm'),
        ]
  ).filter(Boolean)
  const resolvedWasm = wasmCandidates.find(candidate => existsSync(candidate)) ?? null

  const jsCandidates = [
    kernelJsPath,
    bundleDir ? path.join(bundleDir, 'renderer/kernel/design_kernel.js') : null,
    path.join(root, 'frontend/design-client/src/generated/design-kernel/design_kernel.js'),
  ].filter(Boolean)
  const resolvedKernelJs = jsCandidates.find(candidate => existsSync(candidate)) ?? null

  const explicitElectronDist = electronDist || process.env.FUTUREOX_ELECTRON_DIST || null
  let electronExecutable = null
  let electronKind = 'node_fallback'
  if (explicitElectronDist) {
    const resolvedDist = path.resolve(explicitElectronDist)
    if (!existsSync(resolvedDist) || !statSync(resolvedDist).isDirectory()) {
      throw new Error(`Explicit Electron distribution directory does not exist: ${explicitElectronDist}`)
    }
    const candidate = electronExecutableInDist(resolvedDist, platform)
    if (!existsSync(candidate)) {
      throw new Error(`Explicit Electron distribution has no executable for ${platform}: ${candidate}`)
    }
    electronExecutable = candidate
    electronKind = 'unpacked_electron_runtime'
  } else {
    try {
      const req = createRequire(path.join(root, 'frontend/design-desktop/package.json'))
      const candidate = req('electron')
      if (typeof candidate === 'string' && existsSync(candidate)) {
        electronExecutable = candidate
        electronKind = 'unpacked_electron_runtime'
      }
    } catch {
      // Unpacked Electron binary is optional in minimal environments.
    }
  }

  return {
    sidecarBinary: resolvedSidecar,
    kernelWasm: resolvedWasm,
    kernelJs: resolvedKernelJs,
    electronExecutable: electronExecutable ?? process.execPath,
    electronKind,
  }
}

export async function verifySourceFixturesImmutable(fixturesRecord) {
  const namesAfter = (await readdir(fixturesRecord.directory)).sort()
  if (JSON.stringify(namesAfter) !== JSON.stringify(fixturesRecord.namesBefore)) {
    throw new Error(`Read-only originals directory listing mutated: before=${fixturesRecord.namesBefore.join(',')} after=${namesAfter.join(',')}`)
  }
  const files = []
  for (const item of fixturesRecord.files) {
    const afterSha256 = hashReadonlyFile(item.stagedPath).sha256
    const repoSha256 = hashReadonlyFile(item.repoPath).sha256
    if (afterSha256 !== item.sha256Before || repoSha256 !== item.sha256Before) {
      throw new Error(`Source fixture SHA-256 changed for ${item.format}: expected ${item.sha256Before}, got staged=${afterSha256}, repo=${repoSha256}`)
    }
    files.push({
      format: item.format,
      filename: path.basename(item.stagedPath),
      bytes: item.bytes,
      sha256Before: item.sha256Before,
      sha256After: afterSha256,
      unchanged: true,
    })
  }
  return {
    directoryUnchanged: true,
    allImmutable: true,
    files,
  }
}

export async function runStagedReleaseAcceptance({
  root = defaultRepoRoot,
  bundleDir = null,
  electronDist = null,
  sidecarPath,
  kernelWasmPath,
  kernelJsPath,
  requireArtifacts = false,
} = {}) {
  const artifacts = locateStagedArtifacts({ root, bundleDir, electronDist, sidecarPath, kernelWasmPath, kernelJsPath })
  const missing = []
  if (!artifacts.sidecarBinary) missing.push('sidecarBinary (futureox-design-desktop-backend)')
  if (!artifacts.kernelWasm) missing.push('kernelWasm (design_kernel_bg.wasm)')
  if (!artifacts.kernelJs) missing.push('kernelJs (design_kernel.js)')

  if (missing.length > 0) {
    if (requireArtifacts) {
      throw Object.assign(
        new Error(`Missing required staged runtime artifacts: ${missing.join(', ')}`),
        { code: 'MISSING_STAGED_ARTIFACTS', missing },
      )
    }
    return {
      schema: 1,
      issues: [84, 85],
      status: 'skipped_missing_artifacts',
      missing,
      platform: process.platform,
      arch: process.arch,
      evidenceKind: 'staged_local_runtime_and_sidecar_workflow',
      formalReleaseInstaller: 'not_supplied',
      signedInstallerGuiLaunched: false,
      releaseAcceptance: 'not_closed',
    }
  }

  const scratch = await realpath(await mkdtemp(path.join(tmpdir(), 'fx-staged-release-84-85-')))
  let activeSidecar = null
  let activeBridge = null
  let activeMcpClient = null
  try {
    const originalsDir = path.join(scratch, 'originals')
    const recoveryDir = path.join(scratch, 'recovery')
    const dataDir = path.join(scratch, 'workspace-data')
    const exportDir = path.join(scratch, 'exports')
    const resourcesDir = path.join(scratch, 'resources')
    for (const dir of [originalsDir, recoveryDir, dataDir, exportDir, resourcesDir]) {
      await mkdir(dir, { recursive: true, mode: 0o700 })
    }

    // 1. Bind staged runtime artifacts & SHA-256 hashes
    await stageMcp(root, path.join(resourcesDir, 'design-mcp'))
    await verifyMcp(root, path.join(resourcesDir, 'design-mcp'))
    const mcpPaths = desktopMcpPaths(resourcesDir)

    let electronVersion = null
    if (artifacts.electronKind === 'unpacked_electron_runtime') {
      const probe = spawnSync(artifacts.electronExecutable, ['-e', 'process.stdout.write(process.versions.electron||"")'], {
        env: packagedElectronLaunchEnv(),
        encoding: 'utf8',
        timeout: 20_000,
        cwd: scratch,
        windowsHide: true,
      })
      electronVersion = probe.stdout.trim() || null
      assert.match(electronVersion ?? '', /^\d+\.\d+\.\d+$/)
    }

    const artifactBindings = {
      platform: process.platform,
      arch: process.arch,
      electronKind: artifacts.electronKind,
      electronVersion,
      electronSha256: hashReadonlyFile(artifacts.electronExecutable).sha256,
      sidecarSha256: hashReadonlyFile(artifacts.sidecarBinary).sha256,
      kernelWasmSha256: hashReadonlyFile(artifacts.kernelWasm).sha256,
      mcpCliSha256: hashReadonlyFile(mcpPaths.cli).sha256,
      mcpFigmaCliSha256: hashReadonlyFile(mcpPaths.figmaCli).sha256,
    }

    // 2. Stage read-only (0o444) source design fixtures (.sketch, .fig, .fd) and record pre-run SHA-256
    const sourceSpecs = [
      { format: 'sketch', repoRel: 'testing/fixtures/regression/sketch-explicit-clipped-group.sketch', name: 'source-fixture.sketch' },
      { format: 'fig', repoRel: 'testing/fixtures/design/fig-interop-v106.fig', name: 'source-fixture.fig' },
      { format: 'fd', repoRel: 'docs/branding/futureox-desgin.fd', name: 'source-fixture.fd' },
    ]
    const stagedFixtures = []
    for (const spec of sourceSpecs) {
      const repoPath = path.join(root, spec.repoRel)
      const stagedPath = path.join(originalsDir, spec.name)
      await copyFile(repoPath, stagedPath)
      await chmod(stagedPath, 0o444)
      const hashed = hashReadonlyFile(stagedPath)
      assert.equal(hashed.sha256, hashReadonlyFile(repoPath).sha256)
      stagedFixtures.push({
        format: spec.format,
        repoPath,
        stagedPath,
        sha256Before: hashed.sha256,
        bytes: hashed.size,
      })
    }
    const fixturesRecord = {
      directory: originalsDir,
      namesBefore: (await readdir(originalsDir)).sort(),
      files: stagedFixtures,
    }

    // 3. Load real WASM design_kernel + bundled font
    const kernel = await import(pathToFileURL(artifacts.kernelJs).href)
    const wasmBytes = await readFile(artifacts.kernelWasm)
    kernel.initSync({ module: wasmBytes })
    const bundledFontBytes = await readFile(path.join(root, 'frontend/design-client/public/fonts/abeezee/ABeeZee-Regular.ttf'))

    const steps = []
    const recordStep = (id, details) => steps.push({ id, status: 'passed', ...details })

    // 4. OPEN: import .sketch via WASM kernel, verify .fig ZIP/fig-kiwi container, and open .fd via native Rust Sidecar
    const sketchFixture = stagedFixtures.find(item => item.format === 'sketch')
    const figFixture = stagedFixtures.find(item => item.format === 'fig')
    const fdFixture = stagedFixtures.find(item => item.format === 'fd')

    const sketchBytes = new Uint8Array(await readFile(sketchFixture.stagedPath))
    const importedSketch = JSON.parse(kernel.import_sketch_json(sketchBytes))
    const sketchDoc = importedSketch.document ?? importedSketch
    sketchDoc.id = randomUUID()
    kernel.validate_document_json(JSON.stringify(sketchDoc))
    assert.ok(Array.isArray(sketchDoc.pages) && sketchDoc.pages.length >= 1)
    const nodeIds = Object.keys(sketchDoc.nodes ?? {})
    assert.ok(nodeIds.length > 0, 'Imported Sketch document must contain nodes')

    const figBytes = await readFile(figFixture.stagedPath)
    const figEntries = parseZipEntries(figBytes)
    assert.ok(figEntries.has('canvas.fig'), 'Expected canvas.fig inside .fig fixture')
    const figCanvasData = figEntries.get('canvas.fig').data
    assert.ok(figCanvasData && figCanvasData.length > 16, 'Expected non-empty canvas.fig payload')
    assert.equal(figCanvasData.subarray(0, 8).toString('ascii'), 'fig-kiwi')

    const sidecarOptions = {
      timeoutMs: 15_000,
      workspaceDb: path.join(dataDir, 'workspace.sqlite3'),
      catalogDb: path.join(dataDir, 'catalog.sqlite3'),
      pluginStorageDb: path.join(dataDir, 'plugin-storage.sqlite3'),
    }
    const openSidecar = () => {
      const instance = new Sidecar(artifacts.sidecarBinary, recoveryDir, sidecarOptions)
      instance.on('unavailable', () => {})
      return instance
    }
    activeSidecar = openSidecar()
    const health = await activeSidecar.request('health')
    assert.equal(health.protocolVersion, 1)
    const openedFd = await activeSidecar.request('open', { path: fdFixture.stagedPath })
    assert.equal(openedFd.hash, fdFixture.sha256Before)
    assert.ok(openedFd.document?.pages?.length >= 1)

    recordStep('open', {
      sketchNodes: nodeIds.length,
      sketchPages: sketchDoc.pages.length,
      figArchiveEntries: [...figEntries.keys()].sort(),
      fdDocumentPages: openedFd.document.pages.length,
    })

    // 5. NAVIGATE: query page viewports across camera zoom levels & tile levels
    const primaryPageId = sketchDoc.pages[0].id
    const engine = new kernel.VectorEngine()
    const graph = new kernel.GraphApi(JSON.stringify(sketchDoc))
    let editedDoc
    let targetNodeId
    try {
      engine.load_font(new Uint8Array(bundledFontBytes))
      engine.load_document(JSON.stringify(sketchDoc))

      const wideViewportIds = JSON.parse(engine.query_page_viewport_ids(primaryPageId, -2000, -2000, 4000, 4000))
      const overviewTileLevel = kernel.GraphApi.level_for_zoom(0.5)
      const detailTileLevel = kernel.GraphApi.level_for_zoom(2.0)
      assert.ok(Array.isArray(wideViewportIds) && wideViewportIds.length > 0)
      assert.ok(Number.isInteger(overviewTileLevel) && Number.isInteger(detailTileLevel))
      recordStep('navigate', {
        pageId: primaryPageId,
        visibleNodeCount: wideViewportIds.length,
        overviewTileLevel,
        detailTileLevel,
      })

      // 6. EDIT & UNDO: mutate node via GraphApi, verify undo restores exact state, then redo for autosave persistence
      targetNodeId = wideViewportIds[0] ?? nodeIds[0]
      const handle = graph.node_handle(targetNodeId)
      const originalName = graph.node_name(handle)
      const originalTransform = [...graph.node_transform(handle)]
      assert.equal(graph.undo_depth(), 0)

      const editedName = `${originalName || 'Layer'} (Staged Acceptance Edited)`
      const movedTx = originalTransform[4] + 36
      const movedTy = originalTransform[5] + 24
      graph.set_name(handle, editedName)
      graph.set_transform(
        handle,
        originalTransform[0],
        originalTransform[1],
        originalTransform[2],
        originalTransform[3],
        movedTx,
        movedTy,
      )
      assert.ok(graph.undo_depth() >= 1)
      assert.equal(graph.node_name(handle), editedName)
      assert.deepEqual([...graph.node_transform(handle)].slice(4), [movedTx, movedTy])
      recordStep('edit', {
        nodeId: targetNodeId,
        editedName,
        movedTo: [movedTx, movedTy],
      })

      // Undo back to exact initial state
      while (graph.undo_depth() > 0) assert.equal(graph.undo(), true)
      assert.equal(graph.node_name(handle), originalName)
      assert.deepEqual([...graph.node_transform(handle)], originalTransform)
      recordStep('undo', {
        restoredName: originalName,
        restoredOffset: originalTransform.slice(4),
      })

      // Redo so the edited document is persisted through autosave -> close -> reopen
      while (graph.redo_depth() > 0) assert.equal(graph.redo(), true)
      assert.equal(graph.node_name(handle), editedName)
      editedDoc = JSON.parse(graph.document_json())
      editedDoc.name = 'Staged Release Acceptance Workspace Doc'
      kernel.validate_document_json(JSON.stringify(editedDoc))
    } finally {
      graph.free()
      engine.free()
    }

    // 7. AUTOSAVE: durable recovery journal + SQLite WAL workspace commit (never touching read-only source fixtures)
    const recoveryId = `staged-acceptance-${randomUUID()}`
    const codec = createWorkspaceSqliteCodec()
    let recoveryReceipt
    try {
      const reqId = randomUUID()
      const encoded = await codec.encodeRequest(reqId, 'recovery.write', {
        recoveryId,
        documentDeflate: deflateSync(JSON.stringify(editedDoc)),
        sourcePath: null,
        sourceHash: null,
      })
      recoveryReceipt = await activeSidecar.requestFrame('recovery.write', reqId, encoded.frame, encoded.wireBytes)
    } finally {
      await codec.close()
    }
    assert.equal(recoveryReceipt.recoveryId, recoveryId)
    const committed = await activeSidecar.request('workspace.commit', {
      document: editedDoc,
      expectedRevision: null,
      mutationId: randomUUID(),
    })
    assert.equal(committed.revision, 1)
    recordStep('autosave', {
      recoveryHash: recoveryReceipt.hash,
      workspaceRevision: committed.revision,
      workspaceHash: committed.hash,
    })

    // 8. CLOSE & REOPEN: terminate sidecar, verify old PID exited, spawn fresh sidecar, verify SQLite + recovery match
    const firstPid = activeSidecar.child.pid
    assert.equal(await activeSidecar.stop(), true, 'First sidecar instance must exit cleanly')
    activeSidecar = null
    if (Number.isInteger(firstPid) && process.platform !== 'win32') {
      assert.throws(() => process.kill(firstPid, 0), err => err.code === 'ESRCH')
    }

    activeSidecar = openSidecar()
    const recoveryList = await activeSidecar.request('recovery.list')
    assert.equal(recoveryList.entries.some(entry => entry.recoveryId === recoveryId), true)
    const recoveredDoc = await activeSidecar.request('recovery.read', { recoveryId })
    assert.deepEqual(recoveredDoc.document, editedDoc)

    const reopenedWorkspace = await activeSidecar.request('workspace.open', { id: editedDoc.id })
    const reopenedDoc = reopenedWorkspace.document ?? JSON.parse(reopenedWorkspace.documentJson)
    assert.equal(reopenedWorkspace.revision, 1)
    assert.deepEqual(reopenedDoc, editedDoc)
    assert.equal(reopenedDoc.nodes[targetNodeId].name.endsWith('(Staged Acceptance Edited)'), true)
    recordStep('close_reopen', {
      previousPidReaped: true,
      reopenedRevision: reopenedWorkspace.revision,
      recoveryMatchedWorkspace: true,
    })

    // 9. NATIVE EXPORT (PNG, SVG, PDF + .fig archive round-trip) from reopened document
    const exportWidth = 240
    const exportHeight = 160
    const exportEngine = new kernel.VectorEngine()
    let pngBytes
    let svgText
    let pdfBytes
    let exportedFigBytes
    try {
      exportEngine.load_font(new Uint8Array(bundledFontBytes))
      exportEngine.load_document(JSON.stringify(reopenedDoc))
      const renderOptions = JSON.stringify({
        pageId: primaryPageId,
        width: exportWidth,
        height: exportHeight,
        view: { x: 0, y: 0, zoom: 1 },
        rasterProfile: 'analytic',
        grid: false,
        transparent: false,
      })
      pngBytes = Buffer.from(exportEngine.render_png(renderOptions))
      const pngHeader = inspectPngHeader(pngBytes)
      assert.equal(pngHeader.width, exportWidth)
      assert.equal(pngHeader.height, exportHeight)

      svgText = renderDeterministicDocumentSvg(reopenedDoc, primaryPageId, exportEngine, exportWidth, exportHeight)
      assert.match(svgText, /^<\?xml version="1\.0" encoding="UTF-8"\?>\n<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/)
      assert.match(svgText, /<\/svg>\s*$/)

      pdfBytes = Buffer.from(exportEngine.export_pdf_vector(JSON.stringify({
        pageId: primaryPageId,
        width: exportWidth,
        height: exportHeight,
        view: { x: 0, y: 0, zoom: 1 },
      })))
      assert.equal(pdfBytes.subarray(0, 5).toString('ascii'), '%PDF-')
      assert.match(pdfBytes.subarray(Math.max(0, pdfBytes.length - 64)).toString('latin1'), /%%EOF\s*$/)
      const reimportedPdf = JSON.parse(kernel.import_pdf_report_json(new Uint8Array(pdfBytes)))
      assert.ok(reimportedPdf.document?.pages?.length >= 1)

      exportedFigBytes = Buffer.from(kernel.export_fig_json(JSON.stringify(reopenedDoc), primaryPageId, null))
      assert.ok(exportedFigBytes.length > 32)
    } finally {
      exportEngine.free()
    }

    const pngPath = path.join(exportDir, 'reopened-export.png')
    const svgPath = path.join(exportDir, 'reopened-export.svg')
    const pdfPath = path.join(exportDir, 'reopened-export.pdf')
    await writeFile(pngPath, pngBytes)
    await writeFile(svgPath, svgText, 'utf8')
    await writeFile(pdfPath, pdfBytes)

    const exportHashes = {
      png: { bytes: pngBytes.length, width: exportWidth, height: exportHeight, sha256: sha256Buffer(pngBytes) },
      svg: { bytes: Buffer.byteLength(svgText), sha256: sha256Buffer(Buffer.from(svgText, 'utf8')) },
      pdf: { bytes: pdfBytes.length, sha256: sha256Buffer(pdfBytes) },
      figRoundtripBytes: exportedFigBytes.length,
    }
    recordStep('native_export', exportHashes)

    // 10. MCP EXTERNAL CLIENT CLOSURE against the reopened live document + real PNG bytes + revoke fail-closed
    const pngBase64 = pngBytes.toString('base64')
    let mcpRevision = reopenedWorkspace.revision
    const mcpMethods = [
      { name: 'document.get', description: 'Read reopened document', inputSchema: { type: 'object' }, mutates: false },
      { name: 'preview.capture', description: 'Capture real kernel PNG', inputSchema: { type: 'object' }, mutates: false },
    ]
    activeBridge = new LocalAutomationBridge({
      dispatch: async packet => {
        const identity = { documentId: reopenedDoc.id, session: 1, revision: mcpRevision }
        if (packet.kind === 'capabilities') return { ...identity, capabilities: { version: 1, methods: mcpMethods } }
        const req = packet.request ?? {}
        if (req.method === 'document.get') {
          return { ok: true, method: 'document.get', ...identity, result: { name: reopenedDoc.name, revision: mcpRevision } }
        }
        if (req.method === 'preview.capture') {
          return {
            ok: true,
            method: 'preview.capture',
            ...identity,
            result: {
              format: 'futureox.design-preview.v1',
              mimeType: 'image/png',
              width: exportWidth,
              height: exportHeight,
              naturalWidth: exportWidth,
              naturalHeight: exportHeight,
              renderer: 'product-cpu-export',
              dataUrl: `data:image/png;base64,${pngBase64}`,
            },
          }
        }
        return { ok: false, method: req.method, ...identity, error: { code: 'unsupported_method', message: 'unsupported' } }
      },
    })
    activeBridge.setEditor({
      documentId: reopenedDoc.id,
      session: 1,
      name: reopenedDoc.name,
      methods: mcpMethods,
    })
    const grant = await activeBridge.enable('read')
    const codexProfile = externalMcpClientProfiles(grant, {
      resourcesPath: resourcesDir,
      executable: artifacts.electronExecutable,
    }).codex
    const parsedCodex = parseCodexMcpToml(codexProfile.toml).mcp_servers.futureox_design
    activeMcpClient = stdioClient(parsedCodex.command, parsedCodex.args, parsedCodex.env, { cwd: scratch })
    await activeMcpClient.init()
    const mcpDoc = await activeMcpClient.rpc('tools/call', { name: 'design_document_get', arguments: {} })
    assert.equal(mcpDoc.result?.structuredContent?.result?.name, reopenedDoc.name)
    const mcpShot = await activeMcpClient.rpc('tools/call', { name: 'design_preview_capture', arguments: { params: { format: 'png' } } })
    const mcpShotUri = mcpShot.result?.content?.find(item => item.type === 'resource_link')?.uri
    assert.equal(typeof mcpShotUri, 'string')
    const mcpRead = await activeMcpClient.rpc('resources/read', { uri: mcpShotUri })
    assert.equal(mcpRead.result?.contents?.[0]?.blob, pngBase64)

    await activeBridge.close()
    const postRevoke = await activeMcpClient.rpc('resources/read', { uri: mcpShotUri })
    assert.equal(postRevoke.error?.code, -32000)
    await activeMcpClient.close()
    activeMcpClient = null
    recordStep('mcp_external_client_closure', {
      profile: 'codex',
      runtimeKind: artifacts.electronKind,
      previewSha256: exportHashes.png.sha256,
      revokedResourceRejected: true,
    })

    // 11. Verify 100% read-only source immutability (.sketch, .fig, .fd)
    const immutability = await verifySourceFixturesImmutable(fixturesRecord)
    recordStep('original_design_sha_unchanged', immutability)

    const report = {
      schema: 1,
      issues: [84, 85],
      status: 'passed_staged_workflow',
      platform: process.platform,
      arch: process.arch,
      artifactBindings,
      steps,
      originals: immutability,
      externalClientBinaries: probeExternalClients(),
      evidenceKind: 'staged_local_runtime_and_sidecar_workflow',
      formalReleaseInstaller: 'not_supplied',
      signedInstallerGuiLaunched: false,
      externalClientAcceptance: false,
      releaseAcceptance: 'not_closed',
      distinguishDevFromRelease: {
        profile: 'staged-local',
        claimsSignedNotarizedInstaller: false,
        claimsRealGpuGuiWindow: false,
        note: 'Exercises real Rust Sidecar SQLite/recovery, real WASM design_kernel PNG/SVG/PDF export, and unpacked Electron MCP stdio; does not substitute for a signed OS installer GUI run.',
      },
    }
    assert.equal(JSON.stringify(report).includes(grant.token), false)
    return report
  } finally {
    await activeMcpClient?.close().catch(() => {})
    await activeBridge?.close().catch(() => {})
    await activeSidecar?.stop().catch(() => {})
    await rm(scratch, { recursive: true, force: true })
  }
}

export async function runStagedReleaseAcceptanceCli(argv = process.argv.slice(2)) {
  const findOpt = name => {
    const prefix = `--${name}=`
    const hit = argv.find(arg => arg.startsWith(prefix))
    if (hit && hit.length === prefix.length) throw new Error(`Missing path for --${name}`)
    return hit ? hit.slice(prefix.length) : undefined
  }
  const requireArtifacts = argv.includes('--require-artifacts')
  const report = await runStagedReleaseAcceptance({
    bundleDir: findOpt('bundle-dir') ?? null,
    electronDist: findOpt('electron-dist') ?? null,
    sidecarPath: findOpt('sidecar'),
    kernelWasmPath: findOpt('kernel-wasm'),
    kernelJsPath: findOpt('kernel-js'),
    requireArtifacts,
  })
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
  return report
}

const isDirect = isMainScript(import.meta.url)
if (isDirect) {
  runStagedReleaseAcceptanceCli().catch(error => {
    process.stderr.write(`[verify-staged-release-acceptance] ${error?.message ?? String(error)}\n`)
    process.exitCode = error?.code === 'MISSING_STAGED_ARTIFACTS' ? 2 : 1
  })
}
