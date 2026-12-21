import { describe, expect, it } from 'vitest'
import { defaultTextStyle, node } from '../../model'
import { readTextRangeFontNames as read } from './text-segments'
const regular={family:'base',style:'Regular'}
const bold={family:'alternate',style:'Bold'}
const helpers={familyOf:(id:string)=>id}
function rich() {
  const value=node('text')
  value.text='A😄CDE'
  value.textStyle={...defaultTextStyle(),fontId:'base'}
  value.textRuns=[{start:1,end:3,fontId:'alternate',weight:700},{start:4,end:5,fontId:'alternate',weight:700}]
  return value
}
describe('Figma TextNode.getRangeAllFontNames',()=>{
  it.each([
    [0,6,[regular,bold]], [1,3,[bold]], [2,3,[bold]], [3,4,[regular]],
    [1,6,[bold,regular]], [3,6,[regular,bold]], [5,6,[regular]],
  ])('reads bounded UTF-16 faces for %s..%s in first occurrence order',(l,r,names)=>{
    expect(read(rich(),l,r,helpers)).toEqual(names)
  })
  it.each([[0,0],[2,2],[6,6],[-1,4],[1,7],[4,1],[1.5,2],['1',2],[0,undefined]])('rejects invalid or empty range %s..%s',(l,r)=>{
    expect(()=>read(rich(),l,r,helpers)).toThrow()
  })
  it('separates authored variable instances and canonicalizes axis ordering',()=>{
    const value=rich()
    const wide=[{tag:'wdth',value:115},{tag:'slnt',value:-2}]
    value.textStyle={...value.textStyle!,variations:wide}
    value.textRuns=[
      {start:0,end:1,variations:[...wide].reverse()},
      {start:1,end:3,variations:[{tag:'wdth',value:90}]},
      {start:4,end:5,variations:[]},
    ]
    const before=JSON.stringify(value)
    expect(read(value,0,6,helpers)).toEqual([
      {...regular,variationSettings:{slnt:-2,wdth:115}},
      {...regular,variationSettings:{wdth:90}},
      regular,
    ])
    expect(JSON.stringify(value)).toBe(before)
  })
  it('inherits layer italics but honors explicit upright overrides',()=>{
    const value=rich()
    value.textStyle={...value.textStyle!,italic:true}
    value.textRuns=[{start:1,end:3,fontId:'alternate',weight:700},{start:4,end:5,italic:false}]
    expect(read(value,0,6,helpers)).toEqual([
      {family:'base',style:'Italic'},{family:'alternate',style:'Bold Italic'},regular,
    ])
  })
  it('does not expose font ranges on non-text nodes',()=>{
    expect(()=>read(node('rectangle'),0,1,helpers)).toThrow(/require a text node/)
  })
})
