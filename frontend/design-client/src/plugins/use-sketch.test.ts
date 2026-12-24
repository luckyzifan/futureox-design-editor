import { afterEach, expect, it } from 'vitest'
import { Editor } from '../engine'
import { blank } from '../model'
import { registerPendingEdit } from '../pending-edits'
import { runSketchCode } from './use-sketch'

const editors: Editor[] = []
afterEach(() => { for (const editor of editors.splice(0)) editor.dispose() })

function editor() {
  const value = new Editor(blank('run_code'))
  editors.push(value)
  return value
}

it('run_code executes bounded Sketch Plugin API code through the isolated host', async () => {
  const current = editor()
  const revision = current.state.version
  const result = await runSketchCode(current, {
    expectedRevision: revision,
    params: { code: "const sketch = require('sketch'); const page = sketch.getSelectedDocument().selectedPage; new sketch.ShapePath({ name: 'From run_code', parent: page, frame: new sketch.Rectangle(10, 20, 30, 40) })" },
  })
  expect(result.ok).toBe(true)
  if (!result.ok) return
  expect(result.method).toBe('run_code')
  expect(result.revision).toBeGreaterThan(revision)
  expect(result.result.modelText).toContain('Ran Sketch Plugin API code')
  const created = Object.values(current.state.doc.nodes).find(node => node.name === 'From run_code')
  expect(created).toBeTruthy()
  expect(created?.transform.slice(4)).toEqual([10, 20])
  expect(JSON.stringify(result.result)).not.toContain('From run_code')
})

it('run_code rejects invalid code, stale revisions, active gestures and pending edits', async () => {
  const current = editor()
  const stale = await runSketchCode(current, { expectedRevision: 999, params: { code: '1' } })
  expect(stale).toMatchObject({ ok: false, error: { code: 'stale_revision' } })
  expect(await runSketchCode(current, { params: { code: '   ' } })).toMatchObject({ ok: false, error: { code: 'invalid_params' } })
  current.begin('Active drag')
  expect(await runSketchCode(current, { params: { code: '1' } })).toMatchObject({ ok: false, error: { code: 'interaction_active' } })
  current.cancel()
  const stop = registerPendingEdit(current, { dirty: () => true, commit: () => true })
  expect(await runSketchCode(current, { params: { code: '1' } })).toMatchObject({ ok: false, error: { code: 'pending_edits' } })
  stop()
  current.set({ busy: true })
  expect(await runSketchCode(current, { params: { code: '1' } })).toMatchObject({ ok: false, error: { code: 'busy' } })
  current.set({ busy: false })
})

it('run_code blocks host filesystem and process resources because the run bundle has none', async () => {
  const current = editor()
  const result = await runSketchCode(current, {
    params: { code: "const cp = require('child_process'); cp.execSync('echo nope')" },
  })
  expect(result.ok).toBe(false)
  if (result.ok) return
  expect(result.error.code).toMatch(/process_denied|unsupported_api|plugin_failed/)
})
