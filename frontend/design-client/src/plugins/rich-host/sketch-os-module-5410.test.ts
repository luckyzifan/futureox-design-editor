import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank } from '../../model'
import { openPlugin } from './runtime'
import { buildSketchPluginBundle, parseSketchManifest } from './sketch-plugin'

const editors: Editor[] = []
afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
})

function editor() {
  const value = new Editor(blank('Sketch os module regression'))
  editors.push(value)
  return value
}

function sketchBundle(id: string, script: string) {
  const manifest = parseSketchManifest({
    name: id,
    identifier: id,
    commands: [{ name: 'About', identifier: 'showAbout', script: 'main.js', handler: 'showAbout' }],
  })
  return buildSketchPluginBundle(manifest, new Map([['main.js', script]]))
}

describe('#5410 Sketch guest os module compatibility', () => {
  it('loads a packaged plugin dependency requiring os and runs the SVGO-style About flow with restricted values', async () => {
    const forbidden = [
      'homedir', 'tmpdir', 'hostname', 'networkInterfaces', 'userInfo',
      'cpus', 'totalmem', 'freemem', 'uptime', 'loadavg', 'constants',
    ]
    const notifications: string[] = []
    const run = await openPlugin(
      editor(),
      sketchBundle('com.test.svgo-os-about', `
        const os = require('os')
        const nodeOs = require('node:os')
        const dialog = require('@skpm/dialog')

        function showAbout() {
          const forbidden = ${JSON.stringify(forbidden)}
          const blocked = {}
          for (let i = 0; i < forbidden.length; i++) {
            const name = forbidden[i]
            let failed = false
            try { os[name]() } catch (_error) { failed = true }
            blocked[name] = os[name] === undefined && failed
          }
          const info = {
            sameAlias: os === nodeOs,
            eol: os.EOL,
            platform: os.platform(),
            type: os.type(),
            arch: os.arch(),
            release: os.release(),
            keys: Object.keys(os).sort(),
            nullPrototype: Object.getPrototypeOf(os) === null,
            frozen: Object.isFrozen(os),
            blocked: blocked,
          }
          const response = dialog.showMessageBox({
            message: 'About SVGO Compressor',
            detail: 'SVGO optimization EOL default: ' + (os.EOL === '\\r\\n' ? 'crlf' : 'lf'),
          })
          figma.closePlugin(JSON.stringify({ info: info, response: response }))
        }
        module.exports = showAbout
      `),
      { command: 'showAbout', onNotify: message => notifications.push(message) },
    )
    expect(run.closed).toBe(true)
    expect(notifications).toEqual(['About SVGO Compressor'])
    expect(JSON.parse(run.closeMessage)).toEqual({
      info: {
        sameAlias: true,
        eol: '\n',
        platform: 'darwin',
        type: 'Darwin',
        arch: 'arm64',
        release: '23.0.0',
        keys: ['EOL', 'arch', 'platform', 'release', 'type'],
        nullPrototype: true,
        frozen: true,
        blocked: Object.fromEntries(forbidden.map(name => [name, true])),
      },
      response: { response: 0 },
    })
    run.close()
  })

  it('keeps the os module immutable so plugins cannot attach host or brute-force properties', async () => {
    const run = await openPlugin(editor(), sketchBundle('com.test.svgo-os-readonly', `
      'use strict'
      function showAbout() {
        const os = require('os')
        let addFailed = false
        try { os.homedir = function () { return '/Users/private' } } catch (_error) { addFailed = true }
        let redefineFailed = false
        try { Object.defineProperty(os, 'hostname', { value: function () { return 'host' } }) } catch (_error) { redefineFailed = true }
        let deleteFailed = false
        try { delete os.EOL } catch (_error) { deleteFailed = true }
        figma.closePlugin(JSON.stringify({
          addFailed: addFailed,
          redefineFailed: redefineFailed,
          deleteFailed: deleteFailed,
          homedir: typeof os.homedir,
          hostname: typeof os.hostname,
          eol: os.EOL,
        }))
      }
      module.exports = showAbout
    `), { command: 'showAbout' })
    expect(JSON.parse(run.closeMessage)).toEqual({
      addFailed: true,
      redefineFailed: true,
      deleteFailed: true,
      homedir: 'undefined',
      hostname: 'undefined',
      eol: '\n',
    })
    run.close()
  })
})
