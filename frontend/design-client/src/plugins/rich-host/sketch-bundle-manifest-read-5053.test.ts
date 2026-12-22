import { strToU8, zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { encodeDocumentBinary } from '../../kernel/binfmt'
import { blank } from '../../model'
import { openPlugin, pluginBundleFromFiles, pluginBundleFromZip, type PluginFile } from './index'
import { resolveSketchBundleFilePath, SKETCH_BUNDLE_FILE_READ_MAX_BYTES } from './sketch-bundle-files'
import { buildSketchPluginBundle } from './sketch-plugin'

const editors: Editor[] = []
afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
})

function makeEditor() {
  const editor = new Editor(blank('Sketch bundle manifest read #5053'))
  editors.push(editor)
  return editor
}

function folderFiles(entries: Record<string, Uint8Array>): PluginFile[] {
  return Object.entries(entries).map(([name, bytes]) => ({
    name,
    webkitRelativePath: name,
    size: bytes.byteLength,
    text: async () => new TextDecoder().decode(bytes),
    arrayBuffer: async () => bytes.slice().buffer,
  }))
}

const SYMBOL_SPACER_MANIFEST = {
  name: 'Symbol Spacer',
  description: 'Keep spacing consistent — 中文测试',
  author: 'November Five',
  version: '0.1.3',
  identifier: 'co.novemberfive.sketch.symbol-spacer',
  compatibleVersion: '49',
  bundleVersion: 1,
  commands: [
    { name: 'Reset', identifier: 'reset', script: 'main.js', handler: 'onReset' },
    { name: 'Nested Check', identifier: 'nested', script: 'sub/cmd.js', handler: 'onNested' },
  ],
}

describe('Sketch in-bundle NSData + NSJSONSerialization read-only compatibility (#5053)', () => {
  it('resolves only strictly contained Contents/Sketch and Contents/Resources virtual paths', () => {
    expect(resolveSketchBundleFilePath('Contents/Sketch/manifest.json')).toBe('Contents/Sketch/manifest.json')
    expect(resolveSketchBundleFilePath('Contents/Sketch/sub/../manifest.json')).toBe('Contents/Sketch/manifest.json')
    expect(resolveSketchBundleFilePath('Contents/Sketch/../Resources/defaults.json')).toBe('Contents/Resources/defaults.json')
    expect(resolveSketchBundleFilePath('sketch-bundle-resource:defaults.json')).toBe('Contents/Resources/defaults.json')

    for (const escaped of [
      '',
      '   ',
      '/etc/passwd',
      '/Contents/Sketch/manifest.json',
      '~/Library/Preferences/com.example.plist',
      'file:///etc/passwd',
      'C:\\Windows\\win.ini',
      '../../secret',
      'Contents/Sketch/../../etc/passwd',
      'Contents/Sketch/../../../secret',
      'Contents/Resources/../../manifest.json',
      'Contents/Other/file.json',
      'Contents/Sketch/__proto__/x.json',
      'Contents/Sketch/._manifest.json',
      'Contents/Sketch/manifest.json\0.txt',
    ]) {
      expect(resolveSketchBundleFilePath(escaped), escaped).toBeNull()
    }
  })

  it.each(['zip', 'folder'] as const)('reads bundled manifest.json and sibling resources via NSData + NSJSONSerialization without mutating FD (%s)', async format => {
    const prefix = 'Symbol Spacer.sketchplugin/'
    const entries: Record<string, Uint8Array> = {
      [prefix + 'Contents/Sketch/manifest.json']: strToU8(JSON.stringify(SYMBOL_SPACER_MANIFEST)),
      [prefix + 'Contents/Resources/defaults.json']: strToU8(JSON.stringify({ spacing: 16, mode: 'horizontal', __proto__: { polluted: true } })),
      [prefix + 'Contents/Sketch/main.js']: strToU8(`
        function onReset(context) {
          var dir = context.scriptPath.stringByDeletingLastPathComponent()
          var manifestPath = dir + '/manifest.json'
          var data = NSData.dataWithContentsOfFile(manifestPath)
          var parsed = NSJSONSerialization.JSONObjectWithData_options_error(data, 0, null)
          var decoded = NSString.alloc().initWithData_encoding(data, NSUTF8StringEncoding)
          var resData = NSData.dataWithContentsOfFile(dir + '/../Resources/defaults.json')
          var resJson = NSJSONSerialization.JSONObjectWithData_options_error(resData, NSJSONReadingMutableContainers, null)
          var fm = NSFileManager.defaultManager()
          figma.ui.postMessage({
            name: parsed.name,
            version: parsed.version,
            identifier: parsed.objectForKey('identifier'),
            description: parsed.description,
            commandCount: parsed.commands.length,
            dataLength: data.length(),
            decodedMatches: decoded.indexOf('"0.1.3"') >= 0,
            resSpacing: resJson.spacing,
            polluted: ({}).polluted === true,
            existsManifest: fm.fileExistsAtPath(manifestPath),
            existsEtcPasswd: fm.fileExistsAtPath('/etc/passwd'),
            existsHomePrefs: fm.fileExistsAtPath(NSHomeDirectory() + '/Library/Preferences/symbol-spacer.json'),
          })
        }
      `),
      [prefix + 'Contents/Sketch/sub/cmd.js']: strToU8(`
        function onNested(context) {
          var dir = context.scriptPath.stringByDeletingLastPathComponent()
          var data = NSData.dataWithContentsOfFile(dir + '/../manifest.json')
          var parsed = NSJSONSerialization.JSONObjectWithData_options_error(data, 0, null)
          console.log(JSON.stringify({ dir: String(dir), version: parsed.version }))
        }
      `),
    }

    const bundle = format === 'zip'
      ? pluginBundleFromZip(zipSync(entries))
      : await pluginBundleFromFiles(folderFiles(entries))

    const editor = makeEditor()
    const beforeFd = encodeDocumentBinary(editor.authoredDocument)

    const posted: unknown[] = []
    const run1 = await openPlugin(editor, bundle, { command: 'reset', onPostMessage: msg => posted.push(msg) })
    try {
      expect(posted).toEqual([{
        name: 'Symbol Spacer',
        version: '0.1.3',
        identifier: 'co.novemberfive.sketch.symbol-spacer',
        description: 'Keep spacing consistent — 中文测试',
        commandCount: 2,
        dataLength: expect.any(Number),
        decodedMatches: true,
        resSpacing: 16,
        polluted: false,
        existsManifest: true,
        existsEtcPasswd: false,
        existsHomePrefs: false,
      }])
    } finally {
      run1.close()
    }

    const run2 = await openPlugin(editor, bundle, { command: 'nested' })
    try {
      expect(JSON.parse(run2.logs[0])).toEqual({
        dir: 'Contents/Sketch/sub',
        version: '0.1.3',
      })
    } finally {
      run2.close()
    }

    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
    expect(editor.canUndo).toBe(false)
  })

  it('fails closed on absolute host paths, traversal escapes, missing files, invalid NSData, and oversized reads', async () => {
    const editor = makeEditor()
    const beforeFd = encodeDocumentBinary(editor.authoredDocument)

    const runAttempt = (body: string, resources?: Map<string, Uint8Array>) => {
      const bundle = buildSketchPluginBundle(
        {
          name: 'Security Probe',
          identifier: 'test.sketch.bundle.security',
          commands: [{ name: 'Probe', identifier: 'probe', script: 'main.js', handler: 'onRun' }],
        },
        new Map([['main.js', `function onRun(context) { ${body} }`]]),
        resources,
      )
      return openPlugin(editor, bundle)
    }

    await expect(runAttempt("NSData.dataWithContentsOfFile('/etc/passwd')"))
      .rejects.toMatchObject({ code: 'invalid_value' })
    await expect(runAttempt("NSData.dataWithContentsOfFile('../../secret')"))
      .rejects.toMatchObject({ code: 'invalid_value' })
    await expect(runAttempt("NSData.dataWithContentsOfFile(context.scriptPath.stringByDeletingLastPathComponent() + '/../../etc/passwd')"))
      .rejects.toMatchObject({ code: 'invalid_value' })
    await expect(runAttempt("NSData.dataWithContentsOfFile('file:///etc/passwd')"))
      .rejects.toMatchObject({ code: 'invalid_value' })
    await expect(runAttempt("NSData.dataWithContentsOfFile(NSHomeDirectory() + '/Library/Preferences/user.json')"))
      .rejects.toMatchObject({ code: 'invalid_value' })
    await expect(runAttempt("NSData.dataWithContentsOfFile('Contents/Sketch/does-not-exist.json')"))
      .rejects.toMatchObject({ code: 'not_found' })
    await expect(runAttempt('NSJSONSerialization.JSONObjectWithData_options_error(null, 0, null)'))
      .rejects.toMatchObject({ code: 'invalid_value' })

    // Oversized in-bundle resource exceeds the 256 KiB NSData read cap and fails closed.
    const oversizedPayload = strToU8(JSON.stringify({ blob: 'a'.repeat(SKETCH_BUNDLE_FILE_READ_MAX_BYTES + 1024) }))
    expect(oversizedPayload.byteLength).toBeGreaterThan(SKETCH_BUNDLE_FILE_READ_MAX_BYTES)
    await expect(
      runAttempt(
        "NSData.dataWithContentsOfFile('Contents/Resources/oversized.json')",
        new Map([['oversized.json', oversizedPayload]]),
      ),
    ).rejects.toMatchObject({ code: 'plugin_limit' })

    // Malformed JSON returns null safely without throwing or polluting state.
    const invalidJsonRun = await runAttempt(
      "var d = NSData.dataWithContentsOfFile('Contents/Resources/bad.json'); console.log(String(NSJSONSerialization.JSONObjectWithData_options_error(d, 0, null)))",
      new Map([['bad.json', strToU8('{broken json')]]),
    )
    expect(invalidJsonRun.logs).toEqual(['null'])
    invalidJsonRun.close()

    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
    expect(editor.canUndo).toBe(false)
  })
})
