import { expect, it } from 'vitest'
import { runInNewContext } from 'node:vm'
import { setFlagsFromString } from 'node:v8'
import { Editor } from '../../engine'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node, validateDocument, type DesignDocument } from '../../model'
import { parsePluginManifest, type PluginBundle } from './manifest'
import { openPlugin, type PluginController } from './runtime'

const RECTANGLES = 120
const SOAK_READ_CYCLES = 24
const SOAK_EDIT_CYCLES = 16
const HEAP_BOUND_BYTES = 2 * 1024 * 1024

function makeDocument(): DesignDocument {
  const doc = blank('Plugin memory lifecycle #5128')
  for (let index = 0; index < RECTANGLES; index++) {
    const rect = node('rectangle', (index % 12) * 100, Math.floor(index / 12) * 100, 80, 60)
    rect.name = `Layer ${index}`
    doc.nodes[rect.id] = rect
    doc.pages[0].children.push(rect.id)
  }
  return doc
}

function bundle(name: string, id: string, main: string): PluginBundle {
  return {
    manifest: parsePluginManifest({
      name, id, api: '1.0.0', main: 'code.js', editorType: ['figma'], networkAccess: { allowedDomains: ['none'] },
    }),
    main,
    ui: null,
  }
}

const readBundle = bundle('Memory read', 'memory.read.5128', `
  const found = figma.currentPage.findAll(node => node.type === 'RECTANGLE')
  if (found.length !== ${RECTANGLES}) throw new Error('Expected ${RECTANGLES} rectangles')
`)
const editBundle = bundle('Memory edit', 'memory.edit.5128', `
  const rect = figma.currentPage.findOne(node => node.type === 'RECTANGLE')
  if (!rect) throw new Error('Expected a rectangle')
  rect.name = 'Edited by plugin'
  figma.closePlugin('edited')
`)

let forcedGc: (() => void) | null | undefined
function forceGc() {
  if (forcedGc === undefined) {
    try {
      const globalGc = (globalThis as typeof globalThis & { gc?: () => void }).gc
      if (typeof globalGc === 'function') forcedGc = globalGc
      else {
        setFlagsFromString('--expose_gc')
        const exposed = runInNewContext('gc')
        forcedGc = typeof exposed === 'function' ? exposed as () => void : null
      }
    } catch (error) {
      void error
      forcedGc = null
    }
  }
  if (!forcedGc) throw new Error('The memory lifecycle soak test requires Node with forced GC available')
  forcedGc()
  forcedGc()
}
const yieldTurn = () => new Promise<void>(resolve => setImmediate(resolve))

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}

type CycleRefs = { editor: WeakRef<Editor>; doc: WeakRef<DesignDocument>; node: WeakRef<object> }

async function readCycle(retained?: PluginController[]): Promise<CycleRefs> {
  const editor = new Editor(makeDocument())
  const run = await openPlugin(editor, readBundle)
  expect(run.closed).toBe(true)
  expect(run.pluginId).toBe('memory.read.5128')
  expect(run.codegen).toEqual([])
  retained?.push(run)
  const doc = editor.authoredDocument
  const refs = {
    editor: new WeakRef(editor),
    doc: new WeakRef(doc),
    node: new WeakRef(doc.nodes[doc.pages[0].children[0]]),
  }
  editor.dispose()
  return refs
}

async function editCycle(): Promise<CycleRefs> {
  const editor = new Editor(makeDocument())
  const originalDoc = editor.authoredDocument
  const firstId = originalDoc.pages[0].children[0]
  expect(originalDoc.nodes[firstId].name).toBe('Layer 0')
  const run = await openPlugin(editor, editBundle)
  expect(run.closed).toBe(true)
  expect(run.closeMessage).toBe('edited')
  expect(run.flushes).toBe(1)
  expect(editor.authoredDocument.nodes[firstId].name).toBe('Edited by plugin')
  const reopened = validateDocument(decodeDocumentBinary(encodeDocumentBinary(editor.authoredDocument)))
  expect(reopened.nodes[firstId].name).toBe('Edited by plugin')
  editor.undo()
  expect(editor.authoredDocument.nodes[firstId].name).toBe('Layer 0')
  editor.redo()
  expect(editor.authoredDocument.nodes[firstId].name).toBe('Edited by plugin')
  const doc = editor.authoredDocument
  const refs = {
    editor: new WeakRef(editor),
    doc: new WeakRef(doc),
    node: new WeakRef(doc.nodes[firstId]),
  }
  editor.dispose()
  run.close()
  return refs
}

it('releases closed controller sessions without pinning evaluated editors or documents', async () => {
  const retained: PluginController[] = []
  const refs: CycleRefs[] = []
  for (let index = 0; index < 6; index++) refs.push(await readCycle(retained))
  await yieldTurn()
  forceGc()
  await yieldTurn()
  forceGc()
  // The retained closed controllers still expose their bounded summary state.
  expect(retained).toHaveLength(6)
  expect(retained.every(run => run.closed && run.closeMessage === '' && run.flushes === 0)).toBe(true)
  expect(retained.map(run => run.pluginId)).toEqual(Array(6).fill('memory.read.5128'))
  // Releasing the QuickJS session must not keep the editor/document reachable through a closed controller.
  expect(refs.filter(ref => ref.editor.deref()).length).toBe(0)
  expect(refs.filter(ref => ref.doc.deref()).length).toBe(0)
  expect(refs.filter(ref => ref.node.deref()).length).toBe(0)
}, 120_000)

it('keeps post-GC heap bounded across repeated plugin read soak cycles at real event-loop boundaries', async () => {
  for (let index = 0; index < 4; index++) await readCycle()
  await yieldTurn(); forceGc()
  const samples: number[] = []
  for (let index = 0; index < SOAK_READ_CYCLES; index++) {
    await readCycle()
    await yieldTurn()
    forceGc()
    samples.push(process.memoryUsage().heapUsed)
  }
  const growth = median(samples.slice(-4)) - median(samples.slice(2, 6))
  expect(growth).toBeLessThan(HEAP_BOUND_BYTES)
  const refs = await Promise.all(Array.from({ length: 4 }, () => readCycle()))
  await yieldTurn(); forceGc(); await yieldTurn(); forceGc()
  expect(refs.filter(ref => ref.editor.deref() || ref.doc.deref() || ref.node.deref())).toHaveLength(0)
}, 120_000)

it('preserves edit/FD/undo/redo semantics while keeping repeated edit soak heap bounded', async () => {
  for (let index = 0; index < 4; index++) await editCycle()
  await yieldTurn(); forceGc()
  const samples: number[] = []
  for (let index = 0; index < SOAK_EDIT_CYCLES; index++) {
    await editCycle()
    await yieldTurn()
    forceGc()
    samples.push(process.memoryUsage().heapUsed)
  }
  const growth = median(samples.slice(-4)) - median(samples.slice(2, 6))
  expect(growth).toBeLessThan(HEAP_BOUND_BYTES)
  const refs = await Promise.all(Array.from({ length: 4 }, () => editCycle()))
  await yieldTurn(); forceGc(); await yieldTurn(); forceGc()
  expect(refs.filter(ref => ref.editor.deref() || ref.doc.deref() || ref.node.deref())).toHaveLength(0)
}, 120_000)
