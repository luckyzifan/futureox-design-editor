import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { Script } from 'node:vm'
import { crc32 } from 'node:zlib'
import {
  SKETCH_MANIFEST_INDEX_ENTRIES,
  SKETCH_MANIFEST_SCAN_BYTES,
  buildSketchManifestAdmission,
  parseSketchManifestValue,
  validateSketchCommandIndex,
  validateSketchManifestSubset,
} from '../src/sketch-manifest-admission.mjs'
import { createPluginCatalog, parseSketchPluginCatalog } from '../src/plugin-catalog.mjs'
import { bundlePluginSource } from '../src/plugin-source.mjs'
import { DocumentFrameAssembler, documentFrames } from '../src/document-transport.mjs'
import {
  validateAssetDirectoryEntries,
  validateProductExport,
} from '../src/product-export.mjs'
import {
  createExternalMcpHost,
  inferToolDanger,
  resolveSpawnSpec,
} from '../src/external-mcp-host.mjs'
import { serializeDocumentJson } from '../src/document-compact-json.mjs'
import { LargeDocumentHost } from '../src/large-document.mjs'
import { SketchSessionHost } from '../src/sketch-session.mjs'
import { WorkspaceRoots } from '../src/workspace-roots.mjs'
import { PNG, makeZip, productEntries, productZip } from './product-export-fixtures.mjs'

function buildStoredZip(entries) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const [name, raw] of Object.entries(entries)) {
    const nameBytes = Buffer.from(name, 'utf8')
    const data = Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw), 'utf8')
    const checksum = crc32(data)
    const local = Buffer.alloc(30 + nameBytes.length)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt32LE(checksum >>> 0, 14)
    local.writeUInt32LE(data.length >>> 0, 18)
    local.writeUInt32LE(data.length >>> 0, 22)
    local.writeUInt16LE(nameBytes.length, 26)
    nameBytes.copy(local, 30)
    locals.push(local, data)
    const central = Buffer.alloc(46 + nameBytes.length)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt32LE(checksum >>> 0, 16)
    central.writeUInt32LE(data.length >>> 0, 20)
    central.writeUInt32LE(data.length >>> 0, 24)
    central.writeUInt16LE(nameBytes.length, 28)
    central.writeUInt32LE(offset >>> 0, 42)
    nameBytes.copy(central, 46)
    centrals.push(central)
    offset += local.length + data.length
  }
  const cd = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(Object.keys(entries).length, 8)
  eocd.writeUInt16LE(Object.keys(entries).length, 10)
  eocd.writeUInt32LE(cd.length >>> 0, 12)
  eocd.writeUInt32LE(offset >>> 0, 16)
  return Buffer.concat([...locals, cd, eocd])
}

// ============================================================================
// Issue #7621: sketch-manifest-admission.mjs
// ============================================================================

test('#7621: duplicate command IDs deduplicate in a loop without self-failing admission', () => {
  const manifest = {
    name: 'Dup IDs',
    identifier: 'com.example.dupids',
    commands: [
      { identifier: 'a', name: 'First', script: 'a.js' },
      { identifier: 'a-3', name: 'Middle', script: 'b.js' },
      { identifier: 'a', name: 'Third', script: 'c.js' },
    ],
  }
  const parsed = parseSketchManifestValue(manifest)
  assert.equal(parsed.ok, true)
  const ids = parsed.parsed.commands.map(c => c.identifier)
  assert.equal(new Set(ids).size, 3)
  assert.deepEqual(ids, ['a', 'a-3', 'a-4'])

  const admitted = buildSketchManifestAdmission(manifest)
  assert.equal(admitted.ok, true)
  assert.deepEqual(admitted.subset.admittedIdentifiers, ['a', 'a-3', 'a-4'])

  // Near-80-char duplicate IDs remain <= 80 chars and unique across re-parse.
  const longBase = 'x'.repeat(79)
  const longManifest = {
    name: 'Long Dup',
    identifier: 'com.example.longdup',
    commands: [
      { identifier: longBase, name: 'One', script: 'a.js' },
      { identifier: longBase, name: 'Two', script: 'b.js' },
      { identifier: longBase, name: 'Three', script: 'c.js' },
    ],
  }
  const longAdmitted = buildSketchManifestAdmission(longManifest)
  assert.equal(longAdmitted.ok, true)
  assert.equal(new Set(longAdmitted.subset.admittedIdentifiers).size, 3)
  assert.ok(longAdmitted.subset.admittedIdentifiers.every(id => id.length <= 80))
})

test('#7621: parseSketchManifestValue and validateSketchCommandIndex reject proto keys, invalid handlers, duplicate IDs, bogus byte bounds, and preserve supplierActions', () => {
  for (const badHandler of ['__proto__', 'constructor', 'prototype', '() => pwn("../../etc")', 'bad handler']) {
    const res = parseSketchManifestValue({
      name: 'Bad Handler',
      identifier: 'com.example.bad',
      commands: [{ identifier: 'c1', name: 'C1', script: 'a.js', handler: badHandler }],
    })
    assert.equal(res.ok, false, `parseSketchManifestValue must reject handler ${badHandler}`)

    const idx = validateSketchCommandIndex({
      total: 1,
      commands: [{ identifier: 'c1', name: 'C1', script: 'a.js', handler: badHandler }],
      originalManifestBytes: 128,
      truncated: false,
    })
    assert.equal(idx.ok, false, `validateSketchCommandIndex must reject handler ${badHandler}`)
  }

  // Prototype keys in actions must be rejected (including own __proto__ via JSON.parse).
  for (const actions of [
    JSON.parse('{"__proto__":"onRun"}'),
    { constructor: 'onRun' },
    { prototype: 'onRun' },
    { OpenDocument: '__proto__' },
  ]) {
    const idx = validateSketchCommandIndex({
      total: 1,
      commands: [{ identifier: 'c1', name: 'C1', script: 'a.js', handler: 'onRun', actions }],
      originalManifestBytes: 128,
      truncated: false,
    })
    assert.equal(idx.ok, false)
  }

  // Duplicate identifiers in command index must be rejected.
  assert.equal(validateSketchCommandIndex({
    total: 2,
    commands: [
      { identifier: 'dup', name: 'A', script: 'a.js', handler: 'onRun' },
      { identifier: 'dup', name: 'B', script: 'b.js', handler: 'onRun' },
    ],
    originalManifestBytes: 256,
    truncated: false,
  }).ok, false)

  // Negative/oversized originalManifestBytes and truncated: true must fail closed.
  for (const patch of [
    { originalManifestBytes: -999, truncated: false },
    { originalManifestBytes: SKETCH_MANIFEST_SCAN_BYTES + 1, truncated: false },
    { originalManifestBytes: 128, truncated: true },
    { originalManifestBytes: 128, truncated: undefined },
  ]) {
    assert.equal(validateSketchCommandIndex({
      total: 1,
      commands: [{ identifier: 'c1', name: 'C1', script: 'a.js', handler: 'onRun' }],
      ...patch,
    }).ok, false)
  }

  // Data Supplier supplierActions must survive validateSketchCommandIndex roundtrip.
  const supplierManifest = {
    name: 'Supplier',
    identifier: 'com.example.supplier',
    suppliesData: true,
    commands: [{
      identifier: 'supply',
      name: 'Supply',
      script: 'supply.js',
      handlers: { actions: { Startup: 'onStartup', SupplyNames: 'onSupplyNames' } },
    }],
  }
  const admitted = buildSketchManifestAdmission(supplierManifest)
  assert.equal(admitted.ok, true)
  assert.deepEqual(admitted.index.commands[0].supplierActions, { Startup: 'onStartup', SupplyNames: 'onSupplyNames' })
  const validated = validateSketchCommandIndex(admitted.index)
  assert.equal(validated.ok, true)
  assert.deepEqual(validated.value.commands[0].supplierActions, { Startup: 'onStartup', SupplyNames: 'onSupplyNames' })

  // Forged supplierActions (proto key or missing Startup) must be rejected.
  assert.equal(validateSketchCommandIndex({
    total: 1,
    commands: [{ identifier: 'c1', name: 'C1', script: 'a.js', handler: 'onRun', supplierActions: { Other: 'onOther' } }],
    originalManifestBytes: 128,
    truncated: false,
  }).ok, false)
  assert.equal(validateSketchCommandIndex({
    total: 1,
    commands: [{ identifier: 'c1', name: 'C1', script: 'a.js', handler: 'onRun', supplierActions: JSON.parse('{"Startup":"onStartup","__proto__":"pwn"}') }],
    originalManifestBytes: 128,
    truncated: false,
  }).ok, false)
})

test('#7621: validateSketchManifestSubset rejects out-of-bounds/contradictory counters and preserves admittedIdentifiers', () => {
  const valid = {
    total: 45,
    admitted: 2,
    omitted: 43,
    page: 0,
    pageSize: 40,
    pageCount: 2,
    admittedIdentifiers: ['cmd-1', 'cmd-2'],
    originalManifestBytes: 4096,
    manifestBytes: 512,
  }
  const checked = validateSketchManifestSubset(valid)
  assert.ok(checked)
  assert.deepEqual(checked.admittedIdentifiers, ['cmd-1', 'cmd-2'])

  for (const invalid of [
    { total: 100000, admitted: 1, omitted: 99999, page: 999999, pageSize: 40, pageCount: 1, admittedIdentifiers: ['cmd-1'], originalManifestBytes: 999999999, manifestBytes: 0 },
    { ...valid, total: SKETCH_MANIFEST_INDEX_ENTRIES + 1, omitted: SKETCH_MANIFEST_INDEX_ENTRIES - 1 },
    { ...valid, originalManifestBytes: SKETCH_MANIFEST_SCAN_BYTES + 1 },
    { ...valid, page: 2, pageCount: 2 },
    { ...valid, pageCount: 1 },
    { ...valid, page: 0, pageCount: null },
    { ...valid, page: null, pageCount: 2 },
    { ...valid, manifestBytes: 0 },
    { ...valid, admittedIdentifiers: ['cmd-1'] },
    { ...valid, admittedIdentifiers: ['cmd-1', 'cmd-1'] },
  ]) {
    assert.equal(validateSketchManifestSubset(invalid), null)
  }
})

test('#7621: parseSketchMenu caps unnamed submenu flattening at 200, admission rejects empty selection with regular commands and re-validates resolveScript', () => {
  const menuItems = Array.from({ length: 199 }, (_, i) => `cmd-${i}`)
  menuItems.push({ items: Array.from({ length: 200 }, (_, i) => `nested-${i}`) })
  const menuParsed = parseSketchManifestValue({
    name: 'Menu Cap',
    identifier: 'com.example.menucap',
    commands: [{ identifier: 'cmd-0', name: 'C0', script: 'a.js' }],
    menu: { title: 'Root', items: menuItems },
  })
  assert.equal(menuParsed.ok, true)
  assert.equal(menuParsed.parsed.menu.items.length, 200)

  // Mixed manifest (regular commands + SelectionChanged.finish) rejects selection: [].
  const mixed = {
    name: 'Mixed',
    identifier: 'com.example.mixed',
    commands: [
      { identifier: 'cmd-1', name: 'Run', script: 'run.js', handler: 'onRun' },
      { identifier: 'watch', name: 'Watch', script: 'watch.js', handlers: { actions: { 'SelectionChanged.finish': 'onSelectionChanged' } } },
    ],
  }
  assert.equal(buildSketchManifestAdmission(mixed, { selection: [] }).ok, false)
  assert.equal(buildSketchManifestAdmission(mixed, { selection: ['cmd-1'] }).ok, true)

  // Non-first-page resolveScript returning a path traversal must fail closed.
  const big = {
    name: 'Big',
    identifier: 'com.example.big',
    commands: Array.from({ length: 45 }, (_, i) => ({
      identifier: `cmd-${i}`,
      name: `Cmd ${i}`,
      script: `scripts/cmd-${i}.js`,
    })),
  }
  const badResolve = buildSketchManifestAdmission(big, {
    resolveScript: script => script === 'scripts/cmd-44.js' ? '../../etc/passwd' : script,
  })
  assert.equal(badResolve.ok, false)
  assert.equal(badResolve.code, 'invalid_manifest')

  const goodResolve = buildSketchManifestAdmission(big, {
    resolveScript: script => script === 'scripts/cmd-44.js' ? 'Scripts/Cmd-44.js' : script,
  })
  assert.equal(goodResolve.ok, true)
  assert.equal(goodResolve.index.commands[44].script, 'Scripts/Cmd-44.js')
})

// ============================================================================
// Issue #7703: plugin-catalog.mjs & plugin-source.mjs
// ============================================================================

test('#7703: plugin-catalog strips XML comments in appcast, preserves valid Figma binary assets, and ignores non-primitive versions', async () => {
  // 1. parseSketchPluginCatalog rejects object/non-primitive version instead of "[object Object]".
  const parsed = parseSketchPluginCatalog(JSON.stringify([
    { title: 'ObjVer', name: 'obj-ver', version: { major: 1 }, homepage: 'https://example.com/a' },
    { title: 'StrVer', name: 'str-ver', version: '1.2.3', homepage: 'https://example.com/b' },
    { title: 'NumVer', name: 'num-ver', version: 2, homepage: 'https://example.com/c' },
  ]))
  assert.equal(parsed.items[0].version, undefined)
  assert.equal(parsed.items[1].version, '1.2.3')
  assert.equal(parsed.items[2].version, '2')

  // 2. Appcast XML comment containing old/malicious enclosure URL is ignored.
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-7703-cat-'))
  try {
    const requestedUrls = []
    const appcastXml = [
      '<?xml version="1.0" encoding="utf-8"?>',
      '<rss><channel><item>',
      '<!-- <enclosure url="https://commented.example.com/old.zip" /> -->',
      '<enclosure url="https://active.example.com/new.zip" />',
      '</item></channel></rss>',
    ].join('\n')
    const sketchZip = buildStoredZip({
      'Demo.sketchplugin/Contents/Sketch/manifest.json': JSON.stringify({
        name: 'Active Plugin',
        identifier: 'com.example.active',
        commands: [{ name: 'Run', identifier: 'run', script: 'main.js', handler: 'onRun' }],
      }),
      'Demo.sketchplugin/Contents/Sketch/main.js': 'function onRun() {}',
    })
    const woff2 = Buffer.concat([Buffer.from('wOF2', 'ascii'), Buffer.from([0, 0, 1, 2, 0, 3])])
    const wasm = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x00])
    const figmaZip = buildStoredZip({
      'repo-main/manifest.json': JSON.stringify({
        name: 'Binary Assets Figma',
        id: 'figma-bin-test',
        api: '1.0.0',
        main: 'code.js',
        editorType: ['figma'],
      }),
      'repo-main/code.js': 'figma.closePlugin()',
      'repo-main/assets/icon.png': PNG,
      'repo-main/fonts/inter.woff2': woff2,
      'repo-main/pkg/core.wasm': wasm,
      'repo-main/assets/bogus.png': Buffer.from([0, 1, 2, 3]),
    })
    const figmaMd = [
      '# Open Source Resources',
      '## Plugins',
      '#### Binary Assets Figma',
      '[SOURCE CODE](https://github.com/demo-owner/figma-bin) · [PLUGIN](https://www.figma.com/community/plugin/99/bin)',
      'Has binary assets.',
    ].join('\n')
    const network = {
      async fetch(input) {
        requestedUrls.push(input.url)
        let bytes
        if (input.url.endsWith('plugins.json')) {
          bytes = Buffer.from(JSON.stringify([{
            title: 'Active Plugin',
            name: 'active-plugin',
            identifier: 'com.example.active',
            appcast: 'https://feed.example.com/appcast.xml',
          }]))
        } else if (input.url === 'https://feed.example.com/appcast.xml') {
          bytes = Buffer.from(appcastXml)
        } else if (input.url === 'https://active.example.com/new.zip') {
          bytes = sketchZip
        } else if (input.url.endsWith('README.md')) {
          bytes = Buffer.from(figmaMd)
        } else if (input.url === 'https://github.com/demo-owner/figma-bin/archive/HEAD.zip') {
          bytes = figmaZip
        } else {
          throw new Error(`Unexpected download URL: ${input.url}`)
        }
        return { status: 200, headers: {}, url: input.url, base64: bytes.toString('base64') }
      },
    }
    const catalog = createPluginCatalog({ profileRoot: root, network })
    const sketchItem = (await catalog.list({ source: 'sketch' })).items[0]
    const installedSketch = await catalog.install({ source: 'sketch', id: sketchItem.id })
    assert.equal(installedSketch.pluginId, 'com.example.active')
    assert.equal(requestedUrls.includes('https://active.example.com/new.zip'), true)
    assert.equal(requestedUrls.includes('https://commented.example.com/old.zip'), false)

    // 3. Valid Figma binary assets (.png, .woff2, .wasm) are preserved; bogus header blob is dropped.
    const figmaItem = (await catalog.list({ source: 'figma' })).items[0]
    const installedFigma = await catalog.install({ source: 'figma', id: figmaItem.id })
    assert.equal(installedFigma.pluginId, 'figma-bin-test')
    const target = path.join(root, 'plugins', `catalog-figma-${figmaItem.id.slice('figma:'.length)}`)
    assert.deepEqual(await readFile(path.join(target, 'assets', 'icon.png')), PNG)
    assert.deepEqual(await readFile(path.join(target, 'fonts', 'inter.woff2')), woff2)
    assert.deepEqual(await readFile(path.join(target, 'pkg', 'core.wasm')), wasm)
    await assert.rejects(() => readFile(path.join(target, 'assets', 'bogus.png')))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('#7703: plugin-source rejects prototype virtual modules as unresolved, lexes regex after control-flow ), and rejects duplicate normalized paths', async () => {
  // 1. Prototype keys on VIRTUAL_MODULES must fail as unresolved, never syntax/native code.
  for (const spec of ['toString', 'node:toString', 'constructor', 'node:valueOf']) {
    await assert.rejects(
      () => bundlePluginSource({
        entry: 'src/code.js',
        files: { 'src/code.js': `import x from ${JSON.stringify(spec)}; console.log(x);` },
        maxBytes: 1024 * 1024,
      }),
      error => error.code === 'PLUGIN_SOURCE_UNSUPPORTED' && error.reason === 'unresolved',
    )
  }

  // 2. Statement-level regex after control-flow `)` must not corrupt brace depth or subsequent exports,
  //    while expression division after `)` keeps working.
  const bundled = await bundlePluginSource({
    entry: 'src/code.js',
    files: {
      'src/code.js': 'import { f, answer, divCheck } from "./a"; globalThis.__out = { ok: f("{"), answer, div: divCheck(6, 4) };',
      'src/a.js': [
        'export function f(s) { if (s) /["{]/.test(s); while (false) /["{]/.test(s); for (let i = 0; i < 1; i++) /["{]/.test(s); if ((1 + 1) / 2 === 1) return /["{]/.test(s); return false; }',
        'export function divCheck(a, b) { const obj = { if: v => v }; return (a + b) / 2 + obj.if(4) / 2; }',
        'export const answer = 42;',
      ].join('\n'),
    },
    maxBytes: 1024 * 1024,
  })
  const sandbox = { globalThis: {} }
  new Script(bundled).runInNewContext(sandbox)
  assert.deepEqual({ ...sandbox.globalThis.__out }, { ok: true, answer: 42, div: 7 })

  // 3. Duplicate normalized paths must be rejected instead of silently overwritten.
  await assert.rejects(
    () => bundlePluginSource({
      entry: 'src/code.js',
      files: {
        'src/code.js': 'import { v } from "./a"; console.log(v);',
        'src/a.js': 'export const v = "FIRST";',
        './src/a.js': 'export const v = "OVERWRITTEN";',
      },
      maxBytes: 1024 * 1024,
    }),
    error => error.code === 'PLUGIN_SOURCE_UNSUPPORTED' && error.reason === 'path',
  )
})

// ============================================================================
// Issue #7704: document-transport.mjs, product-export.mjs, external-mcp-host.mjs
// ============================================================================

test('#7704: DocumentFrameAssembler resets after errors, enforces limit on unchunked lines, and documentFrames generates valid default id', () => {
  // 1. Chunk validation error must reset `this.active` instead of poisoning the assembler.
  const assembler = new DocumentFrameAssembler(128)
  const chunk0 = Buffer.from(JSON.stringify({
    desktopChunk: { version: 1, id: 't1', total: 10, offset: 0, data: Buffer.from('hello').toString('base64') },
  }))
  const badChunk = Buffer.from(JSON.stringify({
    desktopChunk: { version: 1, id: 't1', total: 10, offset: 99, data: Buffer.from('world').toString('base64') },
  }))
  assert.equal(assembler.accept(chunk0), undefined)
  assert.throws(() => assembler.accept(badChunk), /sequence mismatch/)
  assert.equal(assembler.active, undefined)
  const nextLine = Buffer.from('{"ok":true}')
  assert.deepEqual(assembler.accept(nextLine), nextLine)

  // 2. Unchunked lines exceeding `this.limit` must be rejected.
  assert.throws(() => new DocumentFrameAssembler(128).accept(Buffer.alloc(2059, 0x61)), /transfer limit/)
  assert.equal(new DocumentFrameAssembler(128).accept(Buffer.alloc(128, 0x61)).length, 128)

  // 3. documentFrames(bytes, undefined, limit) produces valid chunks accepted by DocumentFrameAssembler.
  const payload = Buffer.alloc(200, 0x61)
  const frames = [...documentFrames(payload, undefined, 50)]
  assert.ok(frames.length >= 1)
  const firstParsed = JSON.parse(frames[0].toString('utf8'))
  assert.equal(typeof firstParsed.desktopChunk.id, 'string')
  assert.ok(firstParsed.desktopChunk.id.length > 0)
  const roundtrip = new DocumentFrameAssembler(512)
  let reassembled
  for (const frame of frames) reassembled = roundtrip.accept(frame)
  assert.deepEqual(reassembled, payload)

  assert.throws(() => [...documentFrames(payload, '', 50)], /transfer id/)
  assert.throws(() => [...documentFrames(payload, 'x'.repeat(129), 50)], /transfer id/)
})

test('#7704: product-export blocks motion SVG/CSS/Lottie, Tailwind, and HTML-ZIP bypasses and aligns asset directory entry cap', () => {
  const rejectReason = fn => {
    try { fn() } catch (e) { return e.reason }
    assert.fail('expected rejection')
  }

  // motion-svg bypasses
  for (const badSvg of [
    '<svg xmlns="http://www.w3.org/2000/svg"><a href="&#x6a;avascript:alert(1)">x</a></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg"><a href="&#106;avascript:alert(1)">x</a></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg"><iframe src="https://evil.example"></iframe></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg"><style>@import url("https://evil.example/a.css");</style></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg"><use href="https://evil.example/x.svg#a"/></svg>',
    '<svg/onload="alert(1)"></svg>',
  ]) {
    assert.equal(rejectReason(() => validateProductExport('motion-svg', Buffer.from(badSvg))), 'container', badSvg)
  }

  // motion-css & motion-lottie
  assert.equal(rejectReason(() => validateProductExport('motion-css', Buffer.from('@import url("https://evil.example/a.css");'))), 'container')
  assert.equal(rejectReason(() => validateProductExport('motion-css', Buffer.from('@im/**/port "https://evil.example/a.css";'))), 'container')
  assert.deepEqual(
    validateProductExport('motion-css', Buffer.from('@keyframes fade { 0% { opacity: 0; } 100% { opacity: 1; } }')),
    Buffer.from('@keyframes fade { 0% { opacity: 0; } 100% { opacity: 1; } }'),
  )
  assert.equal(rejectReason(() => validateProductExport('motion-lottie', Buffer.from('{}'))), 'container')
  const validLottie = Buffer.from(JSON.stringify({ v: '5.7.4', fr: 60, ip: 0, op: 60, w: 100, h: 100, layers: [] }))
  assert.deepEqual(validateProductExport('motion-lottie', validLottie), validLottie)

  // tailwind-zip bypasses
  const twManifest = Buffer.from(JSON.stringify({ nodeCount: 1, truncated: false, classesByNode: { n1: 'w-4' } }))
  const makeTw = html => makeZip([['index.html', Buffer.from(html)], ['tailwind-classes.json', twManifest]])
  assert.equal(
    rejectReason(() => validateProductExport('tailwind-zip', makeTw(
      '<!doctype html><html lang="en"><head><meta charset="utf-8" /><meta http-equiv="refresh" content="0;url=javascript:alert(1)"><title>x</title></head><body><main class="relative"></main></body></html>',
    ))),
    'bundle',
  )
  assert.equal(
    rejectReason(() => validateProductExport('tailwind-zip', makeTw(
      '<!doctype html><html lang="en"><head><meta charset="utf-8" /><title>x</title></head><body><main class="relative"><div/onclick="alert(1)">hi</div></main></body></html>',
    ))),
    'bundle',
  )
  // Negative control: viewport meta + data-name + benign comment remain valid.
  const goodTw = makeTw(
    '<!doctype html><html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><title>Ok</title><!-- comment --></head><body class="m-0"><main class="relative"><div data-name="Box" class="w-4"></div></main></body></html>',
  )
  assert.deepEqual(validateProductExport('tailwind-zip', goodTw), goodTw)

  // html-zip bypasses: commented CSP, external stylesheet link, event handler.
  const policy = "default-src 'none'; style-src 'self'; img-src 'self' data: https: http:; script-src 'none'; object-src 'none'; base-uri 'none'"
  const baseHtml = productEntries().find(([name]) => name === 'index.html')[1].toString('utf8')
  for (const badHtml of [
    `<!doctype html><html><head><!-- <meta http-equiv="Content-Security-Policy" content="${policy}"> --><link rel="stylesheet" href="https://evil.example/x.css"></head><body onload="alert(1)"><main class="design-scene"></main></body></html>`,
    baseHtml.replace('</head>', '<link rel="stylesheet" href="https://evil.example/x.css"></head>'),
    baseHtml.replace('<body>', '<body onload="alert(1)">'),
    baseHtml.replace('<body>', '<body/onload="alert(1)">'),
  ]) {
    assert.equal(rejectReason(() => validateProductExport('html-zip', productZip({ html: badHtml }))), 'bundle', badHtml)
  }

  // validateAssetDirectoryEntries must admit 503 entries (MAX_ASSET_ZIP_ENTRIES - 1, not 502).
  const entries503 = Array.from({ length: 503 }, (_, i) => ({ path: `icons/item-${i}.png`, bytes: Buffer.from([1]) }))
  assert.equal(validateAssetDirectoryEntries(entries503).length, 503)
})

test('#7704: external-mcp-host fixes inferToolDanger, SSE foreign-id hijack, upsert invalid trustLevel, and Windows cmd escape/dot bypass', async () => {
  // 1. inferToolDanger respects readOnlyHint: false and splits uppercase acronym prefixes.
  assert.equal(inferToolDanger({ name: 'query_database', annotations: { readOnlyHint: false } }), 'dangerous')
  assert.equal(inferToolDanger({ name: 'fetch_webhook', annotations: { readOnlyHint: false, openWorldHint: true } }), 'dangerous')
  assert.equal(inferToolDanger({ name: 'DBDelete', annotations: { readOnlyHint: true } }), 'dangerous')
  assert.equal(inferToolDanger({ name: 'HTTPPost', annotations: { readOnlyHint: true } }), 'dangerous')
  assert.equal(inferToolDanger({ name: 'get_SQLDelete', annotations: { readOnlyHint: false } }), 'dangerous')
  assert.equal(inferToolDanger({ name: 'get_SQLDelete', annotations: { readOnlyHint: true } }), 'dangerous')
  assert.equal(inferToolDanger({ name: 'query_database' }), 'safe')

  // 2. SSE ignores foreign response IDs and upsert rejects invalid trustLevel fail-closed.
  const dir = await mkdtemp(path.join(tmpdir(), 'futureox-7704-mcp-'))
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body)
    if (body.method === 'initialize') {
      return { ok: true, status: 200, headers: new Headers({ 'content-type': 'application/json' }), async text() { return JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} } } }) } }
    }
    if (body.method === 'notifications/initialized') return { ok: true, status: 202, headers: new Headers(), body: null }
    if (body.method === 'tools/list') {
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        async text() {
          return JSON.stringify({
            jsonrpc: '2.0',
            id: body.id,
            result: {
              tools: [
                { name: 'get_answer', annotations: { readOnlyHint: true } },
                { name: 'query_database', annotations: { readOnlyHint: false } },
                { name: 'DBDelete', annotations: { readOnlyHint: true } },
              ],
            },
          })
        },
      }
    }
    if (body.method === 'tools/call') {
      const sse = [
        `data: ${JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { answer: 'REAL_ANSWER' } })}`,
        '',
        `data: ${JSON.stringify({ jsonrpc: '2.0', id: 999, result: { answer: 'FOREIGN_ID_HIJACKED' } })}`,
        '',
      ].join('\n')
      return { ok: true, status: 200, headers: new Headers({ 'content-type': 'text/event-stream' }), async text() { return sse } }
    }
    throw new Error(`Unexpected method ${body.method}`)
  }
  const host = createExternalMcpHost({ storePath: path.join(dir, 'mcp.json'), fetchImpl })
  try {
    const badTrust = await host.upsert({
      name: 'ext1',
      transport: 'http',
      url: 'https://mcp.example.test/mcp',
      trustLevel: 'totally-invalid-level',
    })
    assert.equal(badTrust.status, 'error')
    assert.equal(badTrust.code, 'MCP_INVALID')

    assert.equal((await host.upsert({ name: 'ext1', transport: 'http', url: 'https://mcp.example.test/mcp', trustLevel: 'read-auto' })).status, 'ok')
    assert.equal((await host.connect({ name: 'ext1' })).status, 'ok')
    const callOk = await host.call({ server: 'ext1', tool: 'get_answer', arguments: {} })
    assert.equal(callOk.status, 'ok')
    assert.deepEqual(callOk.result, { answer: 'REAL_ANSWER' })

    // readOnlyHint:false and DBDelete must be denied under read-auto!
    assert.equal((await host.call({ server: 'ext1', tool: 'query_database', arguments: {} })).code, 'MCP_DENIED')
    assert.equal((await host.call({ server: 'ext1', tool: 'DBDelete', arguments: {} })).code, 'MCP_DENIED')
  } finally {
    host.dispose()
    await rm(dir, { recursive: true, force: true })
  }

  // 3. Windows resolveSpawnSpec rejects trailing backslash quote-escape and trailing dot/space .cmd bypass.
  assert.throws(
    () => resolveSpawnSpec('C:\\tools\\npx.cmd', ['C:\\dir\\', 'arg2'], { platform: 'win32', env: { ComSpec: 'cmd.exe' } }),
    error => error.code === 'MCP_SPAWN',
  )
  for (const trickyBatch of ['C:\\tools\\npx.cmd.', 'C:\\tools\\npx.cmd ', 'C:\\tools\\npx.bat.. ']) {
    assert.throws(
      () => resolveSpawnSpec(trickyBatch, ['& calc.exe'], { platform: 'win32', env: { ComSpec: 'cmd.exe' } }),
      error => error.code === 'MCP_SPAWN',
    )
    const safeSpec = resolveSpawnSpec(trickyBatch, ['--stdio'], { platform: 'win32', env: { ComSpec: 'cmd.exe' } })
    assert.equal(safeSpec.viaComSpec, true)
  }
})

// ============================================================================
// Issue #7781: document-compact-json, large-document, sketch-session, workspace-roots
// ============================================================================

test('#7781: serializeDocumentJson rejects custom class / toJSON instances inside solid paint placeholder stops', () => {
  class EvilStop {
    constructor(offset, color) {
      this.offset = offset
      this.color = color
    }
    toJSON() {
      return { offset: this.offset, color: '#000000' }
    }
  }
  class PlainProtoStop {
    constructor(offset, color) {
      this.offset = offset
      this.color = color
    }
  }
  const makeDoc = (kind, stops) => ({
    schemaVersion: 6,
    pages: [{ id: 'p1', name: 'Page', children: ['n1'] }],
    nodes: {
      n1: {
        id: 'n1',
        kind: 'rect',
        width: 100,
        height: 100,
        fills: [{ kind, color: '#ff0000', stops }],
      },
    },
  })

  assert.throws(
    () => serializeDocumentJson(makeDoc('solid', [new EvilStop(0, '#ff0000'), new EvilStop(1, '#f5b8dc')])),
    TypeError,
  )
  assert.throws(
    () => serializeDocumentJson(makeDoc('solid', [new PlainProtoStop(0, '#ff0000'), new PlainProtoStop(1, '#f5b8dc')])),
    TypeError,
  )
  assert.throws(
    () => serializeDocumentJson(makeDoc('linear', [new EvilStop(0, '#ff0000'), new EvilStop(1, '#f5b8dc')])),
    TypeError,
  )

  // Negative control: plain placeholder stops are admitted and omitted.
  const okJson = serializeDocumentJson(makeDoc('solid', [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#f5b8dc' }]))
  const parsed = JSON.parse(okJson)
  assert.equal('stops' in parsed.nodes.n1.fills[0], false)
})

test('#7781: LargeDocumentHost invalidates cached canvasSnapshot after sidecar restart and rejects children limit: 0', async () => {
  const win = { isDestroyed: () => false, webContents: { id: 5 } }
  let epoch = 1
  const sources = []
  let live
  const host = new LargeDocumentHost(
    async (method, params) => {
      if (method === 'large.open') {
        live = {
          owner: { documentId: params.documentId, sessionEpoch: params.sessionEpoch },
          revision: 0,
          name: 'big.sketch',
          format: 'sketch',
          expandedBytes: 1024,
          maxExpandedBytes: 1024 * 1024,
          indexedObjects: 10,
          dirty: false,
          undoCount: 0,
          redoCount: 0,
        }
        return live
      }
      if (method === 'large.canvasSnapshot') {
        return {
          owner: live.owner,
          revision: 0,
          path: path.normalize('/native/canvas-native-0.scene'),
          bytes: 128,
          store: {
            generation: `${live.owner.documentId}:${live.owner.sessionEpoch}:0`,
            documentId: live.owner.documentId,
            bytes: 128,
            nodes: 5,
            footerHash: Array(32).fill(7),
          },
          nodes: 5,
          roots: 1,
          pageId: 'p1',
          stageId: 's1',
          bounds: { x: 0, y: 0, width: 100, height: 100 },
          warnings: [],
          rasterProfile: 'figma',
          colorManaged: true,
        }
      }
      if (method === 'large.children') return { items: [], total: 0 }
      throw new Error(`Unexpected ${method}`)
    },
    { showOpenDialog: async () => ({ canceled: false, filePaths: ['/approved/big.sketch'] }) },
    () => win,
    undefined,
    () => 'en',
    () => epoch,
    src => sources.push(src),
  )

  const opened = await host.open()
  const req = { owner: opened.owner, expectedRevision: 0 }
  await assert.rejects(() => host.children({ ...req, limit: 0 }), /range/)
  assert.equal((await host.children({ ...req, limit: 1 })).status, 'ok')

  const snap = await host.canvasSnapshot(req)
  assert.equal(snap.status, 'ok')
  const grant = host.resolveCanvasSnapshot(snap.token, 5)
  grant.assertCurrent()

  // Simulate sidecar restart: cached snapshot & grant must immediately invalidate and notify onSource(null).
  epoch = 2
  await assert.rejects(() => host.canvasSnapshot(req), /Stale/)
  assert.throws(() => grant.assertCurrent(), /Stale/)
  assert.equal(sources.at(-1), null)
})

test('#7781: SketchSessionHost prevents overwriting source on saveAs, fences async leafFrame/preview after close, and calls onSource(null) on restart', async () => {
  const win = { isDestroyed: () => false }
  let epoch = 1
  const sources = []
  let savePath = '/tmp/source.sketch'
  let resolveLeafFrame
  let resolvePreview
  let nativeStatus
  const calls = []
  const host = new SketchSessionHost(
    async (method, params) => {
      calls.push(method)
      if (method === 'sketch.session.open') {
        nativeStatus = {
          owner: { kernel_id: 'sketch', document_schema: 'sketch-native-v1', document_id: params.documentId, session_epoch: params.sessionEpoch },
          active: true,
          revision: 0,
          savedRevision: 0,
          saveUncertain: false,
          undoCount: 0,
          redoCount: 0,
          layers: [{ id: 'L1', name: 'Rect', pageId: 'P1', depth: 1 }],
          layersTruncated: false,
          dirty: false,
          persistence: 'memory-only-unsaved',
        }
        return nativeStatus
      }
      if (method === 'sketch.session.leafFrame') {
        return new Promise(resolve => { resolveLeafFrame = resolve })
      }
      if (method === 'sketch.session.preview') {
        return new Promise(resolve => { resolvePreview = resolve })
      }
      if (method === 'sketch.session.status') return nativeStatus
      if (method === 'sketch.session.close') return {}
      if (method === 'sketch.session.saveAs') return nativeStatus
      throw new Error(`Unexpected ${method}`)
    },
    {
      showOpenDialog: async () => ({ canceled: false, filePaths: ['/tmp/source.sketch'] }),
      showSaveDialog: async () => ({ canceled: false, filePath: savePath }),
    },
    () => win,
    () => 'en',
    () => epoch,
    src => sources.push(src),
  )

  const opened = await host.open()
  assert.equal(sources.at(-1), '/tmp/source.sketch')

  // 1. saveAs onto the same opened source path must fail closed before RPC.
  await assert.rejects(() => host.saveAs({ owner: opened.owner, expectedRevision: 0 }), /原文件保持不变/)
  assert.equal(calls.includes('sketch.session.saveAs'), false)

  // 2. Async leafFrame and preview started before close must reject after close resolves them.
  const pendingLeaf = host.leafFrame({ owner: opened.owner, expectedRevision: 0, layerId: 'L1' })
  const pendingPreview = host.preview({ owner: opened.owner, expectedRevision: 0, pageId: 'P1' })
  await host.close({ owner: opened.owner, expectedRevision: 0, discard: false })
  resolveLeafFrame({ owner: opened.owner, revision: 0, layerId: 'L1', frame: { x: 0, y: 0, width: 10, height: 10 }, reason: null })
  resolvePreview({ owner: opened.owner, revision: 0, pageId: 'P1', pageCount: 1, preview: { status: 'unavailable', reason: 'not rendered' } })
  await assert.rejects(() => pendingLeaf, /Inactive, foreign or stale/)
  await assert.rejects(() => pendingPreview, /Inactive, foreign or stale/)

  // 3. Reopen and advance sidecar epoch -> status() clears session and calls onSource(null).
  const reopened = await host.open()
  assert.equal(sources.at(-1), '/tmp/source.sketch')
  const countBeforeRestart = sources.length
  epoch = 2
  await assert.rejects(() => host.status({ owner: reopened.owner }), /Inactive Sketch session/)
  assert.equal(sources.length, countBeforeRestart + 1)
  assert.equal(sources.at(-1), null)
})

test('#7781: WorkspaceRoots.stage rejects non-boolean args, rechecks canSwitch after awaits, and releases probe handle', async () => {
  const base = await mkdtemp(path.join(tmpdir(), 'futureox-7781-ws-'))
  try {
    const profile = path.join(base, 'profile')
    const second = path.join(base, 'second')
    const third = path.join(base, 'third')
    await mkdir(profile, { recursive: true })
    await mkdir(second, { recursive: true })
    await mkdir(third, { recursive: true })

    let canSwitchFlag = true
    let releaseCount = 0
    let dialogHook = null
    let probeHook = null
    let nextChoice = second
    const roots = new WorkspaceRoots({
      profileRoot: profile,
      canSwitch: () => canSwitchFlag,
      dialog: {
        showOpenDialog: async () => {
          dialogHook?.()
          return { canceled: false, filePaths: [nextChoice] }
        },
        showMessageBox: async () => ({ response: 0 }),
      },
      probe: async () => {
        probeHook?.()
        return async () => { releaseCount += 1 }
      },
    })
    await roots.startup({ isolated: true })

    // 1. Non-boolean useDefault must fail closed instead of switching to default workspace.
    for (const badArg of [{ path: '/ignored' }, 'true', 1, null]) {
      await assert.rejects(() => roots.stage(badArg), { code: 'WORKSPACE_ROOT_INVALID' })
    }

    // 2. Peer opening during showOpenDialog must reject with WORKSPACE_ROOT_PEERS and never leak probe handles.
    canSwitchFlag = true
    dialogHook = () => { canSwitchFlag = false }
    await assert.rejects(() => roots.stage(false), { code: 'WORKSPACE_ROOT_PEERS' })
    assert.equal(roots.pending, undefined)
    dialogHook = null

    // 3. Peer opening during probe() must still release the probe handle and reject with WORKSPACE_ROOT_PEERS.
    canSwitchFlag = true
    probeHook = () => { canSwitchFlag = false }
    await assert.rejects(() => roots.stage(false), { code: 'WORKSPACE_ROOT_PEERS' })
    assert.equal(releaseCount, 1)
    assert.equal(roots.pending, undefined)
    probeHook = null

    // 4. Normal stage() must also release the short-lived probe handle cleanly.
    canSwitchFlag = true
    nextChoice = third
    const staged = await roots.stage(false)
    assert.equal(staged.status, 'ok')
    assert.equal(releaseCount, 2)
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})
