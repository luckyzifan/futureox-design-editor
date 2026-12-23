import { expect, test } from 'vitest'
import { devBoxModel, devHandoffCode, devTokenRows } from './dev-handoff'
import { emptySystem } from './design-system'
import { allParents } from './geometry'
import { blank, defaultLayout, node, paint, stroke } from './model'
import { propertyUnits } from './property-units'

test('dev handoff shows padding, border, gap, live CSS, SwiftUI, and Compose from the layer', () => {
  const doc = blank('交接')
  doc.schemaVersion = 6
  const frame = node('frame', 8, 12, 392, 96)
  frame.name = '卡片'
  frame.layout = { ...defaultLayout(), mode: 'horizontal', padding: [10, 12, 14, 16], gap: 24 }
  frame.strokes = [stroke('#111111', 2)]
  doc.designSystem = emptySystem()
  doc.designSystem.collections.c = { name: 'Color', modes: ['Mode 1'], defaultMode: 'Mode 1' }
  doc.designSystem.variables.ink = {
    name: 'Ink', kind: 'color', collection: 'c',
    codeSyntax: { WEB: 'ink', iOS: 'Color.ink', ANDROID: 'Ink' },
    values: { 'Mode 1': '#111111' },
  }
  frame.bindings = { 'fills.0.color': 'ink' }
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]

  expect(devBoxModel(frame)).toMatchObject({
    width: 392, height: 96, padding: [10, 12, 14, 16], border: 2, gap: 24,
  })
  expect(devTokenRows(doc, frame)).toEqual([{ path: 'fills.0.color', name: 'Ink', web: 'ink', ios: 'Color.ink', android: 'Ink' }])
  const css = devHandoffCode(doc, doc.pages[0].id, [frame.id], 'css')
  expect(css.error).toBeUndefined()
  expect(css.text).toContain('392px')
  expect(css.text).toContain('gap:12px 24px')
  const swift = devHandoffCode(doc, doc.pages[0].id, [frame.id], 'swiftui').text
  expect(swift).toContain('.frame(width: 392, height: 96)')
  expect(swift).toContain('leading: 16')
  expect(swift).toContain('Color.ink')
  const compose = devHandoffCode(doc, doc.pages[0].id, [frame.id], 'compose').text
  expect(compose).toContain('.size(392.dp, 96.dp)')
  expect(compose).toContain('Ink')
})

test('#4445 SwiftUI uses HorizontalAlignment for VStack and emits padding before frame/background', () => {
  const doc = blank('Swift layout')
  const card = node('frame', 0, 0, 200, 120)
  card.name = 'Card'
  card.fills = [paint('#ffffff')]
  card.radii = [12, 12, 12, 12]
  card.layout = { ...defaultLayout(), mode: 'vertical', align: 'start', gap: 4, lineGap: 4, padding: [8, 12, 8, 12] }
  const child = node('text', 0, 0, 80, 20)
  child.text = 'Hello'
  card.children = [child.id]
  doc.nodes = { [card.id]: card, [child.id]: child }
  doc.pages[0].children = [card.id]
  const swift = devHandoffCode(doc, doc.pages[0].id, [card.id], 'swiftui').text
  expect(swift).toContain('VStack(alignment: .leading, spacing: 4)')
  expect(swift).not.toContain('VStack(alignment: .top')
  const padding = swift.indexOf('.padding(EdgeInsets(')
  const frame = swift.indexOf('.frame(width: 200')
  const background = swift.indexOf('.background(')
  expect(padding).toBeGreaterThan(-1)
  expect(padding).toBeLessThan(frame)
  expect(frame).toBeLessThan(background)

  card.layout = { ...card.layout, mode: 'vertical', align: 'end' }
  expect(devHandoffCode(doc, doc.pages[0].id, [card.id], 'swiftui').text).toContain('VStack(alignment: .trailing')
  card.layout = { ...card.layout, mode: 'horizontal', align: 'end' }
  expect(devHandoffCode(doc, doc.pages[0].id, [card.id], 'swiftui').text).toContain('HStack(alignment: .bottom')
})

test('#4445 Compose Column uses verticalArrangement, offsets stay on Modifier, and P3 args are floats', () => {
  const doc = blank('Compose layout')
  const column = node('frame', 0, 0, 200, 120)
  column.name = 'Column'
  column.layout = { ...defaultLayout(), mode: 'vertical', align: 'start', gap: 8, lineGap: 8, padding: [0, 0, 0, 0] }
  const child = node('rectangle', 0, 0, 40, 40)
  child.transform = [1, 0, 0, 1, 10, 20]
  child.fills = [{ ...paint('color(display-p3 1 0 0 / 0.5)'), opacity: 0.5 }]
  column.children = [child.id]
  const freeBox = node('frame', 0, 0, 80, 80)
  const placed = node('rectangle', 0, 0, 30, 30)
  placed.transform = [1, 0, 0, 1, 10, 20]
  placed.fills = [{ ...paint('color(display-p3 1 0 0 / 0.5)'), opacity: 0.5 }]
  freeBox.children = [placed.id]
  doc.nodes = { [column.id]: column, [child.id]: child, [freeBox.id]: freeBox, [placed.id]: placed }
  doc.pages[0].children = [column.id, freeBox.id]
  const compose = devHandoffCode(doc, doc.pages[0].id, [column.id], 'compose').text
  expect(compose).toContain('Column(verticalArrangement = Arrangement.spacedBy(8.dp))')
  expect(compose).not.toContain('Column(horizontalArrangement')
  expect(compose).toContain('Color(colorSpace = ColorSpaces.DisplayP3, red = 1f, green = 0f, blue = 0f, alpha = 0.25f)')
  const box = devHandoffCode(doc, doc.pages[0].id, [freeBox.id], 'compose').text
  expect(box).toContain('.offset(x = 10.dp, y = 20.dp)')
  expect(box).not.toMatch(/\n\)\s*\n\s*\.offset\(/)
})

test('#4446 devBoxModel ignores hidden/removed strokes and reports Grid gap', () => {
  const frame = node('frame', 0, 0, 200, 100)
  frame.strokes = [{ ...stroke('#000000', 4), visible: false }]
  frame.strokeWeights = [4, 4, 4, 4]
  expect(devBoxModel(frame).border).toBe(0)
  frame.strokes = []
  expect(devBoxModel(frame).border).toBe(0)
  frame.strokes = [{ ...stroke('#000000', 2), paint: { ...paint('#000000'), visible: false } }]
  expect(devBoxModel(frame).border).toBe(0)
  frame.strokes = [stroke('#000000', 2)]
  frame.strokeWeights = [1, 3, 1, 1]
  expect(devBoxModel(frame).border).toBe(3)
  frame.strokeWeights = undefined
  expect(devBoxModel(frame).border).toBe(2)
  frame.layout = { ...defaultLayout(), mode: 'grid', gap: 8, lineGap: 12 }
  expect(devBoxModel(frame).gap).toBe(8)
})

test('#5585 CSS handoff converts physical pt at 96 DPI while mobile handoff keeps logical units', () => {
  const doc = blank('CSS pt handoff')
  const frame = node('frame', 0, 0, 100, 40)
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  const css = devHandoffCode(doc, doc.pages[0].id, [frame.id], 'css', 'pt')
  expect(css.error).toBeUndefined()
  expect(css.text).toContain('width:75pt')
  expect(css.text).toContain('height:30pt')
  expect(css.text).not.toContain('width:100pt')
  const swift = devHandoffCode(doc, doc.pages[0].id, [frame.id], 'swiftui', 'pt').text
  expect(swift).toContain('.frame(width: 100, height: 40)')
  expect(swift).not.toContain('.frame(width: 75')
  const compose = devHandoffCode(doc, doc.pages[0].id, [frame.id], 'compose', 'dp').text
  expect(compose).toContain('.size(100.dp, 40.dp)')
})

test('mobile snippets preserve quotes, interpolation characters and line breaks as literals', () => {
  const doc = blank('Text literal')
  const text = node('text', 0, 0, 160, 80)
  text.name = 'Text\nrole'
  text.text = 'He said "price: $value"\\(name)\nsecond line\tend'
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  const swift = devHandoffCode(doc, doc.pages[0].id, [text.id], 'swiftui').text
  expect(swift).toContain(String.raw`Text(verbatim: "He said \"price: $value\"\\(name)\nsecond line\tend")`)
  const compose = devHandoffCode(doc, doc.pages[0].id, [text.id], 'compose').text
  expect(compose).toContain(String.raw`text = "He said \"price: \$value\"\\(name)\nsecond line\tend",`)
  expect(swift).toContain('// Text role\n')
  expect(compose).toContain('// Text role\n')
})


function nestedScaledFixture() {
  const doc = blank('Nested handoff')
  const group = node('group', 0, 0, 200, 150)
  group.name = 'Scaled group'
  group.transform = [1.2, 0.3, -0.1, 2.5, 40, 50]
  const card = node('frame', 0, 0, 160, 90)
  card.name = 'Card'
  card.transform = [0.8, 0.2, -0.2, 1.1, 12, 18]
  card.layout = { ...defaultLayout(), mode: 'horizontal', padding: [4, 6, 8, 10], gap: 12 }
  card.fills = [paint('#ffffff')]
  card.radii = [8, 8, 8, 8]
  card.strokes = [stroke('#111111', 2)]
  const heading = node('text', 0, 0, 80, 20)
  heading.name = 'Heading'
  heading.text = 'Hello'
  heading.fontSize = 14
  heading.fills = [paint('#ff0000'), paint('#00ff00'), { ...paint('#0000ff'), visible: false }]
  const block = node('rectangle', 0, 0, 40, 30)
  block.name = 'Block'
  block.transform = [0.5, 0.1, -0.1, 0.7, 6, 8]
  block.fills = [paint('#abcdef')]
  card.children = [heading.id, block.id]
  group.children = [card.id]
  doc.nodes = { [group.id]: group, [card.id]: card, [heading.id]: heading, [block.id]: block }
  doc.pages[0].children = [group.id]
  return { doc, group, card, heading, block, parents: allParents(doc), pageId: doc.pages[0].id }
}

test('devBoxModel accepts precomputed units for rotated and scaled ancestors with identical output', () => {
  const { doc, card, block, parents } = nestedScaledFixture()
  for (const target of [card, block]) {
    const oldBox = devBoxModel(target, doc, parents)
    const units = propertyUnits(doc, target.id, parents)
    expect(devBoxModel(target, doc, parents, units)).toEqual(oldBox)
  }
  expect(devBoxModel(card, doc, parents)).toEqual({
    width: 191.41243428784873,
    height: 244.140656179998,
    padding: [10.850695830222133, 7.1779662857943265, 21.701391660444266, 11.963277142990545],
    border: 5.5830492936066,
    gap: 14.355932571588653,
  })
  expect(devBoxModel(block, doc, parents)).toEqual({
    width: 30.920439841632266,
    height: 55.214688263178665,
    padding: [0, 0, 0, 0],
    border: 0,
    gap: null,
  })
})

test('SwiftUI and Compose nested snippets stay byte-identical across rotated and scaled ancestors', () => {
  const { doc, group, pageId } = nestedScaledFixture()
  expect(devHandoffCode(doc, pageId, [group.id], 'swiftui').text).toBe(`// Scaled group
ZStack(alignment: .topLeading) {
    // Card
    HStack(alignment: .top, spacing: 12) {
        // Heading
        Text(verbatim: "Hello")
            .font(.system(size: 39.081))
            .foregroundStyle(Color(red: 0, green: 1, blue: 0, opacity: 1))
            .frame(width: 95.706, height: 54.253)
        // Block
            Rectangle()
            .fill(Color(red: 0.671, green: 0.804, blue: 0.937, opacity: 1))
            .frame(width: 30.92, height: 55.215)
            .rotationEffect(.degrees(11.31))
    }
        .padding(EdgeInsets(top: 10.851, leading: 11.963, bottom: 21.701, trailing: 7.178))
        .frame(width: 191.412, height: 244.141)
        .background(RoundedRectangle(cornerRadius: 22.332, style: .continuous).fill(Color(red: 1, green: 1, blue: 1, opacity: 1)))
        .overlay(RoundedRectangle(cornerRadius: 22.332, style: .continuous).stroke(Color(red: 0.067, green: 0.067, blue: 0.067, opacity: 1), lineWidth: 5.583))
        .rotationEffect(.degrees(14.036)).offset(x: 12, y: 18)
}
    .frame(width: 247.386, height: 375.3)
    .rotationEffect(.degrees(14.036))`)
  expect(devHandoffCode(doc, pageId, [group.id], 'compose').text).toBe(`// Scaled group
Box(
    modifier = Modifier
        .size(247.386.dp, 375.3.dp)
        .rotate(14.036f)
) {
Box {
    // Card
    Box(
        modifier = Modifier
            .size(191.412.dp, 244.141.dp)
            .offset(x = 12.dp, y = 18.dp)
            .background(Color(0xFFFFFFFF), RoundedCornerShape(topStart = 22.332.dp, topEnd = 22.332.dp, bottomEnd = 22.332.dp, bottomStart = 22.332.dp))
            .border(5.583.dp, Color(0xFF111111), RoundedCornerShape(topStart = 22.332.dp, topEnd = 22.332.dp, bottomEnd = 22.332.dp, bottomStart = 22.332.dp))
            .rotate(14.036f)
        .padding(start = 11.963.dp, top = 10.851.dp, end = 7.178.dp, bottom = 21.701.dp)
    ) {
    Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        // Heading
        Text(
            text = "Hello",
            fontSize = 39.081.sp,
            color = Color(0xFF00FF00),
            modifier = Modifier
                .size(95.706.dp, 54.253.dp)
                .background(Color(0xFF00FF00))
        )
        // Block
        Box(
            modifier = Modifier
                .size(30.92.dp, 55.215.dp)
                .background(Color(0xFFABCDEF))
                .rotate(11.31f)
        ) {
        }
    }
    }
}
}`)
})
