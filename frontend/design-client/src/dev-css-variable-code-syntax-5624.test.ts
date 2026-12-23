import type { DesignDocument } from "./model"
import { expect, test } from 'vitest'
import { exportDesignCode } from './automation/export'
import { devHandoffCode } from './dev-handoff'
import { generateDevCode } from './dev-codegen'
import { emptySystem } from './design-system'
import { blank, node, paint, stroke } from './model'
import { Editor } from './engine'
import { encodeDocumentBinary, decodeDocumentBinary } from './kernel/binfmt'

for (const mode of ['Light', 'Dark'] as const) for (const unit of ['px', 'pt', 'rem'] as const) {
  test(`Dev CSS source token scope ${mode}/${unit}`, () => {
    const doc = blank('CSS handoff tokens')
    doc.schemaVersion = 6
    const system = doc.designSystem = emptySystem()
    system.collections.theme = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    system.activeModes.theme = mode
    for (const [id, WEB] of [['fill', 'var(--brand-16px)'], ['stroke', 'var(--border)'], ['unsafe', 'var(--brand);background:url(https://example.invalid)']]) {
      system.variables[id] = { name: id, kind: 'color', collection: 'theme', values: { Light: '#ff0000', Dark: '#0000ff' }, codeSyntax: { WEB } }
    }
    const bound = node('rectangle', 0, 0, 100, 40)
    bound.fills = [paint('#ff0000')]; bound.strokes = [stroke('#ff0000', 2)]; bound.bindings = { 'fills.0.color': 'fill' }
    const unbound = node('rectangle', 120, 0, 100, 40); unbound.fills = [paint('#ff0000')]
    const outline = node('rectangle', 240, 0, 100, 40); outline.fills = [paint('#ff0000')]; outline.strokes = [stroke('#ff0000', 2)]; outline.bindings = { 'strokes.0.paint.color': 'stroke' }
    const text = node('text', 0, 60, 100, 40); text.text = 'Label'; text.fills = [paint('#ff0000')]; text.bindings = { 'fills.0.color': 'fill' }
    const unsafe = node('rectangle', 120, 60, 100, 40); unsafe.fills = [paint('#ff0000')]; unsafe.bindings = { 'fills.0.color': 'unsafe' }
    const fade = node('rectangle', 240, 60, 100, 40); fade.fills = [{...paint('#ff0000'), opacity: 0.5}]; fade.bindings = { 'fills.0.color': 'fill' }
    for (const n of [bound, unbound, outline, text, unsafe, fade]) doc.nodes[n.id] = n
    const ids = [bound.id, unbound.id, outline.id, text.id, unsafe.id, fade.id]; doc.pages[0].children = ids
    const e = new Editor(doc)
    try {
      const snapshot = e.state.doc; const before = encodeDocumentBinary(e.authoredDocument); const pageId = doc.pages[0].id
      const plain = exportDesignCode(snapshot, { pageId, nodeIds: ids }).css
      const expectTokenScope = (code: string) => {
        const rules = code.split('\n'); const rule = (num:number) => rules.find(x => x.startsWith(`#design-node-${num}{`))!
        expect(rule(1)).toContain('background-color:var(--brand-16px)')
        expect(rule(2)).toContain('background-color:#ff0000')
        expect(rule(3)).toContain('background-color:#ff0000')
        expect(code).toContain('var(--border)'); expect(rule(4)).toContain('color:var(--brand-16px)')
        expect(rule(5)).toContain(mode === 'Light' ? '#ff0000' : '#0000ff');expect(rule(5)).not.toContain('var(--brand)')
        expect(rule(6)).not.toContain('var(--brand-16px)')
        expect(code).not.toContain('example.invalid');expect(code).not.toContain('var(--brand-12pt)')
      }
      const live = devHandoffCode(snapshot,pageId,ids,'css',unit);expect(live.error).toBeUndefined();expectTokenScope(live.text)
      expectTokenScope(generateDevCode(snapshot,{pageId,nodeIds:ids,platform:'css',unit}))
      expect(plain).not.toContain('var(--brand-16px)');expect(plain).not.toContain('example.invalid');expect(plain).toContain(mode === 'Light' ? '#ff0000' : '#0000ff')
      expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before);expect(encodeDocumentBinary((decodeDocumentBinary(before) as DesignDocument))).toEqual(before)
    } finally { e.dispose() }
  })
}
