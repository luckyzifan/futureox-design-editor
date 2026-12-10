import { expect, test } from 'vitest'
import { blank, node, stroke } from './model'
import { Editor } from './engine'
import { setWholeTextFontSize } from './text'
import { prototypeFixedViews } from './prototype'
import { prototypeStickySplit } from './prototype-sticky'
import { remapReferences } from './components'
import { gamutMark, paintReadout } from './color-field'
import { selectedPaintSwap, swapSelectionPaints } from './sketch-paint-commands'
import { translateProperty } from './property-interface-messages'

test('#2082: prototype fixed and sticky splits emit valid color(srgb 0 0 0 / 0) page backgrounds', () => {
  const doc = blank('Proto')
  const frame = node('frame', 0, 0, 390, 844)
  frame.prototypeOverflow = 'vertical'
  const fixedBar = node('rectangle', 0, 0, 390, 64)
  fixedBar.fixedToViewport = true
  const stickyHead = node('rectangle', 0, 120, 390, 48)
  stickyHead.stickyScroll = true
  frame.children = [fixedBar.id, stickyHead.id]
  doc.nodes[frame.id] = frame
  doc.nodes[fixedBar.id] = fixedBar
  doc.nodes[stickyHead.id] = stickyHead
  doc.pages[0].children = [frame.id]

  const fixedSplit = prototypeFixedViews(doc, frame.id)
  expect(fixedSplit).not.toBeNull()
  expect(fixedSplit!.fixed.pages[0].background).toBe('color(srgb 0 0 0 / 0)')

  const stickySplit = prototypeStickySplit(doc, fixedSplit!.main, frame.id)
  expect(stickySplit).not.toBeNull()
  expect(stickySplit!.sticky.pages[0].background).toBe('color(srgb 0 0 0 / 0)')
})

test('#2055: setWholeTextFontSize scales Sketch paragraph minimum/maximum line heights when lineHeightPixels is unset', () => {
  const text = node('text', 0, 0, 200, 140)
  text.fontSize = 20
  text.text = 'Hello'
  text.textRuns = [
    {
      start: 0,
      end: 5,
      fontSize: 20,
      paragraph: {
        align: 'start',
        minimumLineHeight: 30,
        maximumLineHeight: 30,
        spacing: 0,
        indent: 0,
      },
    },
  ]
  setWholeTextFontSize(text, 96)
  expect(text.fontSize).toBe(96)
  expect(text.textRuns[0].fontSize).toBeUndefined()
  expect(text.textRuns[0].paragraph?.minimumLineHeight).toBe(144)
  expect(text.textRuns[0].paragraph?.maximumLineHeight).toBe(144)
})

test('#2093: remapReferences remaps instance override paths and slot keys when cloning a component + instance', () => {
  const doc = blank('Components')
  const master = node('frame', 0, 0, 120, 40)
  master.component = { variants: {}, properties: {} }
  const label = node('text', 8, 8, 100, 24)
  label.text = 'Default'
  master.children = [label.id]
  const instance = node('frame', 200, 0, 120, 40)
  instance.instance = {
    componentId: master.id,
    propertyValues: {},
    overrides: {
      [label.id]: { text: 'Custom override' },
    },
    slotContents: {
      [`slot/${label.id}`]: [label.id],
    },
  }
  doc.nodes[master.id] = master
  doc.nodes[label.id] = label
  doc.nodes[instance.id] = instance
  doc.pages[0].children = [master.id, instance.id]

  const clonedInstance = structuredClone(instance)
  const idMap = new Map<string, string>([
    [master.id, 'master-copy'],
    [label.id, 'label-copy'],
    [instance.id, 'instance-copy'],
  ])
  remapReferences(clonedInstance, idMap, doc)
  expect(clonedInstance.instance?.componentId).toBe('master-copy')
  expect(clonedInstance.instance?.overrides['label-copy']).toEqual({ text: 'Custom override' })
  expect(clonedInstance.instance?.overrides[label.id]).toBeUndefined()
  expect(clonedInstance.instance?.slotContents?.['slot/label-copy']).toEqual(['label-copy'])
})

test('#2084/#2059: opaque 8-bit color(srgb ... / 1) formats as clean hex without a false gamut badge', () => {
  const opaqueSrgb = 'color(srgb 0.8509804 0.8509804 0.8392157 / 1)'
  expect(gamutMark(opaqueSrgb)).toBeNull()
  expect(paintReadout(opaqueSrgb)).toBe('D9D9D6')

  const wideP3 = 'color(display-p3 0.9607843 0.1234567 0.0823529)'
  expect(gamutMark(wideP3)?.label).toBe('P3')
  expect(paintReadout(wideP3)).toBe('0.961 0.123 0.082')
})

test('#2076: Shift+X paint swap supports text layers with uniform run color and rejects multi-color runs', () => {
  const doc = blank('TextSwap')
  const uniformText = node('text', 0, 0, 120, 40)
  uniformText.text = 'Hello'
  uniformText.fills = [{ ...uniformText.fills[0], color: '#112233', visible: true }]
  uniformText.strokes = [{ ...stroke(), visible: true, paint: { ...stroke().paint, color: '#ff0000', visible: true } }]
  uniformText.textRuns = [
    { start: 0, end: 2, color: '#112233' },
    { start: 2, end: 5, color: '#112233' },
  ]
  const mixedText = node('text', 0, 60, 120, 40)
  mixedText.text = 'Hi'
  mixedText.textRuns = [
    { start: 0, end: 1, color: '#112233' },
    { start: 1, end: 2, color: '#445566' },
  ]
  doc.nodes[uniformText.id] = uniformText
  doc.nodes[mixedText.id] = mixedText
  doc.pages[0].children = [uniformText.id, mixedText.id]

  const editor = new Editor(doc)
  try {
    editor.select([uniformText.id])
    expect(selectedPaintSwap(editor)?.length).toBe(1)
    swapSelectionPaints(editor, 'rejected')
    expect(editor.state.doc.nodes[uniformText.id].fills[0].color).toBe('#ff0000')
    expect(editor.state.doc.nodes[uniformText.id].strokes[0].paint.color).toBe('#112233')
    expect(editor.state.doc.nodes[uniformText.id].textRuns?.every(r => r.color === undefined)).toBe(true)

    editor.select([mixedText.id])
    expect(selectedPaintSwap(editor)).toBeNull()
  } finally {
    editor.dispose()
  }
})

test('#2089: all pdfVectorIssues strings have English translations', () => {
  const keys = [
    '滤镜效果',
    '蒙版',
    '角向/菱形渐变',
    '扩展 sRGB 预览',
    '线性光广色域/HDR 合成',
    '渐变描边',
    '透明渐变',
    '蒙版混合效果',
  ]
  for (const key of keys) {
    const en = translateProperty(key, 'en')
    expect(en).not.toMatch(/[\u4e00-\u9fff]/)
  }
})
