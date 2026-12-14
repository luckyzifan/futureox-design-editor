import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'

// #3099: the shared dialog action row must right-align its buttons. PageNameDialog,
// DocumentHistoryDialog and the Sketch variant sheets all rely on `.remote-actions`,
// so fixing the shared class keeps every dialog consistent.
const here = dirname(fileURLToPath(import.meta.url))

function ruleBodies(css: string, selector: string) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return [...css.matchAll(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`, 'g'))].map(match => match[1])
}

test('#3099 the shared .remote-actions row right-aligns dialog actions', () => {
  const styles = readFileSync(join(here, 'styles.css'), 'utf8')
  const rules = ruleBodies(styles, '.remote-actions')
  expect(rules.length).toBeGreaterThan(0)
  for (const rule of rules) expect(rule).toMatch(/justify-content:\s*flex-end/)
  // The shared row must not be re-left-aligned by a later override.
  expect(styles).not.toMatch(/\.remote-actions[^{]*\{[^}]*justify-content:\s*(?:flex-start|start)/s)
})
