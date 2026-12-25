import { expect, test } from 'vitest'
import {
  applyVisualTokenEdits,
  canvasNodeForLocalComponent,
  linkLocalComponentsToCodeConnect,
  localCodeFilesFromBrowser,
  localComponentForCanvasNode,
  scanLocalCodebase,
  validateVisualTokenValue,
  visualPreviewPalette,
  type LocalCodeFile,
} from './local-codebase'
import type { CodeConnectMapping } from '../code-connect'

const files: LocalCodeFile[] = [
  {
    path: 'package.json',
    content: JSON.stringify({
      name: '@acme/ui', version: '2.1.0',
      dependencies: { react: '^19.0.0', clsx: '^2.1.1' },
      devDependencies: { typescript: '^7.0.0' },
      scripts: { build: 'tsc -b' },
    }),
  },
  {
    path: 'src/Button.tsx',
    content: `export interface ButtonProps {\n  label: string\n  disabled?: boolean\n}\nexport function Button({ label, disabled }: ButtonProps) {\n  return <button disabled={disabled}>{label}</button>\n}\n`,
  },
  {
    path: 'src/Card.vue',
    content: `<script setup lang="ts">\nconst props = defineProps<{ title: string; dense?: boolean }>()\n</script>\n<template><article>{{ title }}</article></template>\n`,
  },
  {
    path: 'src/theme.css',
    content: `:root {\n  --color-primary: #C45425;\n  --radius-card: 12px;\n  --font-body: Inter, sans-serif;\n  --shadow-soft: 0 4px 12px rgba(0,0,0,.1);\n}\n`,
  },
  { path: 'node_modules/pkg/index.ts', content: 'export function Evil() {}' },
  { path: '.env', content: 'SECRET=1' },
  { path: '../escape.ts', content: 'export const bad = 1' },
  { path: 'src/logo.png', content: 'binary' },
  { path: 'src/secret.ts', content: 'export const x = "a\u0000b"' },
]

test('scans package.json, components, props, and CSS tokens while skipping unsafe/hidden/binary files', () => {
  const manifest = scanLocalCodebase(files, { rootName: 'Acme UI' })
  expect(manifest.rootName).toBe('Acme UI')
  expect(manifest.packageName).toBe('@acme/ui')
  expect(manifest.packageVersion).toBe('2.1.0')
  expect(manifest.dependencies.map(dep => dep.name)).toEqual(['clsx', 'react'])
  expect(manifest.scripts).toEqual([{ name: 'build', command: 'tsc -b' }])
  expect(manifest.filesScanned).toBe(4)
  expect(manifest.skipped).toBe(5)
  expect(manifest.components.map(component => component.name).sort()).toEqual(['Button', 'Card'])
  const button = manifest.components.find(component => component.name === 'Button')
  expect(button?.path).toBe('src/Button.tsx')
  expect(button?.kind).toBe('react')
  expect(button?.props).toEqual(['label', 'disabled'])
  expect(button?.exports).toContain('Button')
  expect(button?.sourceExcerpt).toContain('return <button')
  const card = manifest.components.find(component => component.name === 'Card')
  expect(card?.kind).toBe('vue')
  expect(card?.props).toEqual(['title', 'dense'])
  expect(manifest.tokens.map(token => token.name)).toEqual([
    '--color-primary', '--radius-card', '--font-body', '--shadow-soft',
  ])
  const palette = visualPreviewPalette(manifest.tokens)
  expect(palette.colors.map(token => token.name)).toEqual(['--color-primary'])
  expect(palette.lengths.map(token => token.name)).toEqual(['--radius-card'])
  expect(palette.fonts.map(token => token.name)).toEqual(['--font-body'])
})

test('scan bounds file count, bytes, and total size honestly', () => {
  const many: LocalCodeFile[] = Array.from({ length: 10 }, (_, index) => ({
    path: `src/Comp${index}.tsx`,
    content: `export function Comp${index}() { return <div /> }`,
  }))
  const limited = scanLocalCodebase(many, { limits: { maxFiles: 3 } })
  expect(limited.filesScanned).toBe(3)
  expect(limited.truncated).toBe(true)
  const bytes = scanLocalCodebase([{ path: 'src/big.ts', content: 'x'.repeat(2000) }], { limits: { maxFileBytes: 100 } })
  expect(bytes.filesScanned).toBe(0)
  expect(bytes.truncated).toBe(true)
})

test('visual token edits update multiple files atomically and reject unsafe values', () => {
  const editable: LocalCodeFile[] = [
    { path: 'theme.css', content: ':root { --color-primary: #C45425; --radius-card: 12px; }' },
    { path: 'overrides.css', content: '.x { --color-primary:#000000; }' },
  ]
  expect(validateVisualTokenValue('#112233')).toBe(true)
  expect(validateVisualTokenValue('12px')).toBe(true)
  expect(validateVisualTokenValue('red; } body {')).toBe(false)
  expect(validateVisualTokenValue('url(https://evil.invalid/x)')).toBe(false)
  expect(validateVisualTokenValue('expression(alert(1))')).toBe(false)

  const result = applyVisualTokenEdits(editable, [{ kind: 'token', tokenName: '--color-primary', value: '#112233' }])
  expect(result.ok).toBe(true)
  if (!result.ok) return
  expect(result.applied).toBe(2)
  expect(result.changedFiles).toEqual(['theme.css', 'overrides.css'])
  expect(result.files[0].content).toContain('--color-primary: #112233')
  expect(result.files[1].content).toContain('--color-primary:#112233')
  expect(editable[0].content).toContain('#C45425')

  expect(applyVisualTokenEdits(editable, [{ kind: 'token', tokenName: '--missing', value: '1px' }])).toMatchObject({ ok: false, code: 'token_not_found' })
  expect(applyVisualTokenEdits(editable, [{ kind: 'token', tokenName: 'bad-name', value: '1px' }])).toMatchObject({ ok: false, code: 'invalid_edit' })
  expect(applyVisualTokenEdits(editable, [{ kind: 'token', tokenName: '--color-primary', value: 'red;}' }])).toMatchObject({ ok: false, code: 'invalid_edit' })
})

test('Code Connect links map local components to canvas nodes in both directions', () => {
  const manifest = scanLocalCodebase(files, { rootName: 'Acme' })
  const mappings: CodeConnectMapping[] = [
    { nodeId: 'node-button', componentId: 'comp-1', label: 'React', componentName: 'Button', source: "import { Button } from './Button'", snippet: '<Button label="Go" />', documentRevision: 2 },
    { nodeId: 'node-unrelated', componentId: 'comp-2', label: 'React', componentName: 'Dialog', source: './Dialog', snippet: '', documentRevision: 2 },
  ]
  const links = linkLocalComponentsToCodeConnect(manifest, mappings)
  expect(links).toHaveLength(1)
  expect(links[0]).toMatchObject({ componentName: 'Button', path: 'src/Button.tsx', nodeId: 'node-button', label: 'React' })
  expect(localComponentForCanvasNode(manifest, links, 'node-button')?.name).toBe('Button')
  expect(localComponentForCanvasNode(manifest, links, 'node-unrelated')).toBeNull()
  const button = manifest.components.find(component => component.name === 'Button')
  expect(canvasNodeForLocalComponent(links, button)).toBe('node-button')
  expect(canvasNodeForLocalComponent(links, manifest.components.find(component => component.name === 'Card'))).toBeNull()
})

test('browser directory import strips the root folder and enforces the same file bounds', async () => {
  const picked = [
    { name: 'Button.tsx', webkitRelativePath: 'acme-ui/src/Button.tsx', size: 10 },
    { name: 'theme.css', webkitRelativePath: 'acme-ui/src/theme.css', size: 10 },
    { name: 'package.json', webkitRelativePath: 'acme-ui/package.json', size: 10 },
    { name: 'secret.env', webkitRelativePath: 'acme-ui/.env', size: 10 },
  ]
  const raw = picked.map(file => ({ name: file.name, text: file.name === 'theme.css' ? ':root { --color-primary: #112233; }' : 'export function Button() { return <button /> }' }))
  const imported = await localCodeFilesFromBrowser(picked, { readText: async file => (file as { text: string }).text }, raw)
  expect(imported.map(file => file.path)).toEqual(['package.json', 'src/Button.tsx', 'src/theme.css'])
  expect(imported[2].content).toContain('#112233')
  const huge = await localCodeFilesFromBrowser(
    [{ name: 'a.ts', webkitRelativePath: 'root/a.ts', size: 1024 * 1024 }],
    { readText: async () => 'x'.repeat(600 * 1024) },
  )
  expect(huge).toEqual([])
})
