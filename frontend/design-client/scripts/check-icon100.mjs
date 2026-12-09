// G5 ICON100. Real Editor/WASM, file codec and export worker, with an independent PNG oracle.
import { spawnSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { withMatrixPage, matrixBuildIdentity } from './render-matrix-browser.mjs'
const scratch = await mkdtemp(path.join(tmpdir(), 'futureox-icon100-'))
try {
  const { result, browserVersion } = await withMatrixPage(async (page, browserVersion) => {
    const result = await page.evaluate(async () => {
      const { Editor } = await import('/src/engine.ts')
      const { initializePicking } = await import('/src/kernel/picking.ts')
      const { blank, node, paint } = await import('/src/model.ts')
      const { encodeDocumentBinary, decodeDocumentBinary } = await import('/src/kernel/binfmt.ts')
      const { planAllAssets } = await import('/src/all-assets-plan.ts')
      const { runAllAssets, allAssetsZip } = await import('/src/all-assets-run.ts')
      await initializePicking()
      const uuid = (value) => '00000000-0000-4000-8000-' + value.toString(16).padStart(12, '0')
      const doc = blank('ICON100')
      doc.id = uuid(1)
      doc.schemaVersion = 10
      doc.pages[0].id = uuid(2)
      const sevenSegments = [
        [1, 0, 3, 1],
        [4, 1, 1, 2],
        [4, 4, 1, 2],
        [1, 6, 3, 1],
        [0, 4, 1, 2],
        [0, 1, 1, 2],
        [1, 3, 3, 1],
      ]
      const digits = ['abcdef', 'bc', 'abdeg', 'abcdg', 'bcfg', 'acdfg', 'acdefg', 'abc', 'abcdefg', 'abcdfg']
      for (let i = 0; i < 100; i++) {
        const name = String(i).padStart(2, '0')
        const frame = node('frame', (i % 10) * 18, Math.floor(i / 10) * 14, 13, 9)
        frame.id = uuid(100 + i)
        frame.name = 'icon-' + name
        frame.fills = []
        frame.exportSettings = [1, 2, 3].map((scale) => ({
          id: uuid(500 + 3 * i + scale),
          format: 'png',
          scale,
          suffix: '@' + scale + 'x',
        }))
        doc.nodes[frame.id] = frame
        doc.pages[0].children.push(frame.id)
        for (const [position, digit] of [...name].entries()) {
          for (const segment of digits[Number(digit)]) {
            const [x, y, width, height] = sevenSegments[segment.charCodeAt(0) - 97]
            const mark = node('rectangle', 1 + position * 6 + x, 1 + y, width, height)
            const serial = 16 * i + 8 * position + segment.charCodeAt(0) - 97
            mark.id = uuid(2000 + serial)
            mark.fills = [{ ...paint('#ff0000'), id: uuid(4000 + serial) }]
            doc.nodes[mark.id] = mark
            frame.children.push(mark.id)
          }
        }
      }
      const editor = new Editor(doc)
      async function exported(current, signal, wanted) {
        const plan = planAllAssets(current.state.doc, {
          scope: 'page',
          pageId: current.state.page,
          revision: current.state.version,
        })
        if (plan.tasks.length !== 300) throw Error('Expected 100 icons at three scales')
        return runAllAssets({
          document: current.state.doc,
          plan,
          selectedIds: new Set(
            plan.tasks.filter((task) => !wanted || wanted.has(task.nodeId)).map((task) => task.id),
          ),
          encoding: '',
          signal,
        })
      }
      let reopened
      try {
        const stop = new AbortController()
        stop.abort()
        const cancelled = await exported(editor, stop.signal)
        if (cancelled.complete || cancelled.counts.cancelled !== 300)
          throw Error('Incomplete cancellation result')
        const colliding = new Editor(doc)
        let conflicts
        try {
          const [firstId, secondId, thirdId] = doc.pages[0].children
          colliding.change('Construct a name collision', (draft) => {
            draft.nodes[secondId].name = draft.nodes[firstId].name
          })
          const partial = await exported(colliding, undefined, new Set([firstId, secondId, thirdId]))
          if (partial.complete || partial.counts.conflict !== 6 || partial.counts.delivered !== 3)
            throw Error('Collision hid or merged an export')
          colliding.undo()
          const retry = await exported(colliding, undefined, new Set([firstId, secondId]))
          if (!retry.complete || retry.counts.delivered !== 6)
            throw Error('Retry did not recover all six names')
          conflicts = { partial: partial.counts, retry: retry.counts }
        } finally {
          colliding.dispose()
        }
        const first = await exported(editor)
        if (!first.complete)
          throw Error(
            JSON.stringify(
              first.items
                .filter((item) => item.status !== 'delivered')
                .map((item) => item.message)
                .slice(0, 3),
            ),
          )
        const edited = []
        for (const id of doc.pages[0].children) {
          const change = editor.change('Recolor ' + id, (draft) => {
            for (const child of draft.nodes[id].children) draft.nodes[child].fills[0].color = '#0000ff'
          })
          if (change.status !== 'committed')
            throw Error('Edit was not committed: ' + id + ' ' + JSON.stringify(change))
          edited.push({ id, revision: editor.state.version })
        }
        const last = editor.state.doc.nodes[uuid(199)].children[0]
        editor.undo()
        if (editor.state.doc.nodes[last].fills[0].color !== '#ff0000')
          throw Error('Undo did not restore the last icon')
        editor.redo()
        if (editor.state.doc.nodes[last].fills[0].color !== '#0000ff')
          throw Error('Redo did not restore the modified icon')
        const second = await exported(editor)
        if (!second.complete) throw Error('Modified export was incomplete')
        const saved = encodeDocumentBinary(editor.state.doc)
        reopened = new Editor(decodeDocumentBinary(saved))
        const encodedAgain = encodeDocumentBinary(reopened.state.doc)
        if (
          saved.length !== encodedAgain.length ||
          !saved.every((value, index) => value === encodedAgain[index])
        )
          throw Error('FD round trip changed the authored icons')
        return {
          before: [...allAssetsZip(first)],
          after: [...allAssetsZip(second)],
          edits: edited,
          cancelled: cancelled.counts,
          conflicts,
          revisions: [first.revision, second.revision],
          savedBytes: saved.byteLength,
        }
      } finally {
        reopened?.dispose()
        editor.dispose()
      }
    })
    return { result, browserVersion }
  })
  await writeFile(path.join(scratch, 'before.zip'), Uint8Array.from(result.before))
  await writeFile(path.join(scratch, 'after.zip'), Uint8Array.from(result.after))
  const context = {
    ...matrixBuildIdentity(),
    browser: browserVersion,
    edits: result.edits,
    cancelled: result.cancelled,
    conflicts: result.conflicts,
    revisions: result.revisions,
    savedBytes: result.savedBytes,
  }
  await writeFile(path.join(scratch, 'run.json'), JSON.stringify(context))
  const verifier = fileURLToPath(new URL('./verify-icon100.py', import.meta.url))
  const out = process.argv[2]
  const check = spawnSync(
    process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3'),
    [verifier, scratch, ...(out ? [path.resolve(out)] : [])],
    { stdio: 'inherit' },
  )
  if (check.error) throw check.error
  if (check.status !== 0) throw Error('ICON100 pixel or manifest verification failed')
} finally {
  await rm(scratch, { recursive: true, force: true })
}
