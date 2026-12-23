import assert from 'node:assert/strict'
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { crc32 } from 'node:zlib'
import {
  PLUGIN_MANIFEST_BYTES,
  createPluginDirectoryHost,
  installLocalPluginArchive,
  installLocalPluginFolder,
  scanDeclaredPlugins,
} from '../src/plugin-package.mjs'

function buildZip(entries) {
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
  const directory = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(Object.keys(entries).length, 8)
  eocd.writeUInt16LE(Object.keys(entries).length, 10)
  eocd.writeUInt32LE(directory.length >>> 0, 12)
  eocd.writeUInt32LE(offset >>> 0, 16)
  return Buffer.concat([...locals, directory, eocd])
}

const REPO_PREFIX = 'Isometry-20dbf2fbf83f43451cf1182596bb62c0c642dbc6/'
const SOURCE_MANIFEST = JSON.stringify({
  name: 'Isometry',
  identifier: 'com.maxkonovalov.isometry',
  version: '2.0.0',
  commands: [{ name: 'Create Top', identifier: 'create-top', script: './plugin.js', handler: 'onCreateTop' }],
})
const BUILT_MANIFEST = JSON.stringify({
  name: 'Isometry',
  identifier: 'com.maxkonovalov.isometry',
  version: '2.0.0',
  commands: [{ name: 'Create Top', identifier: 'create-top', script: './__plugin.js', handler: 'onCreateTop' }],
})
const SOURCE_PLUGIN = "import { project } from './transform'\nexport function onCreateTop() { project() }\n"
const BUILT_PLUGIN = 'function onCreateTop() { figma.closePlugin() }\n'
const ICON = Buffer.from([0x89, 0x50, 0x4e, 0x47])

function repoEntries() {
  return {
    [`${REPO_PREFIX}src/manifest.json`]: SOURCE_MANIFEST,
    [`${REPO_PREFIX}src/plugin.js`]: SOURCE_PLUGIN,
    [`${REPO_PREFIX}src/transform.js`]: 'export function project() {}\n',
    [`${REPO_PREFIX}Isometry.sketchplugin/Contents/Sketch/manifest.json`]: BUILT_MANIFEST,
    [`${REPO_PREFIX}Isometry.sketchplugin/Contents/Sketch/__plugin.js`]: BUILT_PLUGIN,
    [`${REPO_PREFIX}Isometry.sketchplugin/Contents/Resources/icon.png`]: ICON,
  }
}

async function writeRepoFolder(directory, entries = repoEntries()) {
  for (const [name, bytes] of Object.entries(entries)) {
    const target = path.join(directory, ...name.split('/'))
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, bytes)
  }
}

async function assertBuiltInstalled(pluginsRoot, folderName) {
  const installed = path.join(pluginsRoot, folderName)
  assert.equal(JSON.parse(await readFile(path.join(installed, 'Contents', 'Sketch', 'manifest.json'), 'utf8')).identifier, 'com.maxkonovalov.isometry')
  assert.equal(await readFile(path.join(installed, 'Contents', 'Sketch', '__plugin.js'), 'utf8'), BUILT_PLUGIN)
  assert.deepEqual(await readFile(path.join(installed, 'Contents', 'Resources', 'icon.png')), ICON)
  await assert.rejects(() => lstat(path.join(installed, 'manifest.json')))
  await assert.rejects(() => lstat(path.join(installed, 'src')))
  const scanned = await scanDeclaredPlugins(pluginsRoot)
  assert.equal(scanned.plugins.length, 1)
  assert.equal(scanned.plugins[0].id, 'com.maxkonovalov.isometry')
  assert.equal(scanned.plugins[0].manifestPath, 'Contents/Sketch/manifest.json')
  assert.deepEqual(scanned.plugins[0].sketchFiles, ['__plugin.js'])
  assert.deepEqual(scanned.plugins[0].sketchResources, ['icon.png'])
}

test('#5608 folder and ZIP installs select unique built .sketchplugin manifest over shallower src/manifest', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-manifest-5608-'))
  try {
    const folder = path.join(root, 'Isometry-20dbf2fbf83f43451cf1182596bb62c0c642dbc6')
    await writeRepoFolder(folder)
    const archive = path.join(root, 'Isometry-20dbf2fbf83f43451cf1182596bb62c0c642dbc6.zip')
    await writeFile(archive, buildZip(repoEntries()))

    const folderProfile = path.join(root, 'profile-folder')
    const installedFolder = await installLocalPluginFolder(folder, { profileRoot: folderProfile })
    assert.equal(installedFolder.pluginId, 'com.maxkonovalov.isometry')
    assert.equal(installedFolder.name, 'Isometry')
    await assertBuiltInstalled(path.join(folderProfile, 'plugins'), installedFolder.folderName)

    const zipProfile = path.join(root, 'profile-zip')
    const installedArchive = await installLocalPluginArchive(archive, { profileRoot: zipProfile })
    assert.equal(installedArchive.pluginId, 'com.maxkonovalov.isometry')
    assert.equal(installedArchive.name, 'Isometry')
    await assertBuiltInstalled(path.join(zipProfile, 'plugins'), installedArchive.folderName)

    const folderHost = createPluginDirectoryHost()
    const pickedFolder = await folderHost.take(folder)
    assert.equal(pickedFolder.manifestPath, 'Contents/Sketch/manifest.json')
    assert.deepEqual(pickedFolder.sketchFiles, ['__plugin.js'])
    assert.equal((await folderHost.read(pickedFolder.grant, ['__plugin.js'])).files['__plugin.js'], BUILT_PLUGIN)

    const archiveHost = createPluginDirectoryHost()
    const pickedArchive = await archiveHost.takeArchive(archive)
    assert.equal(pickedArchive.manifestPath, `${REPO_PREFIX}Isometry.sketchplugin/Contents/Sketch/manifest.json`)
    assert.deepEqual(pickedArchive.sketchFiles, ['__plugin.js'])
    assert.equal((await archiveHost.read(pickedArchive.grant, ['__plugin.js'])).files['__plugin.js'], BUILT_PLUGIN)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('#5608 multiple built Sketch bundles and tied manifests reject instead of guessing', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-manifest-ambiguity-5608-'))
  try {
    const multiple = path.join(root, 'multiple')
    await writeRepoFolder(multiple, {
      'Repo/src/manifest.json': SOURCE_MANIFEST,
      'Repo/A.sketchplugin/Contents/Sketch/manifest.json': BUILT_MANIFEST,
      'Repo/A.sketchplugin/Contents/Sketch/__plugin.js': BUILT_PLUGIN,
      'Repo/B.sketchplugin/Contents/Sketch/manifest.json': JSON.stringify({
        name: 'Other', identifier: 'com.example.other', commands: [{ name: 'Run', identifier: 'run', script: 'run.js' }],
      }),
      'Repo/B.sketchplugin/Contents/Sketch/run.js': 'function onRun() {}',
    })
    const multipleArchive = path.join(root, 'multiple.zip')
    await writeFile(multipleArchive, buildZip({
      'Repo/src/manifest.json': SOURCE_MANIFEST,
      'Repo/A.sketchplugin/Contents/Sketch/manifest.json': BUILT_MANIFEST,
      'Repo/A.sketchplugin/Contents/Sketch/__plugin.js': BUILT_PLUGIN,
      'Repo/B.sketchplugin/Contents/Sketch/manifest.json': JSON.stringify({
        name: 'Other', identifier: 'com.example.other', commands: [{ name: 'Run', identifier: 'run', script: 'run.js' }],
      }),
      'Repo/B.sketchplugin/Contents/Sketch/run.js': 'function onRun() {}',
    }))

    const tied = path.join(root, 'tied')
    await writeRepoFolder(tied, {
      'a/manifest.json': JSON.stringify({ name: 'A', id: 'local.a.5608', api: '1.0.0', main: 'code.js' }),
      'a/code.js': 'figma.closePlugin()',
      'b/manifest.json': JSON.stringify({ name: 'B', id: 'local.b.5608', api: '1.0.0', main: 'code.js' }),
      'b/code.js': 'figma.closePlugin()',
    })
    const tiedArchive = path.join(root, 'tied.zip')
    await writeFile(tiedArchive, buildZip({
      'a/manifest.json': JSON.stringify({ name: 'A', id: 'local.a.5608', api: '1.0.0', main: 'code.js' }),
      'a/code.js': 'figma.closePlugin()',
      'b/manifest.json': JSON.stringify({ name: 'B', id: 'local.b.5608', api: '1.0.0', main: 'code.js' }),
      'b/code.js': 'figma.closePlugin()',
    }))

    const profile = path.join(root, 'profile')
    for (const candidate of [multiple, tied]) {
      await assert.rejects(() => installLocalPluginFolder(candidate, { profileRoot: profile }), error => error.code === 'PLUGIN_INSTALL_INVALID')
    }
    for (const candidate of [multipleArchive, tiedArchive]) {
      await assert.rejects(() => installLocalPluginArchive(candidate, { profileRoot: profile }), error => error.code === 'PLUGIN_INSTALL_INVALID')
    }
    const host = createPluginDirectoryHost()
    for (const candidate of [multiple, tied]) {
      await assert.rejects(() => host.take(candidate), /manifest\.json/)
    }
    for (const candidate of [multipleArchive, tiedArchive]) {
      await assert.rejects(() => host.takeArchive(candidate), /manifest\.json/)
    }
    await assert.rejects(() => lstat(path.join(profile, 'plugins')))
    assert.deepEqual((await readdir(root)).sort(), ['multiple', 'multiple.zip', 'tied', 'tied.zip'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('#5608 manifest selection keeps path, symlink, and manifest-size boundaries', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-manifest-security-5608-'))
  try {
    const profile = path.join(root, 'profile')
    const outside = path.join(root, 'outside')
    await mkdir(outside, { recursive: true })
    await writeFile(path.join(outside, 'secret.js'), 'secret()')

    const linked = path.join(root, 'linked')
    await writeRepoFolder(linked)
    await symlink(path.join(outside, 'secret.js'), path.join(linked, ...REPO_PREFIX.split('/'), 'Isometry.sketchplugin', 'Contents', 'Sketch', 'escape.js'))
    await assert.rejects(() => installLocalPluginFolder(linked, { profileRoot: profile }), error => error.code === 'PLUGIN_INSTALL_INVALID')
    const linkedHost = createPluginDirectoryHost()
    const linkedPicked = await linkedHost.take(linked)
    assert.deepEqual(linkedPicked.sketchFiles, ['__plugin.js'])
    await assert.rejects(() => linkedHost.read(linkedPicked.grant, ['escape.js']), /not declared/)

    const largeManifest = JSON.stringify({
      name: 'Too Large', identifier: 'com.example.too-large', commands: [{ name: 'Run', identifier: 'run', script: 'run.js' }],
      padding: 'x'.repeat(PLUGIN_MANIFEST_BYTES * 4 + 1024),
    })
    const oversizedFolder = path.join(root, 'oversized')
    await writeRepoFolder(oversizedFolder, {
      'Repo/src/manifest.json': SOURCE_MANIFEST,
      'Repo/Large.sketchplugin/Contents/Sketch/manifest.json': largeManifest,
      'Repo/Large.sketchplugin/Contents/Sketch/run.js': 'function onRun() {}',
    })
    await assert.rejects(() => installLocalPluginFolder(oversizedFolder, { profileRoot: profile }), error => error.code === 'PLUGIN_INSTALL_INVALID')
    await assert.rejects(() => createPluginDirectoryHost().take(oversizedFolder), error => error.code === 'PLUGIN_MANIFEST_TOO_LARGE' || /manifest/.test(error.message))

    const oversizedArchive = path.join(root, 'oversized.zip')
    await writeFile(oversizedArchive, buildZip({
      'Repo/src/manifest.json': SOURCE_MANIFEST,
      'Repo/Large.sketchplugin/Contents/Sketch/manifest.json': largeManifest,
      'Repo/Large.sketchplugin/Contents/Sketch/run.js': 'function onRun() {}',
    }))
    await assert.rejects(() => installLocalPluginArchive(oversizedArchive, { profileRoot: profile }), error => error.code === 'PLUGIN_INSTALL_INVALID')
    await assert.rejects(() => createPluginDirectoryHost().takeArchive(oversizedArchive), /Invalid plugin manifest/)

    const traversalArchive = path.join(root, 'traversal.zip')
    await writeFile(traversalArchive, buildZip({
      ...repoEntries(),
      '../escape.js': 'bad()',
    }))
    await assert.rejects(() => installLocalPluginArchive(traversalArchive, { profileRoot: profile }), error => error.code === 'PLUGIN_INSTALL_INVALID')
    await assert.rejects(() => createPluginDirectoryHost().takeArchive(traversalArchive), /unsafe|Invalid/)
    await assert.rejects(() => lstat(path.join(profile, 'plugins')))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
