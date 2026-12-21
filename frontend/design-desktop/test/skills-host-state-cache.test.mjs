import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createDesignSkillsHost } from '../src/skills-host.mjs'

test('skills host reloads disabled state when the dynamic profile directory changes', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-skills-cache-'))
  try {
    const first = path.join(root, 'first')
    const second = path.join(root, 'second')
    let current = first
    const host = createDesignSkillsHost({ skillsDir: () => current })
    const disabled = await host.toggle({ name: 'landing-page-craft', enabled: false })
    assert.equal(disabled.status, 'ok')
    assert.equal((await host.list()).skills.find(skill => skill.name === 'landing-page-craft').enabled, false)
    current = second
    assert.equal((await host.list()).skills.find(skill => skill.name === 'landing-page-craft').enabled, true)
    current = first
    assert.equal((await host.list()).skills.find(skill => skill.name === 'landing-page-craft').enabled, false)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('skills host reports a non-missing scan failure without breaking built-in listings', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-skills-scan-'))
  try {
    const notADirectory = path.join(root, 'file.txt')
    await writeFile(notADirectory, 'not a directory')
    const reported = []
    const host = createDesignSkillsHost({ skillsDir: notADirectory, reportError: operation => reported.push(operation) })
    const listed = await host.list()
    assert.equal(listed.status, 'ok')
    assert.ok(listed.skills.some(skill => skill.name === 'landing-page-craft'))
    assert.deepEqual(reported, ['skills-scan'])
  } finally { await rm(root, { recursive: true, force: true }) }
})
