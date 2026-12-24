import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { cp, mkdir, mkdtemp, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { configureIsolatedSession } from '../src/isolated-session.mjs'
import {
  CORE_RENDERER_FONT_FAMILIES,
  buildOfflineFontPackManifest,
  isExtensionFontPath,
  resolveAuthenticatedOfflineFont,
  stageOfflineFontPack,
} from '../src/offline-font-pack.mjs'
import { packageRendererFilter } from '../scripts/package-source.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const realPublicFonts = path.join(root, 'frontend/design-client/public/fonts')

test('public/fonts core vs offline extension pack split sheds >75 MiB while preserving core fallback fonts', () => {
  assert.equal(isExtensionFontPath('fonts/NotoSansSC.ttf'), false)
  assert.equal(isExtensionFontPath('fonts/OFL.txt'), false)
  assert.equal(isExtensionFontPath('fonts/README.md'), false)
  assert.equal(isExtensionFontPath('fonts/source.json'), false)
  for (const family of CORE_RENDERER_FONT_FAMILIES) {
    assert.equal(isExtensionFontPath(`fonts/${family}`), false)
    assert.equal(isExtensionFontPath(`fonts/${family}/sample.ttf`), false)
  }
  assert.equal(isExtensionFontPath('fonts/notosanstc/NotoSansTC-Variable.ttf'), true)
  assert.equal(isExtensionFontPath('fonts/poppins/Poppins-Bold.ttf'), true)

  const manifest = buildOfflineFontPackManifest(realPublicFonts)
  assert.equal(manifest.schema, 1)
  assert.equal(manifest.format, 'futureox-offline-font-pack')
  assert.equal(manifest.entries.some(entry => entry.path === 'fonts/README.md'), false)
  // Core fonts (`NotoSansSC.ttf` + `inter` + `abeezee` + `dejavu`) stay ~21.5 MiB total
  // (~3.7 MiB inside app.asar once NotoSansSC.ttf is externalized to Resources/fonts/),
  // while the offline extension pack detaches ~75+ MiB (>78,000,000 bytes).
  assert.ok(manifest.summary.extensionBytes > 78_000_000, `expected >78 MB extension pack, got ${manifest.summary.extensionBytes}`)
  assert.ok(manifest.summary.coreBytes < 23_000_000, `expected <23 MB core fonts, got ${manifest.summary.coreBytes}`)
  assert.ok(manifest.summary.extensionFontFiles >= 110)
  assert.ok(manifest.summary.totalEntries >= 200)
})

test('stageOfflineFontPack, packageRendererFilter, and resolveAuthenticatedOfflineFont enforce SHA-256 and symlink fail-closed safety', async () => {
  const temp = await mkdtemp(path.join(tmpdir(), 'futureox-offline-font-pack-'))
  try {
    const fakeFonts = path.join(temp, 'public-fonts')
    await mkdir(path.join(fakeFonts, 'inter'), { recursive: true })
    await mkdir(path.join(fakeFonts, 'poppins'), { recursive: true })
    await writeFile(path.join(fakeFonts, 'NotoSansSC.ttf'), 'noto-sc-bytes')
    await writeFile(path.join(fakeFonts, 'OFL.txt'), 'OFL-1.1')
    await writeFile(path.join(fakeFonts, 'README.md'), 'font readme')
    await writeFile(path.join(fakeFonts, 'inter/Inter-Regular.ttf'), 'inter-core-bytes')
    await writeFile(path.join(fakeFonts, 'poppins/Poppins-Regular.ttf'), 'poppins-extension-bytes')
    await writeFile(path.join(fakeFonts, 'poppins/OFL.txt'), 'OFL-1.1-poppins')
    await writeFile(path.join(fakeFonts, 'poppins/METADATA.pb'), 'name: "Poppins"\n')

    const packDir = path.join(temp, 'pack')
    const manifest = await stageOfflineFontPack({ publicFontsDir: fakeFonts, outputDir: packDir })
    assert.equal(manifest.summary.coreFontFiles, 2)
    assert.equal(manifest.summary.extensionFontFiles, 1)
    assert.equal(manifest.entries.some(entry => entry.path === 'fonts/README.md'), false)
    assert.equal(manifest.entries.some(entry => entry.path === 'fonts/poppins/METADATA.pb'), true)

    // Renderer staging with externalizeExtensionFonts excludes poppins while keeping inter.
    const fakeRenderer = path.join(temp, 'renderer-src')
    const stagedRenderer = path.join(temp, 'renderer-staged')
    await mkdir(fakeRenderer, { recursive: true })
    await writeFile(path.join(fakeRenderer, 'index.html'), '<!doctype html>')
    await cp(fakeFonts, path.join(fakeRenderer, 'fonts'), { recursive: true })
    await cp(fakeRenderer, stagedRenderer, {
      recursive: true,
      filter: packageRendererFilter(fakeRenderer, {
        externalizeNotoSansSc: true,
        externalizeExtensionFonts: true,
      }),
    })

    // Authentic extension font resolves cleanly with verified SHA-256.
    const ok = await resolveAuthenticatedOfflineFont({
      offlineFontPackRoot: () => packDir,
      pathname: '/fonts/poppins/Poppins-Regular.ttf',
    })
    assert.ok(ok)
    assert.equal(ok.bytes.toString('utf8'), 'poppins-extension-bytes')

    // Core font path, traversal path, and non-.ttf path never resolve from extension pack.
    assert.equal(await resolveAuthenticatedOfflineFont({ offlineFontPackRoot: packDir, pathname: '/fonts/inter/Inter-Regular.ttf' }), null)
    assert.equal(await resolveAuthenticatedOfflineFont({ offlineFontPackRoot: packDir, pathname: '/fonts/../manifest.json' }), null)
    assert.equal(await resolveAuthenticatedOfflineFont({ offlineFontPackRoot: packDir, pathname: '/fonts/poppins/OFL.txt' }), null)

    // A symlinked pack root itself fails closed rather than following the link.
    const packLink = path.join(temp, 'pack-link')
    await symlink(packDir, packLink)
    assert.equal(
      await resolveAuthenticatedOfflineFont({ offlineFontPackRoot: packLink, pathname: '/fonts/poppins/Poppins-Regular.ttf' }),
      null,
    )

    // Manifest entry tampering is rejected even when the manifest is otherwise valid JSON.
    const manifestPath = path.join(packDir, 'manifest.json')
    const originalManifest = await readFile(manifestPath, 'utf8')
    const badPackSha = JSON.parse(originalManifest)
    badPackSha.packSha256 = '0'.repeat(64)
    await writeFile(manifestPath, `${JSON.stringify(badPackSha, null, 2)}\n`)
    assert.equal(
      await resolveAuthenticatedOfflineFont({ offlineFontPackRoot: packDir, pathname: '/fonts/poppins/Poppins-Regular.ttf' }),
      null,
    )
    await writeFile(manifestPath, originalManifest)
    assert.ok(await resolveAuthenticatedOfflineFont({ offlineFontPackRoot: packDir, pathname: '/fonts/poppins/Poppins-Regular.ttf' }))

    // Tampered bytes fail closed (`null`).
    const poppinsTarget = path.join(packDir, 'fonts/poppins/Poppins-Regular.ttf')
    await writeFile(poppinsTarget, 'poppins-tampered-bytes!')
    assert.equal(
      await resolveAuthenticatedOfflineFont({ offlineFontPackRoot: packDir, pathname: '/fonts/poppins/Poppins-Regular.ttf' }),
      null,
    )

    // Symlink replacement fails closed (`null`) even if target has identical authentic bytes.
    const outside = path.join(temp, 'outside.ttf')
    await writeFile(outside, 'poppins-extension-bytes')
    await rm(poppinsTarget)
    await symlink(outside, poppinsTarget)
    assert.equal(
      await resolveAuthenticatedOfflineFont({ offlineFontPackRoot: packDir, pathname: '/fonts/poppins/Poppins-Regular.ttf' }),
      null,
    )
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('isolated-session serves a >1 MiB SHA-verified extension font with exact bytes and headers', async () => {
  const temp = await mkdtemp(path.join(tmpdir(), 'futureox-offline-font-response-'))
  try {
    const fakeFonts = path.join(temp, 'public-fonts')
    await mkdir(path.join(fakeFonts, 'poppins'), { recursive: true })
    const bigBytes = Buffer.alloc(1024 * 1024 + 321)
    for (let i = 0; i < bigBytes.length; i += 1) bigBytes[i] = (i * 31 + 7) & 0xff
    await writeFile(path.join(fakeFonts, 'poppins', 'Poppins-Big.ttf'), bigBytes)
    const packDir = path.join(temp, 'pack')
    const manifest = await stageOfflineFontPack({ publicFontsDir: fakeFonts, outputDir: packDir })
    const sha = manifest.entries.find(entry => entry.path === 'fonts/poppins/Poppins-Big.ttf').sha256

    let protocolHandler = null
    const isolated = Object.assign(new EventEmitter(), {
      setPermissionRequestHandler() {},
      setPermissionCheckHandler() {},
      setDevicePermissionHandler() {},
      webRequest: { onBeforeRequest() {} },
      protocol: { async handle(_scheme, handler) { protocolHandler = handler } },
    })
    const csp = "default-src 'none'"
    await configureIsolatedSession({
      isolated,
      appUrl: 'design-app://app/',
      csp,
      mimeTypes: { '.ttf': 'font/ttf' },
      rendererRoot: temp,
      sharedFontsRoot: temp,
      offlineFontPackRoot: packDir,
      isAppResource: value => value.startsWith('design-app://app/'),
      resourcePath: async () => path.join(temp, 'missing.ttf'),
      getWindow: () => undefined,
      getLocale: () => 'en',
      desktopText: {},
      dialog: {},
      recoveryDir: () => temp,
    })
    const response = await protocolHandler({
      method: 'GET',
      url: `design-app://app/fonts/poppins/Poppins-Big.ttf?v=${sha}`,
    })
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('content-type'), 'font/ttf')
    assert.equal(response.headers.get('content-length'), String(bigBytes.length))
    assert.equal(response.headers.get('content-security-policy'), csp)
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
    assert.equal(response.headers.get('cache-control'), 'public, max-age=31536000, immutable')
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bigBytes)
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('font lookup rechecks a manifest rewritten in place with reused size and timestamp', async () => {
  const temp = await mkdtemp(path.join(tmpdir(), 'font-refresh-'))
  try {
    const fonts = path.join(temp, 'source')
    const pack = path.join(temp, 'pack')
    await mkdir(path.join(fonts, 'poppins'), { recursive: true })
    await writeFile(path.join(fonts, 'poppins', 'Probe.ttf'), 'font bytes')
    await stageOfflineFontPack({ publicFontsDir: fonts, outputDir: pack })
    const target = path.join(pack, 'manifest.json')
    const source = await readFile(target, 'utf8')
    const options = { offlineFontPackRoot: pack, pathname: '/fonts/poppins/Probe.ttf' }
    const stamp = new Date('2025-01-01T00:00:00Z')
    await utimes(target, stamp, stamp)
    assert.ok(await resolveAuthenticatedOfflineFont(options))
    const replaced = source.replace('Probe.ttf', 'Other.ttf')
    assert.notEqual(replaced, source)
    await writeFile(target, replaced)
    await utimes(target, stamp, stamp)
    assert.equal(await resolveAuthenticatedOfflineFont(options), null)
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
