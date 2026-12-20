import { strToU8, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { defaultColorSettings } from '../../color'
import { Editor } from '../../engine'
import { encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node, paint, type DesignDocument } from '../../model'
import { figmaDocumentColorProfile } from './document-color-profile'
import { openPlugin, parsePluginManifest, pluginBundleFromZip, type PluginBundle } from './index'

const editors: Editor[] = []
function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}
function disposeEditors() {
  for (const editor of editors.splice(0)) editor.dispose()
}

function figmaZip(code: string, extraManifest: Record<string, unknown> = {}, extraFiles: Record<string, Uint8Array> = {}) {
  return zipSync({
    'manifest.json': strToU8(JSON.stringify({
      name: 'Polychrom Local Regression',
      id: '1281280685402026529',
      api: '1.0.0',
      main: 'code.js',
      editorType: ['figma'],
      networkAccess: { allowedDomains: ['none'] },
      ...extraManifest,
    })),
    'code.js': strToU8(code),
    ...extraFiles,
  })
}

function profileFixture(profile: 'unmanaged' | 'srgb' | 'p3') {
  const doc = blank(`Polychrom ${profile}`)
  const background = node('rectangle', 0, 0, 200, 200)
  background.name = 'Background'
  background.fills = [paint('#ffffff')]
  const foreground = node('rectangle', 40, 40, 80, 80)
  foreground.name = 'Foreground'
  foreground.fills = [paint('#000000')]
  doc.nodes = { [background.id]: background, [foreground.id]: foreground }
  doc.pages[0].children = [background.id, foreground.id]
  if (profile !== 'unmanaged') {
    doc.schemaVersion = 3
    doc.rasterProfile = 'figma'
    doc.colorManagement = {
      ...defaultColorSettings(),
      documentSpace: profile === 'p3' ? 'display-p3' : 'srgb',
    }
  }
  const expected = profile === 'unmanaged' ? 'LEGACY' : profile === 'srgb' ? 'SRGB' : 'DISPLAY_P3'
  return { doc, background, foreground, expected }
}

/** Original Polychrom controller flow: run/selectionchange/documentchange all post the selection payload, which reads figma.root.documentColorProfile. */
async function polychromSelectionBundle(): Promise<PluginBundle> {
  const main = `
    figma.skipInvisibleInstanceChildren = true
    figma.showUI(__html__, { height: 260, width: 328 })

    function buildMessagePayload(selection) {
      if (selection.length === 0) {
        return { colorSpace: figma.root.documentColorProfile, selectedNodePairs: [] }
      }
      if (selection.length === 2) {
        return {
          colorSpace: figma.root.documentColorProfile,
          selectedNodePairs: [{
            blendMode: 'NORMAL',
            children: selection.map(function (node, index) {
              return {
                blendMode: node.blendMode,
                children: [],
                fills: node.fills,
                id: node.id,
                isSelected: index === 1,
                name: node.name,
                nestingLevel: 1,
                parents: [figma.currentPage],
              }
            }),
            fills: [],
            id: 'two-nodes-selection-pair',
            name: 'two-nodes-selection-pair',
            nestingLevel: 0,
            parents: [],
          }],
        }
      }
      return {
        colorSpace: figma.root.documentColorProfile,
        selectedNodePairs: selection.map(function (node) {
          return { id: node.id, name: node.name, isSelected: true }
        }),
      }
    }

    function sendSelectionDataToUi() {
      try {
        var currentSelection = figma.currentPage.selection
        var messagePayload = buildMessagePayload(currentSelection)
        figma.ui.postMessage({ payload: messagePayload, type: 'Polychrom_SelectionChange' })
      } catch (error) {
        figma.ui.postMessage({
          payload: { colorSpace: figma.root.documentColorProfile, selectedNodePairs: [] },
          type: 'Polychrom_SelectionChange',
        })
      }
    }

    figma.on('selectionchange', sendSelectionDataToUi)
    figma.on('run', sendSelectionDataToUi)
    figma.on('documentchange', sendSelectionDataToUi)
  `
  return pluginBundleFromZip(figmaZip(main, { ui: 'ui.html' }, {
    'ui.html': strToU8('<p>Polychrom local panel placeholder</p>'),
  }))
}

function postMessageBundle(main: string, extraManifest: Record<string, unknown> = {}) {
  return pluginBundleFromZip(figmaZip(main, extraManifest))
}

describe('Figma Polychrom document color profile (#4428)', () => {
  it('maps host color management profiles and fails closed on unsupported managed spaces', () => {
    expect(figmaDocumentColorProfile(blank('Unmanaged'))).toBe('LEGACY')

    const importedSrgb = blank('Imported sRGB')
    importedSrgb.designSystem = {
      collections: {},
      variables: {},
      activeModes: {},
      styles: {},
      libraries: {},
      sketchContainers: { figDocument: { source: 'figma', colorProfile: 'SRGB' } },
    }
    expect(figmaDocumentColorProfile(importedSrgb)).toBe('SRGB')

    const managedSrgb = blank('Managed sRGB')
    managedSrgb.colorManagement = defaultColorSettings()
    expect(figmaDocumentColorProfile(managedSrgb)).toBe('SRGB')

    const displayP3 = blank('Display P3')
    displayP3.colorManagement = { ...defaultColorSettings(), documentSpace: 'display-p3' }
    expect(figmaDocumentColorProfile(displayP3)).toBe('DISPLAY_P3')

    const rec2020 = blank('Rec.2020')
    rec2020.colorManagement = { ...defaultColorSettings(), documentSpace: 'rec2020' }
    expect(figmaDocumentColorProfile(rec2020)).toBeNull()
  })

  it.each(['unmanaged', 'srgb', 'p3'] as const)(
    'includes colorSpace in every Polychrom_SelectionChange message for %s documents without mutating the document',
    async profile => {
      const { doc, background, foreground, expected } = profileFixture(profile)
      const editor = makeEditor(doc)
      try {
        const before = encodeDocumentBinary(editor.authoredDocument)
        const revision = editor.state.version
        const messages: unknown[] = []
        const bundle = await polychromSelectionBundle()
        const run = await openPlugin(editor, bundle, { onPostMessage: message => messages.push(message) })
        try {
          expect(run.ui?.width).toBe(328)
          expect(run.ui?.height).toBe(260)
          expect(messages).toHaveLength(1)
          const assertLastMessage = (selectionCount: number) => {
            const message = messages.at(-1) as {
              type?: unknown
              payload?: { colorSpace?: unknown; selectedNodePairs?: unknown[] }
            }
            expect(message.type).toBe('Polychrom_SelectionChange')
            expect(Object.prototype.hasOwnProperty.call(message.payload, 'colorSpace')).toBe(true)
            expect(message.payload?.colorSpace).toBe(expected)
            expect(message.payload?.selectedNodePairs).toHaveLength(selectionCount)
            return message.payload
          }
          assertLastMessage(0)

          editor.select([foreground.id])
          await run.emit('selectionchange')
          const single = assertLastMessage(1)
          expect(single?.selectedNodePairs?.[0]).toMatchObject({ id: foreground.id, name: 'Foreground' })

          editor.select([background.id, foreground.id])
          await run.emit('selectionchange')
          const pair = assertLastMessage(1)
          expect(pair?.selectedNodePairs?.[0]).toMatchObject({ id: 'two-nodes-selection-pair' })

          editor.select([])
          await run.emit('selectionchange')
          assertLastMessage(0)

          for (const message of messages) {
            const payload = (message as { payload?: { colorSpace?: unknown } }).payload
            expect(payload?.colorSpace).toBe(expected)
          }
        } finally {
          run.close()
        }
        expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
        expect(editor.state.version).toBe(revision)
        expect(editor.canUndo).toBe(false)
      } finally {
        disposeEditors()
      }
    },
  )

  it('exposes read-only documentColorProfile on root, currentPage and page proxies and rejects writes', async () => {
    const { doc, expected } = profileFixture('p3')
    const editor = makeEditor(doc)
    try {
      const before = encodeDocumentBinary(editor.authoredDocument)
      const revision = editor.state.version
      const run = await openPlugin(editor, await postMessageBundle(`
        const pages = figma.root.children
        const report = {
          root: figma.root.documentColorProfile,
          currentPage: figma.currentPage.documentColorProfile,
          childPage: pages[0].documentColorProfile,
          byId: figma.getNodeById(figma.currentPage.id).documentColorProfile,
          hasRoot: 'documentColorProfile' in figma.root,
          hasCurrentPage: 'documentColorProfile' in figma.currentPage,
          hasChildPage: 'documentColorProfile' in pages[0],
        }
        const failures = []
        for (const entry of [['root', figma.root], ['currentPage', figma.currentPage], ['childPage', pages[0]]]) {
          try {
            entry[1].documentColorProfile = 'LEGACY'
            failures.push(entry[0] + ':accepted')
          } catch (error) {
            failures.push(entry[0] + ':' + String(error && error.message || error))
          }
        }
        report.afterRoot = figma.root.documentColorProfile
        report.afterCurrentPage = figma.currentPage.documentColorProfile
        figma.closePlugin(JSON.stringify({ report, failures }))
      `))
      try {
        expect(run.closed).toBe(true)
        const out = JSON.parse(String(run.closeMessage)) as {
          report: Record<string, unknown>
          failures: string[]
        }
        expect(out.report).toEqual({
          root: expected,
          currentPage: expected,
          childPage: expected,
          byId: expected,
          hasRoot: true,
          hasCurrentPage: true,
          hasChildPage: true,
          afterRoot: expected,
          afterCurrentPage: expected,
        })
        expect(out.failures).toHaveLength(3)
        for (const failure of out.failures) {
          expect(failure).toContain('unsupported_api')
          expect(failure).toContain('read-only')
        }
      } finally {
        run.close()
      }
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
      expect(editor.state.version).toBe(revision)
      expect(editor.canUndo).toBe(false)
    } finally {
      disposeEditors()
    }
  })

  it('fails closed for managed color spaces outside the Figma enum while keeping selection readable', async () => {
    const { doc, foreground } = profileFixture('srgb')
    doc.colorManagement = { ...defaultColorSettings(), documentSpace: 'rec2020' }
    const editor = makeEditor(doc)
    editor.select([foreground.id])
    try {
      const before = encodeDocumentBinary(editor.authoredDocument)
      const revision = editor.state.version
      const run = await openPlugin(editor, await postMessageBundle(`
        const selected = figma.currentPage.selection.map(function (node) { return node.name })
        let rootError = ''
        try { void figma.root.documentColorProfile } catch (error) { rootError = String(error && error.message || error) }
        let pageError = ''
        try { void figma.currentPage.documentColorProfile } catch (error) { pageError = String(error && error.message || error) }
        let writeError = ''
        try { figma.root.documentColorProfile = 'SRGB' } catch (error) { writeError = String(error && error.message || error) }
        figma.closePlugin(JSON.stringify({ selected, rootError, pageError, writeError }))
      `))
      try {
        const out = JSON.parse(String(run.closeMessage)) as {
          selected: string[]
          rootError: string
          pageError: string
          writeError: string
        }
        expect(out.selected).toEqual(['Foreground'])
        expect(out.rootError).toContain('unsupported_api')
        expect(out.pageError).toContain('unsupported_api')
        expect(out.writeError).toContain('unsupported_api')
        expect(out.writeError).toContain('read-only')
      } finally {
        run.close()
      }
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
      expect(editor.state.version).toBe(revision)
      expect(editor.canUndo).toBe(false)
    } finally {
      disposeEditors()
    }
  })

  it('keeps declared manifest permissions working alongside the new snapshot field', async () => {
    const { doc, expected } = profileFixture('srgb')
    const editor = makeEditor(doc)
    try {
      const manifest = parsePluginManifest({
        name: 'Polychrom permission probe',
        id: '1281280685402026530',
        api: '1.0.0',
        main: 'code.js',
        editorType: ['figma'],
        permissions: ['teamlibrary', 'currentuser', 'unknownFuturePermission'],
      })
      expect(manifest.permissionsIgnored).toEqual(['teamlibrary', 'currentuser', 'unknownFuturePermission'])
      const run = await openPlugin(editor, {
        manifest,
        ui: null,
        main: `
          const profile = figma.root.documentColorProfile
          figma.teamLibrary.getAvailableLibraryVariableCollectionsAsync().then(function (values) {
            figma.closePlugin(JSON.stringify({ profile, values }))
          }, function (error) {
            figma.closePlugin('denied:' + String(error && error.message || error))
          })
        `,
      })
      try {
        expect(JSON.parse(String(run.closeMessage))).toEqual({ profile: expected, values: [] })
      } finally {
        run.close()
      }
    } finally {
      disposeEditors()
    }
  })
})
