import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, node, type DesignDocument } from './model'
import { emptySystem, setVariableMode } from './design-system'
import { decodeDocumentBinary, encodeDocumentBinary } from './kernel/binfmt'
import { exportVariableModeTokens, importVariableModeTokens } from './variable-tokens'
import { setVariableCodeSyntax, setVariableDescription } from './variable-editing'

const editors: Editor[] = []
afterEach(() => editors.splice(0).forEach(editor => editor.dispose()))

function fixture() {
  const doc = blank('Tokens')
  doc.schemaVersion = 6
  doc.designSystem = emptySystem()
  const system = doc.designSystem
  system.collections.c = { name: 'Primitives', modes: ['Mode 1', 'Mode 2'], defaultMode: 'Mode 1' }
  system.activeModes.c = 'Mode 1'
  system.variables.gap = { name: 'Gap QA', kind: 'number', collection: 'c', values: { 'Mode 1': 16, 'Mode 2': 20 } }
  system.variables.gap2 = { name: 'Gap QA 2', kind: 'number', collection: 'c', values: { 'Mode 1': { alias: 'gap' }, 'Mode 2': 73 } }
  system.variables.accent = { name: 'Accent QA 4', kind: 'color', collection: 'c', description: 'Stroke only QA', codeSyntax: { WEB: 'arity4' }, values: { 'Mode 1': '#ff0000', 'Mode 2': '#00ff00' } }
  system.variables.flag = { name: 'Ready', kind: 'boolean', collection: 'c', values: { 'Mode 1': true, 'Mode 2': false } }
  system.variables.copy = { name: 'Label/body', kind: 'string', collection: 'c', values: { 'Mode 1': 'Hello', 'Mode 2': 'Night' } }
  const frame = node('frame', 0, 0, 125, 100)
  frame.name = 'Frame 2'
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  return { doc, frame }
}

test('one mode exports numbers, colors, booleans, strings and aliases, then imports without the other mode', () => {
  const { doc } = fixture()
  const file = exportVariableModeTokens(doc, 'c', 'Mode 1')
  expect(file.fileName).toBe('Mode 1.tokens.json')
  const parsed = JSON.parse(file.json) as {
    $extensions: { 'com.figma.modeName': string }
    'Gap QA 2': { $type: string; $value: string }
    'Accent QA 4': { $type: string; $value: string; $description: string; $extensions: { 'com.figma.codeSyntax': { WEB: string } } }
    Ready: { $type: string; $value: boolean }
    Label: { body: { $type: string; $value: string } }
  }
  expect(parsed.$extensions['com.figma.modeName']).toBe('Mode 1')
  expect(parsed['Gap QA 2']).toMatchObject({ $type: 'number', $value: '{Gap QA}' })
  expect(parsed['Accent QA 4']).toMatchObject({ $type: 'color', $value: '#ff0000', $description: 'Stroke only QA' })
  expect(parsed['Accent QA 4'].$extensions['com.figma.codeSyntax'].WEB).toBe('arity4')
  expect(parsed.Ready).toEqual({ $type: 'boolean', $value: true, $extensions: { 'com.figma.variableId': 'flag' } })
  expect(parsed.Label.body).toMatchObject({ $type: 'string', $value: 'Hello' })
  expect(JSON.stringify(parsed)).not.toContain('Mode 2')
  const editor = new Editor(doc)
  editors.push(editor)
  editor.change('改值', draft => { draft.designSystem!.variables.gap2.values['Mode 1'] = 1 })
  editor.change('导入变量模式', draft => importVariableModeTokens(draft, 'c', file.json))
  const values = editor.state.doc.designSystem!.variables.gap2.values
  expect(values['Mode 1']).toEqual({ alias: 'gap' })
  expect(values['Mode 2']).toBe(73)
  expect(editor.state.doc.designSystem!.variables.accent.description).toBe('Stroke only QA')
  expect(editor.state.doc.designSystem!.variables.copy.values['Mode 2']).toBe('Night')
  editor.undo()
  expect(editor.state.doc.designSystem!.variables.gap2.values['Mode 1']).toBe(1)
  const reopened = new Editor(JSON.parse(JSON.stringify(editor.state.doc)))
  editors.push(reopened)
  expect(reopened.state.doc.designSystem!.variables.accent.codeSyntax?.WEB).toBe('arity4')
})

test('description and web code name survive save, reopen and undo', () => {
  const { doc, frame } = fixture()
  delete doc.designSystem!.variables.accent.description
  delete doc.designSystem!.variables.accent.codeSyntax
  frame.bindings = { width: 'gap' }
  const editor = new Editor(doc)
  editors.push(editor)
  editor.change('设置变量描述', draft => {
    setVariableDescription(draft, 'accent', 'Stroke only QA')
    setVariableCodeSyntax(draft, 'accent', 'WEB', 'arity4')
  })
  const saved = decodeDocumentBinary(encodeDocumentBinary(editor.state.doc)) as DesignDocument
  expect(saved.designSystem?.variables.accent.description).toBe('Stroke only QA')
  expect(saved.designSystem?.variables.accent.codeSyntax).toEqual({ WEB: 'arity4' })
  const reopened = new Editor(saved)
  editors.push(reopened)
  expect(reopened.state.doc.designSystem!.variables.accent.codeSyntax?.WEB).toBe('arity4')
  editor.undo()
  expect(editor.state.doc.designSystem!.variables.accent.description).toBeUndefined()
  expect(editor.state.doc.designSystem!.variables.accent.codeSyntax).toBeUndefined()
  editor.redo()
  expect(editor.state.doc.designSystem!.variables.accent.codeSyntax?.WEB).toBe('arity4')
  editor.change('切换模式', draft => setVariableMode(draft, 'c', 'Mode 2'))
  expect(editor.state.doc.nodes[frame.id].width).toBe(20)
  expect(editor.state.doc.nodes[frame.id].bindings?.width).toBe('gap')
})

test('token names with a decimal point round-trip through aliases instead of collapsing', () => {
  const { doc } = fixture()
  const system = doc.designSystem!
  system.variables.half = { name: 'spacing/0.5', kind: 'number', collection: 'c', values: { 'Mode 1': 2, 'Mode 2': 3 } }
  system.variables.halfAlias = { name: 'spacing/alias', kind: 'number', collection: 'c', values: { 'Mode 1': { alias: 'half' }, 'Mode 2': 4 } }
  const file = exportVariableModeTokens(doc, 'c', 'Mode 1')
  expect(JSON.parse(file.json).spacing['0.5'].$value).toBe(2)
  const editor = new Editor(doc)
  editors.push(editor)
  editor.change('导入变量模式', draft => importVariableModeTokens(draft, 'c', file.json))
  const values = editor.state.doc.designSystem!.variables.halfAlias.values
  expect(values['Mode 1']).toEqual({ alias: 'half' })
  expect(editor.state.doc.designSystem!.variables.half.values['Mode 1']).toBe(2)
})

test('explicit empty variable scopes round-trip separately from all scopes', () => {
  const { doc } = fixture()
  doc.designSystem!.variables.accent.scopes = []
  const file = exportVariableModeTokens(doc, 'c', 'Mode 1')
  const parsed = JSON.parse(file.json)
  expect(parsed['Accent QA 4'].$extensions['com.figma.scopes']).toEqual([])
  const target = fixture()
  target.doc.designSystem!.variables.accent.scopes = ['STROKE_COLOR']
  const editor = new Editor(target.doc)
  editors.push(editor)
  editor.change('导入空范围', draft => importVariableModeTokens(draft, 'c', file.json))
  expect(editor.state.doc.designSystem!.variables.accent.scopes).toEqual([])
})

test('DTCG color objects, scopes and native width scopes survive import/export', () => {
  const { doc } = fixture()
  doc.colorManagement = { documentSpace: 'display-p3', referenceWhiteNits: 200, peakLuminanceNits: 1000 }
  doc.rasterProfile = 'figma'
  doc.designSystem!.variables.accent.scopes = ['STROKE_COLOR']
  const file = exportVariableModeTokens(doc, 'c', 'Mode 1')
  const parsed = JSON.parse(file.json)
  expect(parsed['Accent QA 4'].$extensions['com.figma.scopes']).toEqual(['STROKE_COLOR'])
  parsed['P3 Green'] = { $type: 'color', $value: { colorSpace: 'display-p3', components: [0, 1, 0], alpha: 0.5 } }
  parsed['Srgb Blue'] = { $type: 'color', $value: { colorSpace: 'srgb', components: [0, 0, 1], alpha: 1 } }
  const editor = new Editor(doc)
  editors.push(editor)
  editor.change('导入变量模式', draft => importVariableModeTokens(draft, 'c', JSON.stringify(parsed)))
  const variables = Object.values(editor.state.doc.designSystem!.variables)
  expect(variables.find(v => v.name === 'P3 Green')?.values['Mode 1']).toBe('color(display-p3 0 1 0 / 0.5)')
  expect(variables.find(v => v.name === 'Srgb Blue')?.values['Mode 1']).toBe('#0000ff')
  expect(variables.find(v => v.name === 'Accent QA 4')?.scopes).toEqual(['STROKE_COLOR'])
})

test('many dotted aliases resolve against a large existing variable set', () => {
  const { doc } = fixture()
  const system = doc.designSystem!
  for (let i = 0; i < 1000; i++) {
    system.variables[`base-${i}`] = {
      name: `base/v${i}`, kind: 'number', collection: 'c',
      values: { 'Mode 1': i, 'Mode 2': i + 1 },
    }
  }
  const aliases: Record<string, unknown> = {}
  for (let i = 0; i < 100; i++) aliases[`a${i}`] = { $type: 'number', $value: `{base.v${i}}` }
  importVariableModeTokens(doc, 'c', JSON.stringify({
    $extensions: { 'com.figma.modeName': 'Mode 1' },
    alias: aliases,
  }))
  const byName = new Map(Object.values(system.variables).map(variable => [variable.name, variable]))
  expect([...byName.keys()].filter(name => name.startsWith('alias/'))).toHaveLength(100)
  for (let i = 0; i < 100; i++) {
    expect(byName.get(`alias/a${i}`)?.values['Mode 1']).toEqual({ alias: `base-${i}` })
    expect(byName.get(`alias/a${i}`)?.values['Mode 2']).toBe(0)
  }
  expect(system.variables['base-999'].values['Mode 1']).toBe(999)
})

test('cross-collection dotted aliases resolve through collection names', () => {
  const { doc } = fixture()
  const system = doc.designSystem!
  system.collections.sem = { name: 'Semantic', modes: ['Mode 1'], defaultMode: 'Mode 1' }
  system.activeModes.sem = 'Mode 1'
  system.variables.brandPrimary = {
    name: 'brand/primary', kind: 'color', collection: 'sem',
    values: { 'Mode 1': '#112233' },
  }
  importVariableModeTokens(doc, 'c', JSON.stringify({
    $extensions: { 'com.figma.modeName': 'Mode 1' },
    'Accent QA 4': { $type: 'color', $value: '{Semantic.brand.primary}' },
  }))
  expect(system.variables.accent.values['Mode 1']).toEqual({ alias: 'brandPrimary' })
})

test('duplicate dotted paths still throw the same error', () => {
  const { doc } = fixture()
  const system = doc.designSystem!
  system.variables.slash = { name: 'a/b/c', kind: 'number', collection: 'c', values: { 'Mode 1': 1, 'Mode 2': 2 } }
  system.variables.dotted = { name: 'a.b/c', kind: 'number', collection: 'c', values: { 'Mode 1': 3, 'Mode 2': 4 } }
  expect(() => importVariableModeTokens(doc, 'c', JSON.stringify({
    $extensions: { 'com.figma.modeName': 'Mode 1' },
    Alias: { $type: 'number', $value: '{a.b.c}' },
  }))).toThrow('集合内有多个令牌路径为「a.b.c」的变量')
})

test('exact variable names keep priority over colliding dotted paths', () => {
  const { doc } = fixture()
  const system = doc.designSystem!
  system.variables.slash = { name: 'a/b', kind: 'number', collection: 'c', values: { 'Mode 1': 1, 'Mode 2': 2 } }
  system.variables.dotted = { name: 'a.b', kind: 'number', collection: 'c', values: { 'Mode 1': 3, 'Mode 2': 4 } }
  importVariableModeTokens(doc, 'c', JSON.stringify({
    $extensions: { 'com.figma.modeName': 'Mode 1' },
    Alias: { $type: 'number', $value: '{a.b}' },
  }))
  const alias = Object.values(system.variables).find(variable => variable.name === 'Alias')
  expect(alias?.values['Mode 1']).toEqual({ alias: 'dotted' })
})

test('imports without aliases do not validate unrelated invalid token names', () => {
  const { doc } = fixture()
  const system = doc.designSystem!
  system.variables.weird = { name: 'Bad/$token', kind: 'number', collection: 'c', values: { 'Mode 1': 1, 'Mode 2': 2 } }
  expect(() => importVariableModeTokens(doc, 'c', JSON.stringify({
    $extensions: { 'com.figma.modeName': 'Mode 1' },
    Fresh: { $type: 'number', $value: 7 },
  }))).not.toThrow()
  const fresh = Object.values(system.variables).find(variable => variable.name === 'Fresh')
  expect(fresh?.values['Mode 1']).toBe(7)
  expect(system.variables.weird.values['Mode 1']).toBe(1)
})

test('dotted alias import still rejects invalid existing token paths', () => {
  const { doc } = fixture()
  doc.designSystem!.variables.weird = { name: 'Bad/$token', kind: 'number', collection: 'c', values: { 'Mode 1': 1, 'Mode 2': 2 } }
  expect(() => importVariableModeTokens(doc, 'c', JSON.stringify({
    $extensions: { 'com.figma.modeName': 'Mode 1' },
    Alias: { $type: 'number', $value: '{missing.path}' },
  }))).toThrow('变量名称「Bad/$token」不能作为令牌路径')
})
