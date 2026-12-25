import { expect,test } from 'vitest'
import { animatePrototypeScroll } from './prototype-scroll'

test('default prototype scroll clock calls browser frame APIs without a foreign receiver',()=>{
  const request=Object.getOwnPropertyDescriptor(globalThis,'requestAnimationFrame')
  const cancel=Object.getOwnPropertyDescriptor(globalThis,'cancelAnimationFrame')
  let queued:FrameRequestCallback|undefined, canceled=0, id=0
  // Browser WebIDL global methods reject arbitrary receivers. Model that
  // contract explicitly rather than passing a custom clock which bypasses it.
  const checkReceiver=(receiver:unknown)=>{
    if(receiver!==undefined && receiver!==globalThis)throw new TypeError('Illegal invocation')
  }
  Object.defineProperty(globalThis,'requestAnimationFrame',{configurable:true,writable:true,value:function(this:unknown,cb:FrameRequestCallback){
    checkReceiver(this);queued=cb;return ++id
  }})
  Object.defineProperty(globalThis,'cancelAnimationFrame',{configurable:true,writable:true,value:function(this:unknown,frame:number){
    checkReceiver(this);canceled=frame
  }})
  const element={scrollLeft:0,scrollTop:0,scrollWidth:600,scrollHeight:600,clientWidth:100,clientHeight:100,
    scrollTo(p?:ScrollToOptions|number,y?:number){if(typeof p==='number'){this.scrollLeft=p;this.scrollTop=y??0}else{this.scrollLeft=p?.left??0;this.scrollTop=p?.top??0}}}
  try{
    const start=performance.now()
    const stop=animatePrototypeScroll(element,{left:100,top:400},300,'linear')
    expect(queued).toBeDefined()
    queued!(start+200)
    expect(element.scrollTop).toBeGreaterThan(0);expect(element.scrollTop).toBeLessThan(400)
    queued!(start+1000)
    expect(element.scrollTop).toBe(400)
    stop();expect(canceled).toBeGreaterThan(0)
    const reset=animatePrototypeScroll(element,{left:0,top:0},300,'linear')
    const last=queued;reset();last!(start+2000)
    expect(element.scrollTop).toBe(400)
  }finally{
    if(request)Object.defineProperty(globalThis,'requestAnimationFrame',request);else Reflect.deleteProperty(globalThis,'requestAnimationFrame')
    if(cancel)Object.defineProperty(globalThis,'cancelAnimationFrame',cancel);else Reflect.deleteProperty(globalThis,'cancelAnimationFrame')
  }
})
