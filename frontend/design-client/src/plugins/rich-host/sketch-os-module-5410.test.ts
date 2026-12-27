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

describe('#5410 Sketch guest os, querystring, and SVGO About compatibility', () => {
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

  it('provides a bounded pure-JS querystring module for SVGO module loading', async () => {
    const run = await openPlugin(editor(), sketchBundle('com.test.svgo-querystring', `
      const qs = require('querystring')
      const nodeQs = require('node:querystring')
      function showAbout() {
        const parsed = qs.parse('a=1&a=2&b=hello+world&empty=&__proto__=safe')
        const customSep = nodeQs.parse('a:1;b:2', ';', ':')
        const many = Array.from({ length: 5000 }, function (_, i) { return 'k' + i + '=1' }).join('&')
        let oversized = ''
        try { qs.parse('x'.repeat(1024 * 1024 + 1)) } catch (error) { oversized = String(error.message) }
        figma.closePlugin(JSON.stringify({
          sameAlias: qs === nodeQs,
          frozen: Object.isFrozen(qs),
          keys: Object.keys(parsed),
          a: parsed.a,
          b: parsed.b,
          empty: parsed.empty,
          protoValue: parsed.__proto__,
          hasOwnProto: Object.prototype.hasOwnProperty.call(parsed, '__proto__'),
          nullPrototype: Object.getPrototypeOf(parsed) === null,
          encoded: qs.stringify({ x: 'a b', list: ['1', '2'], flag: true, n: 3 }),
          customSep: { a: customSep.a, b: customSep.b },
          aliases: qs.encode === qs.stringify && qs.decode === qs.parse &&
            qs.escape('a b') === 'a%20b' && qs.unescape('x%20y') === 'x y',
          maxKeys: Object.keys(qs.parse('a=1&b=2&c=3', { maxKeys: 2 })),
          boundedKeys: Object.keys(qs.parse(many)).length,
          hardCappedKeys: Object.keys(qs.parse(many, { maxKeys: 100000 })).length,
          oversized: oversized,
        }))
      }
      module.exports = showAbout
    `), { command: 'showAbout' })
    expect(JSON.parse(run.closeMessage)).toEqual({
      sameAlias: true,
      frozen: true,
      keys: ['a', 'b', 'empty', '__proto__'],
      a: ['1', '2'],
      b: 'hello world',
      empty: '',
      protoValue: 'safe',
      hasOwnProto: true,
      nullPrototype: true,
      encoded: 'x=a%20b&list=1&list=2&flag=true&n=3',
      customSep: { a: '1', b: '2' },
      aliases: true,
      maxKeys: ['a', 'b'],
      boundedKeys: 1000,
      hardCappedKeys: 4096,
      oversized: 'plugin_limit: querystring input exceeds host limit',
    })
    run.close()
  })

  it('runs an SVGO-style About command through bundled NSAlert compatibility without native UI', async () => {
    const notifications: string[] = []
    const manifest = parseSketchManifest({
      name: 'SVGO Compressor About fixture',
      identifier: 'com.sketchapp.plugins.svgo-compressor',
      commands: [{
        name: 'About SVGO Compressor',
        identifier: 'svgCompress',
        script: 'main.js',
        handlers: { run: 'showAbout', actions: { ExportSlices: 'compress', Export: 'compress' } },
      }],
    })
    const bundle = buildSketchPluginBundle(manifest, new Map([['main.js', `
      const querystring = require('querystring')
      function showAbout() {
        const alert = NSAlert.alloc().init()
        alert.messageText = 'About SVGO Compressor'
        alert.informativeText = 'This Plugin uses SVGO to compress ' + querystring.parse('target=svg').target + ' assets.'
        if (typeof __command !== 'undefined' && __command.pluginBundle() && __command.pluginBundle().icon()) {
          alert.icon = __command.pluginBundle().icon()
        } else {
          const icon = NSImage.imageNamed('plugins')
          if (icon) alert.icon = icon
        }
        const returnCode = alert.runModal()
        alert.showsSuppressionButton = true
        alert.suppressionButton().title = 'Do not show again'
        alert.suppressionButton().state = NSOnState
        const checkboxChecked = alert.suppressionButton().state() == NSOnState
        alert.suppressionButton().state = NSOffState
        const checkboxOff = alert.suppressionButton().state() == NSOnState
        figma.closePlugin(JSON.stringify({
          returnCode: returnCode,
          checkboxChecked: checkboxChecked,
          checkboxOff: checkboxOff,
          messageText: alert.messageText,
          informativeText: alert.informativeText,
          suppressionTitle: String(alert.suppressionButton().title),
          icon: alert.icon,
        }))
      }
      module.exports = showAbout
    `]]))
    const run = await openPlugin(editor(), bundle, {
      command: 'svgCompress',
      onNotify: message => notifications.push(message),
    })
    expect(run.closed).toBe(true)
    expect(notifications).toEqual([
      'About SVGO Compressor: This Plugin uses SVGO to compress svg assets.',
    ])
    expect(JSON.parse(run.closeMessage)).toEqual({
      returnCode: 1000,
      checkboxChecked: true,
      checkboxOff: false,
      messageText: 'About SVGO Compressor',
      informativeText: 'This Plugin uses SVGO to compress svg assets.',
      suppressionTitle: 'Do not show again',
      icon: null,
    })
    run.close()
  })
})
