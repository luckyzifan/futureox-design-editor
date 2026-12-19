import {describe,it,expect,vi,afterEach} from 'vitest'
import {compactSourceAxes,denseSourceReadAccounting,hostedDenseByteFrame,hostedStraightFloatInputs,noteHostedStraightImage,readDenseSourceGrid,readDenseSourceGridBytes,readSourceGrid,readSourceWindow,sampleHostedByteImage,straightImageUploadRows} from './source-bitmap-grid'
import {straight_srgb8_table} from '../../generated/design-kernel/design_kernel'
import {boundedPngSourceWindow} from './source-image-window'
afterEach(()=>vi.unstubAllGlobals())

it('reads an exact source rectangle with the same premultiplication as the grid reader',()=>{
 const bytes=Uint8Array.of(23,100,196,128, 190,42,51,0)
 const calls:{url:string,samples:number[]}[]=[]
 let pressure=false
 vi.stubGlobal('XMLHttpRequest',class{
  status=200;response=new ArrayBuffer(0);url=''
  open(_method:string,url:string){this.url=url}
  send(samples:Uint32Array){
   calls.push({url:this.url,samples:[...samples]})
   if(this.url.endsWith('&span=1')&&pressure){this.status=503;return}
   this.response=bytes.slice().buffer
  }
 })
 const table=straight_srgb8_table(),lut=new Float32Array(table.buffer,table.byteOffset,512)
 const image='source?samples=1',window={x:256,y:8192,w:2,h:1}
 expect(readSourceWindow(image,window,lut)).toEqual(readSourceGrid(image,[256,257],[8192],lut))
 expect(calls[0]).toEqual({url:image+'&span=1',samples:[256,8192,2,1]})
 pressure=true
 expect(readSourceWindow(image,window,lut)).toBeUndefined()
})

describe('file-backed image grid',()=>{
 it('preserves fractions and contain margins, mapping repeated and last texels to the same samples',()=>{
 const axes=new Float32Array([4,.125,1,-1,4,.75,1,-1,9,.5,1,-1,2,.25,1,-1,0,0,0,-1,0,0,0,0])
 const result=compactSourceAxes(axes,{x:70,y:-23,w:3,h:2},10,8)!
 expect(result).toEqual({xs:[4,5,9,9],ys:[2,3]});expect([axes[0],axes[4],axes[8]]).toEqual([0,0,2]);expect([axes[1],axes[5],axes[9],axes[13],axes[18]]).toEqual([.125,.75,.5,.25,0])
 })
 it('packs distant overview taps when the enclosing PNG window cannot fit',()=>{
  const rect={x:0,y:0,w:128,h:192},axes=new Float32Array(rect.h*8)
  for(let x=0;x<rect.w;x++)axes.set([16*x,.25,1,-1],4*x)
  for(let y=0;y<rect.h;y++)axes.set([8192+16*y,.75,1,-1],4*(rect.h+y))
  expect(boundedPngSourceWindow(axes,rect,3840,19686,524288,8192)).toBeUndefined()
  const grid=compactSourceAxes(axes,rect,3840,19686)!
  expect(grid.xs.length*grid.ys.length).toBe(98_304)
  expect(grid.xs.slice(-2)).toEqual([2032,2033])
  expect(grid.ys.slice(-2)).toEqual([11248,11249])
  expect(Array.from(axes.subarray(4*(rect.h+rect.h-1),4*(rect.h+rect.h)))).toEqual([382,.75,1,-1])
 })
})

it('dense byte transport preserves all original cells, f32 fractions and linearized texels across response bands',()=>{
 const b={x:0,y:0,w:300,h:60},iw=1200,ih=900,requests:Uint32Array[]=[]
 vi.stubGlobal('XMLHttpRequest',class{
  status=200;responseType='';response:ArrayBuffer=new ArrayBuffer(0)
  open(method:string,url:string,sync:boolean){expect(method).toBe('POST');expect(url).toContain('&pairs=1');expect(sync).toBe(false)}
  send(payload:Uint32Array){requests.push(payload.slice());const w=payload[0],h=payload[1],raw=new Uint8Array(w*h*16)
   for(let i=0;i<raw.length;i++)raw[i]=(i+payload[3]*17)%256
   this.response=raw.buffer
  }
 })
 const source=new Float32Array(b.w*b.h*4)
 for(let i=0;i<b.w*b.h;i++)source.set([i%iw,Math.floor(i/iw),.125,.875],i*4)
 source.set([-2,-2,0,0],0)
 const a=source.slice(),c=source.slice(),rawTable=straight_srgb8_table(),lut=new Float32Array(rawTable.buffer,rawTable.byteOffset,512)
 const original=readDenseSourceGrid('source?x=1',a,b,iw,ih,lut),originalRequests=requests.splice(0)
 const bytes=readDenseSourceGridBytes('source?x=1',c,b,iw,ih),decoded=new Float32Array(bytes.length)
 for(let i=0;i<bytes.length;i+=4){const alpha=lut[256+bytes[i+3]];decoded[i]=lut[bytes[i]]*alpha;decoded[i+1]=lut[bytes[i+1]]*alpha;decoded[i+2]=lut[bytes[i+2]]*alpha;decoded[i+3]=alpha}
 expect(requests).toEqual(originalRequests);expect(requests.length).toBeGreaterThan(1)
 expect(Array.from(c)).toEqual(Array.from(a))
 expect(c[0]).toBe(-2);expect(c[6]).toBeCloseTo(.125,5);expect(c[7]).toBeCloseTo(.875,5)
 expect(new Uint32Array(decoded.buffer)).toEqual(new Uint32Array(original.buffer))
 expect(bytes.byteLength*4).toBe(original.byteLength)
 const width=b.w*2,at=4,ix=c[at],iy=c[at+1]
 const byteSpace=sampleHostedByteImage(bytes,width,b.h*2,ix+c[at+2],iy+c[at+3])
 const corner=(iy*width+ix)*4
 let nonlinear=false
 for(let i=0;i<bytes.length;i+=4){
  if(!bytes[i+3])continue
  if(Math.abs(bytes[i]/255-lut[bytes[i]])>1e-4){nonlinear=true;break}
 }
 expect(nonlinear).toBe(true)
 expect(byteSpace.some((v,i)=>Math.abs(v-decoded[corner+i])>1e-3)).toBe(true)
})
it('exact frames stay off the straight grid and image paint does not enable byte-space sampling',()=>{
 expect(hostedDenseByteFrame({present:true,readback:false})).toBe(true)
 for(const frame of [
  {present:true,readback:true},{present:false,readback:false},
  {present:true,readback:false,resolve:true},{present:true,readback:false,presentation:true},
  {present:true,readback:false,softwareRaster:true},
 ])expect(hostedDenseByteFrame(frame)).toBe(false)
 const u=new Float32Array(256);u[16]=2;u[28]=3;u[187]=0
 noteHostedStraightImage(u,true,false,false)
 expect([u[187],u[206],u[207]]).toEqual([0,0,1])
 noteHostedStraightImage(u,true,true,false)
 expect([u[187],u[206],u[207]]).toEqual([0,1,1])
 u[16]=22;u[207]=7
 noteHostedStraightImage(u,false,true,true)
 expect(u[207]).toBe(7)
 u[16]=51;u[28]=3;u[207]=0
 noteHostedStraightImage(u,true,false,false)
 expect([u[187],u[206],u[207]]).toEqual([0,0,1])
 const straight={id:'byte'},blank={id:'float'},other={id:'mask'}
 expect(hostedStraightFloatInputs([other,straight],straight,blank)).toEqual({inputs:[other,blank],byteImage:straight})
 expect(hostedStraightFloatInputs([other],undefined,blank)).toEqual({inputs:[other],byteImage:blank})
 expect(()=>hostedStraightFloatInputs([straight,other],straight,blank)).toThrow('hosted paint source')
})
it('straight uploads keep compact rows and borrow the caller view without padding',()=>{
 const aligned=new Uint8Array(256*2*4);aligned[4]=9;aligned[256*4+7]=3
 const same=straightImageUploadRows(aligned,256,2)
 expect(same.bytesPerRow).toBe(1024);expect(same.bytes).toBe(aligned)
 const width=272,height=3,bytes=new Uint8Array(width*height*4)
 bytes[0]=11;bytes[width*4-1]=22;bytes[(height-1)*width*4+5]=33
 const compact=straightImageUploadRows(bytes,width,height)
 expect(compact.bytesPerRow).toBe(width*4);expect(compact.bytesPerRow%256).not.toBe(0)
 expect(compact.bytes).toBe(bytes);expect(compact.bytes.buffer).toBe(bytes.buffer)
 expect(compact.bytes.byteOffset).toBe(bytes.byteOffset);expect(compact.bytes.byteLength).toBe(width*height*4)
 expect(compact.bytes.length).toBe(width*height*4);expect(compact.bytes.buffer.byteLength).toBe(width*height*4)
 expect(compact.bytes[0]).toBe(11);expect(compact.bytes[width*4-1]).toBe(22);expect(compact.bytes[(height-1)*width*4+5]).toBe(33)
 const raw=new Uint8Array(width*height*4+8),view=raw.subarray(4,4+width*height*4)
 const offset=straightImageUploadRows(view,width,height)
 expect(offset.bytes).toBe(view);expect(offset.bytes.byteOffset).toBe(4);expect(offset.bytesPerRow).toBe(width*4)
 expect(()=>straightImageUploadRows(bytes,width,height-1)).toThrow('Invalid straight sRGB source')
 expect(()=>straightImageUploadRows(bytes,width+1,height)).toThrow('Invalid straight sRGB source')
})
it('a rotated footprint reads each source row once and keeps the pair tap grid',()=>{
 const iw=48,ih=36,b={x:0,y:0,w:24,h:18}
 const image=new Uint8Array(iw*ih*4)
 for(let i=0;i<image.length;i++)image[i]=(i*17+3)&255
 const field=new Float32Array(b.w*b.h*4)
 const radians=37*Math.PI/180,cos=Math.cos(radians),sin=Math.sin(radians)
 for(let y=0;y<b.h;y++)for(let x=0;x<b.w;x++){
  const dx=x+0.5-b.w/2,dy=y+0.5-b.h/2
  const sx=Math.floor(cos*dx-sin*dy+iw/2),sy=Math.floor(sin*dx+cos*dy+ih/2)
  const off=(y*b.w+x)*4
  if(sx<0||sy<0||sx>=iw||sy>=ih)field.set([-2,-2,0,0],off)
  else field.set([sx,sy,0.25,0.75],off)
 }
 const urls:string[]=[]
 let pressure=false
 vi.stubGlobal('XMLHttpRequest',class{
  status=200;responseType='';response:ArrayBuffer=new ArrayBuffer(0);url=''
  open(_method:string,url:string){this.url=url}
  send(payload:Uint32Array){
   urls.push(this.url)
   if(pressure&&this.url.endsWith('&span=1')){this.status=503;return}
   if(this.url.endsWith('&pairs=1')){
    const [w,h]=payload,raw=new Uint8Array(w*h*16)
    for(let row=0;row<h;row++)for(let col=0;col<w;col++){
     const i=(row*w+col)*2+2
     for(let dy=0;dy<2;dy++)for(let dx=0;dx<2;dx++){
      const at=(Math.min(ih-1,payload[i+1]+dy)*iw+Math.min(iw-1,payload[i]+dx))*4
      raw.set(image.subarray(at,at+4),((2*row+dy)*2*w+2*col+dx)*4)
     }
    }
    this.response=raw.buffer
    return
   }
   expect(this.url).toContain('&span=1')
   const [x,y,w,h]=payload
   const raw=new Uint8Array(w*h*4)
   for(let row=0;row<h;row++)raw.set(image.subarray(((y+row)*iw+x)*4,((y+row)*iw+x+w)*4),row*w*4)
   this.response=raw.buffer
  }
 })
 const bytes=readDenseSourceGridBytes('source?samples=1',field.slice(),b,iw,ih)
 const accounting=denseSourceReadAccounting()
 const normal=bytes.slice()
 pressure=true
 const pairBytes=readDenseSourceGridBytes('source?x=1',field.slice(),b,iw,ih)
 expect(pairBytes).toEqual(normal)
 expect(urls.at(-1)).toContain('&pairs=1')
 pressure=false
 urls.splice(1)

 expect(urls).toHaveLength(1)
 expect(accounting.mode).toBe('span')
 expect(accounting.requests).toBe(1)
 expect(accounting.inFlightBytes).toBe(accounting.sourceBytes)
 expect(accounting.residentBytes).toBe(accounting.sourceBytes)
 expect(accounting.sourceBytes).toBeLessThan(b.w*b.h*16)
 expect(accounting.sourceBytes).toBeGreaterThan(0)
 const width=b.w*2
 const expected=new Uint8Array(width*b.h*2*4)
 const source=field.slice()
 for(let i=0;i<b.w*b.h;i++){
  const sx=source[i*4],sy=source[i*4+1]
  if(sx===-2)continue
  const ox=2*(i%b.w),oy=2*Math.floor(i/b.w)
  for(let dy=0;dy<2;dy++)for(let dx=0;dx<2;dx++){
   const px=Math.min(iw-1,sx+dx),py=Math.min(ih-1,sy+dy)
   expected.set(image.subarray((py*iw+px)*4,(py*iw+px)*4+4),((oy+dy)*width+ox+dx)*4)
  }
 }
 expect(Array.from(bytes)).toEqual(Array.from(expected))
 const remapped=field.slice()
 readDenseSourceGridBytes('source?samples=1',remapped,b,iw,ih)
 for(let i=0;i<b.w*b.h;i++)if(source[i*4]!==-2){
  expect(remapped[i*4]).toBe(2*(i%b.w))
  expect(remapped[i*4+1]).toBe(2*Math.floor(i/b.w))
  expect(remapped[i*4+2]).toBeCloseTo(0.25)
  expect(remapped[i*4+3]).toBeCloseTo(0.75)
 }else expect(remapped[i*4]).toBe(-2)
})

it.each(['cell','short','status'])('dense byte transport rejects %s without returning partial pixels',kind=>{
 vi.stubGlobal('XMLHttpRequest',class{status=kind==='status'?500:200;responseType='';response=new ArrayBuffer(kind==='short'?4:16);open(){}send(){}})
 const field=new Float32Array([kind==='cell'?100:0,0,.5,.5])
 expect(()=>readDenseSourceGridBytes('source?x=1',field,{x:0,y:0,w:1,h:1},2,2)).toThrow()
})

it('readSourceGrid keeps POST bodies <= 65544 bytes for skinny-tall (16x16370) and ultra-wide (17000x1) grids (#2686)',()=>{
 const MAX_BODY=65544
 let maxBytes=0,calls=0
 vi.stubGlobal('XMLHttpRequest',class{
  status=200;responseType='';response:ArrayBuffer=new ArrayBuffer(0)
  open(_method:string,_url:string){}
  send(payload:Uint32Array){
   calls++
   maxBytes=Math.max(maxBytes,payload.byteLength)
   expect(payload.byteLength).toBeLessThanOrEqual(MAX_BODY)
   const w=payload[0],h=payload[1]
   const xs=payload.subarray(2,2+w),ys=payload.subarray(2+w,2+w+h)
   const raw=new Uint8Array(w*h*4)
   for(let r=0;r<h;r++)for(let c=0;c<w;c++){
    const o=(r*w+c)*4
    raw[o]=(xs[c]*3+ys[r])&255;raw[o+1]=(xs[c]+ys[r]*5)&255;raw[o+2]=77;raw[o+3]=255
   }
   this.response=raw.buffer
  }
 })
 const table=straight_srgb8_table(),lut=new Float32Array(table.buffer,table.byteOffset,512)
 // Skinny tall: 16 x 16370 -> previously (2+16+16370)*4 = 65552 > 65544
 const xsTall=Array.from({length:16},(_,i)=>i),ysTall=Array.from({length:16370},(_,i)=>i)
 const tall=readSourceGrid('source?samples=1',xsTall,ysTall,lut)
 expect(tall.length).toBe(16*16370*4)
 expect(calls).toBeGreaterThan(1)
 expect(maxBytes).toBeLessThanOrEqual(MAX_BODY)
 const lastRowOff=((16369*16)+15)*4
 expect(tall[lastRowOff]).toBeCloseTo(lut[(15*3+16369)&255],6)
 expect(tall[lastRowOff+3]).toBeCloseTo(1,6)

 // Ultra wide: 17000 x 1 -> previously (2+17000+1)*4 = 68012 > 65544
 calls=0;maxBytes=0
 const xsWide=Array.from({length:17000},(_,i)=>i),ysWide=[42]
 const wide=readSourceGrid('source?samples=1',xsWide,ysWide,lut)
 expect(wide.length).toBe(17000*4)
 expect(calls).toBeGreaterThan(1)
 expect(maxBytes).toBeLessThanOrEqual(MAX_BODY)
 expect(wide[0]).toBeCloseTo(lut[42&255],6)
 expect(wide[16999*4]).toBeCloseTo(lut[(16999*3+42)&255],6)
 expect(wide[16999*4+1]).toBeCloseTo(lut[(16999+42*5)&255],6)
})

it('dense pairs transport slices horizontally when width > 8192 so POST body stays <= 65544 bytes (#2686)',()=>{
 const MAX_BODY=65544,width=8193,height=1,iw=10000,ih=10
 const byteLengths:number[]=[]
 vi.stubGlobal('XMLHttpRequest',class{
  status=200;responseType='';response:ArrayBuffer=new ArrayBuffer(0);url=''
  open(_method:string,url:string){this.url=url}
  send(payload:Uint32Array){
   if(this.url.endsWith('&span=1')){this.status=503;return}
   byteLengths.push(payload.byteLength)
   expect(payload.byteLength).toBeLessThanOrEqual(MAX_BODY)
   const w=payload[0],h=payload[1],raw=new Uint8Array(w*h*16)
   for(let row=0;row<h;row++)for(let col=0;col<w;col++){
    const idx=(row*w+col)*2+2,sx=payload[idx],sy=payload[idx+1]
    for(let dy=0;dy<2;dy++)for(let dx=0;dx<2;dx++){
     const off=((2*row+dy)*2*w+2*col+dx)*4
     raw[off]=(sx+dx)&255;raw[off+1]=(sy+dy)&255;raw[off+2]=99;raw[off+3]=255
    }
   }
   this.response=raw.buffer
  }
 })
 const field=new Float32Array(width*height*4)
 for(let x=0;x<width;x++)field.set([x,3,0.25,0.5],x*4)
 const bytes=readDenseSourceGridBytes('source?x=1',field,{x:0,y:0,w:width,h:height},iw,ih)
 expect(byteLengths.length).toBe(2)
 expect(Math.max(...byteLengths)).toBeLessThanOrEqual(MAX_BODY)
 expect(bytes.length).toBe(width*2*height*2*4)
 // Verify last column texel (x=8192) was stitched into the right offset
 const lastX=8192,off=(0*(width*2)+lastX*2)*4
 expect(bytes[off]).toBe(lastX&255)
 expect(bytes[off+1]).toBe(3)
 expect(bytes[off+2]).toBe(99)
 expect(bytes[off+4]).toBe((lastX+1)&255)
})
