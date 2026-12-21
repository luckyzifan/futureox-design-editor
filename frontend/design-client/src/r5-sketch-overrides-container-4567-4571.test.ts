import { beforeAll, describe, expect, test } from 'vitest'
import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { initializePicking } from './kernel/picking'
import { blank, node as makeNode, paint as makePaint } from './model'
import { applySketchTextOverride, insertInstance, resetInstance } from './components'
import { changeSketchContainerType } from './sketch-container-commands'
import { setSketchNodeBinding } from './sketch-node-bindings'
import { interfacePreference } from './interface-preference'
import { Editor } from './engine'

beforeAll(async () => {
  await initializePicking({
    wasm: new Uint8Array(
      await readFile(new URL('../public/kernel/design_kernel_bg.wasm', import.meta.url)),
    ),
    font: new Uint8Array(
      await readFile(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url)),
    ),
  })
})

describe('Round 5 Sketch Smart Layout, Tint, Overrides & WGSL Motion Blur (#4567 #4568 #4569 #4571)', () => {
  test('#4568 vector.wgsl lifts motionBlurPixel tapCount cap above 256u for MAX_SIGMA=512', () => {
    const wgslPath = path.resolve(__dirname, '../../../design-studio/crates/design-gpu-packet/shaders/vector.wgsl')
    const wgsl = readFileSync(wgslPath, 'utf8')
    const match = wgsl.match(/fn motionBlurPixel[\s\S]*?tapCount=min\(u32\(max\(header\.x,0\.\)\),(\d+)u\)/)
    expect(match).not.toBeNull()
    expect(Number(match![1])).toBeGreaterThanOrEqual(3073)
  })

  test('#4569 converting Sketch Frame to Group clears frame background fills so it does not turn into opaque white Group Tint', () => {
    const prevMode = interfacePreference.getSnapshot().uiMode
    interfacePreference.set({ uiMode: 'sketch' })
    try {
      const doc = blank('FrameToGroup')
      const child = makeNode('rectangle', 10, 10, 40, 40)
      child.fills = [makePaint('#ff0000')]
      const frame = makeNode('frame', 0, 0, 100, 100)
      frame.fills = [makePaint('#ffffff')]
      frame.children = [child.id]
      doc.nodes[child.id] = child
      doc.nodes[frame.id] = frame
      doc.pages[0].children = [frame.id]
      const editor = new Editor(doc)
      editor.select([frame.id])

      changeSketchContainerType(editor, 'group')
      const converted = editor.state.doc.nodes[frame.id]
      expect(converted.kind).toBe('group')
      expect(converted.fills).toEqual([])
    } finally {
      interfacePreference.set({ uiMode: prevMode })
    }
  })

  test('#4567 resetInstance & clearing text override restore Smart Layout master axis extent', () => {
    const doc = blank('SmartReset')
    const lbl = makeNode('text', 10, 10, 80, 20)
    lbl.text = 'Submit'
    lbl.componentKey = 'lbl'
    const master = makeNode('frame', 0, 0, 120, 40)
    master.component = { variants: {}, properties: {} }
    master.children = [lbl.id]
    setSketchNodeBinding(doc, master, 'sketchSmartLayout', JSON.stringify({
      axis: 0, anchor: 0, minSize: 0, maxSize: 0, gap: 10, leading: 10, trailing: 10,
      groupSize: 120, crossExtent: 40, baseline: [],
    }))
    const inst = makeNode('frame', 200, 0, 240, 40)
    inst.instance = { componentId: master.id, overrides: { lbl: { text: 'Submit Purchase Order' } }, propertyValues: {} }
    const derivedLbl = makeNode('text', 10, 10, 200, 20)
    derivedLbl.text = 'Submit Purchase Order'
    derivedLbl.instanceOrigin = { owner: inst.id, source: lbl.id, key: 'lbl' }
    inst.children = [derivedLbl.id]
    for (const n of [lbl, master, inst, derivedLbl]) doc.nodes[n.id] = n
    doc.pages[0].children = [master.id, inst.id]

    const doc1 = structuredClone(doc)
    resetInstance(doc1, inst.id)
    expect(doc1.nodes[inst.id].width).toBe(120)
    expect(doc1.nodes[inst.id].instance?.overrides).toEqual({})

    const doc2 = structuredClone(doc)
    applySketchTextOverride(doc2, derivedLbl.id, '')
    expect(doc2.nodes[inst.id].width).toBe(120)
  })

  test('#4571 engine.setSketchTextOverride rejects disabled canOverride: false text layers in Sketch mode', () => {
    const prevMode = interfacePreference.getSnapshot().uiMode
    interfacePreference.set({ uiMode: 'sketch' })
    try {
      const doc = blank('CanOverride')
      const lbl = makeNode('text', 10, 10, 80, 20)
      lbl.text = 'Locked Label'
      const master = makeNode('frame', 0, 0, 120, 40)
      master.component = { variants: {}, properties: {} }
      master.children = [lbl.id]
      doc.nodes[lbl.id] = lbl
      doc.nodes[master.id] = master
      doc.pages[0].children = [master.id]
      setSketchNodeBinding(doc, master, 'sketchOverrideProperties', JSON.stringify([
        { _class: 'overrideProperty', overrideName: `${lbl.id}_stringValue`, canOverride: false },
      ]))
      const instId = insertInstance(doc, master.id, doc.pages[0].id, { x: 200, y: 0 })
      const editor = new Editor(doc)
      const derivedLbl = Object.values(editor.state.doc.nodes).find(
        n => n.instanceOrigin?.owner === instId && n.kind === 'text',
      )!
      expect(derivedLbl).toBeDefined()
      const before = editor.authoredDocument
      editor.setSketchTextOverride(derivedLbl.id, 'Hacked')
      expect(editor.authoredDocument).toBe(before)
      expect(editor.state.doc.nodes[instId].instance?.overrides).toEqual({})
    } finally {
      interfacePreference.set({ uiMode: prevMode })
    }
  })
})
