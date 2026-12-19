import { afterEach, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank } from '../../model'
import { openPlugin } from './runtime'
import { buildSketchPluginBundle } from './sketch-plugin'

const editors: Editor[] = []
afterEach(() => { for (const editor of editors.splice(0)) editor.dispose() })

function editor() {
  const value = new Editor(blank('Sketch process bridge'))
  editors.push(value)
  return value
}

const manifest = {
  name: 'Process bridge fixture',
  identifier: 'fixture.process',
  commands: [{ identifier: 'run', name: 'Run', script: 'command.js', handler: 'onRun' }],
}

function bundle(script: string, resources: Record<string, Uint8Array> = {}) {
  return buildSketchPluginBundle(manifest, new Map([['command.js', script]]), new Map(Object.entries(resources)))
}

it('exposes portable packaged resource path objects and rejects traversal components', async () => {
  const run = await openPlugin(editor(), bundle(`
    const sketch = require('sketch')
    function onRun(context) {
      const url = context.plugin.urlForResourceNamed('art\\\\mark.png')
      const same = context.plugin.urlForResourceNamed('art/mark.png')
      const appended = url.stringByAppendingPathComponent('nested/data.txt')
      const childUrl = url.URLByAppendingPathComponent('nested/data.txt')
      let escaped = ''
      try { url.stringByAppendingPathComponent('../secret') } catch (error) { escaped = String(error.message) }
      figma.closePlugin(JSON.stringify({
        path: url.path(), same: same.path(), string: String(url), absolute: url.absoluteString(),
        last: url.lastPathComponent(), ext: url.pathExtension(), parent: url.stringByDeletingLastPathComponent(),
        appended, child: childUrl.path(), missing: context.plugin.urlForResourceNamed('missing.png'), escaped,
      }))
    }`, { 'art/mark.png': new Uint8Array([1, 2, 3]) }))
  expect(JSON.parse(run.closeMessage)).toEqual({
    path: 'Contents/Resources/art/mark.png',
    same: 'Contents/Resources/art/mark.png',
    string: 'Contents/Resources/art/mark.png',
    absolute: 'file:///Contents/Resources/art/mark.png',
    last: 'mark.png', ext: 'png', parent: 'Contents/Resources/art',
    appended: 'Contents/Resources/art/mark.png/nested/data.txt',
    child: 'Contents/Resources/art/mark.png/nested/data.txt',
    missing: null, escaped: 'Invalid resource path component',
  })
  run.close()
})

it('only executes admitted bundle resources and supports a host-owned process runner', async () => {
  const resource = { 'tool/run.js': new TextEncoder().encode('#!/usr/bin/env node\nprocess.stdout.write("offline")\n') }
  const offline = await openPlugin(editor(), bundle(`
    const { execSync } = require('@skpm/child_process')
    function onRun(context) {
      const tool = context.plugin.urlForResourceNamed('tool/run.js').path()
      figma.closePlugin(JSON.stringify({ out: execSync(tool + ' one "two words"', { encoding: 'utf8' }) }))
    }`, resource))
  expect(JSON.parse(offline.closeMessage)).toEqual({ out: 'offline' })
  offline.close()

  const calls: unknown[] = []
  const hosted = await openPlugin(editor(), bundle(`
    const { execFileSync } = require('child_process')
    function onRun(context) {
      const tool = context.plugin.urlForResourceNamed('tool/run.js').path()
      figma.closePlugin(hostedOut())
      function hostedOut() { return execFileSync(tool, ['host', 'args'], { encoding: 'utf8' }) }
    }`, resource), {
    runSketchCommand: request => {
      calls.push(request)
      return { status: 0, stdout: 'host-ok', stderr: '' }
    },
  })
  expect(hosted.closeMessage).toBe('host-ok')
  expect(calls).toEqual([{ file: 'Contents/Resources/tool/run.js', args: ['host', 'args'], encoding: 'utf8' }])
  hosted.close()

  await expect(openPlugin(editor(), bundle(`
    const { execSync } = require('@skpm/child_process')
    function onRun() { execSync('/bin/echo outside') }`))).rejects.toThrow(/Only files bundled in Contents\/Resources/)
  await expect(openPlugin(editor(), bundle(`
    const { execSync } = require('@skpm/child_process')
    function onRun() { execSync('Contents/Resources/tool/run.js && /bin/sh') }`, resource))).rejects.toThrow(/shell pipelines/)
})
