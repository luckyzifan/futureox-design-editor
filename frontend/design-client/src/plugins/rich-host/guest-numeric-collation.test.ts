import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank } from '../../model'
import { openPlugin, parsePluginManifest } from './index'
it('only adds default-locale numeric comparisons for plain explicit opt-in', async () => {
  const e=new Editor(blank('numeric collation'))
  const received:unknown[]=[]
  const manifest=parsePluginManifest({name:'QA collation',id:'qa.numeric.collation',api:'1.0.0',main:'code.js'})
  try {
    const run=await openPlugin(e,{manifest,ui:null,main:`
      const cmp = (a,b,options={numeric:true},locale) => Math.sign(a.localeCompare(b,locale,options))
      const hugeA = 'x' + '9'.repeat(55), hugeB = 'x1' + '0'.repeat(55)
      let nullReceiver = false
      try{String.prototype.localeCompare.call(null,'x',undefined,{numeric:true})}catch(e){nullReceiver=e instanceof TypeError}
      const plain = Object.create(null)
      plain.numeric=true
      figma.ui.postMessage({defaultNumeric:cmp('图层 2','图层 10'), leadingZero:cmp('layer 002','layer 2'),
        beyondPrecision:cmp(hugeA,hugeB), secondRun:cmp('A2 B3','A2 B15'), plain:cmp('layer 2','layer 10',{numeric:false}),
        explicitLocale:cmp('layer 2','layer 10',{numeric:true},'en'), otherOptions:cmp('layer 2','layer 10',{numeric:true,sensitivity:'base'}),
        inherited:cmp('layer 2','layer 10',Object.create({numeric:true})),
        nullPrototype:cmp('layer 2','layer 10',plain), argc:String.prototype.localeCompare.length, nullReceiver})
      figma.closePlugin()
    `},{onPostMessage:v=>received.push(v)})
    run.close()
    expect(received).toEqual([{defaultNumeric:-1,leadingZero:0,beyondPrecision:-1,secondRun:-1,plain:1,
      explicitLocale:1,otherOptions:-1,inherited:1,nullPrototype:-1,argc:1,nullReceiver:true}])
  } finally {e.dispose()}
})
it('supports numeric + sensitivity and bounded Intl.Collator options consistently (#4438)', async () => {
  const e = new Editor(blank('collation options'))
  const received: unknown[] = []
  const manifest = parsePluginManifest({ name: 'QA collation options', id: 'qa.collation.options', api: '1.0.0', main: 'code.js' })
  try {
    const run = await openPlugin(e, { manifest, ui: null, main: `
      const cmp = (a, b, options, locale) => Math.sign(a.localeCompare(b, locale, options))
      const sort = (items, options) => items.slice().sort((a, b) => a.localeCompare(b, undefined, options))
      const baseNumeric = { numeric: true, sensitivity: 'base' }
      const invalid = (fn) => { try { fn(); return 'none' } catch (e) { return e.name } }
      const accessor = {}
      Object.defineProperty(accessor, 'numeric', { enumerable: true, get() { return true } })
      let getterCalled = false
      const unknownGetter = { numeric: true }
      Object.defineProperty(unknownGetter, 'ignored', { enumerable: true, get() { getterCalled = true; return 1 } })
      figma.ui.postMessage({
        color: sort(['Color 10', 'Color 2', 'Color 1'], baseNumeric),
        layer: sort(['layer 10', 'Layer 2', 'layer 1'], baseNumeric),
        cjk: sort(['颜色 10', '颜色 2', '颜色 1'], baseNumeric),
        baseAccent: cmp('café', 'cafe', { sensitivity: 'base' }),
        baseCase: cmp('a', 'A', { sensitivity: 'base' }),
        accentCase: cmp('a', 'A', { sensitivity: 'accent' }),
        accentOnly: cmp('cafe', 'café', { sensitivity: 'accent' }),
        caseOnly: cmp('a', 'A', { sensitivity: 'case' }),
        caseAccent: cmp('café', 'cafe', { sensitivity: 'case' }),
        variantDefault: cmp('a', 'A', { sensitivity: 'variant' }),
        caseFirstUpper: cmp('a', 'A', { sensitivity: 'variant', caseFirst: 'upper' }),
        caseFirstFalse: cmp('a', 'A', { sensitivity: 'variant', caseFirst: 'false' }),
        numericStandalone: cmp('layer 2', 'layer 10', { numeric: true }),
        numericCoerced: cmp('layer 2', 'layer 10', { numeric: 1 }),
        numericFalse: cmp('layer 2', 'layer 10', { numeric: false }),
        punctuation: cmp('a-b', 'ab', { ignorePunctuation: true }),
        punctuationSort: cmp('Color-2', 'color 10', { numeric: true, sensitivity: 'base', ignorePunctuation: true }),
        usageSearch: cmp('Color 2', 'Color 10', { numeric: true, sensitivity: 'base', usage: 'search' }),
        unknownIgnored: cmp('layer 2', 'layer 10', { numeric: true, ignored: true }),
        unknownGetter: cmp('layer 2', 'layer 10', unknownGetter),
        getterCalled,
        accessorFallback: cmp('layer 2', 'layer 10', accessor),
        invalidSensitivity: invalid(() => cmp('a', 'b', { sensitivity: 'bogus' })),
        invalidCaseFirst: invalid(() => cmp('a', 'b', { caseFirst: 'bogus' })),
        invalidUsage: invalid(() => cmp('a', 'b', { usage: 'bogus' })),
        unknownSensitivityType: invalid(() => cmp('a', 'b', { numeric: true, sensitivity: 3 })),
      })
      figma.closePlugin()
    ` }, { onPostMessage: value => received.push(value) })
    run.close()
    expect(received).toEqual([{
      color: ['Color 1', 'Color 2', 'Color 10'],
      layer: ['layer 1', 'Layer 2', 'layer 10'],
      cjk: ['颜色 1', '颜色 2', '颜色 10'],
      baseAccent: 0, baseCase: 0, accentCase: 0, accentOnly: -1, caseOnly: -1, caseAccent: 0,
      variantDefault: -1, caseFirstUpper: 1, caseFirstFalse: -1,
      numericStandalone: -1, numericCoerced: -1, numericFalse: 1,
      punctuation: 0, punctuationSort: -1, usageSearch: -1,
      unknownIgnored: -1, unknownGetter: -1, getterCalled: false, accessorFallback: 1,
      invalidSensitivity: 'RangeError', invalidCaseFirst: 'RangeError', invalidUsage: 'RangeError',
      unknownSensitivityType: 'RangeError',
    }])
  } finally { e.dispose() }
})
