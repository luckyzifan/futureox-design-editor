import { beforeEach, expect, test, vi } from 'vitest'
import { ImportOwner } from '../import-ownership'
import { takeWarmImportCanvas, warmImportCanvas } from './import-canvas-warmup'

const { warm, stage, dispose } = vi.hoisted(() => ({
  warm: vi.fn(async () => {}), stage: vi.fn(async () => {}), dispose: vi.fn(),
}))
vi.mock('./client', () => ({
  canWarmDesktopCanvas: () => true,
  KernelClient: class {
    warmCanvasPreparation = warm
    stageCanvasDocument = stage
    dispose = dispose
  },
}))

function editorFixture() {
  const listeners = new Set<() => void>()
  return {
    sessionGeneration: 1,
    state: { doc: { id: 'home' } },
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    adopt(id: string) {
      this.sessionGeneration++
      this.state.doc = { id }
      for (const listener of listeners) listener()
    },
  }
}

beforeEach(() => { warm.mockClear(); stage.mockClear(); dispose.mockClear() })

test('preparatory work is single-use and a retired import cannot submit a new graph', async () => {
  const editor = editorFixture(), imports = new ImportOwner(), first = imports.begin(editor)
  const retired = warmImportCanvas(editor, first)!
  const second = imports.begin(editor), live = warmImportCanvas(editor, second)!
  retired.stage('old', 'page')
  live.stage('fresh', 'page')
  live.stage('duplicate', 'page')
  expect(stage).toHaveBeenCalledTimes(1)
  expect(stage).toHaveBeenCalledWith('fresh', 'page')
  expect(takeWarmImportCanvas(editor, 'never-adopted')).toBeUndefined()
  live.finish(false)
  expect(dispose).toHaveBeenCalledTimes(2)
})

test('failed staging retires only the unclaimed worker', async () => {
  const editor = editorFixture(), imports = new ImportOwner()
  const request = imports.begin(editor), lease = warmImportCanvas(editor, request)!
  stage.mockRejectedValueOnce(new Error('failed'))
  lease.stage('rejected', 'page')
  await Promise.resolve()
  lease.bind('first')
  expect(dispose).toHaveBeenCalledTimes(1)
  expect(takeWarmImportCanvas(editor, 'first')).toBeUndefined()
  lease.finish(false)
  request.finish()
})

test('only the adopted document on that editor takes the warmed preparation owner', () => {
  const editor = editorFixture()
  const request = new ImportOwner().begin(editor)
  const lease = warmImportCanvas(editor, request)!
  expect(takeWarmImportCanvas(editor, 'first-fig')).toBeUndefined()
  lease.bind('first-fig')
  editor.adopt('first-fig')
  expect(request.signal.aborted).toBe(true)
  expect(takeWarmImportCanvas({}, 'first-fig')).toBeUndefined()
  expect(takeWarmImportCanvas(editor, 'other-file')).toBeUndefined()
  expect(takeWarmImportCanvas(editor, 'first-fig')).toBeDefined()
  expect(takeWarmImportCanvas(editor, 'first-fig')).toBeUndefined()
  lease.finish(true)
  request.finish()
  expect(warm).toHaveBeenCalledTimes(1)
  expect(dispose).not.toHaveBeenCalled()
})

test('cancellation and a superseded adoption retire their unclaimed workers', () => {
  const editor = editorFixture(), imports = new ImportOwner()
  const request = imports.begin(editor)
  const lease = warmImportCanvas(editor, request)!
  imports.invalidate()
  lease.finish(false)
  expect(dispose).toHaveBeenCalledTimes(1)

  const next = imports.begin(editor)
  const latest = warmImportCanvas(editor, next)!
  latest.bind('first-fig')
  const replacement = imports.begin(editor)
  expect(takeWarmImportCanvas(editor, 'first-fig')).toBeUndefined()
  latest.finish(false)
  replacement.finish()
  expect(dispose).toHaveBeenCalledTimes(2)
})
