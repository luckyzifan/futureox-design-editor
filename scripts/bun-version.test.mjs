import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8')
test('desktop packages and platform workflows use the repository Bun release', () => {
  const version = read('.bun-version').trim()
  assert.match(version, /^\d+\.\d+\.\d+$/)
  for (const pkg of ['design-client', 'design-desktop', 'design-mcp']) {
    assert.equal(JSON.parse(read('frontend/' + pkg + '/package.json')).packageManager, 'bun@' + version)
  }
  for (const file of ['core-quality', 'repo-contracts', 'windows-workspace-path', 'release-windows-desktop', 'release-desktop-platforms']) {
    const matches = [...read('.github/workflows/' + file + '.yml').matchAll(/(?:bun-version:\s*['"]?|\bbun@)(\d+\.\d+\.\d+)/g)]
    assert.ok(matches.length, file)
    for (const match of matches) assert.equal(match[1], version, file)
  }
})
