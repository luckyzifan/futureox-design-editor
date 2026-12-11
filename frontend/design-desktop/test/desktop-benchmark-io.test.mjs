import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { createTestScratch } from '../../../scripts/lib/test-scratch.mjs'
import { captureProfilerLogs } from '../scripts/lib/profiler-logs.mjs'
import { savedWorkspaceText } from '../scripts/lib/workspace-save.mjs'

test('only completed working-copy saves and their old packaged label match', () => {
  for (const label of ['已自动保存到工作副本', '已保存到本机']) assert.match(label, savedWorkspaceText)
  for (const label of ['自动保存中…', '编辑后自动保存', '已写入，有持久化警告', '未保存到本机', '已保存到本机文档库', '已自动保存到工作副本，失败']) {
    assert.doesNotMatch(label, savedWorkspaceText)
  }
})

test('the profiler drains both streams in order and records exit before returning', async t => {
  const scratch = await createTestScratch()
  t.after(() => scratch.remove())
  const data = '0123456789'.repeat(20000)
  const child = spawn(process.execPath, ['-e', `
    process.stdout.write('start')
    process.stdout.write('0123456789'.repeat(20000))
    process.stderr.write('warnings')
    process.stdout.write('end')
  `], { env: scratch.environment() })
  await captureProfilerLogs(child, scratch.root)()
  const [out, err, exit] = await Promise.all(['stdout.log', 'stderr.log', 'exit.jsonl']
    .map(name => readFile(path.join(scratch.root, 'host-' + name), 'utf8')))
  assert.equal(out, 'start' + data + 'end')
  assert.equal(err, 'warnings')
  assert.equal(JSON.parse(exit).code, 0)
})

test('a failed profiler log write is surfaced at teardown', async t => {
  const scratch = await createTestScratch()
  t.after(() => scratch.remove())
  const child = spawn(process.execPath, ['-e', ''], { env: scratch.environment() })
  const flush = captureProfilerLogs(child, path.join(scratch.root, 'missing'))
  await assert.rejects(flush(), error => error instanceof AggregateError &&
    error.errors.some(cause => cause.code === 'ENOENT'))
})
