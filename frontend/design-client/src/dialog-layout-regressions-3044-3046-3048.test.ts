// Source guards for three dialog layout regressions. jsdom has no layout, so
// the cascade intent is pinned here; the measured geometry is not.
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

const source = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8')

test('issue #3044: the compact alert rules outrank the generic card rules', () => {
  const css = source('./modal-system.css')
  const generic = /^\.remote-modal:not\(\.sketch-open-dialog\):not\(\.dialog-structured\) \{\n  padding: ([^;]+);/m.exec(css)
  expect(generic?.[1]).toBe('16px')
  const sheet = /^\.remote-modal:not\(\.sketch-open-dialog\):not\(\.dialog-structured\)\.dialog-compact-alert \{\n  padding: ([^;]+);/m.exec(css)
  expect(sheet?.[1]).toBe('18px 20px')
  expect(css.indexOf(sheet![0])).toBeGreaterThan(css.indexOf(generic![0]))
  const heading = /^\.remote-modal:not\(\.sketch-open-dialog\):not\(\.dialog-structured\)\.dialog-compact-alert > h2 \{\n  margin: ([^;]+);/m.exec(css)
  expect(heading?.[1]).toBe('0 0 8px')
})

test('issue #3046: a Sketch panel without a form carries the same inset, and its actions wrap', () => {
  const css = source('./frame-presets.css')
  expect(css).toMatch(/\.sketch-replacement-panel form \{[^}]*padding: 14px 16px;/)
  expect(css).toMatch(/\.sketch-replacement-panel \.sketch-replacement-body \{[^}]*padding: 14px 16px; \}/)
  expect(css).toMatch(/\n\.sketch-dialog-actions \{[^}]*flex-wrap: wrap;[^}]*row-gap: 6px;/)
  expect(source('./SketchDetachDialog.tsx')).toMatch(/<div className="sketch-replacement-body">\s*<p className="dialog-status-note">[\s\S]*?sketch-dialog-actions">[\s\S]*?<\/div>\s*<\/div>\s*<\/section>/)
  expect(source('./SketchDataDialog.tsx')).toMatch(/<div className="sketch-replacement-body">/)
  expect(source('./SketchDataDialog.tsx')).not.toMatch(/style=\{\{ display: 'flex', flexDirection: 'column', gap: 10 \}\}/)
})

test('issue #3048: the history badge is capped and its name ellipsizes inside it', () => {
  const css = source('./modal-system.css')
  expect(css).toMatch(/\n\.dialog-badge \{[^}]*min-width: 0;\n  max-width: min\(320px, 40vw\);\n  overflow: hidden;/)
  expect(css).toMatch(/\n\.dialog-badge-text \{[^}]*min-width: 0;\n  overflow: hidden;\n  text-overflow: ellipsis;/)
  expect(source('./DocumentHistoryDialog.tsx')).toMatch(/<span className="dialog-badge"><span className="dialog-badge-text">\{documentName\}<\/span><\/span>/)
})
