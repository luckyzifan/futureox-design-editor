// Regression coverage for #6222: a Figma variant switch preserves an
// overridden layer property only while both variants share that property's
// default. Defaults are compared without generated paint/stroke/effect ids.
import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, node, paint, type DesignDocument, type DesignNode, type Paint } from './model'
import { insertInstance } from './components'

const editors: Editor[] = []
afterEach(() => editors.splice(0).forEach(editor => editor.dispose()))

function makeFixture() {
  const doc = blank('Variant override defaults #6222')
  const set = node('section', 0, 0, 360, 180)
  set.name = 'Tier card'
  set.componentSet = true
  set.fills = []

  const variant = (tier: 'Starter' | 'Plus', x: number, accent: string) => {
    const member = node('frame', x, 40, 120, 90)
    member.name = `Tier card/${tier}`
    member.component = { variants: { Tier: tier }, properties: {} }
    const shared = node('rectangle', 12, 12, 96, 28)
    shared.name = 'Shared badge'
    shared.fills = [paint('#256AC3')]
    const accentLayer = node('rectangle', 12, 50, 96, 28)
    accentLayer.name = 'Tier accent'
    accentLayer.fills = [paint(accent)]
    member.children = [shared.id, accentLayer.id]
    doc.nodes[shared.id] = shared
    doc.nodes[accentLayer.id] = accentLayer
    doc.nodes[member.id] = member
    set.children.push(member.id)
    return { member, shared, accent: accentLayer }
  }

  const starter = variant('Starter', 20, '#E09938')
  const plus = variant('Plus', 170, '#258C68')
  doc.nodes[set.id] = set
  doc.pages[0].children.push(set.id)
  const page = doc.pages[0].id
  const upper = insertInstance(doc, starter.member.id, page, { x: 0, y: 200 })
  const lower = insertInstance(doc, starter.member.id, page, { x: 180, y: 200 })
  return { doc, starter, plus, upper, lower }
}

function renderedChild(editor: Editor, owner: string, name: string): DesignNode {
  const found = Object.values(editor.state.doc.nodes).find(n =>
    n.instanceOrigin?.owner === owner && n.name === name)
  if (!found) throw new Error(`Missing rendered child ${name}`)
  return found
}

function renderedFills(editor: Editor, owner: string) {
  return {
    shared: renderedChild(editor, owner, 'Shared badge').fills[0].color,
    accent: renderedChild(editor, owner, 'Tier accent').fills[0].color,
  }
}

function setRenderedFill(editor: Editor, owner: string, name: string, color: string) {
  const child = renderedChild(editor, owner, name)
  editor.update([child.id], { fills: [{ ...paint(color), id: child.fills[0].id } as Paint] })
}

test('#6222 variant switch drops only overrides whose default property changed', () => {
  const fixture = makeFixture()
  const editor = new Editor(fixture.doc)
  editors.push(editor)

  setRenderedFill(editor, fixture.upper, 'Shared badge', '#D334A0')
  setRenderedFill(editor, fixture.upper, 'Tier accent', '#9142D5')
  expect(renderedFills(editor, fixture.upper)).toEqual({ shared: '#D334A0', accent: '#9142D5' })

  editor.switchVariant(fixture.upper, 'Tier', 'Plus')
  expect(editor.authoredDocument.nodes[fixture.upper].instance?.componentId).toBe(fixture.plus.member.id)
  expect(renderedFills(editor, fixture.upper)).toEqual({ shared: '#D334A0', accent: '#258C68' })
  const overrides = editor.authoredDocument.nodes[fixture.upper].instance!.overrides
  expect(overrides[fixture.plus.shared.id]?.fills).toMatchObject([{ color: '#D334A0' }])
  expect(overrides[fixture.plus.accent.id]).toBeUndefined()
  // The untouched control instance remains on Starter with its defaults.
  expect(editor.authoredDocument.nodes[fixture.lower].instance?.componentId).toBe(fixture.starter.member.id)
  expect(renderedFills(editor, fixture.lower)).toEqual({ shared: '#256AC3', accent: '#E09938' })

  editor.undo()
  expect(renderedFills(editor, fixture.upper)).toEqual({ shared: '#D334A0', accent: '#9142D5' })
  editor.redo()
  expect(renderedFills(editor, fixture.upper)).toEqual({ shared: '#D334A0', accent: '#258C68' })
})

test('#6222 text overrides and independent component swaps keep their existing semantics', () => {
  const fixture = makeFixture()
  const doc: DesignDocument = fixture.doc
  const starterText = node('text', 12, 12, 96, 28)
  starterText.name = 'Label'
  starterText.text = 'Starter'
  fixture.starter.member.children.push(starterText.id)
  doc.nodes[starterText.id] = starterText

  const plusText = node('text', 12, 12, 96, 28)
  plusText.name = 'Label'
  plusText.text = 'Plus'
  fixture.plus.member.children.push(plusText.id)
  doc.nodes[plusText.id] = plusText

  const independent = node('frame', 0, 340, 120, 90)
  independent.name = 'Independent'
  independent.component = { variants: {}, properties: {} }
  const independentBadge = node('rectangle', 12, 12, 96, 28)
  independentBadge.name = 'Shared badge'
  independentBadge.fills = [paint('#111111')]
  independent.children = [independentBadge.id]
  doc.nodes[independent.id] = independent
  doc.nodes[independentBadge.id] = independentBadge
  doc.pages[0].children.push(independent.id)

  const editor = new Editor(doc)
  editors.push(editor)
  setRenderedFill(editor, fixture.upper, 'Shared badge', '#D334A0')
  const label = renderedChild(editor, fixture.upper, 'Label')
  editor.update([label.id], { text: 'Custom' })

  editor.switchVariant(fixture.upper, 'Tier', 'Plus')
  expect(renderedChild(editor, fixture.upper, 'Label').text).toBe('Custom')
  expect(renderedChild(editor, fixture.upper, 'Shared badge').fills[0].color).toBe('#D334A0')

  // Swapping between independent components still transfers matching-name
  // layer overrides regardless of the target component's default fill.
  editor.swapInstance(fixture.upper, independent.id)
  expect(renderedChild(editor, fixture.upper, 'Shared badge').fills[0].color).toBe('#D334A0')
})
