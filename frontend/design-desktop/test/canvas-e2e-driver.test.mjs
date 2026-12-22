import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { createCanvasE2eDriver } from '../scripts/lib/canvas-e2e-driver.mjs'

// Execute the same page callback as Playwright without a real autosave race.
function reader(open) {
  let elapsed = 0, lists = 0
  const workspace = {
    list: async () => ++lists === 1 ? { status: 'error', code: 'BUSY' }
      : { status: 'ok', documents: [{ id: 1, name: 'test' }] },
    open,
  }
  const page = {
    evaluate: (fn, name) => runInNewContext('(' + fn.toString() + ')(name)', {
      name, window: { coreDesktop: { workspace } },
      performance: { now: () => elapsed },
      setTimeout: (done, ms) => { elapsed += ms; done() },
    }, { timeout: 1000 }),
  }
  const { stored } = createCanvasE2eDriver({ page, getDefaultName: () => 'test' })
  return { stored, elapsed: () => elapsed }
}

test('workspace observation retries a busy read and returns the persisted document', async () => {
  let opens = 0
  const { stored } = reader(async ({ id }) => {
    assert.equal(id, 1)
    return ++opens === 1 ? { status: 'error', code: 'BUSY' }
      : { status: 'ok', documentJson: '{"revision":42}' }
  })
  assert.equal((await stored()).document.revision, 42)
  assert.equal(opens, 2)
})

test('a permanently busy workspace has a deadline and other errors surface immediately', async () => {
  const { stored, elapsed } = reader(async () => ({ status: 'error', code: 'BUSY', message: 'busy' }))
  await assert.rejects(stored(), /busy/)
  assert.equal(elapsed(), 2050) // one list retry and the bounded open wait
  let attempts = 0
  const rejected = reader(async () => {
    attempts++
    return { status: 'error', code: 'LOCKED', message: 'locked' }
  })
  await assert.rejects(rejected.stored(), /locked/)
  assert.equal(attempts, 1)
})
