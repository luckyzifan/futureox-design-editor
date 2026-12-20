import { strToU8, zipSync } from 'fflate'
import { afterEach, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node } from '../../model'
import { pluginApiCoverage, pluginApiNotes } from './coverage'
import { openPlugin } from './index'
import { pluginBundleFromFiles, type PluginFile } from './load-folder'
import { pluginBundleFromZip } from './load-zip'
import { parsePluginManifest, pluginLaunchContext, type PluginBundle } from './manifest'

const editors: Editor[] = []
afterEach(() => { for (const editor of editors.splice(0)) editor.dispose() })

const TEXT_REVIEW_MESSAGE = 'Text Review mode is not available in Futureox Design'

// Official Figma plugin-samples text-review manifest and script (unmodified shape).
const officialManifest = {
  name: 'Text Review',
  id: '111111',
  api: '1.0.0',
  main: 'code.js',
  editorType: ['figma'],
  capabilities: ['textreview'],
  enableProposedApi: true,
  networkAccess: { allowedDomains: ['none'] },
  documentAccess: 'dynamic-page',
}
const officialCode = `if (figma.command === "textreview") {
  figma.on("textreview", ({ text }) => {
    const cleanText = text.replace(/✨Figma✨/g, "xxxxxxx");
    const matches = Array.from(cleanText.matchAll(/figma/gi));
    return matches.map((match) => ({
      start: match.index,
      end: match.index + match[0].length,
      suggestions: ["✨Figma✨"],
      color: "GREEN",
    }));
  });
} else {
  figma.notify("I am running like any other plugin!");
  figma.closePlugin();
}`

function reviewEditor() {
  const doc = blank('Text Review')
  const text = node('text', 10, 10, 240, 32)
  text.text = 'figma and ✨Figma✨'
  doc.nodes[text.id] = text
  doc.pages[0].children.push(text.id)
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([text.id])
  return editor
}

async function loadOfficial(packaging: 'zip' | 'directory'): Promise<PluginBundle> {
  const entries = { 'manifest.json': JSON.stringify(officialManifest), 'code.js': officialCode }
  if (packaging === 'zip') {
    return pluginBundleFromZip(zipSync(Object.fromEntries(
      Object.entries(entries).map(([name, text]) => [name, strToU8(text)]),
    )))
  }
  const files: PluginFile[] = Object.entries(entries).map(([name, text]) => ({
    name, webkitRelativePath: name, size: text.length, text: async () => text,
  }))
  return pluginBundleFromFiles(files)
}

function expectTextReviewUnavailable(run: () => unknown) {
  let failure: unknown
  try { run() } catch (error) { failure = error }
  expect(failure).toMatchObject({ code: 'unsupported_api', message: TEXT_REVIEW_MESSAGE })
}

it('rejects manifests declaring or launching Text Review instead of reporting normal compatibility', () => {
  const manifest = parsePluginManifest(officialManifest)
  expect(manifest.capabilities).toEqual(['textreview'])
  expectTextReviewUnavailable(() => pluginLaunchContext(manifest, 'default'))
  const ordinary = parsePluginManifest({ ...officialManifest, capabilities: [] })
  expectTextReviewUnavailable(() => pluginLaunchContext(ordinary, 'default', 'textreview'))
  expectTextReviewUnavailable(() => pluginLaunchContext(ordinary, 'textreview' as never))
  expect(pluginLaunchContext(ordinary, 'default')).toMatchObject({ editorType: 'figma', mode: 'default' })
})

it.each(['zip', 'directory'] as const)('rejects the official Text Review sample from %s before any script or document change', async packaging => {
  const bundle = await loadOfficial(packaging)
  const editor = reviewEditor()
  const before = encodeDocumentBinary(editor.authoredDocument)
  const revision = editor.state.version
  for (const hooks of [{ command: 'textreview' }, {}]) {
    await expect(openPlugin(editor, bundle, hooks)).rejects.toMatchObject({
      code: 'unsupported_api', message: TEXT_REVIEW_MESSAGE,
    })
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    expect(editor.state.version).toBe(revision)
    expect(editor.canUndo).toBe(false)
  }
})

it.each(['on', 'off'] as const)('reports Text Review mode unavailable for figma.%s("textreview") without changing the document', async method => {
  const manifest = parsePluginManifest({ ...officialManifest, capabilities: [] })
  const editor = reviewEditor()
  const before = encodeDocumentBinary(editor.authoredDocument)
  const revision = editor.state.version
  const callback = method === 'on' ? '() => []' : 'function () {}'
  const bundle: PluginBundle = {
    manifest,
    main: `figma.createRectangle(); figma.${method}('textreview', ${callback});`,
    ui: null,
  }
  await expect(openPlugin(editor, bundle)).rejects.toMatchObject({
    code: 'unsupported_api', message: TEXT_REVIEW_MESSAGE,
  })
  expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
  expect(editor.state.version).toBe(revision)
  expect(editor.canUndo).toBe(false)
})

it('marks Text Review unsupported in English and Chinese coverage notes', () => {
  const entry = pluginApiCoverage().entries.find(item => item.api === 'textreview')
  if (!entry) throw new Error('Missing textreview coverage entry')
  expect(entry.status).toBe('unsupported')
  expect(pluginApiNotes(entry, 'en')).toContain(TEXT_REVIEW_MESSAGE)
  expect(pluginApiNotes(entry, 'zh-CN')).toContain('文本审阅')
})
