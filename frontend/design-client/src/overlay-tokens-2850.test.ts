import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

const css = (name: string) => readFileSync(new URL(`./${name}`, import.meta.url), 'utf8')
const modal = css('modal-system.css')
const styles = css('styles.css')
const prototyping = css('sketch-prototyping.css')

test('#2850 body-portaled overlays share one surface, accent and radius token family', () => {
  for (const surface of ['.property-color-popover', '.figma-shared-style-popover', '.tool-popover-content',
    '.file-menu', '.sketch-fade-popup', '.canvas-context-menu', '.gradient-stop-context-menu']) {
    expect(modal).toContain(surface)
  }
  expect(modal).toMatch(/--overlay-panel:\s*#242426;/)
  expect(modal).toMatch(/--overlay-radius:\s*8px;/)
  expect(modal).toMatch(/--overlay-radius-lg:\s*12px;/)
  expect(modal).toMatch(/--workspace-panel:\s*var\(--overlay-panel\);/)
  expect(modal).toMatch(/\.sketch-fade-mode button\[aria-pressed="true"\]\s*\{\s*background:\s*var\(--overlay-accent\)/)
})

test('#2850 overlay menus no longer hardcode Figma blue or a black Sketch surface', () => {
  expect(styles).not.toContain('background: var(--workspace-panel, #1e1e1e)')
  expect(styles).toMatch(/\.property-color-menu button\[aria-selected="true"\]\s*\{[^}]*var\(--overlay-accent/)
  expect(prototyping).not.toMatch(/\.sketch-overlay-origin \.origin-card[^}]*background:\s*var\(--workspace-panel, white\)/)
  expect(prototyping).toMatch(/background:\s*var\(--workspace-panel, var\(--sketch-panel, #ffffff\)\)/)
})
