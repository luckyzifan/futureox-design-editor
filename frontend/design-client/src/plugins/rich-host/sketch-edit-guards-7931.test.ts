import { runInNewContext } from 'node:vm'
import { expect, test, vi } from 'vitest'
import { blank, node } from '../../model'
import { SKETCH_GUEST_FOUNDATION } from './sketch-guest-foundation'
import { SKETCH_2026_SOURCE } from './sketch-2026-runtime'
import { SKETCH_LEGACY_COMMAND_COMPAT_SOURCE } from './sketch-legacy-command-compat'
import { handleSketchTextBaselineHostOp } from './sketch-text-baseline'

test('dictionary paths reject reserved segments before creating any state', () => {
  const dict = runInNewContext(SKETCH_GUEST_FOUNDATION + '\n__installSketchNativeTask(() => {}); NSDictionary.dictionary()')
  for (const key of ['__proto__', 'constructor', 'prototype']) {
    expect(() => dict.setValue_forKeyPath(1, 'scope.' + key)).toThrow(/invalid_value/)
    expect(dict.objectForKey('scope')).toBeNull()
  }
  dict.setValue_forKeyPath('ok', 'scope.child')
  expect(dict.valueForKey('scope').child).toBe('ok')
})

test('bundle reads decode UTF-8 without a Node Buffer', async () => {
  const text = '中文测试😀'
  const bytes = new TextEncoder().encode(text)
  const fs = runInNewContext(SKETCH_GUEST_FOUNDATION + '\n__createSketchFs(() => ({base64:"fixture"}))',
    { TextDecoder, figma:{base64Decode:()=>bytes} })
  expect(fs.readFileSync('example', 'utf8')).toBe(text)
  expect(await fs.promises.readFile('example',{encoding:'utf-8'})).toBe(text)
  expect(fs.readFileSync('example')).toEqual(bytes)
})

function legacy() {
  const data = new Map<string, string>()
  const host = (op: string, args: {key: string; value: string}) => {
    if (op === 'pluginDataKeys') return [...data.keys()]
    if (op === 'pluginDataSet') return data.set(args.key, args.value)
    if (op === 'pluginDataGet') return data.get(args.key)
    throw Error('Unexpected call')
  }
  const api = runInNewContext(SKETCH_LEGACY_COMMAND_COMPAT_SOURCE +
    '\n__installSketchLegacyCommandCompat({host, makeClassToken: (_, methods) => methods, textOf: String, meta: { id:"test" }})',
    {host})
  const target = {id:'locked',type:'TEXT',locked:true}
  return {target, layer:api.installLayer({_figmaNode:target},target), command:api.commandMethods()}
}

test('legacy command values remain own entries, including reserved dictionary keys', () => {
  const {layer,command} = legacy()
  command.setValue_forKey_onLayer({value:1},'__proto__',layer)
  const info = layer.userInfo()
  expect(Object.getPrototypeOf(info.test)).toBeNull()
  expect(info.valueForKey('__proto__')).toEqual({value:1})
  expect(info.test.value).toBeUndefined()
})

test('legacy lock arguments cannot accidentally unlock a layer', () => {
  const {layer,target} = legacy()
  layer.setIsLocked('true')
  expect(target.locked).toBe(true)
  expect(() => layer.setIsLocked('unknown')).toThrow(/invalid_value/)
  expect(target.locked).toBe(true)
  layer.setIsLocked('false')
  expect(target.locked).toBe(false)
})

test('variant deletion uses array semantics and rejects invalid changes atomically', () => {
  const state = [{name:'Size',values:['S']},{name:'State',values:['On']}]
  const save = vi.fn()
  const host = (_op:string, request:{action:string;properties:unknown}) => {
    if (request.action === 'variantRead') return { isVariantSet:true,variantProperties:state }
    if (request.action === 'setVariantProperties') return save(request.properties)
    throw Error('Unexpected host call')
  }
  const read = () => runInNewContext(SKETCH_2026_SOURCE + '\n__sketch2026VariantProperties({id:"set"})',{host})
  const first = read()
  expect(first.splice(-1)[0].name).toBe('State')
  expect(first.length).toBe(1)
  expect(() => first.splice(0,1)).toThrow(/at least one/)
  const second = read()
  expect(second.splice(1,999)[0].name).toBe('State')
  expect(second.splice()).toEqual([])
  expect(() => second.splice(0,0,{name:'   ',values:['A']})).toThrow(/invalid_value/)
  expect(second.length).toBe(1)
  expect(save).toHaveBeenLastCalledWith([state[0]])
})

test.each(['sketchSetTextBehaviour','sketchSetVerticalGlyphForm'])('%s checks locks and symbol ownership', op => {
  const doc = blank(), parent = node('frame'), text = node('text')
  parent.children = [text.id]
  doc.nodes = {[parent.id]:parent,[text.id]:text}
  doc.pages[0].children = [parent.id]
  const updateNode = vi.fn()
  const call = () => handleSketchTextBaselineHostOp(op, {id:text.id,value:1}, {
    sketchCompatibility:true, stagedDocument:()=>doc, requireDesignWrite:vi.fn(), ensureRoom:vi.fn(),
    queueTextResult:vi.fn(), applyTextBehaviour:()=>({}), updateNode,
  })
  parent.locked = true
  expect(call).toThrow(/locked/i)
  parent.locked = false
  Object.assign(text, {instanceOrigin:{componentId:'example'}})
  expect(call).toThrow(/Symbol instance/)
  expect(updateNode).not.toHaveBeenCalled()
  delete text.instanceOrigin
  call()
  expect(updateNode).toHaveBeenCalledOnce()
})
