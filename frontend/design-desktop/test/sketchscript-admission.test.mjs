import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { installLocalPluginFolder, scanDeclaredPlugins } from '../src/plugin-package.mjs'

test('desktop installs and scans a declared .sketchscript source and its CocoaScript helper', async () => {
  const root = await mkdtemp(join(tmpdir(), 'futureox-sketchscript-test-'))
  try {
    const source = join(root, 'source.sketchplugin')
    const scripts = join(source, 'Contents', 'Sketch')
    const profileRoot = join(root, 'profile')
    await mkdir(scripts, { recursive: true })
    await writeFile(join(scripts, 'manifest.json'), JSON.stringify({
      name: 'SketchScript admission',
      identifier: 'local.sketchscript.admission',
      commands: [{ identifier: 'run', name: 'Run', script: 'command.sketchscript' }],
    }))
    await writeFile(join(scripts, 'command.sketchscript'), "@import 'helper.cocoascript'\nfunction onRun() {}")
    await writeFile(join(scripts, 'helper.cocoascript'), 'const value = 1')
    await installLocalPluginFolder(source, { profileRoot })
    const result = await scanDeclaredPlugins(join(profileRoot, 'plugins'))
    assert.equal(result.plugins.length, 1)
    assert.equal(result.skipped, 0)
    assert.equal(result.plugins[0].id, 'local.sketchscript.admission')
    assert.deepEqual(result.plugins[0].sketchFiles, ['command.sketchscript', 'helper.cocoascript'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
