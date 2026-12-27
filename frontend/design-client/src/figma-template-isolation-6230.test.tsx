// @vitest-environment jsdom
// Focused regression checks for #6230. Real Editor + Rust WASM validation; no GPU/GUI claim.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { insertInstance, stampKeys } from './components'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import {
  CUSTOM_FIGMA_TEMPLATES_KEY,
  insertFigmaTemplate,
  saveCustomTemplate,
} from './figma-templates'
import { interfacePreference } from './interface-preference'
import { validateKernelDocument } from './kernel/module'
import {
  blank,
  defaultTextStyle,
  node,
  paint,
  uid,
  validateDocument,
  type DesignDocument,
} from './model'
import { SketchFrameTemplates } from './SketchTemplateBrowser'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const fontData = readFileSync(
  resolve(process.cwd(), 'public/fonts/abeezee/ABeeZee-Regular.ttf'),
).toString('base64')
const otherFontData = readFileSync(
  resolve(process.cwd(), 'public/fonts/abeezee/ABeeZee-Italic.ttf'),
).toString('base64')

let host: HTMLDivElement
let root: Root | undefined
let editor: Editor | undefined

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  host.remove()
  document.body.replaceChildren()
  localStorage.clear()
  interfacePreference.reset()
})

function validateRust(document: DesignDocument) {
  expect(() => validateKernelDocument(JSON.stringify(document))).not.toThrow()
}

function styledTemplateDocument() {
  const document = blank('Styled template')
  document.schemaVersion = 6
  const system = (document.designSystem = emptySystem())
  system.collections.brand = { name: 'Brand', modes: ['Light', 'Dark'], defaultMode: 'Light' }
  system.activeModes.brand = 'Light'
  system.variables.accent = {
    name: 'Accent',
    collection: 'brand',
    kind: 'color',
    values: { Light: '#2563eb', Dark: '#7c3aed' },
  }
  system.variables.opacity = {
    name: 'Opacity',
    collection: 'brand',
    kind: 'number',
    values: { Light: 0.5, Dark: 0.75 },
  }
  system.styles.card = {
    name: 'Card',
    kind: 'paint',
    value: [paint('#ffffff')],
    bindings: { 'fills.0.color': 'accent' },
  }
  const frame = node('frame', 30, 40, 240, 160)
  frame.name = 'Styled card'
  frame.styleRefs = { fills: 'card' }
  frame.bindings = { opacity: 'opacity' }
  frame.variableModes = { brand: 'Dark' }
  document.nodes[frame.id] = frame
  document.pages[0].children = [frame.id]
  validateDocument(document)
  validateRust(document)
  return { document, frame }
}

test('#6230 styled custom template imports design-system resources and stays valid in the live document', () => {
  const { document: source, frame: sourceFrame } = styledTemplateDocument()
  const saved = saveCustomTemplate(source, 'Styled card', 'en')
  const target = blank('Live document')
  const anchor = node('rectangle', 0, 0, 20, 20)
  target.nodes[anchor.id] = anchor
  target.pages[0].children = [anchor.id]
  const live = new Editor(target)
  try {
    const anchorBefore = structuredClone(live.authoredDocument.nodes[anchor.id])
    const savedJson = localStorage.getItem(CUSTOM_FIGMA_TEMPLATES_KEY)
    expect(insertFigmaTemplate(live, saved.id, { locale: 'en', position: { x: 100, y: 200 } })).toBe(true)
    const document = live.authoredDocument
    expect(document.nodes[anchor.id]).toEqual(anchorBefore)
    expect(document.pages[0].children).toContain(anchor.id)
    expect(live.state.selection).toHaveLength(1)
    const inserted = document.nodes[live.state.selection[0]]
    expect(inserted.id).not.toBe(sourceFrame.id)
    expect(inserted.name).toBe('Styled card')
    const styleId = inserted.styleRefs?.fills
    const opacityId = inserted.bindings?.opacity
    const collectionId = Object.keys(inserted.variableModes ?? {})[0]
    expect(styleId).toBeTruthy()
    expect(opacityId).toBeTruthy()
    expect(collectionId).toBeTruthy()
    expect(document.designSystem?.styles[styleId as string]).toMatchObject({ name: 'Card', kind: 'paint' })
    expect(document.designSystem?.variables[opacityId as string]).toMatchObject({ name: 'Opacity', kind: 'number' })
    expect(document.designSystem?.collections[collectionId as string]?.modes).toEqual(['Light', 'Dark'])
    expect(inserted.variableModes?.[collectionId as string]).toBe('Dark')
    expect(document.designSystem?.variables.accent?.values.Dark).toBe('#7c3aed')
    validateDocument(document)
    validateRust(document)
    expect(localStorage.getItem(CUSTOM_FIGMA_TEMPLATES_KEY)).toBe(savedJson)
  } finally {
    live.dispose()
  }
})

test('#6230 template resources remap around conflicting live styles, variables and collections', () => {
  const { document: source } = styledTemplateDocument()
  const saved = saveCustomTemplate(source, 'Styled conflict', 'en')
  const target = blank('Live conflict')
  target.schemaVersion = 6
  const system = (target.designSystem = emptySystem())
  system.collections.brand = { name: 'Live brand', modes: ['Day'], defaultMode: 'Day' }
  system.activeModes.brand = 'Day'
  system.variables.accent = {
    name: 'Live accent',
    collection: 'brand',
    kind: 'color',
    values: { Day: '#000000' },
  }
  system.variables.opacity = {
    name: 'Live opacity',
    collection: 'brand',
    kind: 'number',
    values: { Day: 1 },
  }
  system.styles.card = { name: 'Live card', kind: 'paint', value: [paint('#00ff00')] }
  const anchor = node('frame', 0, 0, 10, 10)
  target.nodes[anchor.id] = anchor
  target.pages[0].children = [anchor.id]
  validateDocument(target)
  validateRust(target)
  const live = new Editor(target)
  try {
    const resourcesBefore = structuredClone(live.authoredDocument.designSystem)
    expect(insertFigmaTemplate(live, saved.id, { locale: 'en', position: { x: 0, y: 0 } })).toBe(true)
    const document = live.authoredDocument
    expect(document.designSystem?.styles.card).toEqual(resourcesBefore?.styles.card)
    expect(document.designSystem?.variables.accent).toEqual(resourcesBefore?.variables.accent)
    expect(document.designSystem?.variables.opacity).toEqual(resourcesBefore?.variables.opacity)
    expect(document.designSystem?.collections.brand).toEqual(resourcesBefore?.collections.brand)
    expect(document.designSystem?.activeModes.brand).toBe('Day')
    const inserted = document.nodes[live.state.selection[0]]
    expect(inserted.styleRefs?.fills).toBeTruthy()
    expect(inserted.styleRefs?.fills).not.toBe('card')
    expect(document.designSystem?.styles[inserted.styleRefs?.fills as string]?.name).toBe('Card')
    expect(inserted.bindings?.opacity).toBeTruthy()
    expect(inserted.bindings?.opacity).not.toBe('opacity')
    expect(document.designSystem?.variables[inserted.bindings?.opacity as string]?.name).toBe('Opacity')
    const collectionId = Object.keys(inserted.variableModes ?? {})[0]
    expect(collectionId).toBeTruthy()
    expect(collectionId).not.toBe('brand')
    expect(inserted.variableModes?.[collectionId as string]).toBe('Dark')
    expect(document.designSystem?.collections[collectionId as string]?.name).toBe('Brand')
    validateDocument(document)
    validateRust(document)
  } finally {
    live.dispose()
  }
})

test('#6230 custom template fonts are imported for node styles, runs and shared text styles', () => {
  const source = blank('Font template')
  source.schemaVersion = 6
  source.fonts = { 'custom-mono': { family: 'ABeeZee', data: fontData } }
  const system = (source.designSystem = emptySystem())
  system.styles.codeText = {
    name: 'Code text',
    kind: 'text',
    value: { ...defaultTextStyle(), fontId: 'custom-mono' },
  }
  const frame = node('frame', 0, 0, 320, 140)
  frame.name = 'Code block'
  const heading = node('text', 10, 10, 220, 30)
  heading.name = 'Heading'
  heading.text = 'Mono heading'
  heading.textStyle = { ...defaultTextStyle(), fontId: 'custom-mono' }
  const body = node('text', 10, 50, 280, 30)
  body.name = 'Body'
  body.text = 'Runs'
  body.textRuns = [{ start: 0, end: 4, fontId: 'custom-mono' }]
  const styled = node('text', 10, 90, 220, 30)
  styled.name = 'Styled'
  styled.text = 'Styled'
  styled.styleRefs = { textStyle: 'codeText' }
  frame.children = [heading.id, body.id, styled.id]
  source.nodes[frame.id] = frame
  source.nodes[heading.id] = heading
  source.nodes[body.id] = body
  source.nodes[styled.id] = styled
  source.pages[0].children = [frame.id]
  validateDocument(source)
  validateRust(source)
  const saved = saveCustomTemplate(source, 'Fonts', 'en')
  const live = new Editor(blank('Font target'))
  try {
    expect(insertFigmaTemplate(live, saved.id, { locale: 'en', position: { x: 0, y: 0 } })).toBe(true)
    const document = live.authoredDocument
    expect(document.fonts?.['custom-mono']).toEqual(source.fonts['custom-mono'])
    expect(document.nodes[live.state.selection[0]].children).toHaveLength(3)
    validateDocument(document)
    validateRust(document)
  } finally {
    live.dispose()
  }
})

test('#6230 failed template resource import leaves the live document, selection and history unchanged', () => {
  const source = blank('Collision template')
  source.schemaVersion = 6
  source.fonts = { 'custom-mono': { family: 'ABeeZee', data: fontData } }
  const system = (source.designSystem = emptySystem())
  system.collections.brand = { name: 'Brand', modes: ['Light'], defaultMode: 'Light' }
  system.activeModes.brand = 'Light'
  system.variables.accent = {
    name: 'Accent',
    collection: 'brand',
    kind: 'color',
    values: { Light: '#2563eb' },
  }
  system.styles.card = {
    name: 'Card',
    kind: 'paint',
    value: [paint('#ffffff')],
    bindings: { 'fills.0.color': 'accent' },
  }
  const frame = node('frame', 0, 0, 120, 100)
  frame.styleRefs = { fills: 'card' }
  const text = node('text', 10, 10, 100, 30)
  text.name = 'Mono'
  text.text = 'Hello'
  text.textStyle = { ...defaultTextStyle(), fontId: 'custom-mono' }
  frame.children = [text.id]
  source.nodes[frame.id] = frame
  source.nodes[text.id] = text
  source.pages[0].children = [frame.id]
  validateDocument(source)
  const saved = saveCustomTemplate(source, 'Collision', 'en')
  const target = blank('Live target')
  target.fonts = { 'custom-mono': { family: 'ABeeZee', data: otherFontData } }
  const anchor = node('rectangle', 0, 0, 30, 30)
  target.nodes[anchor.id] = anchor
  target.pages[0].children = [anchor.id]
  validateDocument(target)
  const live = new Editor(target)
  try {
    const before = JSON.stringify(live.authoredDocument)
    const revision = live.state.version
    const selection = [...live.state.selection]
    expect(insertFigmaTemplate(live, saved.id, { locale: 'en', position: { x: 0, y: 0 } })).toBe(false)
    expect(JSON.stringify(live.authoredDocument)).toBe(before)
    expect(live.state.version).toBe(revision)
    expect(live.state.selection).toEqual(selection)
    expect(live.state.doc.designSystem).toBeUndefined()
    expect(live.state.doc.pages).toHaveLength(1)
  } finally {
    live.dispose()
  }
})

test('#6230 dangling template style references fail closed without mutating the live document', () => {
  const source = blank('Dangling template')
  source.schemaVersion = 4
  const frame = node('frame', 0, 0, 100, 100)
  frame.styleRefs = { fills: 'missing-style' }
  source.nodes[frame.id] = frame
  source.pages[0].children = [frame.id]
  validateDocument(source)
  const saved = saveCustomTemplate(source, 'Dangling', 'en')
  const live = new Editor(blank('Live dangling'))
  try {
    const before = JSON.stringify(live.authoredDocument)
    expect(insertFigmaTemplate(live, saved.id, { locale: 'en', position: { x: 0, y: 0 } })).toBe(false)
    expect(JSON.stringify(live.authoredDocument)).toBe(before)
    expect(live.state.version).toBe(0)
    expect(live.state.doc.designSystem).toBeUndefined()
  } finally {
    live.dispose()
  }
})

test('#6230 invalid template design-system style reference fails closed atomically', () => {
  const source = blank('Mismatched style template')
  source.schemaVersion = 6
  const system = (source.designSystem = emptySystem())
  system.styles.textOnly = {
    name: 'Text only',
    kind: 'text',
    value: { ...defaultTextStyle() },
  }
  const frame = node('frame', 0, 0, 100, 100)
  frame.styleRefs = { fills: 'textOnly' }
  source.nodes[frame.id] = frame
  source.pages[0].children = [frame.id]
  validateDocument(source)
  const saved = saveCustomTemplate(source, 'Mismatched', 'en')
  const live = new Editor(blank('Live mismatched'))
  try {
    const before = JSON.stringify(live.authoredDocument)
    expect(insertFigmaTemplate(live, saved.id, { locale: 'en', position: { x: 0, y: 0 } })).toBe(false)
    expect(JSON.stringify(live.authoredDocument)).toBe(before)
    expect(live.state.version).toBe(0)
    expect(live.state.doc.designSystem).toBeUndefined()
    expect(live.state.doc.pages).toHaveLength(1)
  } finally {
    live.dispose()
  }
})

test('#6230 sketch layout receipt bindings do not require a design system', () => {
  const source = blank('Receipt template')
  source.schemaVersion = 4
  const frame = node('frame', 0, 0, 100, 100)
  frame.bindings = { sketchStack: 'true' }
  source.nodes[frame.id] = frame
  source.pages[0].children = [frame.id]
  validateDocument(source)
  const saved = saveCustomTemplate(source, 'Receipt', 'en')
  const live = new Editor(blank('Live receipt'))
  try {
    expect(insertFigmaTemplate(live, saved.id, { locale: 'en', position: { x: 0, y: 0 } })).toBe(true)
    const document = live.authoredDocument
    expect(document.nodes[live.state.selection[0]].bindings).toEqual({ sketchStack: 'true' })
    expect(document.designSystem).toBeUndefined()
    validateDocument(document)
    validateRust(document)
  } finally {
    live.dispose()
  }
})

test('#6230 cross-page component instances import their master closure into the live document', () => {
  const source = blank('Cross page template')
  source.schemaVersion = 6
  source.fonts = { 'custom-mono': { family: 'ABeeZee', data: fontData } }
  const system = (source.designSystem = emptySystem())
  system.collections.brand = { name: 'Brand', modes: ['Light'], defaultMode: 'Light' }
  system.activeModes.brand = 'Light'
  system.variables.accent = {
    name: 'Accent',
    collection: 'brand',
    kind: 'color',
    values: { Light: '#2563eb' },
  }
  system.variables.opacity = {
    name: 'Opacity',
    collection: 'brand',
    kind: 'number',
    values: { Light: 0.5 },
  }
  system.styles.card = {
    name: 'Card',
    kind: 'paint',
    value: [paint('#ffffff')],
    bindings: { 'fills.0.color': 'accent' },
  }
  const templatePage = source.pages[0]
  templatePage.name = 'Template'
  const componentsPage = { id: uid(), name: 'Components', children: [] as string[], background: '#ffffff' }
  source.pages.push(componentsPage)
  const master = node('frame', 40, 50, 180, 90)
  master.name = 'Master button'
  master.component = { variants: {}, properties: {} }
  master.styleRefs = { fills: 'card' }
  master.bindings = { opacity: 'opacity' }
  const label = node('text', 20, 20, 100, 24)
  label.name = 'Label'
  label.text = 'Click'
  label.textStyle = { ...defaultTextStyle(), fontId: 'custom-mono' }
  master.children = [label.id]
  source.nodes[master.id] = master
  source.nodes[label.id] = label
  componentsPage.children = [master.id]
  stampKeys(source, master.id)
  insertInstance(source, master.id, templatePage.id, { x: 12, y: 34 })
  validateDocument(source)
  validateRust(source)
  const saved = saveCustomTemplate(source, 'Cross page', 'en')
  const live = new Editor(blank('Live cross page'))
  try {
    expect(insertFigmaTemplate(live, saved.id, { locale: 'en', position: { x: 50, y: 70 } })).toBe(true)
    const document = live.authoredDocument
    const inserted = document.nodes[live.state.selection[0]]
    expect(inserted.instance).toBeTruthy()
    const componentId = inserted.instance?.componentId
    const masterClone = componentId ? document.nodes[componentId] : undefined
    expect(masterClone?.component).toBeTruthy()
    expect(document.pages.some(page => page.name === '组件资源' && page.children.includes(componentId as string))).toBe(true)
    expect(document.fonts?.['custom-mono']).toEqual(source.fonts['custom-mono'])
    expect(document.designSystem?.styles[masterClone?.styleRefs?.fills as string]?.name).toBe('Card')
    expect(document.designSystem?.variables[masterClone?.bindings?.opacity as string]?.name).toBe('Opacity')
    validateDocument(document)
    validateRust(document)
    expect(insertFigmaTemplate(live, saved.id, { locale: 'en', position: { x: 300, y: 70 } })).toBe(true)
    const second = live.authoredDocument
    const secondInserted = second.nodes[live.state.selection[0]]
    const secondComponentId = secondInserted.instance?.componentId
    expect(secondComponentId).toBeTruthy()
    expect(secondComponentId).not.toBe(componentId)
    expect(secondComponentId && second.nodes[secondComponentId]?.component).toBeTruthy()
    validateDocument(second)
    validateRust(second)
  } finally {
    live.dispose()
  }
})

test('#6230 corrupted custom template throws without mutating the document and #8188 keeps UI Kit browser out of Figma Frame presets', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  localStorage.setItem(CUSTOM_FIGMA_TEMPLATES_KEY, JSON.stringify([{
    id: 'custom-broken',
    name: 'Broken template',
    createdAt: 1,
    documentJson: '{broken',
  }]))
  const document = blank('UI live')
  const anchor = node('rectangle', 0, 0, 10, 10)
  document.nodes[anchor.id] = anchor
  document.pages[0].children = [anchor.id]
  editor = new Editor(document)
  await act(async () => root?.render(<SketchFrameTemplates editor={editor as Editor} />))
  expect(host.querySelector('[data-testid="figma-template-browser"]')).toBeNull()
  expect(host.querySelector('[data-figma-template="custom-broken"]')).toBeNull()
  const before = JSON.stringify(editor.authoredDocument)
  expect(() => insertFigmaTemplate(editor as Editor, 'custom-broken', { locale: 'zh-CN' })).toThrow('该自定义模板已损坏')
  expect(JSON.stringify(editor.authoredDocument)).toBe(before)
  expect(editor.state.version).toBe(0)
})
