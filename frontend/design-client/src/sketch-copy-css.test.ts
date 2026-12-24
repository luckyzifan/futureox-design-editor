import { installTestGlobals } from './test-dom'
import {afterEach, expect, test, vi} from 'vitest'
import {Editor} from './engine'
import {interfacePreference} from './interface-preference'
import {blank,node,paint,stroke,type DesignNode} from './model'
import {multiply,rotate,translate} from './commands/affine'
import {dispatchEditorCommand} from './editor-commands'
import {sketchCssAttributes} from './automation/export'
import {cssCopyNotice} from './clipboard-export'

function setup() {
  const d=blank('Copy')
  d.schemaVersion=38
  const a=node('rectangle',10,20,64,32)
  a.name='Chip */ <>'
  a.fills=[paint('#ff0000')]
  a.transform=multiply(translate(10,20),rotate(30))
  a.radii=[4,4,4,4]
  a.cornerStyle='angled'
  a.strokes=[{...stroke(),width:2,paint:paint('#0000ff')}]
  const b=node('rectangle',0,32,64,32)
  b.name='Unused'
  d.nodes={[a.id]:a,[b.id]:b}
  d.pages[0].children=[a.id,b.id]
  const editor=new Editor(d)
  editor.select([a.id])
  return {editor,a,b}
}
function clipboardWriter(){
  const writeText=vi.fn()
  installTestGlobals({ navigator: {clipboard:{writeText}} })
  return writeText
}
afterEach(()=>{interfacePreference.reset();vi.unstubAllGlobals()})
test('CSS copy includes only the selected appearance, corners and stroke with a safe layer name',()=>{
  const {editor,a,b}=setup()
  try{
    const result=sketchCssAttributes(editor.state.doc,editor.state.page,[a.id])
    expect(result.text).toContain('#ff0000')
    expect(result.text).toContain('border: 2px solid #0000ff;')
    expect(result.text).toContain('border-radius: 4px;')
    expect(result.text).toContain('corner-shape: bevel;')
    expect(result.text).toMatch(/transform: matrix\(0\.866\d*,0\.5,-0\.5,0\.866\d*,0,0\);/)
    expect(result.text).not.toContain('*/ <>')
    expect(result.text).not.toContain('.design-scene')
    expect(result.text).not.toContain('Unused')
    const codes=result.warnings.map(w=>w.code)
    expect(codes).toContain('STROKE_APPROXIMATION')
    expect(cssCopyNotice(codes,true)).toContain('borders')
    expect(cssCopyNotice(codes,false)).toContain('边框')
    expect(sketchCssAttributes(editor.state.doc,editor.state.page,[a.id,b.id]).text).toContain('Unused')
  }finally{editor.dispose()}
})
const cornerCases: [string, Partial<DesignNode>, string[]][] = [
  ['Rounded', {}, ['border-radius: 12px;']],
  ['Angles', { cornerStyle: 'angled' }, ['border-radius: 12px;', 'corner-shape: bevel;']],
  ['Inside Square', { cornerStyle: 'inside-square' }, ['border-radius: 12px;', 'corner-shape: notch;']],
  ['Inside Arc', { cornerStyle: 'inside-arc' }, ['border-radius: 12px;', 'corner-shape: scoop;']],
  ['Smooth', { smoothing: 0.5 }, ['border-radius: 12px; /* Smooth: 50% */']],
  ['Smooth precision', { smoothing: 0.123456 }, ['border-radius: 12px; /* Smooth: 12.35% */']],
  ['Mixed', {
    radii: [12, 10, 8, 6],
    smoothing: 0.375,
    cornerStyle: 'inside-square',
    cornerStyles: ['angled', 'inside-square', 'inside-arc', null],
  }, ['border-radius: 12px 10px 8px 6px; /* Smooth: 37.5% */', 'corner-shape: bevel notch scoop round;']],
  ['Zero radius', { radii: [0, 0, 0, 0], cornerStyle: 'inside-arc' }, []],
]

test.each(cornerCases)('Sketch copy CSS exports %s corner attributes', (name, style, expected) => {
  const document = blank('Corner CSS'), rectangle = node('rectangle', 0, 0, 128, 84)
  document.schemaVersion = 38
  Object.assign(rectangle, { name, radii: [12, 12, 12, 12], ...style })
  document.nodes[rectangle.id] = rectangle
  const page = document.pages[0]
  page.children.push(rectangle.id)
  const { text } = sketchCssAttributes(document, page.id, [rectangle.id])
  expect(text.split('\n').filter(line => /^border-radius:|^corner-shape:/.test(line))).toEqual(expected)
})

test('mode-specific CSS commands share appearance but Figma includes dimensions without editing document or history',async()=>{
  const {editor}=setup()
  const writeText=clipboardWriter()
  try{
    const before=editor.authoredDocument
    interfacePreference.set({uiMode:'sketch',locale:'zh-CN'})
    await dispatchEditorCommand(editor,'sketch-copy-css')
    expect(writeText).toHaveBeenCalledTimes(1)
    expect(editor.state.message).toContain('边框')
    expect(editor.authoredDocument).toBe(before)
    expect(editor.canUndo).toBe(false)
    interfacePreference.set({uiMode:'figma'})
    await dispatchEditorCommand(editor,'sketch-copy-css')
    expect(writeText).toHaveBeenCalledTimes(1)
    await dispatchEditorCommand(editor,'copy-as-css')
    expect(writeText).toHaveBeenCalledTimes(2)
    const [sketchCss,figmaCss]=writeText.mock.calls.map(([text])=>String(text))
    expect(sketchCss).not.toMatch(/^(width|height|overflow):/m)
    expect(figmaCss).toContain('width: 64px;')
    expect(figmaCss).toContain('height: 32px;')
    expect(figmaCss.split('\n').filter(line=>!/^(width|height|overflow):/.test(line)).join('\n')).toBe(sketchCss)
    expect(figmaCss).toContain('corner-shape: bevel;')
    expect(figmaCss).toMatch(/transform: matrix\(0\.866\d*,0\.5,-0\.5,0\.866\d*,0,0\);/)
    expect(editor.authoredDocument).toBe(before)
    expect(editor.canUndo).toBe(false)
  }finally{editor.dispose()}
})

test('Sketch copy CSS collects selected roots without traversing more than 500 descendants (#5909)', () => {
  const document = blank('Large subtree')
  document.schemaVersion = 38
  const frame = node('frame', 0, 0, 200, 150)
  frame.name = 'Outer frame'
  frame.fills = [paint('#123456')]
  for (let index = 0; index < 520; index++) {
    const child = node('rectangle', index, 0, 10, 10)
    frame.children.push(child.id)
    document.nodes[child.id] = child
  }
  document.nodes[frame.id] = frame
  document.pages[0].children = [frame.id]
  const result = sketchCssAttributes(document, document.pages[0].id, [frame.id])
  expect(result.text).toContain('/* Outer frame */')
  expect(result.text).toContain('background-color: #123456;')
})

test('Figma copies frame clipping and dimensions while Sketch retains appearance only',async()=>{
  const d=blank('Clipped frame'),f=node('frame',10,20,120,84)
  f.clip=true
  f.fills=[paint('#ff0000')]
  d.nodes[f.id]=f;d.pages[0].children=[f.id]
  const editor=new Editor(d),writeText=clipboardWriter()
  try{
    editor.select([f.id]);const before=editor.authoredDocument
    interfacePreference.set({uiMode:'figma'})
    await dispatchEditorCommand(editor,'copy-as-css')
    interfacePreference.set({uiMode:'sketch'})
    await dispatchEditorCommand(editor,'sketch-copy-css')
    expect(writeText).toHaveBeenCalledTimes(2)
    const [figmaCss,sketchCss]=writeText.mock.calls.map(([text])=>String(text))
    expect(figmaCss).toContain('width: 120px;')
    expect(figmaCss).toContain('height: 84px;')
    expect(figmaCss).toContain('overflow: hidden;')
    expect(sketchCss).not.toMatch(/^(width|height|overflow):/m)
    expect(figmaCss.split('\n').filter(line=>!/^(width|height|overflow):/.test(line)).join('\n')).toBe(sketchCss)
    expect(sketchCss).toContain('#ff0000')
    expect(editor.authoredDocument).toBe(before);expect(editor.canUndo).toBe(false)
  }finally{editor.dispose()}
})
